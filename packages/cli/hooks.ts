import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, resolve } from 'node:path';
import { z } from 'zod';
import { classify, clean, commentOperation, databaseToolWrite, findSecrets, operationToolWrite, redact, shellWrites, type Capture, type ShellWrite } from '../core/index';
import { captureSchema, contentLimit, refsSchema } from '../core/capture-schema';
import { githubCommentLocation, linearCommentId, linearCommentLocation, linearIssueKeyFromUrl, linearReviewLocation } from '../core/comments';
import { githubCommentPatch } from '../core/shell';
import { sentryGroupId, sentryIssueId, sentryIssueLocation, sentryOrganization, sentryToolOperation } from '../core/sentry';

export const hookNames = ['SessionStart', 'PostToolUse', 'PostToolUseFailure', 'SessionEnd'] as const;
const hook = z.object({
  hook_event_name: z.enum(hookNames), session_id: z.string().min(1).max(180),
  cwd: z.string().optional(), tool_name: z.string().max(180).optional(), tool_use_id: z.string().optional(),
  tool_input: z.record(z.string(), z.unknown()).optional(), tool_response: z.unknown().optional(),
  error: z.string().optional(),
});

function shellArgs(source: string) {
  return (source.match(/'(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[^\s"']+/g) ?? []).map((arg) => {
    if (/^'.*'$/s.test(arg)) return arg.slice(1, -1).replaceAll("''", "'");
    if (/^".*"$/s.test(arg)) return arg.slice(1, -1).replace(/\\(["\\$`])/g, '$1');
    return arg;
  });
}

// Claude Code usually passes a body as "$(cat <<'EOF' ... EOF)". Anything else dynamic is skipped.
const heredoc = /^\$\(cat\s+<<-?\s*['"]?(\w+)['"]?\r?\n([\s\S]*?)\r?\n\s*\1\s*\)\s*$/;

function flag(args: string[], names: string[]) {
  for (const [index, arg] of args.entries()) {
    for (const name of names) {
      const value = arg === name ? args[index + 1] : name.startsWith('--') && arg.startsWith(`${name}=`) ? arg.slice(name.length + 1) : undefined;
      if (value === undefined) continue;
      const literal = heredoc.exec(value)?.[2] ?? value;
      return /\$\(|`/.test(literal) && !heredoc.test(value) ? undefined : literal;
    }
  }
}

function githubShellTarget(source?: string) {
  if (!source || !/^gh\s+(?:pr|issue)\s/i.test(source)) return;
  const args = shellArgs(source);
  const direct = githubCommentLocation(args[3]);
  const repo = flag(args.filter((_, index) => !['--body', '-b', '--body-file', '-F', '--title', '-t'].includes(args[index - 1])), ['--repo', '-R']);
  return { direct, repo: direct?.repo ?? /^(?:github\.com\/)?([\w.-]+\/[\w.-]+)$/.exec(repo ?? '')?.[1] };
}

/** The title and description of a Linear issue the agent created or updated. */
function linearIssueText(input: Record<string, unknown>) {
  return [string(input.title), string(input.description)].filter(Boolean).join('\n\n') || undefined;
}

/** The title and body of a pull request the agent opened or edited. Like comments, --body-file is never read. */
function pullRequestText(input: Record<string, unknown>, source: string | undefined) {
  if (source) {
    const args = shellArgs(source);
    const title = flag(args, ['--title', '-t']);
    const body = flag(args, ['--body', '-b']);
    return [title, body].filter(Boolean).join('\n\n') || undefined;
  }
  return [string(input.title), string(input.body)].filter(Boolean).join('\n\n') || undefined;
}

const string = (value: unknown) => typeof value === 'string' ? value : undefined;
/** `changes=title,body`: names passed on in a capture's `command`. Empty when there are none. */
const listed = (key: string, names: string[]) => names.length ? `${key}=${names.join(',')}` : '';
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const numericId = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? String(value) : string(value);
const text = (value: unknown, max: number) => {
  if (typeof value === 'string') return redact(value).slice(0, max);
};
function resultPayload(value: unknown): Record<string, unknown> {
  const row = object(value);
  if (row.structuredContent) return { ...object(row.structuredContent), ...(row.isError === true && { isError: true }) };
  const content = Array.isArray(row.content) ? row.content : Array.isArray(value) ? value : [];
  for (const candidate of [value, row.stdout, row.output, object(content[0]).text]) {
    if (typeof candidate !== 'string' || candidate.length > 50_000 || !candidate.trimStart().startsWith('{')) continue;
    try { return { ...object(JSON.parse(candidate)), ...(row.isError === true && { isError: true }) }; } catch { /* Output can be plain text. */ }
  }
  return row;
}

function outputUrls(value: unknown) {
  const row = object(value);
  const blocks = Array.isArray(row.content) ? row.content : Array.isArray(value) ? value : [];
  return [value, row.stdout, row.output, row.content, ...blocks.slice(0, 5).map((block) => object(block).text)]
    .flatMap((entry) => typeof entry === 'string' ? entry.slice(0, 16_000).split(/\r?\n/) : [])
    .map((line) => line.trim()).filter((line) => /^https:\/\/\S+$/.test(line));
}

function literalCommentBody(source?: string, powershell = false) {
  const match = /^gh\s+(?:pr|issue)\s+comment((?:\s+[\w@./:#-]+)*?)\s+(?:--body(?:=|\s+)|-b\s+)([\s\S]+)$/i.exec(source ?? '');
  if (!match || /(?:^|\s)(?:--body-file|-F)(?:$|\s)/i.test(match[1])) return;
  const value = match[2].trim();
  const single = (powershell ? /^'((?:[^']|'')*)'$/s : /^'([^']*)'$/s).exec(value);
  if (single) return powershell ? single[1].replaceAll("''", "'") : single[1];
  const quoted = /^"([^"\\$`!]*)"$/s.exec(value);
  if (quoted) return quoted[1];
  if (/^[\w.,!?-]+$/.test(value)) return value;
}

function commentObject(response: Record<string, unknown>) {
  const data = object(response.data);
  const mutation = object(data.commentCreate ?? data.commentUpdate);
  const nested = object(response.comment ?? mutation.comment);
  return Object.keys(nested).length ? nested : response;
}

function commentDetails(base: Capture, app: 'github' | 'linear', input: Record<string, unknown>, response: Record<string, unknown>, raw: unknown, shell?: string) {
  const comment = commentObject(response);
  const user = object(comment.user ?? comment.author);
  const author = base.result === 'ok' ? text(user.login ?? user.displayName ?? user.name ?? comment.userName, 100) : undefined;
  const returnedLinks = [comment.html_url, comment.permalink, comment.url, response.html_url, response.permalink, response.url]
    .flatMap((value) => string(value) ?? []);
  const reportedBody = base.result === 'ok' ? string(comment.body ?? comment.text) : undefined;
  const issuedBody = string(input.body ?? input.text ?? input.content ?? input.comment ?? input.message);
  const body = reportedBody ?? issuedBody ?? literalCommentBody(shell, base.tool?.toLowerCase() === 'powershell');
  const content = text(body, contentLimit);
  // Checked before text() redacts it (secrets.ts).
  const secretTypes = findSecrets(body);

  if (app === 'github') {
    const patch = githubCommentPatch(shell);
    const requestedId = patch?.id ?? numericId(input.commentId ?? input.comment_id);
    const returnedId = numericId(comment.id);
    const issueNumber = input.issueNumber ?? input.issue_number;
    const expectedIssue = typeof issueNumber === 'number' || typeof issueNumber === 'string' && /^\d+$/.test(issueNumber)
      ? String(issueNumber) : shell?.match(/^gh\s+issue\s+comment\s+(\d+)/i)?.[1];
    const matches = (candidate: string) => {
      const location = githubCommentLocation(candidate);
      if (location && (!base.refs.repo || base.refs.repo.toLowerCase() === location.repo.toLowerCase()) &&
        (!base.refs.pr || base.refs.pr === location.number && location.parent === 'pull') &&
        (!expectedIssue || Number(expectedIssue) === location.number) && (!location.id || !requestedId || location.id === requestedId)) return location;
    };
    const returned = returnedLinks.flatMap((candidate) => matches(candidate) ?? []);
    const printed = new Map(outputUrls(raw).flatMap((candidate) => {
      const location = matches(candidate);
      return location?.id ? [[location.url, location] as const] : [];
    }));
    const location = returned.find(({ id }) => id) ?? (printed.size === 1 ? [...printed.values()][0] : undefined) ?? returned[0]
      ?? (base.refs.url ? matches(base.refs.url) : undefined);
    const destination = location ? `${location.parent === 'pull' ? 'PR' : 'Issue'} #${location.number}` :
      base.refs.pr ? `PR #${base.refs.pr}` : expectedIssue ? `Issue #${expectedIssue}` : base.destination;
    return { content, secretTypes, destination, refs: { ...base.refs, author,
      repo: location?.repo ?? base.refs.repo,
      pr: location?.parent === 'pull' ? location.number : base.refs.pr,
      issue: location?.parent === 'issues' ? `#${location.number}` : !location && expectedIssue ? `#${expectedIssue}` : undefined,
      url: location?.url, commentId: location?.id ?? (base.refs.repo && (!returnedId || !requestedId || returnedId === requestedId)
        ? text(requestedId ?? returnedId, 40) : undefined),
    } };
  }

  const issue = object(comment.issue ?? response.issue);
  const explicitEdit = /(?:^|_)(?:edit|update)_comment$/i.test(base.tool ?? '');
  // Linear's delete_comment names the comment by `id`: kept, so Reno links the delete to the comment it removed.
  const explicitDelete = /(?:^|_)(?:delete|remove)_comment$/i.test(base.tool ?? '');
  const requestedId = linearCommentId(string(input.commentId ?? input.comment_id ??
    (explicitEdit || explicitDelete || /(?:^|_)save_comment$/i.test(base.tool ?? '') ? input.id : undefined)))?.toLowerCase();
  const returnedId = linearCommentId(string(comment.id ?? comment.commentId))?.toLowerCase();
  const edited = Boolean(requestedId && (!returnedId || returnedId === requestedId)) && !explicitDelete;
  const id = explicitDelete ? requestedId : edited ? requestedId : explicitEdit && requestedId ? undefined : returnedId;
  const locations = [...returnedLinks, ...outputUrls(raw), string(issue.url) ?? '']
    .flatMap((candidate) => linearCommentLocation(candidate) ?? []);
  const exact = locations.find((location) => location.id && (!id || !linearCommentId(location.id) || location.id.toLowerCase() === id.toLowerCase()));
  const location = exact ?? locations.find((candidate) => !candidate.id);
  const issueId = text(location?.issue ?? issue.identifier ?? input.issueId ?? input.issue_id, 80);
  // A comment on a Linear code review: keep the review's link, which Reno resolves to the GitHub pull request.
  const review = [input.urlOrId, input.url, input.reviewUrl, input.review_url, input.diffUrl, input.id, response.reviewUrl, ...returnedLinks]
    .flatMap((candidate) => linearReviewLocation(string(candidate)) ?? [])[0];
  return { content, secretTypes, destination: issueId, refs: { ...base.refs, author,
    issue: issueId, url: location?.url, commentId: id ?? linearCommentId(exact?.id), review: review?.url,
    commentEdited: edited || undefined,
  } };
}

function sentryResolutionRefs(tool: string, input: Record<string, unknown>, response: Record<string, unknown>, failed: boolean) {
  if (sentryToolOperation(tool) === 'execute_sentry_tool') {
    if ((input.name ?? input.toolName ?? input.tool ?? input.tool_name) !== 'update_issue') return;
    input = object(input.arguments ?? input.params ?? input.args);
  }
  if (input.status !== 'resolved' || input.inCommit || input.inRelease) return;
  const changes = response.changes;
  if (!failed && (response.updated === false || changes && object(object(changes).status).to !== 'resolved')) return;

  const requestedUrl = sentryIssueLocation(string(input.issueUrl));
  const returnedUrl = sentryIssueLocation(string(response.issueUrl ?? response.url));
  const organization = requestedUrl?.organization ?? string(input.organizationSlug ?? response.organizationSlug)?.toLowerCase();
  const trustedOrganization = organization ?? returnedUrl?.organization;
  const reportedIssue = sentryIssueId(string(response.issueId));
  const issue = requestedUrl?.id ?? sentryIssueId(string(input.issueId)) ?? reportedIssue;
  const location = returnedUrl && (!organization || organization === returnedUrl.organization) &&
    (!issue || issue === returnedUrl.id || issue === reportedIssue && sentryGroupId.test(returnedUrl.id)) ? returnedUrl : requestedUrl;
  const id = issue ?? location?.id;
  return {
    issue: id, sentryResolution: true,
    sentryOrganization: trustedOrganization && sentryOrganization.test(trustedOrganization) ? trustedOrganization : undefined,
    url: location?.url ?? (id && sentryGroupId.test(id) && trustedOrganization && sentryOrganization.test(trustedOrganization)
      ? `https://${trustedOrganization}.sentry.io/issues/${id}/` : undefined),
  };
}

/** `remote`: the remote a push named that isn't origin (`git push upstream main`), so its repository is read, not origin's. */
export type Normalized = { record: Capture; cwd?: string; dir?: string; dirUnknown?: boolean; remote?: string };

// git prints where it pushed on stderr.
function outputText(value: unknown) {
  const row = object(value);
  const blocks = Array.isArray(row.content) ? row.content : Array.isArray(value) ? value : [];
  return [value, row.stdout, row.stderr, row.output, ...blocks.slice(0, 5).map((block) => object(block).text)]
    .flatMap((entry) => typeof entry === 'string' ? [entry.slice(0, 20_000)] : []).join('\n');
}

/** What a command printed. When it failed (PostToolUseFailure), its output is in `error` instead of the response. */
function commandOutput(data: z.infer<typeof hook>) {
  const response = outputText(data.tool_response);
  const error = data.error?.slice(0, 20_000);
  return error && !response.includes(error) ? `${response}\n${error}` : response;
}

/** What one `git push` printed: where it went, and whether its refs moved. */
export type PushResult = {
  repo?: string; branch?: string; commit?: string;
  /** A ref was created, moved or deleted, or there was nothing to push. */
  updated?: boolean;
  /** git's lines for refs it couldn't push, such as "! [rejected] main -> main (fetch first)". */
  rejected?: string;
};

const pushTarget = /^To\s+(\S*[/:\\]\S*)$/;
const githubRemote = /^(?:https:\/\/(?:[^@/\s]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i;
// " * [new branch]  feature -> feature", "   1a2b3c4..5d6e7f8  main -> main" or " + 1a2b3c4...5d6e7f8 main -> main (forced update)".
const refUpdated = /^[+*-]?\s*(?:[a-f0-9]{7,40}\.\.\.?([a-f0-9]{7,40})|\[[\w\s]+\])\s+\S+\s+->\s+(\S+)/i;
const refDeleted = /^-\s+\[deleted\]\s+\S+/;
// "! [rejected]", "! [remote rejected]" and "! [remote failure]". Porcelain lines ("!\trefs/…") aren't read.
const refRejected = /^!\s+\[[^\]]+\]/;

/**
 * Each push's result, in the order git printed them: a block that starts with "To <remote>", or "Everything
 * up-to-date" when there was nothing to push. The repository is named only for GitHub remotes.
 */
export function pushResults(output: string): PushResult[] {
  const results: PushResult[] = [];
  let current: PushResult | undefined;
  for (const raw of output.split(/\r?\n/)) {
    // Windows PowerShell can print git's first stderr line as an error record: "git : To https://github.com/…".
    const line = raw.trim().replace(/^git(?:\.exe)?\s+:\s+/i, '');
    const target = pushTarget.exec(line);
    if (target) {
      const github = githubRemote.exec(target[1]);
      current = github ? { repo: `${github[1]}/${github[2]}` } : {};
      results.push(current);
      continue;
    }
    if (line === 'Everything up-to-date') {
      results.push({ updated: true });
      current = undefined;
      continue;
    }
    if (!current) continue;
    if (refRejected.test(line)) {
      current.rejected = [current.rejected, line].filter(Boolean).join('\n');
      continue;
    }
    const ref = refUpdated.exec(line);
    if (ref || refDeleted.test(line)) current.updated = true;
    if (ref && !current.branch) {
      current.branch = ref[2].replace(/^refs\/heads\//, '');
      if (ref[1]) current.commit = ref[1];
    }
  }
  return results;
}

/** Writes that run `git push`. Each prints its own result, so they are matched to git's output in order. */
const pushTypes = new Set(['push', 'force_push', 'branch_delete']);

/**
 * Whether a write's own output shows it ran: git's result for a push, or the link (or gh's "✓ … #24" line) gh prints
 * for what it did. Only for a write that may not have run (`if ($?) { … }`, `|| gh pr create`), where the call's result
 * says nothing about it. Without this, nothing is recorded: Reno doesn't say something happened when it can't tell.
 */
function ranEvidence(write: ShellWrite, output: string, push?: PushResult) {
  if (pushTypes.has(write.type)) return Boolean(push?.updated || push?.rejected);
  if (write.app !== 'github') return false;
  const named = write.refs?.pr ?? Number(write.source.match(/^gh\s+(?:pr|issue)\s+[\w-]+\s+#?(\d+)/i)?.[1]);
  const number = Number.isSafeInteger(named) && named > 0 ? named : undefined;
  const links = [...output.matchAll(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(pull|issues)\/(\d+)(#issuecomment-\d+|#discussion_r\d+)?/g)]
    .filter(([, , found]) => !number || Number(found) === number);
  if (write.type === 'comment' || write.type === 'comment_edit') return links.some(([, , , anchor]) => anchor);
  if (write.type === 'pr_open') return links.some(([, kind, , anchor]) => kind === 'pull' && !anchor);
  if (write.type === 'issue_create') return links.some(([, kind, , anchor]) => kind === 'issues' && !anchor);
  return links.some(([, , , anchor]) => !anchor) || new RegExp(`✓[^\\n]*#${number ?? '\\d+'}\\b`).test(output);
}

export function normalizeAll(payload: unknown, at = Date.now()): Normalized[] {
  const parsed = hook.safeParse(payload);
  if (!parsed.success) return [];
  const tool = parsed.data.tool_name;
  const input = parsed.data.tool_input ?? {};
  const writes = tool && /^(bash|powershell)$/i.test(tool) && typeof input.command === 'string' ? shellWrites(input.command, tool) : [];
  if (!writes.length) {
    const one = normalizeOne(parsed.data, at);
    return one ? [one] : [];
  }
  const output = commandOutput(parsed.data);
  const printed = pushResults(output);
  // A push that failed before reaching the remote, or a quiet one, prints nothing. When the counts differ, Reno
  // can't tell which result is whose: it keeps the GitHub destinations in order, as before, and the call's result.
  const aligned = printed.length === writes.filter(({ type }) => pushTypes.has(type)).length;
  const pushes = aligned ? printed : printed.flatMap(({ repo, branch, commit }) => repo ? [{ repo, branch, commit }] : []);
  let next = 0;
  return writes.flatMap((write, index) => {
    const push = pushTypes.has(write.type) ? pushes[next++] : undefined;
    if (write.maybe && !ranEvidence(write, output, aligned ? push : undefined)) return [];
    return normalizeOne(parsed.data, at, { write, index, push, count: writes.length }) ?? [];
  });
}

export const normalize = (payload: unknown, at = Date.now()): Normalized | null => normalizeAll(payload, at)[0] ?? null;

function normalizeOne(data: z.infer<typeof hook>, at: number, shell?: { write: ShellWrite; index: number; push?: PushResult; count: number }): Normalized | null {
  const { hook_event_name: event, session_id, cwd } = data;
  const tool = data.tool_name;
  const input = data.tool_input ?? {};
  const response = resultPayload(data.tool_response);
  const kind = event === 'SessionStart' ? 'start' : event === 'SessionEnd' ? 'end' : 'tool';
  const call = createHash('sha256').update(JSON.stringify([
    session_id, event, data.tool_use_id ?? (kind === 'tool' ? input : event),
  ])).digest('hex');
  // The first write keeps the call's ID, so records from older collectors still count as repeats.
  const id = shell?.index ? `${call}:${shell.index + 1}` : call;
  const remote = shell?.write;
  const shellTarget = githubShellTarget(remote?.source);
  const patch = githubCommentPatch(remote?.source);
  const issue = object(response.issue);
  const message = object(response.message);
  // Claude's Slack connector replies with the sent message's link and a message_context holding its channel and timestamp.
  const sent = object(response.message_context);
  const prNumber = remote?.refs?.pr ?? input.pullNumber ?? input.pull_number ?? input.pullRequestNumber ?? response.pull_number ??
    (shellTarget?.direct?.parent === 'pull' ? shellTarget.direct.number : undefined) ??
    remote?.source.match(/^gh\s+pr\s+(?:merge|close|comment|edit|review|ready)\s+#?(\d+)/i)?.[1] ??
    (/^gh pr /i.test(remote?.command ?? '') || /pull_request|pullrequest/i.test(tool ?? '') ? input.number ?? response.number : undefined);
  const number = Number(prNumber);
  const stringifiedResponse = typeof data.tool_response === 'string' ? data.tool_response.slice(0, 1000) : '';
  // A repository named whole ("acme/web"), as some GitHub tools take it, instead of owner and repo apart.
  const fullRepo = [input.repo, input.repository, input.repository_full_name, input.repo_full_name, input.full_name]
    .find((value): value is string => typeof value === 'string' && /^[\w.-]+\/[\w.-]+$/.test(value));
  const owner = string(input.owner) ?? fullRepo?.split('/')[0];
  const logins = (value: unknown) => (Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [])
    .flatMap((login) => typeof login === 'string' ? [login.trim().replace(/^@/, '')] : []);
  const reviewers = remote?.refs?.reviewers.length ? remote.refs.reviewers
    : remote?.type === 'review_request' || remote?.type === 'pr_open'
    ? [...new Set(shellArgs(remote.source).flatMap((arg, index, args) => ['--add-reviewer', '--reviewer', '-r'].includes(args[index - 1] ?? '')
      ? arg.split(',').map((login) => login.trim().replace(/^@/, '')).filter((login) => /^[\w.-]{1,100}$/.test(login)) : []))].slice(0, 10)
    // An MCP review request names people and teams apart; a team is kept as "org/team", like the shell's.
    : tool?.startsWith('mcp__') && /review/i.test(tool)
      ? [...new Set([...logins(input.reviewers ?? input.reviewer), ...logins(input.team_reviewers).map((team) => owner && !team.includes('/') ? `${owner}/${team}` : team)])]
        .filter((login) => /^[\w.-]{1,100}(?:\/[\w.-]{1,100})?$/.test(login)).slice(0, 10)
      : [];
  const pushed = shell?.push;
  // Where the push said it went, for when git's output was hidden (`2>$null`): a GitHub URL is read here; another
  // remote's name is read in the repository at send time (enrich).
  const target = remote?.push;
  const targetUrl = target?.remote ? githubRemote.exec(target.remote) : null;
  const change = remote?.change ?? (tool?.startsWith('mcp__') ? databaseToolWrite(tool, input) : undefined);
  // A change that can cost money or take production down: Stripe, DNS, infrastructure, a published package (operations.ts).
  const operation = remote?.operation ?? (tool?.startsWith('mcp__') && !change ? operationToolWrite(tool, input, response) : undefined);
  // Vercel's tools say in their input when a deployment goes to production.
  const vercelProduction = Boolean(tool?.startsWith('mcp__') && /vercel/i.test(tool) && (input.target === 'production' || input.prod === true));
  const url = safeUrl(shellTarget?.direct?.parentUrl ?? string(response.html_url ?? response.permalink ?? response.url ?? response.message_link) ??
    // With several writes, a printed link may belong to another one.
    (shell && shell.count > 1 ? undefined : stringifiedResponse.match(/https:\/\/[^\s)]+/)?.[0]));
  // GitHub's MCP tools (github/github-mcp-server and connectors like it) say in their input what they did: issue_write's
  // `method`, a review's `event`, a `state`, or a reaction instead of a comment. Passed on in `command`, which only names
  // the action (packages/core/github-tools.ts) and is never stored.
  const githubTool = Boolean(tool?.startsWith('mcp__') && /github/i.test(tool));
  const githubOperation = githubTool ? [
    typeof input.method === 'string' && /^[a-z_]{1,40}$/.test(input.method) ? `method=${input.method}` : '',
    typeof input.event === 'string' && /^[A-Z_]{1,40}$/i.test(input.event) ? `event=${input.event}` : '',
    typeof input.state === 'string' && /^(?:open|closed)$/.test(input.state) ? `state=${input.state}` : '',
    input.reaction !== undefined && input.body === undefined ? 'reaction' : '',
    // What an edit to a pull request changed, so "Renamed #24" or "Updated the description of #24" can say so.
    /update_pull_request$/i.test(tool ?? '') ? listed('changes', ['title', 'body', 'base', 'draft', 'state', 'maintainer_can_modify', 'reviewers']
      .filter((key) => input[key] !== undefined)) : '',
  ].filter(Boolean).join(' ') || undefined : undefined;
  // A Slack reaction's emoji ("white_check_mark"), for its title: "Reacted ✅ in #general".
  const emoji = tool?.startsWith('mcp__') && /slack/i.test(tool) && /reaction/i.test(tool)
    ? string(input.emoji ?? input.emoji_name ?? input.reaction ?? input.name)?.replace(/^:|:$/g, '') : undefined;
  const slackOperation = emoji && /^[\w+'-]{1,80}(?:::skin-tone-\d)?$/.test(emoji) ? `emoji=${emoji}` : undefined;
  // An issue named by number (#12), as GitHub's tools take it, or the number GitHub gave a new issue.
  const githubIssue = githubTool && Number.isSafeInteger(input.issue_number) ? `#${input.issue_number}`
    : githubTool && /issue/i.test(tool ?? '') && Number.isSafeInteger(response.number) ? `#${response.number}` : undefined;
  const refs = refsSchema.parse({
    pr: Number.isSafeInteger(number) && number > 0 ? number : undefined,
    repo: typeof input.owner === 'string' && typeof input.repo === 'string' && !input.repo.includes('/') ? text(`${input.owner}/${input.repo}`, 160)
      : text(fullRepo ?? patch?.repo ?? remote?.refs?.repo ?? shellTarget?.repo ?? pushed?.repo ?? (targetUrl ? `${targetUrl[1]}/${targetUrl[2]}` : undefined), 160),
    issue: githubIssue ?? text(input.issueId ?? input.issue_id ?? input.issue_number ?? issue.identifier ?? response.identifier ?? input.id ??
      remote?.source.match(/^gh\s+issue\s+(?:comment|close)\s+#?(\d+)/i)?.[1], 80) ??
      // Linear's reply to a new issue often has its key only in the issue's link.
      (/linear/i.test(tool ?? '') ? linearIssueKeyFromUrl(url) : undefined),
    channel: text(response.channel ?? response.channel_id ?? sent.channel_id ?? input.channel ?? input.channel_id ?? input.channelId, 100),
    messageId: text(response.ts ?? message.ts ?? response.message_ts ?? sent.message_ts, 40),
    threadId: text(message.thread_ts ?? input.thread_ts ?? input.threadTs, 40),
    project: text(input.project ?? input.projectId ?? response.project, 100),
    // Linear's save_issue creates an issue when it is called without one.
    created: /linear/i.test(tool ?? '') && /(?:^|_)save_issue$/i.test(tool ?? '') && !(input.id ?? input.issueId ?? input.issue_id) ? true : undefined,
    parentId: /linear/i.test(tool ?? '') ? text(input.parentId ?? input.parent_id, 80) : undefined,
    branch: text(pushed?.branch ?? target?.branch ?? (githubTool ? input.branch : undefined), 160),
    commit: pushed?.commit && /^[a-f0-9]{7,40}$/i.test(pushed.commit) ? pushed.commit : undefined,
    reviewers: reviewers.length ? reviewers : undefined,
    ...(change && { database: change.database, target: text(change.target, 200), environment: change.environment,
      destructive: change.severity === 'destructive' || undefined, change: text(change.title, 200) }),
    ...(operation && { service: operation.service, operation: operation.kind, target: text(operation.target, 200),
      destructive: operation.destructive || undefined, change: text(operation.title, 200) }),
    ...(vercelProduction && { environment: 'production' as const }),
    url,
  });
  // A Slack upload's title names the file, not the place, so the channel comes first.
  const destination = text(input.channel_name ?? input.channel ?? input.channel_id ?? input.issueId ?? input.title ?? refs.issue ?? refs.channel ?? refs.project, 180);
  const mutation = object(object(response.data).commentCreate ?? object(response.data).commentUpdate);
  const callFailed = event === 'PostToolUseFailure' || response.isError === true || response.ok === false || response.success === false ||
    Array.isArray(response.errors) && response.errors.length > 0 ||
    mutation.success === false || (typeof response.exitCode === 'number' && response.exitCode !== 0);
  // A push says itself whether it worked, whatever the rest of the command did. Other writes keep the call's result,
  // which is surely theirs only when nothing ran after them: otherwise a later command may be what failed.
  const ownResult = Boolean(pushed?.rejected || pushed?.updated);
  const failed = pushed?.rejected ? true : pushed?.updated ? false : callFailed;
  const resultUnsure = failed && !ownResult && remote !== undefined && shell?.write.last === false ? true : undefined;
  const sentryRefs = tool && sentryToolOperation(tool) ? sentryResolutionRefs(tool, input, response, failed) : undefined;
  const base = { id, sessionId: session_id, at, kind, tool, refs: sentryRefs ?? refs, command: remote?.command ?? githubOperation ?? slackOperation,
    destination: sentryRefs ? sentryRefs.issue : destination,
    result: kind === 'tool' ? failed ? 'error' : 'ok' : undefined,
    ...kind === 'tool' && resultUnsure && { resultUnsure },
  } satisfies Capture;
  const real = classify(base);
  const comment = real && (real.app === 'github' || real.app === 'linear') && commentOperation(real)
    ? commentDetails(base, real.app, input, response, data.tool_response, remote?.source) : undefined;
  const slackEdit = real?.app === 'slack' && real.type === 'message_edit';
  const slackEditBody = slackEdit && !failed ? string(message.text ?? response.text) : undefined;
  const outbound = real?.app === 'slack' || real?.app === 'linear';
  // Claude's Slack connector answers a finished upload with the file's page: "Link: https://acme.slack.com/files/…".
  const fileLink = real?.app === 'slack' && real.type === 'file_share' && !refs.url
    ? safeUrl(string(response.result)?.match(/https:\/\/[\w-]+\.slack\.com\/files\/\S+/)?.[0]) : undefined;
  const pullRequest = real?.app === 'github' && /^(?:pr_open|pr_edit|create_pull_request|update_pull_request)$/.test(real.type);
  // gh prints the new pull request's URL. Its repo and number travel together: the PR may be in another repo
  // than the working folder (gh pr create --repo, or a cd first), and pairing the folder's repo with the URL's
  // number would point at a different pull request. Only a single, unambiguous URL is used.
  const printedUrls = pullRequest && (!refs.pr || !refs.repo)
    ? [...new Map([refs.url ?? '', ...outputUrls(data.tool_response)]
      .map((url) => /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d{1,9})\/?$/.exec(url))
      .flatMap((match) => match && (!refs.pr || Number(match[2]) === refs.pr) && (!refs.repo || match[1].toLowerCase() === refs.repo.toLowerCase())
        ? [[`${match[1].toLowerCase()}#${match[2]}`, match] as const] : [])).values()]
    : [];
  const printedUrl = printedUrls.length === 1 ? printedUrls[0] : undefined;
  const printedPr = printedUrl ? Number(printedUrl[2]) : undefined;
  const canonicalPr = real?.app === 'github' && refs.repo && refs.pr && /^[\w.-]+\/[\w.-]+$/.test(refs.repo)
    ? `https://github.com/${refs.repo}/pull/${refs.pr}` : undefined;
  // A review the agent published says something to people, like a comment: its text is kept.
  const reviewBody = real?.app === 'github' && real.type === 'pr_review' && githubTool ? input.body : undefined;
  const reviewText = text(reviewBody, contentLimit);
  const pullRequestRaw = pullRequest ? pullRequestText(input, remote?.source) : undefined;
  const pullRequestBody = text(pullRequestRaw, contentLimit);
  const outboundRaw = outbound ? slackEditBody ?? input.text ?? input.body ?? input.content ?? input.message ?? input.comment ?? input.markdown_text ??
    input.initial_comment ?? (real?.app === 'linear' ? linearIssueText(input) : undefined) : undefined;
  const outboundText = text(outboundRaw, contentLimit);
  // What the agent said to people (a comment, a pull request, a review, a Slack or Linear message), checked for keys
  // before redaction, which text() does. Never a database statement or a command: a key there ran on this machine.
  const said = pullRequest ? pullRequestRaw : reviewText !== undefined ? reviewBody : change || (operation && remote) ? undefined : outboundRaw;
  const secretTypes = comment ? comment.secretTypes : findSecrets(typeof said === 'string' ? said : undefined);
  const record = clean({ ...base,
    content: pullRequest ? pullRequestBody
      : reviewText ? reviewText
      : change ? text(change.statement, contentLimit)
      // The command itself, so the person sees exactly what ran ("terraform destroy -auto-approve").
      : operation && remote ? text(remote.source, contentLimit)
      : outboundText,
    ...(slackEdit && { refs: { ...refs, messageId: refs.messageId ?? text(input.ts ?? input.message_ts ?? input.messageTs ?? input.message_id ?? input.messageId, 40) } }),
    ...(fileLink && { refs: { ...refs, url: fileLink } }),
    ...(printedUrl && printedPr && { refs: { ...refs, repo: printedUrl[1], pr: printedPr, url: `https://github.com/${printedUrl[1]}/pull/${printedPr}` } }),
    ...(printedUrls.length > 1 && { refs: { ...refs, url: undefined } }),
    ...(canonicalPr && !refs.url && !printedUrl && { refs: { ...refs, url: canonicalPr } }),
    ...comment,
    error: failed && real ? text(pushed?.rejected ?? data.error ?? response.error ?? 'The tool reported an error.', 500) : undefined,
    // Overrides the comment's own list spread above: only kinds that were found are sent.
    secretTypes: real && secretTypes.length > 0 ? secretTypes : undefined,
  });
  const otherRemote = !pushed?.repo && !targetUrl && target?.remote !== 'origin' ? target?.remote : undefined;
  return { record: captureSchema.parse(record), cwd, ...(remote?.dir && { dir: remote.dir }), ...(remote?.dirUnknown && { dirUnknown: true }),
    ...(otherRemote && { remote: otherRemote }) };
}

function safeUrl(value?: string) {
  try {
    const url = new URL(value ?? '');
    if (url.protocol !== 'https:' || url.username || url.password) return undefined;
    url.search = '';
    url.hash = '';
    const cleaned = redact(url.href);
    return cleaned === url.href ? url.href.slice(0, 1000) : undefined;
  } catch { return undefined; }
}

export function localPath(dir: string, platform = process.platform) {
  const home = dir.replace(/^~(?=[\\/]|$)/, homedir());
  return platform === 'win32' ? home.replace(/^\/([a-z])(?=\/|$)/i, (_, drive: string) => `${drive.toUpperCase()}:`) : home;
}

export function enrich(capture: Capture, cwd?: string, place: { dir?: string; dirUnknown?: boolean; remote?: string } = {}): Capture {
  if (!cwd || capture.kind === 'end') return capture;
  const where = place.dir ? resolve(cwd, localPath(place.dir)) : cwd;
  function git(...args: string[]) {
    if (place.dirUnknown) return '';
    try {
      return execFileSync('git', args, { cwd: where, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 1000 }).trim();
    } catch { return ''; }
  }
  const githubName = (url: string) => {
    const repo = url.match(/(?:^git@github\.com:|^(?:https|ssh):\/\/(?:[^/]+@)?github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i);
    return repo ? `${repo[1]}/${repo[2]}` : '';
  };
  const name = githubName(git('config', '--get', 'remote.origin.url'));
  // A push to another remote (`git push upstream main`) went to that remote's repository, never origin's by default.
  // A remote that isn't a plain name (a path, a non-GitHub URL) has no GitHub repository.
  const pushedTo = place.remote === undefined ? name
    : /^[\w][\w.-]{0,99}$/.test(place.remote) ? githubName(git('config', '--get', `remote.${place.remote}.url`)) : '';
  const trace = classify(capture);
  const isComment = trace && commentOperation(trace);
  const commit = trace?.app === 'vercel' ? git('rev-parse', 'HEAD') : undefined;
  const reference = capture.refs;
  const repoName = reference.repo ?? (pushedTo || undefined);
  const issueNumber = reference.issue?.match(/^#(\d+)$/)?.[1];
  const parent = reference.pr ? `pull/${reference.pr}` : issueNumber ? `issues/${issueNumber}` : undefined;
  const fallback = trace?.app === 'github' && isComment && parent && reference.repo && /^[\w.-]+\/[\w.-]+$/.test(reference.repo)
    ? githubCommentLocation(`https://github.com/${reference.repo}/${parent}`)?.url : undefined;
  return clean({
    ...capture, repo: name || capture.repo || (isComment ? undefined : reference.repo), branch: text(git('branch', '--show-current'), 160),
    folder: text(basename(cwd), 120),
    refs: { ...reference, repo: repoName, url: reference.url ?? fallback, commit: reference.commit ?? (/^[a-f0-9]{40}$/i.test(commit ?? '') ? commit : undefined) },
  });
}

// ---------------------------------------------------------------------------------------------
// Cursor's own agent. Cursor's hooks (https://cursor.com/docs/agent/hooks) are translated into the Claude Code
// shape above, so every rule (classification, redaction, comments, Sentry) is shared.

export const cursorHookNames = ['sessionStart', 'sessionEnd', 'postToolUse', 'postToolUseFailure', 'afterMCPExecution'] as const;
const cursorHook = z.object({
  hook_event_name: z.enum(cursorHookNames), conversation_id: z.string().min(1).max(180), cursor_version: z.string().optional(),
  generation_id: z.string().max(180).optional(), workspace_roots: z.array(z.string()).optional(), cwd: z.string().optional(),
  tool_name: z.string().max(180).optional(), tool_input: z.unknown().optional(), tool_use_id: z.string().max(180).optional(),
  tool_output: z.string().optional(), error_message: z.string().optional(),
  mcp_server_name: z.string().max(120).optional(), result_json: z.string().optional(),
});

/** True when the payload came from Cursor, whichever config file invoked the hook. */
export const isCursorPayload = (payload: unknown) => Boolean(payload && typeof payload === 'object' && ('cursor_version' in payload || 'conversation_id' in payload));

const jsonValue = (value: unknown) => {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
};
const providerName = /(?:^|[^a-z])(slack|linear|github|vercel|sentry)(?:$|[^a-z])/i;
const mcpPart = (value: string) => value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);

export function normalizeCursorAll(payload: unknown, at = Date.now()): Normalized[] {
  const parsed = cursorHook.safeParse(payload);
  if (!parsed.success) return [];
  const event = parsed.data;
  const cwd = event.cwd ?? event.workspace_roots?.[0];
  const session = { session_id: event.conversation_id, cwd };
  const shell = process.platform === 'win32' ? 'PowerShell' : 'Bash';
  const input = jsonValue(event.tool_input);
  const command = input && typeof input === 'object' && typeof (input as { command?: unknown }).command === 'string'
    ? { command: (input as { command: string }).command } : undefined;
  let translated: Record<string, unknown> | undefined;

  switch (event.hook_event_name) {
    case 'sessionStart': translated = { ...session, hook_event_name: 'SessionStart' }; break;
    case 'sessionEnd': translated = { ...session, hook_event_name: 'SessionEnd' }; break;
    case 'postToolUse':
      // MCP calls are taken from afterMCPExecution, which names the server. Other tools don't act outside the machine.
      if (event.tool_name !== 'Shell' || !command) return [];
      translated = { ...session, hook_event_name: 'PostToolUse', tool_name: shell, tool_use_id: event.tool_use_id, tool_input: command,
        tool_response: jsonValue(event.tool_output) };
      break;
    case 'postToolUseFailure': {
      if (event.tool_name === 'Shell' && command) {
        translated = { ...session, hook_event_name: 'PostToolUseFailure', tool_name: shell, tool_use_id: event.tool_use_id, tool_input: command, error: event.error_message };
        break;
      }
      // A failed MCP call here doesn't say which server it was. Record it only when the tool name itself says.
      const tool = /^MCP:(.+)$/.exec(event.tool_name ?? '')?.[1];
      const app = tool && providerName.exec(tool)?.[1];
      if (!tool || !app) return [];
      translated = { ...session, hook_event_name: 'PostToolUseFailure', tool_name: `mcp__${app.toLowerCase()}__${mcpPart(tool)}`,
        tool_use_id: event.tool_use_id, tool_input: input && typeof input === 'object' ? input : {}, error: event.error_message };
      break;
    }
    case 'afterMCPExecution': {
      if (!event.mcp_server_name || !event.tool_name) return [];
      const name = `mcp__${mcpPart(event.mcp_server_name)}__${mcpPart(event.tool_name.replace(/^MCP:/, ''))}`;
      // afterMCPExecution has no tool_use_id. The turn, tool and exact input identify the call.
      const id = createHash('sha256').update(JSON.stringify([event.generation_id, name, input, event.result_json?.slice(0, 2000)])).digest('hex');
      translated = { ...session, hook_event_name: 'PostToolUse', tool_name: name, tool_use_id: id,
        tool_input: input && typeof input === 'object' ? input : {}, tool_response: jsonValue(event.result_json) };
      break;
    }
  }
  return normalizeAll(translated, at).map((result) => ({ ...result, record: { ...result.record, agent: 'cursor' as const } }));
}

export const normalizeCursor = (payload: unknown, at = Date.now()) => normalizeCursorAll(payload, at)[0] ?? null;

// ---------------------------------------------------------------------------------------------
// OpenAI Codex (the CLI and the desktop app). Its hooks (https://developers.openai.com/codex/hooks) send Claude Code's
// shape: session_id, cwd, tool_name, tool_input, tool_response. Tool names are canonical: Bash for shell commands
// (tool_input.command), apply_patch for file edits, mcp__<server>__<tool> for MCP and ChatGPT app connectors, such as
// mcp__slack__slack_send_message or mcp__codex_apps__github_create_pull_request. Only shell and MCP calls can act
// outside the machine; the rest is never recorded.

export const codexHookNames = ['SessionStart', 'PostToolUse', 'SessionEnd'] as const;
const codexHook = z.object({
  hook_event_name: z.enum(codexHookNames), session_id: z.string().min(1).max(180), cwd: z.string().optional(),
  tool_name: z.string().max(180).optional(), tool_use_id: z.string().max(180).optional(),
  tool_input: z.unknown().optional(), tool_response: z.unknown().optional(),
});
// Bash is the canonical name. The others are the underlying tools' names, accepted in case a version reports them.
const codexShell = /^(?:bash|shell|shell_command|local_shell|exec_command|unified_exec)$/i;

/** The command a Codex shell call ran: a string, or an argv such as ["bash", "-lc", "git push"]. */
export function codexCommand(input: unknown) {
  const row = object(jsonValue(input));
  const value = row.command ?? row.cmd;
  if (typeof value === 'string') return value;
  if (!Array.isArray(value) || !value.length || !value.every((part) => typeof part === 'string')) return;
  const [program, option] = value as string[];
  const wrapped = /^(?:bash|sh|zsh|pwsh|powershell)(?:\.exe)?$/i.test(basename(program.replaceAll('\\', '/'))) &&
    /^-(?:l?c|lc|command)$/i.test(option ?? '');
  return wrapped ? value.slice(2).join(' ') : value.join(' ');
}

/** A Codex tool result: Rust's { Ok } / { Err } wrapper removed when present. */
function codexResult(value: unknown): { response: unknown; failed: boolean } {
  const parsed = jsonValue(value);
  const row = object(parsed);
  const keys = Object.keys(row);
  if (keys.length === 1 && keys[0] === 'Ok') return { response: row.Ok, failed: false };
  if (keys.length === 1 && keys[0] === 'Err') return { response: row.Err, failed: true };
  return { response: parsed, failed: false };
}

/**
 * A shell command's exit code, from what Codex reported: an `exit_code` field, or a line such as "Exit code: 1" or
 * "Process exited with code 1" in its output. Undefined when Codex didn't say.
 */
export function codexExitCode(response: unknown) {
  const row = object(response);
  const code = row.exit_code ?? row.exitCode ?? object(row.metadata).exit_code;
  if (typeof code === 'number' && Number.isInteger(code)) return code;
  const printed = typeof response === 'string' ? response : string(row.output) ?? string(row.formatted_output) ?? '';
  const match = /(?:^|\n)[ \t]*(?:Exit code:|Process exited with code)[ \t]*(-?\d+)/i.exec(printed.slice(0, 4000));
  return match ? Number(match[1]) : undefined;
}

export function normalizeCodexAll(payload: unknown, at = Date.now(), platform = process.platform): Normalized[] {
  const parsed = codexHook.safeParse(payload);
  if (!parsed.success) return [];
  const event = parsed.data;
  const session = { session_id: event.session_id, cwd: event.cwd };
  let translated: Record<string, unknown>;
  if (event.hook_event_name !== 'PostToolUse') translated = { ...session, hook_event_name: event.hook_event_name };
  else if (codexShell.test(event.tool_name ?? '')) {
    const command = codexCommand(event.tool_input);
    if (!command) return [];
    const { response, failed } = codexResult(event.tool_response);
    const code = codexExitCode(response);
    const output = outputText(response);
    // On Windows, Codex runs commands in PowerShell, which quotes differently from Bash.
    translated = { ...session, hook_event_name: failed || code ? 'PostToolUseFailure' : 'PostToolUse',
      tool_name: platform === 'win32' ? 'PowerShell' : 'Bash', tool_use_id: event.tool_use_id, tool_input: { command },
      tool_response: response,
      // The end of the output, where git and gh say what went wrong.
      ...((failed || code) && { error: output.trim().slice(-480) || `The command exited with code ${code ?? 'an error'}.` }) };
  } else if (event.tool_name?.startsWith('mcp__')) {
    const { response, failed } = codexResult(event.tool_response);
    translated = { ...session, hook_event_name: failed ? 'PostToolUseFailure' : 'PostToolUse', tool_name: event.tool_name,
      tool_use_id: event.tool_use_id, tool_input: object(jsonValue(event.tool_input)), tool_response: response,
      ...(failed && { error: outputText(response).trim().slice(0, 480) || 'The tool reported an error.' }) };
  } else return [];
  return normalizeAll(translated, at).map((result) => ({ ...result, record: { ...result.record, agent: 'codex' as const } }));
}


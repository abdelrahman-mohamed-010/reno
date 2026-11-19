// Deterministic claim checks against provider APIs. No AI here: see docs/claims.md, section 4.
import type { CheckResult, ClaimCheck, Evidence, SentryConnection } from '../packages/core/index';
import { filePath } from '../packages/core/claims';
import { ConvexError } from 'convex/values';
import { checkIssue, SentryReadError } from './sentry';

export type Connections = {
  /** A read-only token for one repository: a narrowed GitHub App token, or the personal token. */
  github?: (repo: string) => Promise<string>;
  linear?: string;
  sentry?: { connection: SentryConnection; token: string };
  /** Slack user IDs in the message, with the names Slack gave them. */
  slackPeople?: { id: string; name: string }[];
};

type Reply = { status: number; body: unknown };
class ProviderError extends Error {}

async function call(url: string, token: string, init?: RequestInit, raw = false): Promise<Reply> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetch(url, {
        ...init, redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { Authorization: raw ? token : `Bearer ${token}`, Accept: 'application/json', ...init?.headers },
      });
      if (response.status >= 500 || response.status === 429) throw new ProviderError(String(response.status));
      return { status: response.status, body: response.ok ? await response.json() : null };
    } catch (error) {
      lastError = error;
      if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
  throw lastError instanceof ProviderError ? lastError : new ProviderError('network');
}

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const list = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.map(record) : [];
const text = (value: unknown) => typeof value === 'string' ? value : undefined;
const repoPath = (repo: string) => repo.split('/').map(encodeURIComponent).join('/');

const unavailable = (reason: NonNullable<CheckResult['unavailable']>, note: string): CheckResult => ({ state: 'unavailable', unavailable: reason, note, evidence: [] });

/** The GitHub token for a repository, or the reason there isn't one (not connected, app not installed there). */
async function githubToken(connections: Connections, repo: string): Promise<string | CheckResult> {
  if (!connections.github) return unavailable('not_connected', 'GitHub isn’t connected in this workspace.');
  try { return await connections.github(repo); }
  catch (error) {
    if (error instanceof ConvexError) return unavailable('no_access', String(error.data));
    throw error;
  }
}
const providerDown = (name: string) => unavailable('provider_error', `${name} didn’t respond. Reno will try again.`);

function evidence(label: string, value: string, url?: string): Evidence {
  return { label, value: value.slice(0, 300), url: url && /^https:\/\//.test(url) ? url.slice(0, 1000) : undefined, at: Date.now() };
}

// ---------------------------------------------------------------------------------------------
// GitHub

type Pull = Record<string, unknown> & { html_url?: string; state?: string; merged?: boolean };

async function github(path: string, token: string) {
  return call(`https://api.github.com/${path}`, token, { headers: { 'X-GitHub-Api-Version': '2022-11-28' } });
}

/** Loads a pull request, telling "doesn't exist" apart from "can't see it". */
async function pull(token: string, repo: string, pr: number): Promise<{ pull: Pull } | { result: CheckResult }> {
  const reply = await github(`repos/${repoPath(repo)}/pulls/${pr}`, token);
  if (reply.status === 200) return { pull: record(reply.body) as Pull };
  if (reply.status === 401) return { result: unavailable('no_access', 'GitHub rejected the connected token. Reconnect GitHub.') };
  if (reply.status === 404 || reply.status === 403) {
    const visible = await github(`repos/${repoPath(repo)}`, token);
    if (visible.status === 200 && reply.status === 404) {
      return { result: { state: 'fails', note: `#${pr} doesn’t exist in ${repo}.`, evidence: [evidence('Pull request', `No #${pr} in ${repo}`)] } };
    }
    return { result: unavailable('no_access', `The connected GitHub account can’t see ${repo}.`) };
  }
  return { result: providerDown('GitHub') };
}

const pullUrl = (item: Pull, repo: string, pr: number) => text(item.html_url) ?? `https://github.com/${repo}/pull/${pr}`;
const pullState = (item: Pull) => item.merged ? 'merged' : item.state === 'closed' ? 'closed without merging' : item.draft ? 'open (draft)' : 'open';

type Person = { login: string; name?: string };
const words = (value: string) => value.normalize('NFKC').toLowerCase().replace(/^@/, '').split(/[\s._-]+/).filter(Boolean);

/** Matches a name as written in the message to a GitHub user. Ambiguous matches don't count. */
export function matchPerson(written: string, people: Person[]): Person | 'ambiguous' | undefined {
  const target = words(written);
  if (!target.length) return undefined;
  const scored = people.filter((person) => {
    const login = person.login.toLowerCase();
    if (login === target.join('') || login === target.join('-') || login === written.toLowerCase().replace(/^@/, '')) return true;
    const name = words(person.name ?? '');
    // Every written word must start a word of the profile name: "Mike" matches "Mike Chen", "Sam Rivera" matches "Sam Rivera Cruz".
    return name.length > 0 && target.every((word) => name.some((part) => part === word || part.startsWith(word) && word.length >= 3));
  });
  const unique = [...new Map(scored.map((person) => [person.login.toLowerCase(), person])).values()];
  if (unique.length > 1) return 'ambiguous';
  return unique[0];
}

async function people(token: string, logins: string[]): Promise<Person[]> {
  const unique = [...new Set(logins)].slice(0, 15);
  return Promise.all(unique.map(async (login) => {
    try {
      const reply = await github(`users/${encodeURIComponent(login)}`, token);
      return { login, name: reply.status === 200 ? text(record(reply.body).name) : undefined };
    } catch { return { login }; }
  }));
}

async function reviews(token: string, repo: string, pr: number) {
  const reply = await github(`repos/${repoPath(repo)}/pulls/${pr}/reviews?per_page=100`, token);
  if (reply.status !== 200) throw new ProviderError(String(reply.status));
  // GitHub returns reviews oldest first. The latest review per person wins.
  const latest = new Map<string, string>();
  for (const review of list(reply.body)) {
    const login = text(record(review.user).login);
    const state = text(review.state);
    if (login && state && state !== 'PENDING' && (state !== 'COMMENTED' || !latest.has(login))) latest.set(login, state);
  }
  return latest;
}

async function ci(token: string, repo: string, sha: string, statementAt: number): Promise<CheckResult> {
  const [runs, status] = await Promise.all([
    github(`repos/${repoPath(repo)}/commits/${sha}/check-runs?per_page=100`, token),
    github(`repos/${repoPath(repo)}/commits/${sha}/status`, token),
  ]);
  if (runs.status !== 200 && status.status !== 200) {
    return unavailable('no_access', 'The GitHub token can’t read CI results. Give it read access to Checks and Commit statuses.');
  }
  const short = sha.slice(0, 7);
  const failed: string[] = [];
  const pending: string[] = [];
  let passed = 0;
  for (const run of list(record(runs.body).check_runs)) {
    const name = text(run.name) ?? 'check';
    const conclusion = text(run.conclusion);
    if (text(run.status) !== 'completed') pending.push(name);
    else if (conclusion === 'failure' || conclusion === 'timed_out' || conclusion === 'action_required' || conclusion === 'startup_failure') failed.push(name);
    else if (conclusion === 'success' || conclusion === 'neutral' || conclusion === 'skipped') passed += 1;
    else pending.push(name); // cancelled and stale runs are usually re-run
  }
  for (const item of list(record(status.body).statuses)) {
    const name = text(item.context) ?? 'status';
    const state = text(item.state);
    if (state === 'failure' || state === 'error') failed.push(name);
    else if (state === 'pending') pending.push(name);
    else if (state === 'success') passed += 1;
  }
  const url = `https://github.com/${repo}/commit/${sha}`;
  if (failed.length) return { state: 'fails', note: `CI failed on ${short}: ${failed.slice(0, 5).join(', ')}.`, evidence: [evidence('CI', `Failed: ${failed.slice(0, 5).join(', ')}`, url)] };
  if (pending.length) return { state: 'pending', note: `CI is still running on ${short}.`, evidence: [evidence('CI', `Running: ${pending.slice(0, 5).join(', ')}`, url)] };
  if (passed) return { state: 'holds', evidence: [evidence('CI', `${passed} check${passed === 1 ? '' : 's'} passed on ${short}`, url)] };
  // No CI reported yet: it may still be starting. After ten minutes, say there is none.
  return Date.now() - statementAt < 10 * 60_000
    ? { state: 'pending', note: `No CI has reported on ${short} yet.`, evidence: [] }
    : unavailable('unsupported', `No CI ran on ${short}, so there is nothing to check.`);
}

async function addedLines(token: string, repo: string, pr: number) {
  const lines: string[] = [];
  const names: string[] = [];
  let complete = true;
  for (let page = 1; page <= 3; page += 1) {
    const reply = await github(`repos/${repoPath(repo)}/pulls/${pr}/files?per_page=100&page=${page}`, token);
    if (reply.status !== 200) throw new ProviderError(String(reply.status));
    const files = list(reply.body);
    for (const file of files) {
      const name = text(file.filename);
      if (name) names.push(name);
      const patch = text(file.patch);
      if (!patch) { if (text(file.status) !== 'removed') complete = false; continue; }
      for (const line of patch.split('\n')) if (line.startsWith('+') && !line.startsWith('+++')) lines.push(line.slice(1));
    }
    if (files.length < 100) break;
    if (page === 3) complete = false;
  }
  return { lines, names, complete };
}

async function linksIssue(connections: Connections, token: string, repo: string, pr: number, item: Pull, issue: string): Promise<CheckResult> {
  const key = issue.toLowerCase();
  const head = text(record(item.head).ref) ?? '';
  const places = [['title', text(item.title)], ['description', text(item.body)], ['branch', head]] as const;
  const found = places.find(([, value]) => value?.toLowerCase().includes(key));
  const url = pullUrl(item, repo, pr);
  if (found) return { state: 'holds', evidence: [evidence('Linked issue', `${issue} is in the PR ${found[0]}`, url)] };
  const commits = await github(`repos/${repoPath(repo)}/pulls/${pr}/commits?per_page=100`, token);
  if (commits.status === 200 && list(commits.body).some((commit) => text(record(commit.commit).message)?.toLowerCase().includes(key))) {
    return { state: 'holds', evidence: [evidence('Linked issue', `${issue} is in a commit message`, url)] };
  }
  if (connections.linear && /^[A-Z][A-Z0-9]*-\d+$/.test(issue)) {
    const reply = await linear(connections.linear, 'query RenoIssueLinks($id: String!) { issue(id: $id) { attachments { nodes { url } } } }', { id: issue });
    const urls = list(record(record(record(record(reply.body).data).issue).attachments).nodes).map((node) => text(node.url)?.toLowerCase());
    if (urls.some((value) => value?.replace(/\/$/, '') === url.toLowerCase().replace(/\/$/, ''))) {
      return { state: 'holds', evidence: [evidence('Linked issue', `${issue} lists the PR in Linear`, url)] };
    }
  }
  return { state: 'fails', note: `${issue} isn’t in the title, description, branch or commits of #${pr}.`, evidence: [evidence('Linked issue', `${issue} not found on #${pr}`, url)] };
}

async function runPullCheck(check: ClaimCheck, connections: Connections, statementAt: number): Promise<CheckResult> {
  const { repo, pr } = check.args;
  if (!repo || !pr) return unavailable('not_linked', 'Reno couldn’t tell which pull request this is about.');
  const access = await githubToken(connections, repo);
  if (typeof access !== 'string') return access;
  const token = access;
  const loaded = await pull(token, repo, pr);
  // A pull request that doesn't exist fails every claim about it, not only pr.exists.
  if ('result' in loaded) return loaded.result;
  const item = loaded.pull;
  const url = pullUrl(item, repo, pr);
  const state = evidence('Pull request', `#${pr} is ${pullState(item)}`, url);

  switch (check.name) {
    case 'pr.exists': return { state: 'holds', evidence: [state] };
    case 'pr.open': return item.state === 'open' ? { state: 'holds', evidence: [state] } : { state: 'fails', note: `#${pr} is ${pullState(item)}.`, evidence: [state] };
    case 'pr.closed': return item.state === 'closed' ? { state: 'holds', evidence: [state] } : { state: 'fails', note: `#${pr} is still open.`, evidence: [state] };
    case 'pr.merged': {
      if (item.merged) {
        const by = text(record(item.merged_by).login);
        return { state: 'holds', evidence: [evidence('Pull request', `#${pr} merged${by ? ` by ${by}` : ''}${text(item.merged_at) ? ` at ${text(item.merged_at)}` : ''}`, url)] };
      }
      if (item.state === 'open' && item.auto_merge) return { state: 'pending', note: `Auto-merge is on for #${pr}. Waiting for it to merge.`, evidence: [state] };
      return { state: 'fails', note: `#${pr} is ${pullState(item)}.`, evidence: [state] };
    }
    case 'pr.ci_passed': {
      const sha = check.pinned?.commit ?? text(record(item.head).sha);
      if (!sha || !/^[a-f0-9]{40}$/i.test(sha)) return providerDown('GitHub');
      return { ...await ci(token, repo, sha, statementAt), pinned: { commit: sha } };
    }
    case 'pr.review_requested':
    case 'pr.approved_by': {
      const written = check.args.person ?? '';
      // A Slack mention arrives as an ID like U0BK69NNNV6. Its Slack name can still match a reviewer's GitHub name.
      const person = connections.slackPeople?.find(({ id }) => id === written)?.name ?? written;
      const requested = list(item.requested_reviewers).flatMap((user) => text(user.login) ?? []);
      // A Slack mention reaches Reno as an ID like U0BK69NNNV6, which says nothing about the GitHub account.
      // Say who is requested, so the reader can judge; with nobody requested the statement is still false.
      if (/^[UW][A-Z0-9]{7,}$/.test(person) && (requested.length || check.name === 'pr.approved_by')) {
        return { ...unavailable('not_linked', `The message mentions a Slack user, so Reno can’t tell which GitHub account that is. ${requested.length ? `Requested on #${pr}: ${requested.join(', ')}.` : ''}`.trim()),
          evidence: requested.length ? [evidence('Reviewers', `Requested: ${requested.join(', ')}`, url)] : [] };
      }
      const latest = await reviews(token, repo, pr);
      const candidates = await people(token, [...requested, ...latest.keys()]);
      const match = matchPerson(person, candidates);
      if (match === 'ambiguous') return unavailable('not_linked', `“${person}” matches more than one reviewer on #${pr}.`);
      if (check.name === 'pr.review_requested') {
        if (match) return { state: 'holds', evidence: [evidence('Reviewers', `${match.login} is ${requested.includes(match.login) ? 'requested' : 'reviewing'} on #${pr}`, url)] };
        if (!candidates.length) return { state: 'fails', note: `No one is requested to review #${pr}.`, evidence: [evidence('Reviewers', 'No reviewers requested', url)] };
        return unavailable('not_linked', `Reno couldn’t match “${person}” to a GitHub user on #${pr} (reviewers: ${candidates.map(({ login }) => login).join(', ')}).`);
      }
      if (match) {
        const review = latest.get(match.login);
        return review === 'APPROVED'
          ? { state: 'holds', evidence: [evidence('Review', `${match.login} approved #${pr}`, url)] }
          : { state: 'fails', note: `${match.login} hasn’t approved #${pr}${review ? ` (latest review: ${review.toLowerCase().replace('_', ' ')})` : ''}.`, evidence: [evidence('Review', review ? `${match.login}: ${review.toLowerCase()}` : `${match.login} hasn’t reviewed`, url)] };
      }
      if (!latest.size) return { state: 'fails', note: `#${pr} has no reviews yet.`, evidence: [evidence('Review', 'No reviews', url)] };
      return unavailable('not_linked', `Reno couldn’t match “${person}” to a reviewer on #${pr}.`);
    }
    case 'pr.links_issue': return linksIssue(connections, token, repo, pr, item, check.args.issue ?? '');
    case 'pr.diff_contains': {
      const terms = check.args.terms ?? [];
      const { lines, names, complete } = await addedLines(token, repo, pr);
      // A file name is found among the changed files; a code identifier among the added lines.
      const found = (term: string) => filePath.test(term)
        ? names.some((name) => name.toLowerCase() === term.toLowerCase() || name.toLowerCase().endsWith(`/${term.toLowerCase()}`))
        : lines.some((line) => line.includes(term));
      const missing = terms.filter((term) => !found(term));
      if (!missing.length) return { state: 'holds', evidence: [evidence('Diff', `Changes ${terms.join(', ')}`, `${url}/files`)] };
      if (!complete) return unavailable('provider_error', `GitHub didn’t return the full diff of #${pr}, so Reno can’t confirm ${missing.join(', ')}.`);
      return { state: 'fails', note: `#${pr} doesn’t change ${missing.join(', ')}.`, evidence: [evidence('Diff', `Missing: ${missing.join(', ')}`, `${url}/files`)] };
    }
    default: return unavailable('unsupported', 'Reno can’t check this yet.');
  }
}

// ---------------------------------------------------------------------------------------------
// Linear and GitHub issues

async function linear(token: string, query: string, variables: Record<string, string>) {
  return call('https://api.linear.app/graphql', token, {
    method: 'POST', body: JSON.stringify({ query, variables }), headers: { 'Content-Type': 'application/json' },
  }, token.startsWith('lin_api_'));
}

async function issueDone(check: ClaimCheck, connections: Connections): Promise<CheckResult> {
  const issue = check.args.issue ?? '';
  const github = /^([\w.-]+\/[\w.-]+)#(\d+)$/i.exec(issue);
  if (github) {
    const access = await githubToken(connections, github[1]);
    if (typeof access !== 'string') return access;
    const reply = await call(`https://api.github.com/repos/${repoPath(github[1])}/issues/${github[2]}`, access);
    if (reply.status !== 200) return reply.status === 401 || reply.status === 403 || reply.status === 404
      ? unavailable('no_access', `The connected GitHub account can’t see ${issue}.`) : providerDown('GitHub');
    const body = record(reply.body);
    const url = text(body.html_url);
    return body.state === 'closed'
      ? { state: 'holds', evidence: [evidence('Issue', `${issue} is closed`, url)] }
      : { state: 'fails', note: `${issue} is still open.`, evidence: [evidence('Issue', `${issue} is open`, url)] };
  }
  if (!connections.linear) return unavailable('not_connected', `Linear isn’t connected in this workspace, so Reno can’t check ${issue}.`);
  const reply = await linear(connections.linear, 'query RenoIssue($id: String!) { issue(id: $id) { identifier url state { name type } } }', { id: issue });
  if (reply.status === 401 || reply.status === 403) return unavailable('no_access', 'Linear rejected the connected token. Reconnect Linear.');
  if (reply.status !== 200) return providerDown('Linear');
  const found = record(record(record(reply.body).data).issue);
  const state = record(found.state);
  const type = text(state.type);
  if (!type) return unavailable('no_access', `The Linear connection can’t find ${issue}. It may belong to another tool.`);
  const label = `${issue} is ${text(state.name) ?? type}`;
  return type === 'completed' || type === 'canceled'
    ? { state: 'holds', evidence: [evidence('Issue', label, text(found.url))] }
    : { state: 'fails', note: `${label}.`, evidence: [evidence('Issue', label, text(found.url))] };
}

// ---------------------------------------------------------------------------------------------
// Sentry

const grace = 15 * 60_000;

async function sentryQuiet(check: ClaimCheck, connections: Connections, statementAt: number): Promise<CheckResult> {
  const issue = check.args.issue ?? '';
  if (!connections.sentry) return unavailable('not_connected', 'Sentry isn’t connected in this workspace.');
  // Errors keep coming until the fix is live, so count from the merge when there is a pull request.
  let since = statementAt;
  const { repo, pr } = check.args;
  if (repo && pr) {
    if (!connections.github) return unavailable('not_connected', `GitHub isn’t connected, so Reno can’t tell when #${pr} merged.`);
    const access = await githubToken(connections, repo);
    if (typeof access !== 'string') return access;
    const loaded = await pull(access, repo, pr);
    if ('result' in loaded) return loaded.result.state === 'fails' ? unavailable('not_linked', loaded.result.note ?? '') : loaded.result;
    const mergedAt = Date.parse(text(loaded.pull.merged_at) ?? '');
    if (!Number.isFinite(mergedAt)) {
      return loaded.pull.state === 'closed'
        ? unavailable('not_linked', `#${pr} was closed without merging, so the fix never shipped.`)
        : { state: 'pending', note: `Waiting for #${pr} to merge before counting errors.`, evidence: [] };
    }
    since = mergedAt;
  }
  const now = Date.now();
  if (now < since + grace) return { state: 'pending', note: 'Waiting 15 minutes after the fix before counting errors.', evidence: [] };
  try {
    const outcome = await checkIssue(connections.sentry.connection, connections.sentry.token, issue, since + grace, now);
    const window = `since ${new Date(since + grace).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
    return outcome.events > 0
      ? { state: 'fails', note: `Sentry ${issue} had ${outcome.events}${outcome.capped ? '+' : ''} new events ${window}.`, evidence: [evidence('Sentry', `${outcome.events}${outcome.capped ? '+' : ''} new events ${window}`, outcome.url)] }
      : { state: 'holds', evidence: [evidence('Sentry', `No new events ${window}`, outcome.url)] };
  } catch (error) {
    if (error instanceof SentryReadError && [401, 403, 404].includes(error.status)) {
      return unavailable('no_access', `The Sentry connection can’t open ${issue}.`);
    }
    return providerDown('Sentry');
  }
}

/** Runs one check. Network failures become "provider_error" so they are retried, never failures. */
export async function runCheck(check: ClaimCheck, connections: Connections, statementAt: number): Promise<CheckResult> {
  try {
    if (check.name === 'issue.done') return await issueDone(check, connections);
    if (check.name === 'sentry.quiet') return await sentryQuiet(check, connections, statementAt);
    if (check.name.startsWith('pr.')) return await runPullCheck(check, connections, statementAt);
    return unavailable('unsupported', 'Reno can’t check this yet.');
  } catch {
    const provider = check.name === 'issue.done' && !/#/.test(check.args.issue ?? '') ? 'Linear' : check.name === 'sentry.quiet' ? 'Sentry' : 'GitHub';
    return providerDown(provider);
  }
}

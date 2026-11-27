import type { Provider } from './index';
import { databaseShellWrite, databaseType, type DatabaseWrite } from './database';
import { operationShellWrite, operationType, type Operation } from './operations';

// The last title is for an attempt that failed, so a failed write never reads as done.
const shellWritePatterns: [RegExp, Provider, string, string, string][] = [
  [/^gh\s+pr\s+merge\b/i, 'github', 'pr_merge', 'Merged a pull request', 'Tried to merge a pull request'],
  [/^gh\s+pr\s+create\b/i, 'github', 'pr_open', 'Opened a pull request', 'Tried to open a pull request'],
  [/^gh\s+pr\s+edit\b/i, 'github', 'pr_edit', 'Edited a pull request', 'Tried to edit a pull request'],
  [/^gh\s+pr\s+close\b/i, 'github', 'pr_close', 'Closed a pull request', 'Tried to close a pull request'],
  [/^gh\s+pr\s+comment\b/i, 'github', 'comment', 'Commented on a pull request', 'Tried to comment on a pull request'],
  [/^gh\s+issue\s+comment\b/i, 'github', 'comment', 'Commented on an issue', 'Tried to comment on an issue'],
  [/^gh\s+pr\s+review\b/i, 'github', 'pr_review', 'Reviewed a pull request', 'Tried to review a pull request'],
  [/^gh\s+pr\s+ready\b/i, 'github', 'pr_ready', 'Marked a pull request ready for review', 'Tried to mark a pull request ready for review'],
  [/^gh\s+issue\s+create\b/i, 'github', 'issue_create', 'Opened an issue', 'Tried to open an issue'],
  [/^gh\s+issue\s+close\b/i, 'github', 'issue_close', 'Closed an issue', 'Tried to close an issue'],
  [/^gh\s+run\s+rerun\b/i, 'github', 'ci_rerun', 'Re-ran CI', 'Tried to re-run CI'],
  [/^git\s+push\b/i, 'github', 'push', 'Pushed to GitHub', 'Tried to push to GitHub'],
  [/^(?:(?:npx|pnpm\s+dlx|bunx)\s+)?vercel(?:\s+deploy\b|\s+(?:--prod|--yes)\b|$)/i, 'vercel', 'deploy', 'Started a preview deployment', 'Tried to start a preview deployment'],
  [/^vercel\s+(?:promote|rollback)\b/i, 'vercel', 'production_deploy', 'Changed the production deployment', 'Tried to change the production deployment'],
];

function* statements(input: string, powershell: boolean) {
  let start = 0;
  let quote = '';
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    const next = input[index + 1];
    const escape = powershell ? '`' : '\\';
    if (char === escape && quote !== "'") { index += 1; continue; }
    if (quote) {
      if (char === quote) {
        if (powershell && char === next) index += 1;
        else quote = '';
      }
      continue;
    }
    if (char === "'" || char === '"' || !powershell && char === '`') { quote = char; continue; }
    if (char === '#' && (index === start || /\s/.test(input[index - 1]))) {
      yield input.slice(start, index).trim();
      const end = input.indexOf('\n', index);
      if (end === -1) return;
      index = end;
      start = end + 1;
      continue;
    }
    if (char === ';' || char === '\n' || char === '|' || char === '&' && next === '&') {
      yield input.slice(start, index).trim();
      if (char === next && (char === '|' || char === '&')) index += 1;
      start = index + 1;
    }
  }
  yield input.slice(start).trim();
}

export function githubCommentPatch(source?: string) {
  const args = /^gh\s+api\s+(.+)$/is.exec(source ?? '')?.[1].match(/'(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[^\s"']+/g) ?? [];
  const method = args.findIndex((arg) => arg === '-X' || arg === '--method' || arg.startsWith('--method='));
  const methodFlag = args[method];
  if (!methodFlag || (methodFlag.split('=')[1] ?? args[method + 1])?.toUpperCase() !== 'PATCH') return;
  const endpointIndex = method === 0 ? (methodFlag.includes('=') ? 1 : 2) : 0;
  const endpoint = args[endpointIndex]?.replace(/^(["'])(.*)\1$/, '$2');
  const match = /^\/?repos\/([\w.-]+)\/([\w.-]+)\/(issues|pulls)\/comments\/([1-9]\d{0,19})$/i.exec(endpoint ?? '');
  if (match) return { repo: `${match[1]}/${match[2]}`, area: match[3].toLowerCase(), id: match[4] };
}

const unquote = (value: string) => value.replace(/^(["'])(.*)\1$/s, '$2');

/**
 * A raw GitHub API call: `gh api [-X METHOD] <endpoint> [-f key=value | -F key=value | --raw-field … | --field …]`.
 * With fields and no method, gh sends a POST. Fields read from a file (`key=@file`) keep the `@file` value.
 */
export function githubApiCall(source?: string) {
  const args = /^gh\s+api\s+(.+)$/is.exec(source ?? '')?.[1].match(/'(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[^\s"']+/g) ?? [];
  let method: string | undefined;
  let endpoint: string | undefined;
  const fields: [string, string][] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '-X' || arg === '--method') { method = args[++index]?.toUpperCase(); continue; }
    if (arg.startsWith('--method=')) { method = arg.slice(9).toUpperCase(); continue; }
    if (['-f', '-F', '--raw-field', '--field'].includes(arg)) {
      const [key, ...value] = unquote(args[++index] ?? '').split('=');
      if (key) fields.push([key, value.join('=')]);
      continue;
    }
    // Other flags that take a value, such as --jq, -H or --input, skip it.
    if (/^(?:-H|--header|-q|--jq|-t|--template|--input|--hostname|-p|--preview|--cache)$/.test(arg)) { index += 1; continue; }
    if (!arg.startsWith('-') && endpoint === undefined) endpoint = unquote(arg).replace(/^\//, '');
  }
  if (!endpoint) return;
  return { method: method ?? (fields.length ? 'POST' : 'GET'), endpoint, fields };
}

/** `gh api -X POST repos/acme/web/pulls/24/requested_reviewers -f "reviewers[]=sam"`: asking for a review through the API. */
function githubApiReviewRequest(source: string) {
  const call = githubApiCall(source);
  const match = call?.method === 'POST' && /^repos\/([\w.-]+)\/([\w.-]+)\/pulls\/([1-9]\d{0,9})\/requested_reviewers$/i.exec(call.endpoint);
  if (!call || !match) return;
  const owner = match[1];
  const named = (key: string) => call.fields.filter(([field]) => field === key || field === `${key}[]`).flatMap(([, value]) => value.split(','))
    .map((login) => login.trim().replace(/^@/, '')).filter((login) => /^[\w.-]{1,100}$/.test(login));
  const reviewers = [...new Set([...named('reviewers'), ...named('team_reviewers').map((team) => `${owner}/${team}`)])].slice(0, 10);
  return { repo: `${owner}/${match[2]}`, pr: Number(match[3]), reviewers };
}

export type ShellWrite = {
  app: Provider | 'database' | 'operations'; type: string; title: string; source: string; command: string;
  /** What the command itself names, when it's more exact than the folder (a `gh api` endpoint's repository and pull request). */
  refs?: { repo: string; pr: number; reviewers: string[] };
  /** The title when it failed ("Tried to push to GitHub"). A database write names its own failure from its change. */
  failedTitle?: string;
  /** A database write that reached a shared database. */
  change?: DatabaseWrite;
  /** A change that can cost money or take production down (operations.ts). */
  operation?: Operation;
  /** Relative to the session's folder, from `cd ../api;` or `git -C ../api`. */
  dir?: string;
  dirUnknown?: boolean;
  /**
   * No command runs after it in the call (a trailing `| Out-Null` doesn't count). Only then is a failed call surely
   * this write's failure; otherwise a later command may have failed (write-checks.ts).
   */
  last?: boolean;
};

function literalDir(value: string) {
  const unquoted = value.trim().replace(/^(["'])(.*)\1$/s, '$2').trim();
  if (!unquoted || /[$`%]/.test(unquoted) || unquoted === '-') return undefined;
  return unquoted;
}

const changeDir = /^(?:cd|chdir|pushd|sl|set-location|push-location)(?:\s+-(?:literal)?path)?(?:\s+(.+))?$/i;
const popDir = /^(?:popd|pop-location)$/i;
const gitDir = /^git\s+((?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)\s+)+)/;

/** A command after a write that could be the one that failed: anything but nothing, or PowerShell's Out-Null. */
const laterCommand = (part: string) => part !== '' && !/^out-null$/i.test(part);

export function shellWrites(input: string, tool: string): ShellWrite[] {
  const writes: ShellWrite[] = [];
  const stack: (string | undefined)[] = [];
  let dir: string | undefined;
  let unknown = false;
  const parts = [...statements(input, tool.toLowerCase() === 'powershell')];
  for (const [index, raw] of parts.entries()) {
    const moved = changeDir.exec(raw);
    if (moved) {
      if (/^(?:pushd|push-location)/i.test(raw)) stack.push(dir);
      const next = moved[1] === undefined ? undefined : literalDir(moved[1]);
      unknown = next === undefined;
      dir = next === undefined ? undefined : dir && !/^(?:[a-z]:[\\/]|[\\/~])/i.test(next) ? `${dir}/${next}` : next;
      continue;
    }
    if (popDir.test(raw)) { dir = stack.pop(); unknown = false; continue; }
    const options = gitDir.exec(raw);
    const own = options ? [...options[1].matchAll(/-C\s+("[^"]*"|'[^']*'|\S+)/g)].map(([, value]) => literalDir(value)) : [];
    const source = options ? `git ${raw.slice(options[0].length)}` : raw;
    const ownDir = own.length ? own.reduce<string | undefined>((path, part) => part === undefined || path === undefined ? undefined
      : /^(?:[a-z]:[\\/]|[\\/~])/i.test(part) || path === '.' ? part : `${path}/${part}`, dir ?? '.') : dir;
    const write = shellWriteIn(source);
    if (write) {
      writes.push({ ...write, last: !parts.slice(index + 1).some(laterCommand),
        ...(ownDir && ownDir !== '.' && { dir: ownDir }), ...((unknown || own.includes(undefined)) && { dirUnknown: true }) });
    }
  }
  return writes;
}

export const shellWrite = (input: string, tool: string): ShellWrite | undefined => shellWrites(input, tool)[0];

function shellWriteIn(source: string): Omit<ShellWrite, 'dir' | 'dirUnknown'> | undefined {
  const database = databaseShellWrite(source);
  if (database) return { app: 'database', type: databaseType(database), title: database.title, source, command: database.command, change: database };
  const operation = operationShellWrite(source);
  if (operation) return { app: 'operations', type: operationType(operation), title: operation.title, source, command: operation.command, operation };
  const patch = githubCommentPatch(source);
  if (patch) return {
    app: 'github' as const, type: patch.area === 'pulls' ? 'update_review_comment' : 'update_issue_comment',
    title: 'Edited a comment', failedTitle: 'Tried to edit a comment', source,
    command: `gh api -X PATCH repos/${patch.repo}/${patch.area}/comments/${patch.id}`,
  };
  const asked = githubApiReviewRequest(source);
  if (asked) return {
    app: 'github' as const, type: 'review_request', title: 'Requested a review', failedTitle: 'Tried to request a review', source,
    command: `gh api -X POST repos/${asked.repo}/pulls/${asked.pr}/requested_reviewers`, refs: asked,
  };
  for (const [pattern, app, type, title, failedTitle] of shellWritePatterns) {
    const matched = source.match(pattern)?.[0];
    if (!matched) continue;
    const command = matched.toLowerCase().replace(/\s+/g, ' ');
    const args: string[] = source.match(/'(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[^\s"']+/g) ?? [];
    if (type === 'comment') {
      const flags = args.filter((arg, index) => !['--body', '-b', '--body-file', '-F'].includes(args[index - 1]));
      if (flags.includes('--delete-last')) return { app, type: 'comment_delete', title, failedTitle, source, command: `${command} --delete-last` };
      if (flags.includes('--edit-last')) return { app, type: 'comment_edit', title, failedTitle, source, command: `${command} --edit-last` };
    }
    if (type === 'pr_edit') {
      const edits = args.slice(3).filter((arg) => arg.startsWith('-') && !/^(?:--add-reviewer|-r|--repo|-R)$/.test(arg));
      if (!edits.length && args.some((arg) => arg === '--add-reviewer' || arg === '-r')) {
        return { app, type: 'review_request', title: 'Requested a review', failedTitle: 'Tried to request a review', source, command: `${command} --add-reviewer` };
      }
    }
    if (type === 'pr_review') {
      const verdict = args.includes('--approve') || args.includes('-a') ? 'approve' : args.includes('--request-changes') || args.includes('-r') ? 'request-changes' : 'comment';
      const titles = { approve: 'Approved a pull request', 'request-changes': 'Requested changes on a pull request', comment: 'Reviewed a pull request' };
      const failed = { approve: 'Tried to approve a pull request', 'request-changes': 'Tried to request changes on a pull request', comment: failedTitle };
      return { app, type, title: titles[verdict], failedTitle: failed[verdict], source, command: `${command} --${verdict}` };
    }
    // A Vercel deploy goes to production with --prod or --target production; without either, it's a preview.
    if (type === 'deploy' && /(?:--prod\b|--target[=\s]+production\b)/.test(source)) {
      return { app, type: 'production_deploy', title: 'Deployed to production', failedTitle: 'Tried to deploy to production', source, command: 'vercel deploy --prod' };
    }
    if (type === 'push' && /(?:--delete\b|\s:[\w/])/.test(source)) {
      return { app, type: 'branch_delete', title: 'Deleted a remote branch', failedTitle: 'Tried to delete a remote branch', source, command: `${command} --delete` };
    }
    if (type === 'push' && /(?:--force(?:-with-lease)?\b|\s-f\b|\s\+[\w/])/.test(source)) {
      return { app, type: 'force_push', title: 'Force-pushed a branch', failedTitle: 'Tried to force-push a branch', source, command: `${command} --force` };
    }
    return { app, type, title, failedTitle, source, command };
  }
}

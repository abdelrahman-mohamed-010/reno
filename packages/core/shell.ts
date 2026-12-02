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

/** How a statement follows the one before it: `;` or a new line, `&&`, `||`, or a pipe. */
type Joiner = ';' | '&&' | '||' | '|';
/**
 * A command line in order: statements, and the blocks around them. `open` is a `{` (with what came before it on its
 * line: `if ($?)`, `else`, `try`, `ForEach-Object`) or a `(` that starts a statement (a group; a subshell in Bash).
 */
type Piece =
  | { kind: 'command'; text: string; joiner: Joiner }
  | { kind: 'open'; header: string; joiner: Joiner; group: boolean }
  | { kind: 'close'; group: boolean };

/** Where Bash heredocs that started on a line end: the line after the last one's closing word. */
function heredocEnd(input: string, from: number, words: string[]) {
  let at = from;
  for (const word of words) {
    const tabs = word.startsWith('-');
    while (at < input.length) {
      const end = input.indexOf('\n', at);
      const stop = end === -1 ? input.length : end;
      const line = input.slice(at, stop).replace(/\r$/, '');
      at = stop + 1;
      if ((tabs ? line.replace(/^\t+/, '') : line) === (tabs ? word.slice(1) : word)) break;
    }
  }
  return Math.min(at, input.length);
}

function* pieces(input: string, powershell: boolean): Generator<Piece> {
  const escape = powershell ? '`' : '\\';
  let start = 0;
  let quote = '';
  let joiner: Joiner = ';';
  // ( … ) inside a statement (a condition, `$( … )`, an argument): nothing splits there.
  let parens = 0;
  // { … } that isn't a block: `${name}`, `@{ … }`, `stash@{0}`, `{a,b}`.
  let literal = 0;
  // The open blocks, innermost last: true for a group.
  const blocks: boolean[] = [];
  const heredocs: string[] = [];
  const text = (end: number) => input.slice(start, end).trim();
  const command = (end: number, next: Joiner): Piece => {
    const piece: Piece = { kind: 'command', text: text(end), joiner };
    joiner = next;
    return piece;
  };
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    const next = input[index + 1];
    // A heredoc's text is the command's input, not commands: `git commit -F - <<'EOF'`, `"$(cat <<'EOF' … EOF)"`.
    if (char === '\n' && heredocs.length) {
      const end = heredocEnd(input, index + 1, heredocs);
      heredocs.length = 0;
      if (!quote && !parens) {
        yield command(index, ';');
        start = end;
      }
      index = end - 1;
      continue;
    }
    if (!powershell && quote !== "'" && char === '<' && next === '<' && input[index + 2] !== '<') {
      const heredoc = /^<<(-?)[ \t]*(['"]?)([A-Za-z_][\w-]*)\2/.exec(input.slice(index));
      if (heredoc) {
        heredocs.push(`${heredoc[1]}${heredoc[3]}`);
        index += heredoc[0].length - 1;
        continue;
      }
    }
    if (char === escape && quote !== "'") { index += 1; continue; }
    if (quote) {
      if (char === quote) {
        if (powershell && char === next) index += 1;
        else quote = '';
      }
      continue;
    }
    // A PowerShell here-string: @' or @" ending its line, closed by '@ or "@ starting one. Its text is one argument.
    if (powershell && char === '@' && (next === "'" || next === '"') && /^[ \t]*\r?\n/.test(input.slice(index + 2))) {
      const close = input.slice(index + 2).search(new RegExp(`\\n${next}@`));
      index = close === -1 ? input.length : index + 2 + close + 2;
      continue;
    }
    if (char === "'" || char === '"' || !powershell && char === '`') { quote = char; continue; }
    if (char === '#' && (index === start || /\s/.test(input[index - 1]))) {
      yield command(index, ';');
      const end = input.indexOf('\n', index);
      if (end === -1) return;
      index = end;
      start = end + 1;
      continue;
    }
    if (char === '(') {
      if (parens || text(index)) parens += 1;
      else {
        yield { kind: 'open', header: '', joiner, group: true };
        blocks.push(true);
        joiner = ';';
        start = index + 1;
      }
      continue;
    }
    if (char === ')') {
      if (parens) parens -= 1;
      else if (blocks.at(-1) === true) {
        yield command(index, ';');
        blocks.pop();
        yield { kind: 'close', group: true };
        start = index + 1;
      }
      continue;
    }
    if (parens) continue;
    if (char === '{') {
      // A block's brace follows a space, a `)` or a separator; Bash also needs a space after it.
      const block = !literal && (index === 0 || /[\s;|&(){}=]/.test(input[index - 1])) && (powershell || next === undefined || /\s/.test(next));
      if (block) {
        yield { kind: 'open', header: text(index), joiner, group: false };
        blocks.push(false);
        joiner = ';';
        start = index + 1;
      } else literal += 1;
      continue;
    }
    if (char === '}') {
      if (literal) literal -= 1;
      else if (blocks.at(-1) === false) {
        yield command(index, ';');
        blocks.pop();
        yield { kind: 'close', group: false };
        start = index + 1;
      }
      continue;
    }
    // A new line with nothing before it (after `||`, `&&`, `|` or a brace) doesn't end the chain.
    if (char === '\n' && !text(index)) { start = index + 1; continue; }
    if (char === ';' || char === '\n' || char === '|' || char === '&' && next === '&') {
      const pair = char === next && (char === '|' || char === '&');
      yield command(index, char === ';' || char === '\n' ? ';' : pair ? (char === '|' ? '||' : '&&') : '|');
      if (pair) index += 1;
      start = index + 1;
    }
  }
  yield command(input.length, ';');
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
  /**
   * It runs only if something else did or didn't: inside `if ($?) { … }`, `else`, `catch`, a loop or a function, or
   * after `||`. The call's result doesn't say it ran, so the collector records it only when its own output does.
   */
  maybe?: boolean;
  /** Where a push went, from its own arguments (`git push origin feature`), for when git's output was hidden. */
  push?: { remote?: string; branch?: string };
};

/**
 * A folder or value as the shell reads it: quotes removed, and `$name` from a literal set earlier in the same call
 * (`$m = "C:\work\web"`, `WEB=~/web`). Undefined when any part is unknown: Reno never guesses a folder.
 */
function shellValue(value: string, vars: Map<string, string>, powershell: boolean) {
  const trimmed = value.trim();
  const single = /^'([^']*)'$/s.exec(trimmed);
  let unknown = false;
  const expanded = single ? single[1] : trimmed.replace(/^"(.*)"$/s, '$1')
    .replace(powershell ? /\$\{([^}]+)\}|\$(\w+)(?![\w:])/g : /\$\{(\w+)\}|\$([A-Za-z_]\w*)/g, (_, braced?: string, bare?: string) => {
      const known = vars.get(varKey(braced ?? bare ?? '', powershell));
      if (known === undefined) unknown = true;
      return known ?? '';
    });
  const result = expanded.trim();
  if (unknown || !result || /[$`%]/.test(result) || result === '-') return undefined;
  return result;
}
const varKey = (name: string, powershell: boolean) => powershell ? name.toLowerCase() : name;

/**
 * `$m = "C:\work\web"` (PowerShell takes only a quoted string as a literal) or `WEB=~/web`, `export WEB="…"` (Bash).
 * `value` only for a literal. PowerShell's `$out = git push …` runs its right side: that's `command`. A Bash word with
 * a command after it (`KEY=… terraform destroy`) sets it for that command only, so it isn't an assignment.
 */
function assignment(text: string, powershell: boolean): { name: string; value?: string; command?: string } | undefined {
  if (powershell) {
    const match = /^\$(\w+)\s*=(?!=)\s*(.*)$/s.exec(text);
    if (!match) return;
    const [, name, value] = match;
    return /^(?:"[^"`$]*(?:\$\w+[^"`$]*)*"|'[^']*')$/.test(value.trim()) ? { name, value } : { name, command: value.trim() };
  }
  const match = /^(?:(?:export|local|readonly|declare(?:\s+-\w+)?)\s+)?([A-Za-z_]\w*)=((?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s"'])*)$/s.exec(text);
  if (!match) return;
  const [, name, value] = match;
  return { name, ...!/[`]|\$\(/.test(value) && { value } };
}

const changeDir = /^(?:cd|chdir|pushd|sl|set-location|push-location)(?:\s+-(?:literal)?path)?(?:\s+(.+))?$/i;
const popDir = /^(?:popd|pop-location)$/i;
const gitDir = /^git\s+((?:-[Cc]\s+(?:"[^"]*"|'[^']*'|\S+)\s+)+)/;
const absolute = /^(?:[a-z]:[\\/]|[\\/~])/i;

/** A command after a write that could be the one that failed: anything but nothing, or PowerShell's Out-Null. */
const laterCommand = (part: string) => part !== '' && !/^out-null$/i.test(part);

/** PowerShell's checks that the last command worked: `if ($?)`, `if ($LASTEXITCODE -eq 0)`. */
const successCheck = /^if\s*\(\s*(?:\$\?|\$\?\s+-eq\s+\$true|\$LASTEXITCODE\s+-eq\s+0|0\s+-eq\s+\$LASTEXITCODE|-not\s+\$LASTEXITCODE|!\s*\$LASTEXITCODE)\s*\)$/i;
/** Blocks that always run: a plain `{ … }` or group, `& { … }`, `try`, `finally`, and PowerShell's `do`, which runs once at least. */
const alwaysRuns = /^(?:|&|\.|try|finally|do)$/i;
/** A block header that runs nothing itself (its own condition aside): `else`, `catch [X]`, `try`, a success check. */
const quietHeader = (header: string) => alwaysRuns.test(header) || /^(?:else|catch(?:\s*\[[^\]]*\])*)$/i.test(header) || successCheck.test(header);
/** A test whose `&&` makes what follows conditional, like an `if`: `[ -f x ] && git push`. */
const testCommand = /^(?:\[\[?|test|test-path)(?:\s|$)/i;
/** Bash's words that open, switch or close a block; what follows on the line is a command. */
const bashWord = /^(then|do|else|fi|done|esac|if|elif|while|until|case|!|time)(?=\s|$)\s*/;

/** A block the walk is in. `elif` opens its branch before its condition, so its `then` opens nothing more (`waiting`). */
type Context = {
  maybe: boolean; group: boolean; bash?: 'if' | 'loop' | 'case'; waiting?: boolean;
  dir?: string; unknown: boolean; vars: Map<string, string>; chain: boolean;
};

export function shellWrites(input: string, tool: string): ShellWrite[] {
  const powershell = tool.toLowerCase() === 'powershell';
  const writes: ShellWrite[] = [];
  const stack: (string | undefined)[] = [];
  const contexts: Context[] = [];
  let vars = new Map<string, string>();
  let dir: string | undefined;
  let unknown = false;
  // In a chain after `||`, or after `&&` on a test: may not run.
  let chain = false;
  let tested = false;
  const list = [...pieces(input, powershell)];
  // What each piece runs once its Bash words are taken off (`then git push` runs `git push`), for `last`.
  const runs = list.map((piece) => piece.kind === 'command' ? laterCommand(bashCommand(piece.text, powershell).rest)
    : piece.kind === 'open' && !quietHeader(piece.header));
  const open = (context: Pick<Context, 'maybe' | 'group' | 'bash' | 'waiting'>) =>
    contexts.push({ ...context, dir, unknown, vars: new Map(vars), chain });
  const close = (match: (context: Context) => boolean) => {
    const index = contexts.findLastIndex(match);
    if (index === -1) return;
    for (const context of contexts.splice(index).reverse()) {
      chain = context.chain;
      tested = false;
      // A Bash group is a subshell: what it changed stays inside. A block that may not have run leaves the folder unknown.
      if (context.group && !powershell) ({ dir, unknown, vars } = context);
      else if (context.maybe && (dir !== context.dir || unknown !== context.unknown)) { dir = undefined; unknown = true; }
    }
  };
  const follow = (joiner: Joiner, test: boolean) => {
    if (joiner === ';') chain = false;
    else if (joiner === '||' || joiner === '&&' && tested) chain = true;
    tested = test;
  };
  for (const [index, piece] of list.entries()) {
    if (piece.kind === 'open') {
      follow(piece.joiner, false);
      open({ maybe: piece.group ? chain : chain || !alwaysRuns.test(piece.header), group: piece.group });
      chain = false;
      continue;
    }
    if (piece.kind === 'close') { close((context) => context.group === piece.group && !context.bash); continue; }
    const { words, rest } = bashCommand(piece.text, powershell);
    let raw = rest;
    for (const word of words) {
      const top = contexts.at(-1);
      if (word === 'then' && top?.waiting) top.waiting = false;
      else if (word === 'then') open({ maybe: true, group: false, bash: 'if' });
      else if (word === 'else' || word === 'elif') {
        close((context) => context.bash === 'if');
        open({ maybe: true, group: false, bash: 'if', ...word === 'elif' && { waiting: true } });
      }
      else if (word === 'fi') close((context) => context.bash === 'if');
      else if (word === 'do') open({ maybe: true, group: false, bash: 'loop' });
      else if (word === 'done') close((context) => context.bash === 'loop');
      else if (word === 'case') open({ maybe: true, group: false, bash: 'case' });
      else if (word === 'esac') close((context) => context.bash === 'case');
    }
    if (!raw) { follow(piece.joiner, false); continue; }
    follow(piece.joiner, testCommand.test(raw));
    const maybe = chain || contexts.some((context) => context.maybe);
    const set = assignment(raw, powershell);
    if (set) {
      const value = !maybe && set.value !== undefined ? shellValue(set.value, vars, powershell) : undefined;
      if (value === undefined) vars.delete(varKey(set.name, powershell));
      else vars.set(varKey(set.name, powershell), value);
      if (!set.command) continue;
      raw = set.command;
    }
    const moved = changeDir.exec(raw);
    if (moved) {
      if (/^(?:pushd|push-location)/i.test(raw)) stack.push(dir);
      const next = moved[1] === undefined ? undefined : shellValue(moved[1], vars, powershell);
      unknown = next === undefined;
      dir = next === undefined ? undefined : dir && !absolute.test(next) ? `${dir}/${next}` : next;
      continue;
    }
    if (popDir.test(raw)) { dir = stack.pop(); unknown = false; continue; }
    const options = gitDir.exec(raw);
    const own = options ? [...options[1].matchAll(/-C\s+("[^"]*"|'[^']*'|\S+)/g)].map(([, value]) => shellValue(value, vars, powershell)) : [];
    const source = options ? `git ${raw.slice(options[0].length)}` : raw;
    const ownDir = own.length ? own.reduce<string | undefined>((path, part) => part === undefined || path === undefined ? undefined
      : absolute.test(part) || path === '.' ? part : `${path}/${part}`, dir ?? '.') : dir;
    const write = shellWriteIn(source);
    if (write) {
      writes.push({ ...write, last: !runs.slice(index + 1).some(Boolean), ...(maybe && { maybe: true }),
        ...(ownDir && ownDir !== '.' && { dir: ownDir }), ...((unknown || own.includes(undefined)) && { dirUnknown: true }) });
    }
  }
  return writes;
}

/** A Bash line's leading block words (`then`, `else`, `fi`, `if`, `!`) and the command after them. PowerShell has none. */
function bashCommand(text: string, powershell: boolean) {
  const words: string[] = [];
  let rest = text;
  if (powershell) return { words, rest };
  for (let match = bashWord.exec(rest); match; match = bashWord.exec(rest)) {
    words.push(match[1]);
    rest = rest.slice(match[0].length);
  }
  return { words, rest: rest.trim() };
}

/**
 * Where `git push` sends, from its own arguments: the remote, and the branch when it names exactly one
 * (`git push -u origin feature`, `git push origin HEAD:feature`). Nothing when it names none, several, or a tag ref.
 */
export function gitPushTarget(source: string): { remote?: string; branch?: string } {
  const args = (source.match(/'(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[^\s"']+/g) ?? []).slice(2);
  const positional: string[] = [];
  let options = true;
  let every = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    // Redirections: `2>$null`, `2>&1`, `> log.txt`.
    if (/^(?:\d|\*)?>|^</.test(arg)) {
      if (/^(?:\d|\*)?>>?$|^<$/.test(arg)) index += 1;
      continue;
    }
    if (options && arg === '--') { options = false; continue; }
    if (options && arg.startsWith('-')) {
      if (/^(?:-o|--push-option|--receive-pack|--exec|--repo)$/.test(arg)) index += 1;
      if (/^--(?:all|branches|mirror|tags)$/.test(arg)) every = true;
      continue;
    }
    positional.push(unquote(arg));
  }
  const [remote, ...refspecs] = positional;
  const named = remote && /^[^\s$`()]{1,200}$/.test(remote) ? remote : undefined;
  if (every || refspecs.length !== 1) return named ? { remote: named } : {};
  const spec = refspecs[0].replace(/^\+/, '');
  const branch = spec.slice(spec.indexOf(':') + 1).replace(/^refs\/heads\//, '');
  const valid = /^[\w.][\w./-]{0,159}$/.test(branch) && branch !== 'HEAD' && !branch.includes('..') && !branch.endsWith('/');
  return { ...named && { remote: named }, ...valid && { branch } };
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
      // Only the description, or only the title: said as such ("Updated the description of #24", "Renamed #24").
      const changed = args.slice(3).filter((arg) => arg.startsWith('-') && !/^(?:--repo|-R)(?:=|$)/.test(arg)).map((arg) => arg.replace(/=.*$/s, ''));
      if (changed.length && changed.every((flag) => /^(?:--body|-b|--body-file|-F)$/.test(flag))) {
        return { app, type, title: 'Updated a pull request’s description', failedTitle: 'Tried to update a pull request’s description', source, command: `${command} --body` };
      }
      if (changed.length && changed.every((flag) => /^(?:--title|-t)$/.test(flag))) {
        return { app, type, title: 'Renamed a pull request', failedTitle: 'Tried to rename a pull request', source, command: `${command} --title` };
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
      const target = gitPushTarget(source);
      return { app, type: 'force_push', title: 'Force-pushed a branch', failedTitle: 'Tried to force-push a branch', source, command: `${command} --force`,
        ...Object.keys(target).length && { push: target } };
    }
    const target = type === 'push' ? gitPushTarget(source) : {};
    return { app, type, title, failedTitle, source, command, ...Object.keys(target).length && { push: target } };
  }
}

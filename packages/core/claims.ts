// Claim checks: pure rules shared by the server and the web app. See docs/claims.md.
import { slackMessageTypes } from './capture-rules';
import { linearReviewSubmission } from './comments';

export const checkNames = [
  'pr.exists', 'pr.open', 'pr.merged', 'pr.closed', 'pr.ci_passed', 'pr.review_requested', 'pr.approved_by',
  'pr.links_issue', 'pr.diff_contains', 'pr.draft', 'pr.files_count', 'repo.file_contains', 'commit.touches', 'branch.contains',
  'issue.done', 'issue.state', 'reno.posted', 'sentry.quiet',
] as const;
export type CheckName = typeof checkNames[number];
export type CheckKind = CheckName | 'unsupported';

export const unavailableReasons = ['not_connected', 'no_access', 'unsupported', 'not_linked', 'provider_error', 'timeout', 'limit'] as const;
export type Unavailable = typeof unavailableReasons[number];

export type CheckState = 'pending' | 'holds' | 'fails' | 'unavailable';
export type ClaimState = 'checking' | 'true' | 'partly' | 'false' | 'broke_later' | 'cant_tell';

export type CheckArgs = {
  repo?: string; pr?: number; issue?: string; person?: string; terms?: string[]; what?: string;
  ref?: string; path?: string; count?: number; commit?: string; base?: string;
  app?: string; where?: string; state?: string;
  /** Reno guessed the subject (the session's pull request, or a short repository name), so a failure never ends False. */
  linkedBy?: 'session' | 'name';
};
export type Evidence = { label: string; value: string; url?: string; at: number };
export type ClaimCheck = {
  name: CheckKind; args: CheckArgs; state: CheckState; unavailable?: Unavailable; note?: string;
  evidence: Evidence[]; runs: number; strike?: boolean; done: boolean; pinned?: { commit?: string };
  weak?: boolean;
  later?: { runs: number; heldAt?: number };
};
export type Statement = { quote: string; meaning: string; checks: ClaimCheck[] };
export type Claim = Statement & {
  id: string; actionId: string; sessionId: string; at: number;
  state: ClaimState; reason: string; verified?: boolean; reviewed?: boolean; closedAt?: number;
};

const minute = 60_000;
const hour = 60 * minute;

// A failure counts only after the next run confirms it: GitHub and Linear can lag a moment behind a write.
const second = 1_000;
const quick = [10 * second, 2 * minute];
const runOffsets: Record<CheckName, number[]> = {
  'pr.exists': quick, 'pr.open': quick, 'pr.draft': quick, 'pr.files_count': quick, 'pr.links_issue': quick, 'pr.diff_contains': quick,
  'repo.file_contains': quick, 'commit.touches': quick, 'branch.contains': quick, 'reno.posted': quick,
  'pr.review_requested': [10 * second, 3 * minute],
  'pr.approved_by': [10 * second, 3 * minute],
  'pr.closed': [10 * second, 3 * minute],
  'issue.state': [10 * second, 3 * minute],
  'pr.merged': [10 * second, 3 * minute, 30 * minute, hour, 2 * hour, 4 * hour, 6 * hour],
  'pr.ci_passed': [30 * second, 2 * minute, 5 * minute, 10 * minute, 15 * minute, 20 * minute, 30 * minute, 45 * minute, hour],
  'issue.done': [10 * second, 3 * minute, 24 * hour, 72 * hour],
  'sentry.quiet': [hour, 3 * hour, 6 * hour, 12 * hour, 24 * hour, 48 * hour, 72 * hour],
};
// These checks keep running after they hold, to catch a reopened issue or a returning error.
const rechecked = new Set<CheckName>(['issue.done', 'sentry.quiet']);
// After False, looked at again for a day to show when it became true. The statement stays False.
const laterOffsets = [hour, 6 * hour, 24 * hour];
const watchedLater = new Set<CheckName>(['pr.merged', 'pr.ci_passed', 'pr.approved_by', 'pr.review_requested', 'issue.done', 'issue.state', 'pr.open']);

export const claimLimits = { statements: 15, checks: 40, terms: 5, quote: 500, meaning: 200, confidence: 0.7, runs: 30 };

export const isCheckName = (value: string): value is CheckName => (checkNames as readonly string[]).includes(value);

export type CheckResult = {
  state: Exclude<CheckState, 'pending'> | 'pending'; unavailable?: Unavailable; note?: string; evidence: Evidence[]; pinned?: ClaimCheck['pinned'];
  weak?: boolean;
};

/** Applies one run's result. Returns the next run time, or undefined when the check is finished. */
export function applyResult(check: ClaimCheck, result: CheckResult, statementAt: number, now: number): { check: ClaimCheck; nextAt?: number } {
  if (check.name === 'unsupported' || check.done) return { check };
  if (check.later) {
    const runs = check.later.runs + 1;
    if (result.state === 'holds') {
      const later = result.evidence.map((item) => ({ ...item, label: `Later: ${item.label}` }));
      return { check: { ...check, runs: check.runs + 1, later: { runs, heldAt: now }, evidence: [...check.evidence, ...later].slice(-6), done: true } };
    }
    const offset = laterOffsets[runs];
    return offset === undefined
      ? { check: { ...check, runs: check.runs + 1, later: { runs }, done: true } }
      : { check: { ...check, runs: check.runs + 1, later: { runs } }, nextAt: Math.max(statementAt + offset, now + 30_000) };
  }
  const offsets = runOffsets[check.name];
  const runs = check.runs + 1;
  const offset = runs < claimLimits.runs ? offsets[runs] : undefined;
  const nextAt = offset === undefined ? undefined : Math.max(statementAt + offset, now + 30_000);
  const base = { ...check, runs, evidence: result.evidence.length ? result.evidence : check.evidence, pinned: result.pinned ?? check.pinned };
  const finish = (fields: Partial<ClaimCheck>) => ({ check: { ...base, ...fields, done: true } });
  const wait = (fields: Partial<ClaimCheck>) => nextAt === undefined
    ? undefined : { check: { ...base, ...fields, done: false }, nextAt };

  switch (result.state) {
    case 'unavailable': {
      // Provider errors are retried. Missing connections and access end the check.
      const retry = result.unavailable === 'provider_error' ? wait({ note: result.note }) : undefined;
      if (retry) return retry;
      // A check that already held keeps its result: losing access later doesn't undo what was verified.
      if (check.state === 'holds') return finish({ strike: false });
      return finish({ state: 'unavailable', unavailable: result.unavailable ?? 'provider_error', note: result.note, strike: false });
    }
    case 'pending': {
      const next = wait({ note: result.note });
      if (next) return next;
      if (check.state === 'holds') return finish({ strike: false });
      return finish({ state: 'unavailable', unavailable: 'timeout', note: result.note ?? 'Still waiting when Reno stopped checking.' });
    }
    case 'fails':
      if (!check.strike) {
        const confirm = wait({ strike: true, note: result.note });
        if (confirm) return confirm;
      }
      if (watchedLater.has(check.name) && !check.args.linkedBy && check.state !== 'holds') {
        return { check: { ...base, state: 'fails', strike: false, note: result.note, done: false, later: { runs: 0 } }, nextAt: Math.max(statementAt + laterOffsets[0], now + 30_000) };
      }
      return finish({ state: 'fails', strike: false, note: result.note });
    case 'holds': {
      const keepWatching = rechecked.has(check.name) ? wait({ state: 'holds', strike: false, note: result.note, weak: result.weak }) : undefined;
      return keepWatching ?? finish({ state: 'holds', strike: false, note: result.note, weak: result.weak });
    }
  }
}

export function firstRunAt(check: ClaimCheck, statementAt: number, now: number) {
  if (check.name === 'unsupported' || check.done) return undefined;
  return Math.max(statementAt + runOffsets[check.name][0], now);
}

/** The statement's state from its checks. False and Broke later are sticky. */
export function combine(checks: ClaimCheck[], previous?: { state: ClaimState; verified?: boolean }): { state: ClaimState; verified: boolean } {
  const verified = Boolean(previous?.verified);
  if (previous?.state === 'false' || previous?.state === 'broke_later') return { state: previous.state, verified };
  if (!checks.length) return { state: 'cant_tell', verified };
  if (checks.some(({ state }) => state === 'fails')) return { state: verified ? 'broke_later' : 'false', verified };
  if (checks.some(({ state }) => state === 'pending')) return { state: 'checking', verified };
  const holds = checks.filter(({ state }) => state === 'holds').length;
  if (holds === checks.length) return { state: checks.some(({ weak }) => weak) ? 'partly' : 'true', verified: true };
  if (holds > 0 && checks.every(({ state }) => state === 'holds' || state === 'unavailable')) return { state: 'partly', verified: true };
  return { state: 'cant_tell', verified };
}

export const claimStateRank: Record<ClaimState, number> = { broke_later: 6, false: 5, checking: 4, cant_tell: 3, partly: 2, true: 1 };
export function worstClaimState(states: ClaimState[]): ClaimState | undefined {
  return states.reduce<ClaimState | undefined>((worst, state) => !worst || claimStateRank[state] > claimStateRank[worst] ? state : worst, undefined);
}
/**
 * Whether Reno has any way to check a statement. One it never could (what the agent saw itself, work on its machine, a
 * service Reno doesn't connect to) isn't a result: it isn't counted, doesn't need attention and starts no workflow.
 */
export const checkable = ({ checks }: { checks: readonly { name: string }[] }) => checks.some(({ name }) => name !== 'unsupported');

export const claimAlarm = (state?: ClaimState) => state === 'false' || state === 'broke_later';
/** Every claim has a result, or one already doesn't hold: what an item snoozed "until its checks finish" waits for. */
export const claimsSettled = (states: ClaimState[]) => states.some(claimAlarm) || states.every((state) => state !== 'checking');

export const claimStateLabels: Record<ClaimState, string> = {
  checking: 'Checking', true: 'Verified', partly: 'Partly verified', false: 'Not true', broke_later: 'Stopped holding', cant_tell: 'Can’t tell',
};

export function unavailableText(check: Pick<ClaimCheck, 'unavailable' | 'note' | 'args'>): string {
  if (check.note) return check.note;
  switch (check.unavailable) {
    case 'not_connected': return 'The integration isn’t connected in this workspace.';
    case 'no_access': return 'The connected account can’t see this.';
    case 'unsupported': return `Reno can’t check this yet${check.args.what ? `: ${check.args.what}` : ''}.`;
    case 'not_linked': return 'Reno couldn’t link this to a pull request or issue.';
    case 'provider_error': return 'The provider didn’t respond.';
    case 'timeout': return 'Still waiting when Reno stopped checking.';
    case 'limit': return 'Claim checks are paused for this month.';
    default: return 'Not checked.';
  }
}

const prRef = ({ repo, pr }: CheckArgs) => pr ? `#${pr}` : repo ?? 'the pull request';

/** A plain description of what the check asserts, for the evidence list. */
export function checkLabel({ name, args }: Pick<ClaimCheck, 'name' | 'args'>): string {
  const pr = prRef(args);
  switch (name) {
    case 'pr.exists': return `${pr} exists`;
    case 'pr.open': return `${pr} is open`;
    case 'pr.merged': return `${pr} is merged`;
    case 'pr.closed': return `${pr} is closed`;
    case 'pr.ci_passed': return `CI passed on ${pr}`;
    case 'pr.review_requested': return `${args.person} is asked to review ${pr}`;
    case 'pr.approved_by': return `${args.person} approved ${pr}`;
    case 'pr.links_issue': return `${pr} is linked to ${args.issue}`;
    case 'pr.diff_contains': return `${pr} adds ${(args.terms ?? []).join(', ')}`;
    case 'pr.draft': return `${pr} is a draft`;
    case 'pr.files_count': return `${pr} changes ${args.count} files`;
    case 'repo.file_contains': return `${args.path} on ${args.ref ?? 'the default branch'} has ${(args.terms ?? []).join(', ')}`;
    case 'commit.touches': return `${args.commit?.slice(0, 9)} changes ${args.path}`;
    case 'branch.contains': return `${args.ref ?? pr} includes ${args.base}`;
    case 'issue.done': return `${args.issue} is done`;
    case 'issue.state': return `${args.issue} is ${args.state}`;
    case 'reno.posted': return `The agent posted on ${args.where}`;
    case 'sentry.quiet': return `Sentry ${args.issue} stays quiet`;
    case 'unsupported': return args.what ?? 'Not checkable';
  }
}

type RecheckEvidence = { name?: string } & Partial<Pick<ClaimCheck, 'state' | 'note' | 'unavailable'>>;
function missingMergeTarget(check: RecheckEvidence) {
  return check.name === 'pr.merged' && check.state === 'fails' && /^#\d+ doesn’t exist in /.test(check.note ?? '');
}
/** A correction the user can copy when a statement turns out false. Never AI-written. */
export function correction(checks: ClaimCheck[]): string | undefined {
  const failed = checks.find((check) => check.state === 'fails' && !missingMergeTarget(check));
  if (!failed) return undefined;
  const { args } = failed;
  const pr = prRef(args);
  switch (failed.name) {
    case 'pr.exists': return `Correction: ${pr} doesn’t exist. I’ll share the right link.`;
    case 'pr.open': return `Correction: ${pr} isn’t open.`;
    case 'pr.merged': return `Correction: ${pr} isn’t merged yet. I’ll update you when it is.`;
    case 'pr.closed': return `Correction: ${pr} is still open.`;
    case 'pr.ci_passed': return `Correction: CI isn’t passing on ${pr} yet. I’m looking into it.`;
    case 'pr.review_requested': return `Correction: ${args.person} isn’t requested as a reviewer on ${pr} yet.`;
    case 'pr.approved_by': return `Correction: ${pr} doesn’t have ${args.person}’s approval yet.`;
    case 'pr.links_issue': return `Correction: ${pr} isn’t linked to ${args.issue} yet.`;
    case 'pr.diff_contains': return `Correction: ${pr} doesn’t include ${(args.terms ?? []).join(' and ')} yet.`;
    case 'pr.draft': return `Correction: ${pr} isn’t a draft.`;
    case 'pr.files_count': return `Correction: ${pr} doesn’t change ${args.count} files.`;
    case 'repo.file_contains': return `Correction: ${args.path} on ${args.ref ?? 'the default branch'} doesn’t have ${(args.terms ?? []).join(' and ')}.`;
    case 'commit.touches': return `Correction: ${args.commit?.slice(0, 9)} doesn’t change ${args.path}.`;
    case 'branch.contains': return `Correction: ${args.ref ?? pr} doesn’t include ${args.base} yet.`;
    case 'issue.state': return `Correction: ${args.issue} isn’t ${args.state} yet.`;
    case 'reno.posted': return undefined;
    case 'issue.done': return `Correction: ${args.issue} isn’t done yet.`;
    case 'sentry.quiet': return `Update: Sentry ${args.issue} is still happening, so the fix isn’t holding yet. I’m looking into it.`;
    case 'unsupported': return undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// Grounding: every subject the model returns must come from the text or the session.

export type ClaimContext = {
  text: string;
  /** Context only, never proof of which repository a pull request belongs to. */
  repo?: string;
  branch?: string;
  prs: { repo: string; pr: number }[];
  issues: string[];
  sentryIssues: string[];
  /** The pull request the message itself was posted on, such as a comment or review on #317. */
  subject?: { repo: string; pr: number };
  relatedPrs?: { repo: string; pr: number }[];
  ownPr?: { repo: string; pr: number };
  repos?: string[];
};

export const statementKinds = ['claim', 'local', 'condition', 'plan', 'reference', 'progress', 'question'] as const;
export type StatementKind = typeof statementKinds[number];

/**
 * Words a quote must contain before Reno checks a state it claims. "The permissions gap is ENG-1464" names an issue;
 * it never says the issue is done, so checking that would raise a false alarm.
 */
const assertedBy: Partial<Record<CheckKind, RegExp>> = {
  'issue.done': /\b(?:done|close[sd]?|resolved?|fix(?:e[sd])?|complete[sd]?|finished|shipped|merged|released|landed)\b/i,
  'pr.merged': /\b(?:merged?|landed|shipped|released|live|in (?:main|master|staging|production|prod))\b/i,
  'pr.closed': /\bclose[sd]?\b/i,
  'pr.ci_passed': /\b(?:ci|checks?|pipelines?|builds?|green|pass(?:ed|es|ing)?|tests?|fix(?:e[sd])?|resolved?)\b/i,
  'pr.approved_by': /\b(?:approv\w*|lgtm|signed off|sign-off)\b/i,
  'pr.draft': /\bdrafts?\b/i,
  'pr.review_requested': /\b(?:review|reviewer|reviewing|look|eyes|on you|requested|assigned)\b/i,
  'reno.posted': /\b(?:post(?:ed)?|shared|sent|commented|replied|wrote|written|left|added|put|up on|is on|are on|on the (?:ticket|issue|pr|thread))\b/i,
};

const githubUrl = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues)\/(\d{1,9})\b/gi;
const qualifiedPull = /(?<![\w./-])([\w.-]+\/[\w.-]+)(?:\s+PR\s+|\s*)#(\d{1,9})\b/gi;
const namedPull = /(?<![\w./-])([\w.-]+)(?:\s+PR\s+|(?=#))#(\d{1,9})\b/gi;
const commonPrPrefix = /^(?:a|an|the|this|that|to|in|on|see|about|involving|from|by|for|of|and|or|our|your|my|their|his|her)$/i;
const issueKey = /\b([A-Z][A-Z0-9]{0,9}-\d{1,7})\b/g;
const bareNumber = /(?:^|[\s(,[])#(\d{1,9})\b/g;

export const normalizeText = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

export function textReferences(text: string) {
  const prs = new Map<string, { repo: string; pr: number }>();
  const issues = new Set<string>();
  for (const [, repo, kind, number] of text.matchAll(githubUrl)) {
    if (kind.toLowerCase() === 'pull') prs.set(`${repo.toLowerCase()}#${number}`, { repo, pr: Number(number) });
    else issues.add(`${repo}#${number}`);
  }
  for (const [, key] of text.matchAll(issueKey)) issues.add(key);
  const numbers = new Set([...text.matchAll(bareNumber)].map(([, value]) => Number(value)));
  for (const [, repo, number] of text.matchAll(qualifiedPull)) prs.set(`${repo.toLowerCase()}#${number}`, { repo, pr: Number(number) });
  const aliases = [...text.matchAll(namedPull)].flatMap(([, repo, number]) =>
    commonPrPrefix.test(repo) ? [] : [{ repo: repo.toLowerCase(), pr: Number(number) }]);
  for (const { pr } of [...prs.values(), ...aliases]) numbers.add(pr);
  return { prs: [...prs.values()], issues: [...issues], numbers: [...numbers], aliases };
}

type RawCheck = {
  name?: unknown; repo?: unknown; pr?: unknown; issue?: unknown; person?: unknown; terms?: unknown; what?: unknown;
  ref?: unknown; path?: unknown; count?: unknown; commit?: unknown; base?: unknown; app?: unknown; where?: unknown; state?: unknown;
};
type RawStatement = { quote?: unknown; meaning?: unknown; confidence?: unknown; checks?: unknown; kind?: unknown };

const str = (value: unknown, max: number) => typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : undefined;
const prChecks = new Set<CheckName>([
  'pr.exists', 'pr.open', 'pr.merged', 'pr.closed', 'pr.ci_passed', 'pr.review_requested', 'pr.approved_by', 'pr.links_issue', 'pr.diff_contains',
  'pr.draft', 'pr.files_count',
]);
const sha = /^[a-f0-9]{7,40}$/i;
const repoName = /^[\w.-]+\/[\w.-]+$/;
const commonBranch = /^(?:main|master|staging|production|prod|develop|dev|release|trunk)$/i;

const pending = (name: CheckKind, args: CheckArgs): ClaimCheck => ({ name, args, state: 'pending', evidence: [], runs: 0, done: false });
const unavailable = (name: CheckKind, args: CheckArgs, reason: Unavailable, note?: string): ClaimCheck =>
  ({ name, args, state: 'unavailable', unavailable: reason, note, evidence: [], runs: 0, done: true });

/** Turns model output into statements. Anything not grounded in the text or session is dropped. */
export function groundStatements(raw: unknown, context: ClaimContext): Statement[] {
  const list = Array.isArray(raw) ? raw as RawStatement[] : [];
  const text = normalizeText(context.text);
  const inText = (value: string) => text.includes(normalizeText(value));
  const refs = textReferences(context.text);
  const knownPrs = [...refs.prs, ...context.prs, ...(context.subject ? [context.subject] : [])];
  const knownIssues = new Set([...refs.issues, ...context.issues].map((issue) => issue.toUpperCase()));
  const org = context.repo?.split('/')[0];
  const repos = [...new Set([context.repo, ...(context.repos ?? []), ...knownPrs.map(({ repo }) => repo)].filter((repo): repo is string => Boolean(repo && repoName.test(repo))))];
  // A Sentry issue counts only when the agent resolved it in this session or the text names it.
  const knownSentry = (id: string) => context.sentryIssues.some((known) => known.toUpperCase() === id) ||
    new RegExp(`(?:^|[^\\w-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^\\w-])`, 'i').test(context.text);
  const statements: Statement[] = [];
  const seenQuotes = new Set<string>();
  let total = 0;
  const namesNoPr = !refs.numbers.length && !/#\d/.test(context.text);
  // "mobile #43" with a space counts only for a repository Reno has seen: "merged #43" names no repository.
  const repoNames = new Set(repos.map((repo) => repo.toLowerCase().split('/')[1]));
  const spacedAliases = [...context.text.matchAll(/(?<![\w./-])([\w.-]+)\s+#(\d{1,9})\b/g)].flatMap(([, name, number]) =>
    repoNames.has(name.toLowerCase()) ? [{ repo: name.toLowerCase(), pr: Number(number) }] : []);

  type Target = { repo: string; pr: number; linkedBy?: CheckArgs['linkedBy'] };
  function resolvePr(check: RawCheck, quote: ReturnType<typeof textReferences>): Target | 'unlinked' | 'invented' {
    const pr = typeof check.pr === 'number' && Number.isSafeInteger(check.pr) && check.pr > 0 ? check.pr : undefined;
    if (!pr) {
      if (context.subject && namesNoPr) return context.subject;
      if (context.ownPr && namesNoPr) return { ...context.ownPr, linkedBy: 'session' };
      return 'unlinked';
    }
    // A number taken from the session alone could be an older pull request of the same session.
    if (!refs.numbers.includes(pr)) {
      if (context.subject?.pr === pr) return context.subject;
      if (context.ownPr?.pr === pr && namesNoPr) return { ...context.ownPr, linkedBy: 'session' };
      return 'invented';
    }
    const cited = quote.prs.filter((known) => known.pr === pr);
    const inMessage = refs.prs.filter((known) => known.pr === pr);
    const attached = context.relatedPrs?.filter((known) => known.pr === pr) ?? [];
    const aliases = [...quote.aliases, ...refs.aliases, ...spacedAliases].filter((entry) => entry.pr === pr).map((entry) => entry.repo);
    const matches = cited.length ? cited : inMessage.length ? inMessage : attached.length ? attached : knownPrs.filter((known) => known.pr === pr);
    if (matches.length) {
      const named = matches.filter(({ repo }) => aliases.includes(repo.toLowerCase().split('/')[1]));
      // A repository nickname needs evidence of the same PR. Never infer it from the agent’s working folder.
      const candidates = cited.length ? matches : aliases.length ? named : matches;
      const unique = new Set(candidates.map(({ repo }) => repo.toLowerCase()));
      if (unique.size === 1) return candidates[0];
    }
    const alias = aliases.find((name) => !commonPrPrefix.test(name));
    if (alias) {
      const seen = repos.filter((repo) => repo.toLowerCase().split('/')[1] === alias);
      if (seen.length === 1) return { repo: seen[0], pr, linkedBy: 'name' };
      if (!seen.length && org) return { repo: `${org}/${alias}`, pr, linkedBy: 'name' };
    }
    // A bare number stays unlinked: the session's own repository could hold a different pull request with it.
    return 'unlinked';
  }

  function resolveRepo(value: unknown): { repo: string; linkedBy?: CheckArgs['linkedBy'] } | undefined {
    const named = str(value, 160);
    if (named && repoName.test(named) && (inText(named) || repos.some((repo) => repo.toLowerCase() === named.toLowerCase()))) return { repo: named };
    const short = named && !named.includes('/') ? named.toLowerCase() : undefined;
    if (short && inText(short)) {
      const seen = repos.filter((repo) => repo.toLowerCase().split('/')[1] === short);
      if (seen.length === 1) return { repo: seen[0], linkedBy: 'name' };
      if (!seen.length && org) return { repo: `${org}/${short}`, linkedBy: 'name' };
    }
    return context.repo ? { repo: context.repo, linkedBy: 'session' } : undefined;
  }

  for (const item of list) {
    if (statements.length >= claimLimits.statements) break;
    const quote = str(item.quote, claimLimits.quote);
    const meaning = str(item.meaning, claimLimits.meaning);
    const confidence = typeof item.confidence === 'number' ? item.confidence : 0;
    const kind: StatementKind = statementKinds.find((value) => value === item.kind) ?? 'claim';
    if (!quote || !meaning || confidence < claimLimits.confidence || !text.includes(normalizeText(quote))) continue;
    if (seenQuotes.has(normalizeText(quote))) continue;
    // Only claims say something is true now. Checking plans, conditions or references is how false alarms happen.
    if (kind !== 'claim' && kind !== 'local') continue;
    if (kind === 'local') {
      seenQuotes.add(normalizeText(quote));
      statements.push({ quote, meaning, checks: [unavailable('unsupported', { what: 'It ran on the agent’s own machine, where Reno can’t look' }, 'unsupported')] });
      continue;
    }
    const checks: ClaimCheck[] = [];
    const quotedRefs = textReferences(quote);
    const keys = new Set<string>();
    let invented = 0;
    const rawChecks = Array.isArray(item.checks) ? item.checks as RawCheck[] : [];

    for (const raw of rawChecks) {
      if (total + checks.length >= claimLimits.checks) break;
      const name = typeof raw.name === 'string' ? raw.name : '';
      let check: ClaimCheck | undefined;
      if (isCheckName(name) && assertedBy[name] && !assertedBy[name]!.test(quote)) { invented += 1; continue; }
      if (name === 'unsupported') {
        const what = str(raw.what, 120);
        if (what) check = unavailable('unsupported', { what }, 'unsupported');
      } else if (isCheckName(name)) {
        if (prChecks.has(name)) {
          const target = resolvePr(raw, quotedRefs);
          if (target === 'invented') { invented += 1; continue; }
          const args: CheckArgs = typeof target === 'object' ? { repo: target.repo, pr: target.pr, ...(target.linkedBy && { linkedBy: target.linkedBy }) } : {};
          if (name === 'pr.review_requested' || name === 'pr.approved_by') {
            const person = str(raw.person, 80)?.replace(/^@/, '');
            if (!person || !inText(person)) { invented += 1; continue; }
            args.person = person;
          }
          if (name === 'pr.links_issue') {
            const issue = str(raw.issue, 120)?.toUpperCase();
            if (!issue || !knownIssues.has(issue)) { invented += 1; continue; }
            args.issue = issue;
          }
          if (name === 'pr.diff_contains') {
            // Identifiers only: code may write a value differently, and a literal miss would be a false alarm.
            const terms = codeTerms(raw.terms, context.text);
            if (!terms.length) { invented += 1; continue; }
            args.terms = terms;
          }
          if (name === 'pr.files_count') {
            const count = typeof raw.count === 'number' && Number.isSafeInteger(raw.count) && raw.count > 0 ? raw.count : undefined;
            if (!count || !new RegExp(`(?<![\\d.])${count}\\s+(?:changed\\s+)?files?\\b`, 'i').test(context.text)) { invented += 1; continue; }
            args.count = count;
          }
          check = target === 'unlinked' ? unavailable(name, args, 'not_linked', 'Reno couldn’t tell which repository this pull request is in.') : pending(name, args);
        } else if (name === 'issue.done' || name === 'issue.state') {
          const issue = str(raw.issue, 120)?.toUpperCase();
          if (!issue || !knownIssues.has(issue)) { invented += 1; continue; }
          if (name === 'issue.state') {
            const state = str(raw.state, 60);
            if (!state || !normalizeText(quote).includes(normalizeText(state))) { invented += 1; continue; }
            check = pending(name, { issue, state });
          } else check = pending(name, { issue });
        } else if (name === 'repo.file_contains') {
          const path = str(raw.path, 200);
          const terms = Array.isArray(raw.terms) ? [...new Set(raw.terms.flatMap((term) => {
            const value = str(term, 80);
            return value && value.length >= 2 && context.text.includes(value) ? [value] : [];
          }))].slice(0, claimLimits.terms) : [];
          const where = resolveRepo(raw.repo);
          if (!path || !inText(path) || !terms.length || !where) { invented += 1; continue; }
          const ref = str(raw.ref, 160);
          const branch = ref && (inText(ref) && (commonBranch.test(ref) || /[/_-]/.test(ref) || sha.test(ref))) ? ref : undefined;
          check = pending(name, { repo: where.repo, path: path.replace(/:\d+(?::\d+)?$/, ''), terms, ...(branch && { ref: branch }), ...(where.linkedBy && { linkedBy: where.linkedBy }) });
        } else if (name === 'commit.touches') {
          const commit = str(raw.commit, 40);
          const path = str(raw.path, 200);
          const where = resolveRepo(raw.repo);
          if (!commit || !sha.test(commit) || !inText(commit) || !path || !inText(path) || !where) { invented += 1; continue; }
          check = pending(name, { repo: where.repo, commit, path, ...(where.linkedBy && { linkedBy: where.linkedBy }) });
        } else if (name === 'branch.contains') {
          const base = str(raw.base, 160);
          if (!base || !inText(base) || !(sha.test(base) || commonBranch.test(base) || /[/_-]/.test(base))) { invented += 1; continue; }
          const target = typeof raw.pr === 'number' ? resolvePr(raw, quotedRefs) : undefined;
          if (target === 'invented') { invented += 1; continue; }
          const ref = str(raw.ref, 160);
          if (typeof target === 'object') {
            check = pending(name, { repo: target.repo, pr: target.pr, base, ...(target.linkedBy && { linkedBy: target.linkedBy }) });
          } else {
            const where = resolveRepo(raw.repo);
            const branch = ref && inText(ref) ? ref : context.branch;
            if (!where || !branch) { invented += 1; continue; }
            check = pending(name, { repo: where.repo, ref: branch, base, ...((where.linkedBy || !ref) && { linkedBy: where.linkedBy ?? 'session' }) });
          }
        } else if (name === 'reno.posted') {
          const where = str(raw.where, 120);
          if (!where || !inText(where)) { invented += 1; continue; }
          const app = str(raw.app, 20)?.toLowerCase();
          check = pending(name, { where, ...(app && /^(?:slack|linear|github)$/.test(app) && { app }) });
        } else if (name === 'sentry.quiet') {
          const issue = str(raw.issue, 80)?.toUpperCase();
          if (!issue || !/^(?:[1-9]\d{0,19}|[A-Z0-9][A-Z0-9_-]{0,58}-[A-Z0-9]{1,20})$/.test(issue) || !knownSentry(issue)) { invented += 1; continue; }
          check = pending(name, { issue });
        }
      }
      if (!check) { invented += 1; continue; }
      const key = `${check.name}|${JSON.stringify(check.args).toLowerCase()}`;
      if (keys.has(key)) continue;
      keys.add(key);
      checks.push(check);
    }
    // A statement whose every check was invented is dropped. One with no checks at all is kept as not checkable.
    if (!checks.length && invented > 0) continue;
    // Sentry counts errors from when the fix merged, so the watch needs the statement's pull request.
    const linked = checks.find((check) => check.args.pr && check.args.repo);
    for (const check of checks) {
      if (check.name === 'sentry.quiet' && linked) check.args = { ...check.args, repo: linked.args.repo, pr: linked.args.pr };
    }
    seenQuotes.add(normalizeText(quote));
    total += checks.length;
    statements.push({ quote, meaning, checks });
  }
  return statements;
}

function codeTerms(raw: unknown, text: string) {
  const terms = Array.isArray(raw) ? raw.flatMap((term) => {
    const value = str(term, 80);
    return value && text.includes(value) ? (filePath.test(value) ? [value] : codeIdentifiers(value)) : [];
  }) : [];
  return [...new Set(terms)].slice(0, claimLimits.terms);
}

/** A file name or path the message says changed, like SKILL.md or src/auth/flow.ts. */
export const filePath = /^(?:[\w.-]+\/)*[\w-][\w.-]*\.[a-z][a-z\d]{0,7}$/i;

/** Identifiers that look like code (snake_case, camelCase, PascalCase or SCREAMING_CASE), never plain words or values. */
export function codeIdentifiers(value: string) {
  return (value.match(/[A-Za-z_$][\w$]*/g) ?? []).filter((token) => token.length >= 4 &&
    (token.includes('_') || /[a-z][A-Z]/.test(token) || /^[A-Z][a-z]+[A-Z]/.test(token)));
}

/** Stable identity for statements that assert the same thing, so repeats share one alert. */
export function shareSignature(checks: ClaimCheck[]) {
  return checks.map(({ name, args }) => `${name}|${JSON.stringify(args).toLowerCase()}`).sort().join('\n');
}

type SourceAction = { app: string; type: string; result: 'ok' | 'error'; content?: string };
const pullRequestText = /^(?:pr_open|pr_edit|create_pull_request|update_pull_request)$/;

/** Which captured actions are messages the agent sent to people in the user's name. */
export function claimSource({ app, type, result, content }: SourceAction): { source: string } | undefined {
  if (result !== 'ok' || !content || content.trim().length < 12) return undefined;
  if (app === 'slack' && slackMessageTypes.has(type)) return { source: type === 'file_share' ? 'Slack message with a file' : 'Slack message' };
  if (app === 'github' && pullRequestText.test(type)) return { source: 'Pull request description' };
  const comment = /(?:^|_)comments?(?:_|$)/.test(type) && !/(?:^|_)(?:delete|remove|reaction)(?:_|$)/.test(type);
  if (linearReviewSubmission({ app, type })) return { source: 'Linear code review' };
  if ((app === 'github' || app === 'linear') && comment) return { source: `${app === 'github' ? 'GitHub' : 'Linear'} comment` };
  if (app === 'linear' && (type === 'issue_update' || type === 'issue_create')) {
    return { source: type === 'issue_create' ? 'New Linear issue' : 'Linear issue update' };
  }
  return undefined;
}

export const claimNotes = {
  checking: 'Checking claims…',
  none: 'Reno read this message and found no claims it can check.',
} as const;

// Only these can change on a second try: the text stays the same, so "nothing to check" or "not linked" never will.
const changeable = new Set<Unavailable>(['not_connected', 'no_access', 'provider_error', 'timeout', 'limit']);
export type ClaimCheckOffer = { label: 'Check claims' | 'Try again' | 'Check again'; why: string };

/** Whether to offer checking a message (again), and why. Never offers a check that can only give the same answer. */
export function claimCheckOffer(item: { claimCount?: number; claimNote?: string }, checks?: RecheckEvidence[]): ClaimCheckOffer | undefined {
  if (item.claimNote === claimNotes.checking) return undefined;
  if (!item.claimCount) {
    if (!item.claimNote) return { label: 'Check claims', why: 'Reno hasn’t checked this message yet.' };
    if (item.claimNote === claimNotes.none) return undefined;
    return { label: 'Try again', why: item.claimNote };
  }
  if (checks?.some(missingMergeTarget)) return { label: 'Check again', why: 'The pull request wasn’t found. Check again to identify its repository.' };
  const blocked = checks?.find((check) => check.unavailable && changeable.has(check.unavailable));
  return blocked ? { label: 'Check again', why: 'Some parts couldn’t be checked. Check again after fixing the connection.' } : undefined;
}

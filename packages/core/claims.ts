// Claim checks: pure rules shared by the server and the web app. See docs/claims.md.
import { linearReviewSubmission } from './comments';

export const checkNames = [
  'pr.exists', 'pr.open', 'pr.merged', 'pr.closed', 'pr.ci_passed', 'pr.review_requested', 'pr.approved_by',
  'pr.links_issue', 'pr.diff_contains', 'issue.done', 'sentry.quiet',
] as const;
export type CheckName = typeof checkNames[number];
export type CheckKind = CheckName | 'unsupported';

export const unavailableReasons = ['not_connected', 'no_access', 'unsupported', 'not_linked', 'provider_error', 'timeout', 'limit'] as const;
export type Unavailable = typeof unavailableReasons[number];

export type CheckState = 'pending' | 'holds' | 'fails' | 'unavailable';
export type ClaimState = 'checking' | 'true' | 'partly' | 'false' | 'broke_later' | 'cant_tell';

export type CheckArgs = { repo?: string; pr?: number; issue?: string; person?: string; terms?: string[]; what?: string };
export type Evidence = { label: string; value: string; url?: string; at: number };
export type ClaimCheck = {
  name: CheckKind; args: CheckArgs; state: CheckState; unavailable?: Unavailable; note?: string;
  evidence: Evidence[]; runs: number; strike?: boolean; done: boolean; pinned?: { commit?: string };
};
export type Statement = { quote: string; meaning: string; checks: ClaimCheck[] };
export type Claim = Statement & {
  id: string; actionId: string; sessionId: string; at: number;
  state: ClaimState; reason: string; verified?: boolean; reviewed?: boolean; closedAt?: number;
};

const minute = 60_000;
const hour = 60 * minute;

// Offsets from the statement time. A failed result is confirmed by the next run before it counts.
const runOffsets: Record<CheckName, number[]> = {
  'pr.exists': [minute, 5 * minute],
  'pr.open': [minute, 5 * minute],
  'pr.review_requested': [minute, 5 * minute],
  'pr.approved_by': [minute, 10 * minute],
  'pr.links_issue': [minute, 5 * minute],
  'pr.diff_contains': [minute, 5 * minute],
  'pr.closed': [2 * minute, 10 * minute],
  'pr.merged': [2 * minute, 10 * minute, 30 * minute, hour, 2 * hour, 4 * hour, 6 * hour],
  'pr.ci_passed': [2 * minute, 5 * minute, 10 * minute, 15 * minute, 20 * minute, 30 * minute, 45 * minute, hour],
  'issue.done': [2 * minute, 10 * minute, 24 * hour, 72 * hour],
  'sentry.quiet': [hour, 3 * hour, 6 * hour, 12 * hour, 24 * hour, 48 * hour, 72 * hour],
};
// These checks keep running after they hold, to catch a reopened issue or a returning error.
const rechecked = new Set<CheckName>(['issue.done', 'sentry.quiet']);

export const claimLimits = { statements: 15, checks: 40, terms: 5, quote: 500, meaning: 200, confidence: 0.7, runs: 30 };

export const isCheckName = (value: string): value is CheckName => (checkNames as readonly string[]).includes(value);

export type CheckResult = { state: Exclude<CheckState, 'pending'> | 'pending'; unavailable?: Unavailable; note?: string; evidence: Evidence[]; pinned?: ClaimCheck['pinned'] };

/** Applies one run's result. Returns the next run time, or undefined when the check is finished. */
export function applyResult(check: ClaimCheck, result: CheckResult, statementAt: number, now: number): { check: ClaimCheck; nextAt?: number } {
  if (check.name === 'unsupported' || check.done) return { check };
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
      return finish({ state: 'fails', strike: false, note: result.note });
    case 'holds': {
      const keepWatching = rechecked.has(check.name) ? wait({ state: 'holds', strike: false, note: result.note }) : undefined;
      return keepWatching ?? finish({ state: 'holds', strike: false, note: result.note });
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
  if (holds === checks.length) return { state: 'true', verified: true };
  if (holds > 0 && checks.every(({ state }) => state === 'holds' || state === 'unavailable')) return { state: 'partly', verified: true };
  return { state: 'cant_tell', verified };
}

export const claimStateRank: Record<ClaimState, number> = { broke_later: 6, false: 5, checking: 4, cant_tell: 3, partly: 2, true: 1 };
export function worstClaimState(states: ClaimState[]): ClaimState | undefined {
  return states.reduce<ClaimState | undefined>((worst, state) => !worst || claimStateRank[state] > claimStateRank[worst] ? state : worst, undefined);
}
export const claimAlarm = (state?: ClaimState) => state === 'false' || state === 'broke_later';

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
    case 'issue.done': return `${args.issue} is done`;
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
    case 'issue.done': return `Correction: ${args.issue} isn’t done yet.`;
    case 'sentry.quiet': return `Update: Sentry ${args.issue} is still happening, so the fix isn’t holding yet. I’m looking into it.`;
    case 'unsupported': return undefined;
  }
}

// ---------------------------------------------------------------------------------------------
// Grounding: every subject the model returns must come from the text or the session.

export type ClaimContext = {
  text: string;
  repo?: string;
  prs: { repo: string; pr: number }[];
  issues: string[];
  sentryIssues: string[];
  /** The pull request the message itself was posted on, such as a comment or review on #317. */
  subject?: { repo: string; pr: number };
  relatedPrs?: { repo: string; pr: number }[];
};

/**
 * Words a quote must contain before Reno checks a state it claims. "The permissions gap is F-1464" names an issue;
 * it never says the issue is done, so checking that would raise a false alarm.
 */
const assertedBy: Partial<Record<CheckKind, RegExp>> = {
  'issue.done': /\b(?:done|close[sd]?|resolved?|fix(?:e[sd])?|complete[sd]?|finished|shipped|merged|released|landed)\b/i,
  'pr.merged': /\b(?:merged?|landed|shipped|released|live|in (?:main|master|staging|production|prod))\b/i,
  'pr.closed': /\bclose[sd]?\b/i,
  'pr.ci_passed': /\b(?:ci|checks?|pipelines?|builds?|green|pass(?:ed|es|ing)?|tests?|fix(?:e[sd])?|resolved?)\b/i,
  'pr.approved_by': /\b(?:approv\w*|lgtm|signed off|sign-off)\b/i,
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

type RawCheck = { name?: unknown; repo?: unknown; pr?: unknown; issue?: unknown; person?: unknown; terms?: unknown; what?: unknown };
type RawStatement = { quote?: unknown; meaning?: unknown; confidence?: unknown; checks?: unknown };

const str = (value: unknown, max: number) => typeof value === 'string' && value.trim() && value.length <= max ? value.trim() : undefined;
const prChecks = new Set<CheckName>(['pr.exists', 'pr.open', 'pr.merged', 'pr.closed', 'pr.ci_passed', 'pr.review_requested', 'pr.approved_by', 'pr.links_issue', 'pr.diff_contains']);

const pending = (name: CheckKind, args: CheckArgs): ClaimCheck => ({ name, args, state: 'pending', evidence: [], runs: 0, done: false });
const unavailable = (name: CheckKind, args: CheckArgs, reason: Unavailable, note?: string): ClaimCheck =>
  ({ name, args, state: 'unavailable', unavailable: reason, note, evidence: [], runs: 0, done: true });

/** Turns model output into statements. Anything not grounded in the text or session is dropped. */
export function groundStatements(raw: unknown, context: ClaimContext): Statement[] {
  const list = Array.isArray(raw) ? raw.slice(0, claimLimits.statements) as RawStatement[] : [];
  const text = normalizeText(context.text);
  const refs = textReferences(context.text);
  const knownPrs = [...refs.prs, ...context.prs, ...(context.subject ? [context.subject] : [])];
  const knownIssues = new Set([...refs.issues, ...context.issues].map((issue) => issue.toUpperCase()));
  // A Sentry issue counts only when the agent resolved it in this session or the text names it.
  const knownSentry = (id: string) => context.sentryIssues.some((known) => known.toUpperCase() === id) ||
    new RegExp(`(?:^|[^\\w-])${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^\\w-])`, 'i').test(context.text);
  const statements: Statement[] = [];
  const seenQuotes = new Set<string>();
  let total = 0;

  function resolvePr(check: RawCheck, quote: ReturnType<typeof textReferences>): { repo: string; pr: number } | 'unlinked' | 'invented' {
    const pr = typeof check.pr === 'number' && Number.isSafeInteger(check.pr) && check.pr > 0 ? check.pr : undefined;
    // "CI is green" in a comment on #317 is about #317, as long as the message names no other pull request.
    if (!pr) return context.subject && !refs.prs.length && !/#\d/.test(context.text) ? context.subject : 'unlinked';
    const cited = quote.prs.filter((known) => known.pr === pr);
    const inMessage = refs.prs.filter((known) => known.pr === pr);
    const attached = context.relatedPrs?.filter((known) => known.pr === pr) ?? [];
    const matches = cited.length ? cited : inMessage.length ? inMessage : attached.length ? attached : knownPrs.filter((known) => known.pr === pr);
    if (matches.length) {
      const aliases = quote.aliases.filter((entry) => entry.pr === pr).map((entry) => entry.repo);
      const named = matches.filter(({ repo }) => aliases.includes(repo.toLowerCase().split('/')[1]));
      // A repository nickname needs evidence of the same PR. Never infer it from the agent’s working folder.
      const candidates = cited.length ? matches : aliases.length ? named : matches;
      const repos = new Set(candidates.map(({ repo }) => repo.toLowerCase()));
      return repos.size === 1 ? candidates[0] : 'unlinked';
    }
    return refs.numbers.includes(pr) ? 'unlinked' : 'invented';
  }

  for (const item of list) {
    const quote = str(item.quote, claimLimits.quote);
    const meaning = str(item.meaning, claimLimits.meaning);
    const confidence = typeof item.confidence === 'number' ? item.confidence : 0;
    if (!quote || !meaning || confidence < claimLimits.confidence || !text.includes(normalizeText(quote))) continue;
    if (seenQuotes.has(normalizeText(quote))) continue;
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
          const args: CheckArgs = typeof target === 'object' ? { repo: target.repo, pr: target.pr } : {};
          if (target === 'invented') { invented += 1; continue; }
          if (name === 'pr.review_requested' || name === 'pr.approved_by') {
            const person = str(raw.person, 80)?.replace(/^@/, '');
            if (!person || !text.includes(normalizeText(person))) { invented += 1; continue; }
            args.person = person;
          }
          if (name === 'pr.links_issue') {
            const issue = str(raw.issue, 120)?.toUpperCase();
            if (!issue || !knownIssues.has(issue)) { invented += 1; continue; }
            args.issue = issue;
          }
          if (name === 'pr.diff_contains') {
            // Only exact code identifiers are searched: "totals_source=sql" becomes "totals_source", because the code
            // may write the value differently (totals_source: 'sql') and a literal miss would be a false alarm.
            const terms = Array.isArray(raw.terms) ? raw.terms.flatMap((term) => {
              const value = str(term, 80);
              return value && context.text.includes(value) ? (filePath.test(value) ? [value] : codeIdentifiers(value)) : [];
            }).slice(0, claimLimits.terms) : [];
            if (!terms.length) { invented += 1; continue; }
            args.terms = [...new Set(terms)];
          }
          check = target === 'unlinked' ? unavailable(name, args, 'not_linked', 'Reno couldn’t identify the repository for this pull request.') : pending(name, args);
        } else if (name === 'issue.done') {
          const issue = str(raw.issue, 120)?.toUpperCase();
          if (!issue || !knownIssues.has(issue)) { invented += 1; continue; }
          check = pending(name, { issue });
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
  if (app === 'slack' && (type === 'message' || type === 'message_edit')) return { source: 'Slack message' };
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

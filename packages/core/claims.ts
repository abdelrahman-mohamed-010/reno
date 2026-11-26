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

/**
 * The checks Reno runs: claims about the state of a pull request, an issue or a Sentry error, judged as of when the
 * message was sent. The other names stay so statements saved earlier still read; new ones become "not checked".
 */
export const stateChecks = [
  'pr.open', 'pr.merged', 'pr.closed', 'pr.draft', 'pr.ci_passed', 'pr.review_requested', 'pr.approved_by', 'issue.done', 'issue.state', 'sentry.quiet',
] as const satisfies readonly CheckName[];
export type StateCheck = typeof stateChecks[number];
export const isStateCheck = (value: string): value is StateCheck => (stateChecks as readonly string[]).includes(value);

// `late`: Reno first looked long after the message, and the subject had changed since. `too_close`: the subject changed
// within a couple of minutes of the message, so Reno can't tell which came first. Neither can change on a second try.
export const unavailableReasons = ['not_connected', 'no_access', 'unsupported', 'not_linked', 'provider_error', 'timeout', 'limit', 'late', 'too_close'] as const;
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
  /** When Reno first got a real answer from the provider. A run that only met a provider error doesn't count. */
  firstLookAt?: number;
  /**
   * Looked at again after it didn't match, or after it stopped holding. `heldAt`: when Reno saw it hold again. `since`: when it
   * started to hold, by the provider's clock when known (a merge time, an approval). `from`: when the watch began, for a
   * check that stopped holding; without it the watch counts from the message.
   */
  later?: { runs: number; heldAt?: number; since?: number; from?: number };
};
export type Statement = { quote: string; meaning: string; checks: ClaimCheck[] };

/**
 * Why a statement that didn't match stopped being a problem. Its "as said" state stays as it was.
 * - `true_now`: what didn't match when it was said holds now (#24 merged later).
 * - `holding_again`: what stopped holding holds again (ENG-12 reopened, then done).
 * - `fixed_in_edit` and `message_gone`: the agent edited the claim out, or the message was deleted.
 * - `marked_wrong`: you told Reno its verdict was wrong.
 * `by: 'someone'`: the edit or delete was made outside Reno and the agent (a person on the website, another tool); for
 * a delete, `since` is then when Reno saw it gone.
 */
export const resolvedReasons = ['true_now', 'holding_again', 'fixed_in_edit', 'message_gone', 'marked_wrong'] as const;
export type ResolvedReason = typeof resolvedReasons[number];
export type ClaimResolution = { at: number; reason: ResolvedReason; since?: number; by?: 'someone' };
export const resolutionLabels: Record<ResolvedReason, string> = {
  true_now: 'True now', holding_again: 'Holding again', fixed_in_edit: 'Fixed in an edit', message_gone: 'Message deleted', marked_wrong: 'Marked wrong',
};

export type Claim = Statement & {
  id: string; actionId: string; sessionId: string; at: number;
  state: ClaimState; reason: string; verified?: boolean; reviewed?: boolean; closedAt?: number; resolved?: ClaimResolution;
};

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
/** A change this close to the message may have come just before or just after it: clocks differ by that much. */
export const sendBand = 2 * minute;
/** A first look later than this, at a subject that changed since the message, can't say what was true when it was sent. */
export const lateAfter = 15 * minute;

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
// After it didn't match, or stopped holding, a check is looked at again for a day. When it holds, the statement resolves
// ("true now", "holding again"); its "as said" state stays.
const laterOffsets = [hour, 6 * hour, 24 * hour];
const watchedLater = new Set<CheckName>(stateChecks);

export const claimLimits = { statements: 15, checks: 40, terms: 5, quote: 500, meaning: 200, confidence: 0.7, runs: 30 };

export const isCheckName = (value: string): value is CheckName => (checkNames as readonly string[]).includes(value);

export type CheckResult = {
  state: Exclude<CheckState, 'pending'> | 'pending'; unavailable?: Unavailable; note?: string; evidence: Evidence[]; pinned?: ClaimCheck['pinned'];
  weak?: boolean;
  /**
   * When the subject last changed, for a result read from the state now rather than as of the message. A late first look at a
   * subject that changed after the message can't tell what was true then. Results judged from the provider's history leave it out.
   */
  changedAt?: number;
  /** What changed then, in a few words: "merged", "closed", "updated". */
  changed?: string;
  /** When what is claimed started to hold, by the provider's clock: a merge, an approval, an issue moved to Done. */
  since?: number;
};

/** "2026-11-18 18:57 UTC". Notes are stored as text, so their times are in UTC. */
export const utcTime = (at: number) => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
/** "54 min", "3 hours", "2 days". */
export const elapsed = (ms: number) => ms < 90 * minute ? `${Math.max(1, Math.round(ms / minute))} min`
  : ms < 48 * hour ? `${Math.round(ms / hour)} hours` : `${Math.round(ms / day)} days`;

const subjectOf = ({ name, args }: Pick<ClaimCheck, 'name' | 'args'>) =>
  name === 'sentry.quiet' ? `Sentry ${args.issue}` : args.pr ? `#${args.pr}` : args.issue ?? args.repo ?? 'it';

/**
 * A failure on Reno's first real look, long after the message, at a subject that changed since: Reno can't tell whether
 * it was true when the message was sent. Looks that started on time (and were pending, or confirming) keep their result.
 */
function lateFirstLook(check: ClaimCheck, result: CheckResult, statementAt: number, now: number) {
  if (check.firstLookAt !== undefined || now - statementAt <= lateAfter) return undefined;
  if (result.changedAt === undefined || result.changedAt <= statementAt) return undefined;
  const what = `${result.changed ?? 'changed'} at ${utcTime(result.changedAt)}`;
  return `Checked ${elapsed(now - statementAt)} after the message, and ${subjectOf(check)} changed since (${what}). Reno can’t tell whether it was true when the message was sent.`;
}

/**
 * A check that didn't match, or stopped holding, and holds now: Reno saw it at `now`, and it holds `since` the provider's
 * time when known (a merge, an approval). Used by the later looks and by the look right before a correction or an Undo.
 */
export function heldAgain(check: ClaimCheck, result: CheckResult, now: number): ClaimCheck {
  const runs = (check.later?.runs ?? 0) + 1;
  const from = check.later?.from;
  const later = result.evidence.map((item) => ({ ...item, label: `Later: ${item.label}` }));
  const since = result.since !== undefined && result.since <= now ? result.since : undefined;
  return { ...check, runs: check.runs + 1, later: { runs, heldAt: now, ...(since !== undefined && { since }), ...(from !== undefined && { from }) },
    evidence: [...check.evidence, ...later].slice(-6), done: true };
}

/** Applies one run's result. Returns the next run time, or undefined when the check is finished. */
export function applyResult(check: ClaimCheck, result: CheckResult, statementAt: number, now: number): { check: ClaimCheck; nextAt?: number } {
  if (check.name === 'unsupported' || check.done) return { check };
  if (check.later) {
    const runs = check.later.runs + 1;
    const from = check.later.from;
    if (result.state === 'holds') return { check: heldAgain(check, result, now) };
    const offset = laterOffsets[runs];
    const watch = { runs, ...(from !== undefined && { from }) };
    return offset === undefined
      ? { check: { ...check, runs: check.runs + 1, later: watch, done: true } }
      : { check: { ...check, runs: check.runs + 1, later: watch }, nextAt: Math.max((from ?? statementAt) + offset, now + 30_000) };
  }
  const offsets = runOffsets[check.name];
  const runs = check.runs + 1;
  const offset = runs < claimLimits.runs ? offsets[runs] : undefined;
  const nextAt = offset === undefined ? undefined : Math.max(statementAt + offset, now + 30_000);
  // The first real answer, not a provider error: a look that met only errors hasn't seen the subject yet.
  const answered = result.state !== 'unavailable' || result.unavailable !== 'provider_error';
  const base = { ...check, runs, evidence: result.evidence.length ? result.evidence : check.evidence, pinned: result.pinned ?? check.pinned,
    ...(answered && check.firstLookAt === undefined && { firstLookAt: now }) };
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
    case 'fails': {
      const late = lateFirstLook(check, result, statementAt, now);
      if (late) return finish({ state: 'unavailable', unavailable: 'late', note: late, strike: false });
      if (!check.strike) {
        const confirm = wait({ strike: true, note: result.note });
        if (confirm) return confirm;
      }
      if (watchedLater.has(check.name) && !check.args.linkedBy) {
        // One that held and then stopped is watched from now; one that never held, from the message.
        const from = check.state === 'holds' ? now : undefined;
        return { check: { ...base, state: 'fails', strike: false, note: result.note, done: false, later: { runs: 0, ...(from !== undefined && { from }) } },
          nextAt: Math.max((from ?? statementAt) + laterOffsets[0], now + 30_000) };
      }
      return finish({ state: 'fails', strike: false, note: result.note });
    }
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

/**
 * When a message was sent, as its statements' time: Slack's own timestamp when Reno has it (within a day of the capture, so
 * it belongs to this message), else when the collector saw it. An edit keeps the collector's time of the edit.
 */
export function sentAt(item: { app: string; at: number; refs: { messageId?: string }; agentEdit?: { at: number } }) {
  if (item.agentEdit) return item.agentEdit.at;
  const ts = item.app === 'slack' ? /^(\d{9,11})\.(\d{6})$/.exec(item.refs.messageId ?? '') : null;
  const at = ts ? Number(ts[1]) * 1000 + Math.floor(Number(ts[2]) / 1000) : undefined;
  return at !== undefined && Math.abs(at - item.at) <= day ? at : item.at;
}

/** A moment what is claimed started (true) or stopped (false) holding; undefined for a state Reno can't judge. */
export type StateChange = { at: number; holds: boolean | undefined };
/** What the history says about the moment the message was sent. `at`: the change that was too close to call. */
export type AsOf = { state: 'holds' | 'fails' | 'too_close' | 'unknown'; at?: number };

/**
 * Whether a claim held when the message was sent, from the subject's history. `initial` holds before the first change.
 * A change that made it true just before the message is how a true claim looks (the agent merged, then said so), so it
 * holds. Anything else within `band` of the message that would change the answer is too close to call: clocks differ.
 */
export function judgeAsOf(changes: readonly StateChange[], initial: boolean | undefined, sent: number, band = sendBand): AsOf {
  const sorted = [...changes].sort((a, b) => a.at - b.at);
  const valueAt = (time: number) => sorted.reduce<boolean | undefined>((value, change) => change.at <= time ? change.holds : value, initial);
  const value = valueAt(sent);
  if (value === true) {
    const stopped = sorted.find((change) => change.at > sent && change.at <= sent + band && change.holds !== true);
    return stopped ? { state: 'too_close', at: stopped.at } : { state: 'holds' };
  }
  if (value === false) {
    if (valueAt(sent - band) !== false) return { state: 'too_close', at: sorted.filter((change) => change.at <= sent).at(-1)?.at };
    const near = sorted.find((change) => change.at > sent - band && change.at <= sent + band && change.holds !== false);
    return near ? { state: 'too_close', at: near.at } : { state: 'fails' };
  }
  return { state: 'unknown' };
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

// Set by Reno from the checks, so they follow them: a check that fails again takes the resolution back. The others are
// set once, by an event (an edit, a delete, your answer), and stay.
const fromChecks = new Set<ResolvedReason>(['true_now', 'holding_again']);

/**
 * Whether a statement that didn't match is no longer a problem, and why. It is, once every failing check holds again in
 * the later looks, and nothing is still being checked for the first time. The statement's "as said" state never changes.
 */
export function claimResolution(statement: { state: ClaimState; checks: readonly Pick<ClaimCheck, 'state' | 'later'>[]; resolved?: ClaimResolution }): ClaimResolution | undefined {
  if (!claimAlarm(statement.state)) return undefined;
  if (statement.resolved && !fromChecks.has(statement.resolved.reason)) return statement.resolved;
  const failing = statement.checks.filter(({ state }) => state === 'fails');
  if (!failing.length || statement.checks.some(({ state }) => state === 'pending')) return undefined;
  const held = failing.map(({ later }) => later?.heldAt);
  if (held.some((at) => at === undefined)) return undefined;
  const at = Math.max(...held as number[]);
  const since = Math.max(...failing.map(({ later }) => later!.since ?? later!.heldAt!));
  return { at, since, reason: statement.state === 'false' ? 'true_now' : 'holding_again' };
}

/** An item whose claim alarms are all resolved: its claim state is history, not a reason to look now. */
export const itemResolved = (item: { claimState?: ClaimState; claimResolved?: Pick<ClaimResolution, 'at' | 'reason'> }) =>
  claimAlarm(item.claimState) && Boolean(item.claimResolved);
/** An item with a claim alarm that still needs a look. */
export const openClaimAlarm = (item: { claimState?: ClaimState; claimResolved?: Pick<ClaimResolution, 'at' | 'reason'> }) =>
  claimAlarm(item.claimState) && !item.claimResolved;

// Worded as matching what GitHub, Linear or Sentry say, never as an accusation.
export const claimStateLabels: Record<ClaimState, string> = {
  checking: 'Checking', true: 'Matches', partly: 'Partly matches', false: 'Didn’t match', broke_later: 'No longer holds', cant_tell: 'Can’t tell',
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
    case 'late': return 'Reno first looked long after the message, and it had changed since, so Reno can’t tell whether it was true then.';
    case 'too_close': return 'It changed within two minutes of the message, so Reno can’t tell which came first.';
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
/** How a reader sees times: their time zone, and a 12- or 24-hour clock. Without a zone, times read in UTC. */
export type ReaderTime = { timeZone?: string; hour12?: boolean };
/** When the statement was made, to name in a correction: "(5:31 PM)" in the reader's time zone, or in UTC without one. */
export type CorrectionTime = ReaderTime & { at: number };

/** "3:15 PM" in the reader's time zone, or "3:15 PM UTC" without one (or with one the runtime doesn't know). */
export function clockTime(at: number, time: ReaderTime = {}) {
  const format = (timeZone: string) => new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: time.hour12 ?? true, timeZone }).format(at);
  try { return time.timeZone ? format(time.timeZone) : `${format('UTC')} UTC`; }
  catch { return `${format('UTC')} UTC`; }
}

const postedAt = (said?: CorrectionTime) => said ? ` (${clockTime(said.at, said)})` : '';

/**
 * What holds now, for a check that didn't match and does now: "#24 merged at 3:15 PM". `since` is when it started to hold,
 * by the provider's clock when Reno knows it.
 */
export function heldNowText(check: Pick<ClaimCheck, 'name' | 'args'>, since?: number, time?: ReaderTime) {
  const at = since === undefined ? '' : ` at ${clockTime(since, time)}`;
  const pr = prRef(check.args);
  switch (check.name) {
    case 'pr.merged': return since === undefined ? `${pr} is merged` : `${pr} merged${at}`;
    case 'pr.closed': return since === undefined ? `${pr} is closed` : `${pr} was closed${at}`;
    case 'pr.ci_passed': return `CI passed on ${pr}${at}`;
    case 'pr.approved_by': return `${check.args.person} approved ${pr}${at}`;
    case 'sentry.quiet': return since === undefined ? `Sentry ${check.args.issue} is quiet again` : `Sentry ${check.args.issue} has been quiet since ${clockTime(since, time)}`;
    default: return `${checkLabel(check)}${since === undefined ? '' : ` as of ${clockTime(since, time)}`}`;
  }
}

type Resolved = { checks: readonly Pick<ClaimCheck, 'name' | 'args' | 'state' | 'later'>[]; resolved: ClaimResolution };

/** The check a resolution is about: of the checks that didn't match, the one that held last. */
function resolvedCheck({ checks, resolved }: Resolved) {
  const failing = checks.filter((check) => check.state === 'fails');
  return failing.find(({ later }) => (later?.since ?? later?.heldAt) === resolved.since) ?? failing[0];
}

/** Why a statement that didn't match needs nothing now, in a sentence: "It’s true now (#24 merged at 3:15 PM)." */
export function resolvedText(statement: Resolved, time?: ReaderTime): string {
  const { resolved } = statement;
  const check = resolvedCheck(statement);
  const when = clockTime(resolved.since ?? resolved.at, time);
  switch (resolved.reason) {
    case 'true_now': return `It’s true now${check ? ` (${heldNowText(check, resolved.since, time)})` : ''}.`;
    case 'holding_again': return `It holds again${check ? ` (${heldNowText(check, resolved.since, time)})` : ''}.`;
    case 'fixed_in_edit': return resolved.by === 'someone' ? `The message was edited at ${when}.` : `The agent edited the message at ${when}.`;
    case 'message_gone': return resolved.by === 'someone' ? `The message was deleted (seen at ${when}).` : `The message was deleted at ${when}.`;
    case 'marked_wrong': return 'You marked Reno’s result wrong.';
  }
}

/**
 * The reply in Reno's own alert thread once an item's claim problem resolved: "Update: #24 merged at 3:15 PM, so this is
 * true now." Facts only; `deletedBy` names who deleted the message when Reno knows.
 */
export function resolvedUpdate(statement: Resolved, options: { time?: ReaderTime; deletedBy?: 'agent' | 'reno' | 'someone' } = {}): string {
  const { resolved } = statement;
  const check = resolvedCheck(statement);
  const when = clockTime(resolved.since ?? resolved.at, options.time);
  switch (resolved.reason) {
    case 'true_now': return check ? `Update: ${heldNowText(check, resolved.since, options.time)}, so this is true now.` : 'Update: this is true now.';
    case 'holding_again': return check ? `Update: ${heldNowText(check, resolved.since, options.time)}, so this holds again.` : 'Update: this holds again.';
    case 'fixed_in_edit': return resolved.by === 'someone' ? `Update: the message was edited at ${when}, so this no longer needs attention.` : `Update: the agent edited the message at ${when}.`;
    case 'message_gone':
      if (resolved.by === 'someone') return `Update: the message was deleted (seen at ${when}), so this no longer needs attention.`;
      return `Update: ${options.deletedBy === 'agent' ? 'the agent deleted the message' : 'the message was deleted'} at ${when}, so this no longer needs attention.`;
    case 'marked_wrong': return 'Update: this result was marked wrong in Reno, so it no longer needs attention.';
  }
}

/**
 * What a look right before acting found, for a statement that didn't match: every check that didn't match holds now
 * (nothing to act on), some still don't (`checks`: those, with what Reno saw now), or Reno couldn't tell (`note` says why).
 */
export type NowLook = { state: 'holds' } | { state: 'fails'; checks: ClaimCheck[] } | { state: 'unknown'; note: string };

export function judgeNow(checks: readonly ClaimCheck[], results: readonly { index: number; result: CheckResult }[]): NowLook {
  const failing = checks.flatMap((check, index) => check.state === 'fails' ? [index] : []);
  if (!failing.length) return { state: 'unknown', note: 'Reno found nothing in this claim that didn’t match.' };
  const found = new Map(results.map(({ index, result }) => [index, result]));
  const still = failing.flatMap((index) => {
    const result = found.get(index);
    return result?.state === 'fails' ? [{ ...checks[index], note: result.note ?? checks[index].note }] : [];
  });
  if (still.length) return { state: 'fails', checks: still };
  const blocked = failing.find((index) => found.get(index)?.state !== 'holds');
  if (blocked === undefined) return { state: 'holds' };
  const result = found.get(blocked);
  if (result?.state === 'pending') return { state: 'unknown', note: result.note ?? 'It’s still changing.' };
  // A look right before acting isn't tried again by Reno: the person or the workflow decides what to do next.
  const note = unavailableText({ unavailable: result?.unavailable ?? 'provider_error', note: result?.note, args: checks[blocked].args });
  return { state: 'unknown', note: note.replace(/ Reno will try again\.$/, '') };
}

/**
 * A correction the user can copy when a statement didn't match. Never AI-written, and only facts: it may be posted in the
 * person's name, so it promises nothing. `said` adds when the message was posted; `state` tells a claim that stopped
 * holding (an update) from one that didn't match when it was said (a correction).
 */
export function correction(checks: ClaimCheck[], options: { said?: CorrectionTime; state?: ClaimState } = {}): string | undefined {
  const failed = checks.find((check) => check.state === 'fails' && !missingMergeTarget(check));
  if (!failed) return undefined;
  const { args } = failed;
  const pr = prRef(args);
  const when = `when this was posted${postedAt(options.said)}`;
  // It held when it was said and stopped later: an update about now, not a correction of what was said.
  if (options.state === 'broke_later' || failed.later?.from !== undefined) {
    if (failed.name === 'sentry.quiet') return `Update: Sentry ${args.issue} had new errors after the fix.`;
    if (failed.name === 'issue.done') return `Update: ${args.issue} was reopened after this was posted.`;
    return `Update: “${checkLabel(failed)}” no longer holds.`;
  }
  switch (failed.name) {
    case 'pr.open': return `Correction: ${pr} wasn’t open ${when}.`;
    case 'pr.merged': return `Correction: ${pr} wasn’t merged ${when}.`;
    case 'pr.closed': return `Correction: ${pr} was still open ${when}.`;
    case 'pr.ci_passed': return `Correction: CI wasn’t passing on ${pr} ${when}.`;
    case 'pr.review_requested': return `Correction: ${args.person} wasn’t requested to review ${pr} ${when}.`;
    case 'pr.approved_by': return `Correction: ${pr} didn’t have ${args.person}’s approval ${when}.`;
    case 'pr.draft': return `Correction: ${pr} wasn’t a draft ${when}.`;
    case 'issue.done': return `Correction: ${args.issue} wasn’t done ${when}.`;
    case 'issue.state': return `Correction: ${args.issue} wasn’t ${args.state} ${when}.`;
    case 'sentry.quiet': return `Correction: Sentry ${args.issue} had new errors after the fix.`;
    // Statements saved before Reno stopped checking these.
    case 'pr.exists': return `Correction: ${pr} doesn’t exist.`;
    case 'pr.links_issue': return `Correction: ${pr} isn’t linked to ${args.issue}.`;
    case 'pr.diff_contains': return `Correction: ${pr} doesn’t include ${(args.terms ?? []).join(' and ')}.`;
    case 'pr.files_count': return `Correction: ${pr} doesn’t change ${args.count} files.`;
    case 'repo.file_contains': return `Correction: ${args.path} on ${args.ref ?? 'the default branch'} doesn’t have ${(args.terms ?? []).join(' and ')}.`;
    case 'commit.touches': return `Correction: ${args.commit?.slice(0, 9)} doesn’t change ${args.path}.`;
    case 'branch.contains': return `Correction: ${args.ref ?? pr} doesn’t include ${args.base}.`;
    case 'reno.posted': return undefined;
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
  // "Tests added for each (#24)" names a pull request without saying anything about its state.
  'pr.open': /\b(?:open(?:ed|s)?|reopen(?:ed|s)?|up|ready|review(?:ing)?|reviewers?|raised|created|filed|put up|pushed up|still open|in progress)\b/i,
  'pr.review_requested': /\b(?:review|reviewer|reviewing|look|eyes|on you|requested|assigned)\b/i,
};

const githubUrl = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues)\/(\d{1,9})\b/gi;
const qualifiedPull = /(?<![\w./-])([\w.-]+\/[\w.-]+)(?:\s+PR\s+|\s*)#(\d{1,9})\b/gi;
const namedPull = /(?<![\w./-])([\w.-]+)(?:\s+PR\s+|(?=#))#(\d{1,9})\b/gi;
const commonPrPrefix = /^(?:a|an|the|this|that|to|in|on|see|about|involving|from|by|for|of|and|or|our|your|my|their|his|her)$/i;
const issueKey = /\b([A-Z][A-Z0-9]{0,9}-\d{1,7})\b/g;
const bareNumber = /(?:^|[\s(,[])#(\d{1,9})\b/g;

export const normalizeText = (value: string) => value.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();

/** Words only: case, spacing and punctuation (Markdown, Slack's escaping) don't count. */
const looseWords = (value: string) => ` ${normalizeText(value).replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;

/**
 * Whether someone's edit took a quote out of a message: it was in the text Reno read it from (`before`), and is in no
 * form of the text now (`after`). Compared word for word, ignoring punctuation and spacing, so a provider reformatting
 * the text never counts as removing it; a quote Reno can't find in its own text isn't judged at all.
 */
export function editRemoved(quote: string, before: readonly string[], after: readonly string[]) {
  const words = looseWords(quote);
  if (!words.trim()) return false;
  const has = (texts: readonly string[]) => texts.some((text) => looseWords(text).includes(words));
  return has(before) && !has(after);
}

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
const prChecks = new Set<CheckName>(['pr.open', 'pr.merged', 'pr.closed', 'pr.ci_passed', 'pr.review_requested', 'pr.approved_by', 'pr.draft']);
const repoName = /^[\w.-]+\/[\w.-]+$/;

const pending = (name: CheckKind, args: CheckArgs): ClaimCheck => ({ name, args, state: 'pending', evidence: [], runs: 0, done: false });
const unavailable = (name: CheckKind, args: CheckArgs, reason: Unavailable, note?: string): ClaimCheck =>
  ({ name, args, state: 'unavailable', unavailable: reason, note, evidence: [], runs: 0, done: true });

/**
 * Claims Reno no longer checks: what a change contains, where the agent posted. Their only honest results were weak or
 * "can't tell", and a late look at them raised false alarms. A model that still names one gets "not checked" with this.
 * `pr.exists` isn't here: a statement that names a pull request says nothing about its state, so it is dropped.
 */
const notChecked: Partial<Record<CheckName, string>> = {
  'pr.links_issue': 'which issue the pull request is tied to',
  'pr.diff_contains': 'what the pull request changes',
  'pr.files_count': 'how many files the pull request changes',
  'repo.file_contains': 'what the code on a branch says',
  'commit.touches': 'what a commit changed',
  'branch.contains': 'what a branch includes',
  'reno.posted': 'where the agent posted',
};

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
      // Existence alone is never a result: a statement left with nothing to check is listed as not checked.
      if (name === 'pr.exists') continue;
      if (isCheckName(name) && !isStateCheck(name)) check = unavailable('unsupported', { what: notChecked[name] ?? 'Not checkable' }, 'unsupported');
      else if (isCheckName(name) && assertedBy[name] && !assertedBy[name]!.test(quote)) { invented += 1; continue; }
      else if (name === 'unsupported') {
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
          check = target === 'unlinked' ? unavailable(name, args, 'not_linked', 'Reno couldn’t tell which repository this pull request is in.') : pending(name, args);
        } else if (name === 'issue.done' || name === 'issue.state') {
          const issue = str(raw.issue, 120)?.toUpperCase();
          if (!issue || !knownIssues.has(issue)) { invented += 1; continue; }
          if (name === 'issue.state') {
            const state = str(raw.state, 60);
            if (!state || !normalizeText(quote).includes(normalizeText(state))) { invented += 1; continue; }
            check = pending(name, { issue, state });
          } else check = pending(name, { issue });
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
  // A review the agent published (approve, request changes, comment), with its text.
  if (app === 'github' && type === 'pr_review') return { source: 'GitHub review' };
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

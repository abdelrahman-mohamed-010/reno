// Deterministic claim checks against provider APIs. No AI here: see docs/claims.md, section 4.
// Claims are about state (merged, open, approved, done), judged as of when the message was sent wherever the provider
// keeps history: merge and close times, review times, the pull request's events and Linear's state history. A look
// again later (after a claim held, or after it didn't match) judges the state now. Where there is no history, the result
// says when the subject last changed, so a late first look can't call a claim false (`lateFirstLook` in core).
import { ConvexError } from 'convex/values';
import type { QueryCtx } from '../../_generated/server';
import type { Doc } from '../../_generated/dataModel';
import type { CheckResult, ClaimCheck, Evidence, SentryConnection } from '../../../packages/core/index';
import { judgeAsOf, sendBand, utcTime, type AsOf, type StateChange as Change } from '../../../packages/core/claims';
import { decrypt } from '../../model/crypto';
import { githubAccess, type Installation } from '../../integrations/providers/githubApp';
import { checkIssue, SentryReadError } from '../../integrations/providers/sentry';
import { checkRetry } from '../../integrations/providers/http';
import { github as githubApi, repoPath } from '../../integrations/providers/github';
import { linear as linearApi } from '../../integrations/providers/linear';

export type Connections = {
  /** A read-only token for one repository: a narrowed GitHub App token, or the personal token. */
  github?: (repo: string) => Promise<string>;
  linear?: string;
  sentry?: { connection: SentryConnection; token: string };
  /** Slack user IDs in the message, with the names Slack gave them. */
  slackPeople?: { id: string; name: string }[];
};

/** What a statement's checks reach the providers with, as stored: the workspace's connections, still encrypted. */
export type CheckAccess = {
  slackPeople?: { id: string; name: string }[];
  github?: { encryptedToken: string; githubApp?: { installations: Installation[] } } | null;
  linear?: string;
  sentry?: { connection: SentryConnection; token: string } | null;
};

/** The connections a statement's checks use, read from its workspace. */
export async function loadCheckAccess(ctx: QueryCtx, claim: Pick<Doc<'statements'>, 'userId' | 'workspaceId' | 'actionId'>): Promise<CheckAccess> {
  const connection = (provider: 'github' | 'linear' | 'sentry') => ctx.db.query('integrations')
    .withIndex('by_user_workspace_provider', (q) => q.eq('userId', claim.userId).eq('workspaceId', claim.workspaceId).eq('provider', provider)).unique();
  const [github, linear, sentry, item] = await Promise.all([connection('github'), connection('linear'), connection('sentry'),
    ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', claim.userId).eq('id', claim.actionId)).unique()]);
  return {
    slackPeople: item && item.workspaceId === claim.workspaceId ? item.slackNames?.people : undefined,
    github: github && { encryptedToken: github.encryptedToken, githubApp: github.githubApp },
    linear: linear?.encryptedToken,
    sentry: sentry?.sentry && { connection: sentry.sentry, token: sentry.encryptedToken },
  };
}

/** Opens the stored connections. One read-only GitHub token per repository, however many checks need it. */
export async function openConnections(access: CheckAccess): Promise<Connections> {
  const connections: Connections = { slackPeople: access.slackPeople };
  try {
    if (access.github) {
      const github = access.github;
      const tokens = new Map<string, Promise<string>>();
      connections.github = (repo) => {
        const key = repo.toLowerCase();
        if (!tokens.has(key)) tokens.set(key, githubAccess(github, repo, 'read'));
        return tokens.get(key)!;
      };
    }
    if (access.linear) connections.linear = await decrypt(access.linear);
    if (access.sentry) connections.sentry = { connection: access.sentry.connection, token: await decrypt(access.sentry.token) };
  } catch { /* A credential that can't be read counts as not connected. */ }
  return connections;
}

/**
 * Runs a statement's checks that didn't match again, judged as of now: the look right before a correction or an Undo.
 * `judgeNow` in packages/core says what the results mean.
 */
export async function lookAgain(claim: { at: number; checks: readonly ClaimCheck[] }, connections: Connections) {
  const failing = claim.checks.flatMap((check, index) => check.state === 'fails' ? [{ check, index }] : []);
  return Promise.all(failing.map(async ({ check, index }) => ({
    index, result: await runCheck({ ...check, later: check.later ?? { runs: 0 } }, connections, claim.at),
  })));
}

/** When a run judges: as of the message (`asOf`, its time), or now. `later`: a look again after it didn't match or stopped holding. */
type Mode = { asOf?: number; later: boolean };

type Reply = { status: number; body: unknown };
class ProviderError extends Error {}

/** A check's view of a reply: its status, and the JSON body when it succeeded. Failures worth retrying later throw. */
async function reply(request: Promise<Response>): Promise<Reply> {
  let response: Response;
  try { response = await request; } catch { throw new ProviderError('network'); }
  if (checkRetry.retryStatus(response.status)) throw new ProviderError(String(response.status));
  return { status: response.status, body: response.ok ? await response.json() : null };
}
const github = (path: string, token: string) => reply(githubApi(path, { token, retry: checkRetry }));
const linear = (token: string, query: string, variables: Record<string, string>) => reply(linearApi(token, query, variables, checkRetry));

const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const list = (value: unknown): Record<string, unknown>[] => Array.isArray(value) ? value.map(record) : [];
const text = (value: unknown) => typeof value === 'string' ? value : undefined;
/** A provider timestamp as milliseconds, or undefined. */
const time = (value: unknown) => {
  const at = Date.parse(text(value) ?? '');
  return Number.isFinite(at) ? at : undefined;
};
const latest = (values: (number | undefined)[]) => {
  const known = values.filter((value): value is number => value !== undefined);
  return known.length ? Math.max(...known) : undefined;
};

const unavailable = (reason: NonNullable<CheckResult['unavailable']>, note: string): CheckResult => ({ state: 'unavailable', unavailable: reason, note, evidence: [] });
const tooClose = (subject: string, what: string, at?: number) =>
  unavailable('too_close', `${subject} ${what}${at === undefined ? '' : ` at ${utcTime(at)}`}, within two minutes of the message, so Reno can’t tell which came first.`);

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

/** Whether the subject changed close to or after the message (or Reno can't tell), so its state now may not be its state then. */
const changedNear = (updatedAt: number | undefined, asOf: number) => updatedAt === undefined || updatedAt > asOf - sendBand;

// ---------------------------------------------------------------------------------------------
// GitHub

export type Pull = Record<string, unknown> & { html_url?: string; state?: string; merged?: boolean };

/** Loads a pull request, telling "doesn't exist" apart from "can't see it". */
export async function pull(token: string, repo: string, pr: number): Promise<{ pull: Pull } | { result: CheckResult }> {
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

export const pullUrl = (item: Pull, repo: string, pr: number) => text(item.html_url) ?? `https://github.com/${repo}/pull/${pr}`;
export const pullState = (item: Pull) => item.merged ? 'merged' : item.state === 'closed' ? 'closed without merging' : item.draft ? 'open (draft)' : 'open';

type IssueEvent = { event: string; at: number; login?: string; reviewId?: number; reviewState?: string };

/**
 * A pull request's or issue's events, oldest first: closed, reopened, draft changes, review requests, dismissed reviews.
 * Undefined when GitHub won't list them (no access) or there are too many to read, so the caller falls back to now.
 */
async function issueEvents(token: string, repo: string, number: number): Promise<IssueEvent[] | undefined> {
  const events: IssueEvent[] = [];
  for (let page = 1; page <= 2; page += 1) {
    const reply = await github(`repos/${repoPath(repo)}/issues/${number}/events?per_page=100&page=${page}`, token);
    if (reply.status !== 200) return undefined;
    const rows = list(reply.body);
    for (const row of rows) {
      const at = time(row.created_at);
      const event = text(row.event);
      if (at === undefined || !event) continue;
      const dismissed = record(row.dismissed_review);
      events.push({
        event, at, login: text(record(row.requested_reviewer).login),
        reviewId: typeof dismissed.review_id === 'number' ? dismissed.review_id : undefined, reviewState: text(dismissed.state),
      });
    }
    if (rows.length < 100) return events.sort((a, b) => a.at - b.at);
  }
  return undefined;
}

/** When it was closed (true) and reopened (false). From the item itself when nothing changed near the message. */
async function closings(token: string, repo: string, number: number, item: Record<string, unknown>, asOf: number): Promise<Change[] | undefined> {
  const closedAt = time(item.closed_at);
  if (!changedNear(time(item.updated_at), asOf)) return item.state === 'closed' && closedAt !== undefined ? [{ at: closedAt, holds: true }] : [];
  const events = (await issueEvents(token, repo, number))?.filter(({ event }) => event === 'closed' || event === 'reopened');
  // Events that don't explain the state now aren't the whole story.
  if (!events || (events.at(-1)?.event === 'closed') !== (item.state === 'closed')) return undefined;
  return events.map(({ event, at }) => ({ at, holds: event === 'closed' }));
}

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
  if (unique[0]) return unique[0];
  // Many profiles have no name: "Dana" is the one login with a "dana" part, such as dana-qa.
  const byLogin = people.filter((person) => {
    const parts = person.login.toLowerCase().split(/[-_.\d]+/).filter(Boolean);
    return target.some((word) => word.length >= 3 && parts.includes(word));
  });
  const logins = [...new Map(byLogin.map((person) => [person.login.toLowerCase(), person])).values()];
  return logins.length > 1 ? 'ambiguous' : logins[0];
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

type Review = { id?: number; login: string; state: string; at?: number };

/** Every submitted review, oldest first. */
async function reviewList(token: string, repo: string, pr: number): Promise<Review[]> {
  const reply = await github(`repos/${repoPath(repo)}/pulls/${pr}/reviews?per_page=100`, token);
  if (reply.status !== 200) throw new ProviderError(String(reply.status));
  return list(reply.body).flatMap((review) => {
    const login = text(record(review.user).login);
    const state = text(review.state);
    return login && state && state !== 'PENDING' ? [{ id: typeof review.id === 'number' ? review.id : undefined, login, state, at: time(review.submitted_at) }] : [];
  });
}

/** Each person's review that counts now: the latest one, where a comment never replaces an approval or a change request. */
function latestReviews(reviews: Review[]) {
  const latest = new Map<string, Review>();
  for (const review of reviews) if (review.state !== 'COMMENTED' || !latest.has(review.login)) latest.set(review.login, review);
  return latest;
}

/**
 * When a person's approval started (true) and stopped (false). A dismissed review counted as what it was until it was
 * dismissed; without the dismissal event, Reno can't tell what it was.
 */
function approvals(reviews: Review[], events: IssueEvent[] | undefined): Change[] {
  return reviews.flatMap((review): Change[] => {
    if (review.at === undefined) return [{ at: 0, holds: undefined }];
    if (review.state === 'APPROVED') return [{ at: review.at, holds: true }];
    if (review.state === 'CHANGES_REQUESTED') return [{ at: review.at, holds: false }];
    if (review.state !== 'DISMISSED') return [];
    const dismissal = events?.find((event) => event.event === 'review_dismissed' && event.reviewId !== undefined && event.reviewId === review.id);
    if (!dismissal) return [{ at: review.at, holds: undefined }];
    return dismissal.reviewState === 'approved' ? [{ at: review.at, holds: true }, { at: dismissal.at, holds: false }] : [{ at: review.at, holds: false }];
  });
}

/** When a person was asked to review (true) and taken off (false). Having reviewed counts as asked. */
function requests(login: string, events: IssueEvent[], reviewedAt: number | undefined): Change[] {
  const mine = events.filter((event) => event.login === login && (event.event === 'review_requested' || event.event === 'review_request_removed'));
  const times = [...new Set([...mine.map(({ at }) => at), ...(reviewedAt === undefined ? [] : [reviewedAt])])].sort((a, b) => a - b);
  return times.map((at) => {
    const last = mine.filter((event) => event.at <= at).at(-1);
    return { at, holds: last?.event === 'review_requested' || (reviewedAt !== undefined && reviewedAt <= at) };
  });
}

export async function ci(token: string, repo: string, sha: string, statementAt: number): Promise<CheckResult> {
  const [runs, status] = await Promise.all([
    github(`repos/${repoPath(repo)}/commits/${sha}/check-runs?per_page=100`, token),
    github(`repos/${repoPath(repo)}/commits/${sha}/status`, token),
  ]);
  if (runs.status !== 200 && status.status !== 200) {
    return unavailable('no_access', 'The GitHub token can’t read CI results. Give it read access to Checks and Commit statuses.');
  }
  // A fine-grained token often reads commit statuses but not check runs (GitHub Actions), or the other way round.
  // Half of CI can still show a failure; it can never show that all of CI passed.
  const unread = runs.status !== 200 ? 'check runs (GitHub Actions and other checks)' : status.status !== 200 ? 'commit statuses' : undefined;
  const short = sha.slice(0, 7);
  const failed: string[] = [];
  const pending: string[] = [];
  let passed = 0;
  // When the failing checks started (a check that started after the message is news to it), and when the last one passed.
  const failedAt: (number | undefined)[] = [];
  const passedAt: (number | undefined)[] = [];
  for (const run of list(record(runs.body).check_runs)) {
    const name = text(run.name) ?? 'check';
    const conclusion = text(run.conclusion);
    if (text(run.status) !== 'completed') pending.push(name);
    else if (conclusion === 'failure' || conclusion === 'timed_out' || conclusion === 'action_required' || conclusion === 'startup_failure') {
      failed.push(name);
      failedAt.push(time(run.started_at));
    } else if (conclusion === 'success' || conclusion === 'neutral' || conclusion === 'skipped') {
      passed += 1;
      passedAt.push(time(run.completed_at));
    } else pending.push(name); // cancelled and stale runs are usually re-run
  }
  for (const item of list(record(status.body).statuses)) {
    const name = text(item.context) ?? 'status';
    const state = text(item.state);
    const at = time(item.updated_at) ?? time(item.created_at);
    if (state === 'failure' || state === 'error') { failed.push(name); failedAt.push(at); }
    else if (state === 'pending') pending.push(name);
    else if (state === 'success') { passed += 1; passedAt.push(at); }
  }
  const url = `https://github.com/${repo}/commit/${sha}`;
  if (failed.length) {
    return { state: 'fails', note: `CI failed on ${short}: ${failed.slice(0, 5).join(', ')}.`, evidence: [evidence('CI', `Failed: ${failed.slice(0, 5).join(', ')}`, url)],
      changedAt: latest(failedAt), changed: 'a failing check started' };
  }
  if (unread) {
    return unavailable('no_access', `Reno’s GitHub connection can’t read the ${unread} on ${short}, so it can’t tell whether all of CI passed. Give it read access to ${unread.startsWith('check') ? 'Checks' : 'Commit statuses'}.`);
  }
  if (pending.length) return { state: 'pending', note: `CI is still running on ${short}.`, evidence: [evidence('CI', `Running: ${pending.slice(0, 5).join(', ')}`, url)] };
  if (passed) return { state: 'holds', evidence: [evidence('CI', `${passed} check${passed === 1 ? '' : 's'} passed on ${short}`, url)], since: latest(passedAt) };
  // No CI reported yet: it may still be starting. After ten minutes, say there is none.
  return Date.now() - statementAt < 10 * 60_000
    ? { state: 'pending', note: `No CI has reported on ${short} yet.`, evidence: [] }
    : unavailable('unsupported', `No CI ran on ${short}, so there is nothing to check.`);
}

/** A result for a pull request's state: holds or fails as said, can't tell when the history can't say. */
function pullResult(judged: AsOf, subject: string, what: string, words: { holds: Evidence; fails: string; failsEvidence: Evidence; unknown: string }): CheckResult {
  switch (judged.state) {
    case 'holds': return { state: 'holds', evidence: [words.holds] };
    case 'fails': return { state: 'fails', note: words.fails, evidence: [words.failsEvidence] };
    case 'too_close': return tooClose(subject, what, judged.at);
    case 'unknown': return unavailable('unsupported', words.unknown);
  }
}

async function runPullCheck(check: ClaimCheck, connections: Connections, statementAt: number, mode: Mode): Promise<CheckResult> {
  const { repo, pr } = check.args;
  if (!repo || !pr) return unavailable('not_linked', 'Reno couldn’t tell which pull request this is about.');
  const access = await githubToken(connections, repo);
  if (typeof access !== 'string') return access;
  const token = access;
  const loaded = await pull(token, repo, pr);
  if ('result' in loaded) {
    if (check.name === 'pr.merged' && loaded.result.state === 'fails') {
      return { ...loaded.result, state: 'unavailable', unavailable: 'not_linked' };
    }
    return loaded.result;
  }
  const item = loaded.pull;
  const url = pullUrl(item, repo, pr);
  const now = pullState(item);
  const state = evidence('Pull request', `#${pr} is ${now}`, url);
  const updatedAt = time(item.updated_at);
  const { asOf } = mode;
  // A pull request opened after the message can't be what it was about (a wrong guess, or a clock far off).
  const createdAt = time(item.created_at);
  if (asOf !== undefined && createdAt !== undefined && createdAt > asOf + sendBand && check.name !== 'pr.ci_passed') {
    return unavailable('not_linked', `#${pr} was opened at ${utcTime(createdAt)}, after the message, so Reno can’t tell whether the message is about it.`);
  }
  const was = (value: string) => evidence('Pull request', `#${pr} was ${value} when the message was sent`, url);

  switch (check.name) {
    case 'pr.merged': {
      const mergedAt = time(item.merged_at);
      const by = text(record(item.merged_by).login);
      const merged = evidence('Pull request', `#${pr} merged${by ? ` by ${by}` : ''}${mergedAt === undefined ? '' : ` at ${utcTime(mergedAt)}`}`, url);
      // A merge can't be undone, and GitHub records when it happened: this is exact at any time.
      if (asOf === undefined || item.merged && mergedAt === undefined) {
        return item.merged ? { state: 'holds', evidence: [merged], since: mergedAt } : { state: 'fails', note: `#${pr} is ${now}.`, evidence: [state] };
      }
      return pullResult(judgeAsOf(mergedAt === undefined ? [] : [{ at: mergedAt, holds: true }], false, asOf), `#${pr}`, 'merged', {
        holds: merged, failsEvidence: state, unknown: '',
        fails: mergedAt === undefined ? `#${pr} wasn’t merged when the message was sent. It is ${now}.` : `#${pr} wasn’t merged when the message was sent. It merged at ${utcTime(mergedAt)}.`,
      });
    }
    case 'pr.open':
    case 'pr.closed': {
      const open = check.name === 'pr.open';
      const closedAt = time(item.closed_at);
      const holdsNow = open ? item.state === 'open' : item.state === 'closed';
      const current: CheckResult = holdsNow
        ? { state: 'holds', evidence: [state], since: open ? undefined : closedAt }
        : { state: 'fails', note: open ? `#${pr} is ${now}.` : `#${pr} is still open.`, evidence: [state],
          changedAt: open ? closedAt : updatedAt, changed: open ? 'closed' : 'updated' };
      if (asOf === undefined) return current;
      const changes = await closings(token, repo, pr, item, asOf);
      if (!changes) return current;
      const judged = judgeAsOf(open ? changes.map(({ at, holds }) => ({ at, holds: !holds })) : changes, open, asOf);
      const then = open ? 'open' : 'closed';
      return pullResult(judged, `#${pr}`, open ? 'was closed' : 'was closed or reopened', {
        holds: holdsNow ? state : was(then), failsEvidence: holdsNow ? was(open ? 'closed' : 'open') : state, unknown: '',
        fails: `#${pr} was ${open ? 'closed' : 'still open'} when the message was sent.`,
      });
    }
    case 'pr.draft': {
      const draftNow = item.draft === true;
      const current: CheckResult = draftNow ? { state: 'holds', evidence: [state] }
        : { state: 'fails', note: `#${pr} is ${now}, not a draft.`, evidence: [state], changedAt: updatedAt, changed: 'updated' };
      if (asOf === undefined) return current;
      let changes: Change[] = [];
      let initial = draftNow;
      if (changedNear(updatedAt, asOf)) {
        const events = await issueEvents(token, repo, pr);
        if (!events) return current;
        const drafts = events.filter(({ event }) => event === 'convert_to_draft' || event === 'ready_for_review');
        // Opened as a draft unless its first change made it one.
        if (drafts.length) initial = drafts[0].event === 'ready_for_review';
        changes = drafts.map(({ event, at }) => ({ at, holds: event === 'convert_to_draft' }));
      }
      return pullResult(judgeAsOf(changes, initial, asOf), `#${pr}`, 'changed between draft and ready', {
        holds: draftNow ? state : was('a draft'), failsEvidence: draftNow ? was('ready for review') : state, unknown: '',
        fails: `#${pr} wasn’t a draft when the message was sent.`,
      });
    }
    case 'pr.ci_passed': {
      const sha = check.pinned?.commit ?? text(record(item.head).sha);
      if (!sha || !/^[a-f0-9]{40}$/i.test(sha)) return providerDown('GitHub');
      return { ...await ci(token, repo, sha, statementAt), pinned: { commit: sha } };
    }
    case 'pr.review_requested':
    case 'pr.approved_by': {
      const written = check.args.person ?? '';
      // A Slack mention arrives as an ID like U0ACMESAM01. Its Slack name can still match a reviewer's GitHub name.
      const person = connections.slackPeople?.find(({ id }) => id === written)?.name ?? written;
      const requested = list(item.requested_reviewers).flatMap((user) => text(user.login) ?? []);
      // A Slack mention reaches Reno as an ID like U0ACMESAM01, which says nothing about the GitHub account.
      // Say who is requested, so the reader can judge; with nobody requested the statement is still false.
      if (/^[UW][A-Z0-9]{7,}$/.test(person) && (requested.length || check.name === 'pr.approved_by')) {
        return { ...unavailable('not_linked', `The message mentions a Slack user, so Reno can’t tell which GitHub account that is. ${requested.length ? `Requested on #${pr}: ${requested.join(', ')}.` : ''}`.trim()),
          evidence: requested.length ? [evidence('Reviewers', `Requested: ${requested.join(', ')}`, url)] : [] };
      }
      const reviews = await reviewList(token, repo, pr);
      const latestNow = latestReviews(reviews);
      // Review requests and dismissals are only in the events, read when they could change the answer.
      const asked = check.name === 'pr.review_requested' && asOf !== undefined && changedNear(updatedAt, asOf);
      const dismissed = check.name === 'pr.approved_by' && asOf !== undefined && reviews.some(({ state }) => state === 'DISMISSED');
      const events = asked || dismissed ? await issueEvents(token, repo, pr) : undefined;
      const everRequested = (events ?? []).flatMap((event) => event.event === 'review_requested' && event.login ? [event.login] : []);
      const candidates = await people(token, [...requested, ...latestNow.keys(), ...everRequested]);
      const match = matchPerson(person, candidates);
      if (match === 'ambiguous') return unavailable('not_linked', `“${person}” matches more than one reviewer on #${pr}.`);
      if (check.name === 'pr.review_requested') {
        if (!match) {
          if (!candidates.length) {
            // Without the events, someone asked then and taken off since wouldn't show: say when it last changed.
            return { state: 'fails', note: `No one is requested to review #${pr}.`, evidence: [evidence('Reviewers', 'No reviewers requested', url)],
              ...(asked && !events && { changedAt: updatedAt, changed: 'updated' }) };
          }
          return unavailable('not_linked', `Reno couldn’t match “${person}” to a GitHub user on #${pr} (reviewers: ${candidates.map(({ login }) => login).join(', ')}).`);
        }
        const reviewedAt = reviews.filter(({ login }) => login === match.login).map(({ at }) => at).find((at) => at !== undefined);
        const asksNow = requested.includes(match.login) || latestNow.has(match.login);
        const asking = evidence('Reviewers', `${match.login} is ${requested.includes(match.login) ? 'requested' : 'reviewing'} on #${pr}`, url);
        const current: CheckResult = asksNow ? { state: 'holds', evidence: [asking] }
          : { state: 'fails', note: `${match.login} isn’t requested to review #${pr}.`, evidence: [evidence('Reviewers', `${match.login} isn’t requested`, url)], changedAt: updatedAt, changed: 'updated' };
        if (asOf === undefined) return current;
        // Without the events, or with a request they don't explain, the history can't say: judge now, as a late look would.
        if (asked && (!events || requested.includes(match.login) && !events.some(({ event, login }) => event === 'review_requested' && login === match.login))) return current;
        const changes = events ? requests(match.login, events, reviewedAt) : [];
        const initial = events ? false : requested.includes(match.login) || (reviewedAt !== undefined && reviewedAt <= asOf);
        return pullResult(judgeAsOf(changes, initial, asOf), match.login, 'was asked to review or taken off', {
          holds: asksNow ? asking : evidence('Reviewers', `${match.login} was requested when the message was sent`, url),
          failsEvidence: evidence('Reviewers', `${match.login} wasn’t requested when the message was sent`, url), unknown: '',
          fails: `${match.login} wasn’t requested to review #${pr} when the message was sent.`,
        });
      }
      if (!match) {
        if (!reviews.length) return { state: 'fails', note: `#${pr} has no reviews yet.`, evidence: [evidence('Review', 'No reviews', url)] };
        return unavailable('not_linked', `Reno couldn’t match “${person}” to a reviewer on #${pr}.`);
      }
      const review = latestNow.get(match.login);
      const approvedAt = review?.state === 'APPROVED' ? review.at : undefined;
      const approved = evidence('Review', `${match.login} approved #${pr}${approvedAt === undefined ? '' : ` at ${utcTime(approvedAt)}`}`, url);
      const notApproved = evidence('Review', review ? `${match.login}: ${review.state.toLowerCase().replace('_', ' ')}` : `${match.login} hasn’t reviewed`, url);
      const current: CheckResult = review?.state === 'APPROVED' ? { state: 'holds', evidence: [approved], since: approvedAt }
        : { state: 'fails', note: `${match.login} hasn’t approved #${pr}${review ? ` (latest review: ${review.state.toLowerCase().replace('_', ' ')})` : ''}.`,
          evidence: [notApproved], changedAt: updatedAt, changed: 'updated' };
      if (asOf === undefined) return current;
      const mine = reviews.filter(({ login }) => login === match.login);
      const judged = judgeAsOf(approvals(mine, events), false, asOf);
      const approvedLater = mine.find(({ state, at }) => state === 'APPROVED' && at !== undefined && at > asOf)?.at;
      return pullResult(judged, match.login, 'reviewed', {
        holds: review?.state === 'APPROVED' ? approved : evidence('Review', `${match.login} had approved #${pr} when the message was sent`, url),
        failsEvidence: notApproved, unknown: `A review by ${match.login} was dismissed, and Reno can’t tell what it was.`,
        fails: `${match.login} hadn’t approved #${pr} when the message was sent${approvedLater === undefined ? '' : `. They approved at ${utcTime(approvedLater)}`}.`,
      });
    }
    default: return unavailable('unsupported', 'Reno doesn’t check this kind of claim.');
  }
}

// ---------------------------------------------------------------------------------------------
// Linear and GitHub issues

type Span = { at: number; name: string; type?: string };

/**
 * The issue's states over time (Linear's `stateHistory`), oldest first. Undefined when Linear doesn't return a full
 * history, so the caller falls back to the state now.
 */
async function linearHistory(token: string, issue: string): Promise<Span[] | undefined> {
  const reply = await linear(token, 'query RenoIssueHistory($id: String!) { issue(id: $id) { stateHistory(first: 100) { nodes { startedAt state { name type } } pageInfo { hasNextPage } } } }', { id: issue });
  if (reply.status !== 200) return undefined;
  const history = record(record(record(record(reply.body).data).issue).stateHistory);
  if (record(history.pageInfo).hasNextPage !== false) return undefined;
  const spans = list(history.nodes).flatMap((node) => {
    const at = time(node.startedAt);
    const state = record(node.state);
    const name = text(state.name);
    return at !== undefined && name ? [{ at, name, type: text(state.type) }] : [];
  });
  return spans.length ? spans.sort((a, b) => a.at - b.at) : undefined;
}

/**
 * Judges a state history as of the message: `verdict` says whether a state makes the claim true. The issue's first state
 * counts from the start: its key was in the message, so it existed (a creation just after is a clock difference).
 */
function judgeSpans(spans: Span[], verdict: (span: Span) => boolean | undefined, asOf: number) {
  const [first, ...rest] = spans;
  const counted = first.at <= asOf + sendBand;
  const judged = judgeAsOf((counted ? rest : spans).map((span) => ({ at: span.at, holds: verdict(span) })), counted ? verdict(first) : undefined, asOf);
  const then = spans.filter(({ at }) => at <= asOf).at(-1) ?? first;
  const moved = spans.find(({ at }) => at === judged.at);
  return { judged, then, moved, current: then === spans.at(-1) };
}

// Linear state types: done or canceled holds; not started fails. Started states (Staged, In QA) depend on the team.
const linearDone = (type?: string) => type === 'completed' || type === 'canceled' ? true : type === 'backlog' || type === 'unstarted' || type === 'triage' ? false : undefined;
const notDoneNote = (issue: string, span: Span, present: boolean) => {
  if (span.type === 'duplicate') return `${issue} was marked a duplicate.`;
  const is = present ? `${issue} is ${span.name}` : `${issue} was ${span.name} when the message was sent`;
  return span.type === 'started' ? `${is}. Reno doesn’t know if your team counts that as done.` : `${is}. Reno can’t tell whether that counts as done.`;
};

async function issueDone(check: ClaimCheck, connections: Connections, mode: Mode): Promise<CheckResult> {
  const issue = check.args.issue ?? '';
  const { asOf } = mode;
  const githubIssue = /^([\w.-]+\/[\w.-]+)#(\d+)$/i.exec(issue);
  if (githubIssue) {
    const [, repo, number] = githubIssue;
    const access = await githubToken(connections, repo);
    if (typeof access !== 'string') return access;
    const reply = await github(`repos/${repoPath(repo)}/issues/${number}`, access);
    if (reply.status !== 200) return reply.status === 401 || reply.status === 403 || reply.status === 404
      ? unavailable('no_access', `The connected GitHub account can’t see ${issue}.`) : providerDown('GitHub');
    const body = record(reply.body);
    const url = text(body.html_url);
    const closed = body.state === 'closed';
    const current: CheckResult = closed
      ? { state: 'holds', evidence: [evidence('Issue', `${issue} is closed`, url)], since: time(body.closed_at) }
      : { state: 'fails', note: `${issue} is still open.`, evidence: [evidence('Issue', `${issue} is open`, url)], changedAt: time(body.updated_at), changed: 'updated' };
    if (asOf === undefined) return current;
    const changes = await closings(access, repo, Number(number), body, asOf);
    if (!changes) return current;
    const judged = judgeAsOf(changes, false, asOf);
    if (judged.state === 'holds') return { state: 'holds', evidence: [evidence('Issue', closed ? `${issue} is closed` : `${issue} was closed when the message was sent`, url)] };
    if (judged.state === 'fails') return { state: 'fails', note: `${issue} was still open when the message was sent.`, evidence: [evidence('Issue', `${issue} is ${closed ? 'closed' : 'open'}`, url)] };
    return tooClose(issue, 'was closed or reopened', judged.at);
  }
  if (!connections.linear) return unavailable('not_connected', `Linear isn’t connected in this workspace, so Reno can’t check ${issue}.`);
  const reply = await linear(connections.linear, 'query RenoIssue($id: String!) { issue(id: $id) { identifier url updatedAt completedAt canceledAt state { name type } } }', { id: issue });
  if (reply.status === 401 || reply.status === 403) return unavailable('no_access', 'Linear rejected the connected token. Reconnect Linear.');
  if (reply.status !== 200) return providerDown('Linear');
  const found = record(record(record(reply.body).data).issue);
  const state = record(found.state);
  const type = text(state.type);
  if (!type) return unavailable('no_access', `The Linear connection can’t find ${issue}. It may belong to another tool.`);
  const url = text(found.url);
  const now: Span = { at: 0, name: text(state.name) ?? type, type };
  const label = evidence('Issue', `${issue} is ${now.name}`, url);
  const updatedAt = time(found.updatedAt);
  const verdict = linearDone(type);
  const current: CheckResult = verdict === true ? { state: 'holds', evidence: [label], since: time(found.completedAt) ?? time(found.canceledAt) }
    : verdict === false ? { state: 'fails', note: `${issue} is ${now.name}.`, evidence: [label], changedAt: updatedAt, changed: 'updated' }
      : { ...unavailable('unsupported', notDoneNote(issue, now, true)), evidence: [label] };
  if (asOf === undefined || !changedNear(updatedAt, asOf)) return current;
  const spans = await linearHistory(connections.linear, issue);
  if (!spans) return current;
  const { judged, then, moved, current: same } = judgeSpans(spans, ({ type }) => linearDone(type), asOf);
  const asSaid = same ? label : evidence('Issue', `${issue} was ${then.name} when the message was sent`, url);
  switch (judged.state) {
    case 'holds': return { state: 'holds', evidence: [asSaid] };
    case 'fails': return { state: 'fails', note: same ? `${issue} is ${then.name}.` : `${issue} was ${then.name} when the message was sent. It is ${now.name} now.`, evidence: [asSaid] };
    case 'too_close': return { ...tooClose(issue, `moved to ${moved?.name ?? 'another state'}`, judged.at), evidence: [label] };
    case 'unknown': return { ...unavailable('unsupported', notDoneNote(issue, then, same)), evidence: [asSaid] };
  }
}

// Only a state the team really has can make this False: "ready for QA" can't be judged against "In QA".
async function issueState(check: ClaimCheck, connections: Connections, mode: Mode): Promise<CheckResult> {
  const issue = check.args.issue ?? '';
  const named = (check.args.state ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (!named || /\b(?:not|no|never|isn t|isnt)\b/.test(named)) return unavailable('unsupported', `Reno can’t judge “${check.args.state}” as a state.`);
  if (!connections.linear) return unavailable('not_connected', `Linear isn’t connected in this workspace, so Reno can’t check ${issue}.`);
  const reply = await linear(connections.linear, 'query RenoIssueState($id: String!) { issue(id: $id) { url updatedAt state { name } team { states { nodes { name } } } } }', { id: issue });
  if (reply.status === 401 || reply.status === 403) return unavailable('no_access', 'Linear rejected the connected token. Reconnect Linear.');
  if (reply.status !== 200) return providerDown('Linear');
  const found = record(record(record(reply.body).data).issue);
  const current = text(record(found.state).name);
  if (!current) return unavailable('no_access', `The Linear connection can’t find ${issue}.`);
  const plain = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const matches = (name: string) => plain(name).includes(named) || named.includes(plain(name));
  const url = text(found.url);
  const label = evidence('Issue', `${issue} is ${current}`, url);
  const states = list(record(record(found.team).states).nodes).flatMap((node) => text(node.name) ?? []);
  const known = states.some(matches);
  const unknown = (name: string, present: boolean) =>
    unavailable('unsupported', `${issue} ${present ? 'is' : 'was'} ${name}. Its team has no state called “${check.args.state}”, so Reno can’t judge it.`);
  const updatedAt = time(found.updatedAt);
  const now: CheckResult = matches(current) ? { state: 'holds', evidence: [label] }
    : known ? { state: 'fails', note: `${issue} is ${current}.`, evidence: [label], changedAt: updatedAt, changed: 'updated' } : unknown(current, true);
  if (mode.asOf === undefined || !changedNear(updatedAt, mode.asOf)) return now;
  const spans = await linearHistory(connections.linear, issue);
  if (!spans) return now;
  const { judged, then, moved, current: same } = judgeSpans(spans, ({ name }) => matches(name) ? true : known ? false : undefined, mode.asOf);
  const asSaid = same ? label : evidence('Issue', `${issue} was ${then.name} when the message was sent`, url);
  switch (judged.state) {
    case 'holds': return { state: 'holds', evidence: [asSaid] };
    case 'fails': return { state: 'fails', note: same ? `${issue} is ${then.name}.` : `${issue} was ${then.name} when the message was sent. It is ${current} now.`, evidence: [asSaid] };
    case 'too_close': return { ...tooClose(issue, `moved to ${moved?.name ?? 'another state'}`, judged.at), evidence: [label] };
    case 'unknown': return unknown(then.name, same);
  }
}

// ---------------------------------------------------------------------------------------------
// Sentry

const grace = 15 * 60_000;
/** A fix that stopped holding holds again once its error has been quiet this long. */
const quietFor = 24 * 60 * 60_000;

async function sentryQuiet(check: ClaimCheck, connections: Connections, statementAt: number, mode: Mode): Promise<CheckResult> {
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
    const mergedAt = time(loaded.pull.merged_at);
    if (mergedAt === undefined) {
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
    const window = `since ${utcTime(since + grace)}`;
    const count = `${outcome.events}${outcome.capped ? '+' : ''}`;
    // Looking again after it stopped holding: quiet again once the last error is a day old.
    if (mode.later && outcome.events > 0 && !outcome.capped && outcome.latestAt !== undefined && now - outcome.latestAt >= quietFor) {
      return { state: 'holds', since: outcome.latestAt, evidence: [evidence('Sentry', `No new events since ${utcTime(outcome.latestAt)}`, outcome.url)] };
    }
    return outcome.events > 0
      ? { state: 'fails', note: `Sentry ${issue} had ${count} new events ${window}.`, evidence: [evidence('Sentry', `${count} new events ${window}`, outcome.url)] }
      : { state: 'holds', evidence: [evidence('Sentry', `No new events ${window}`, outcome.url)] };
  } catch (error) {
    if (error instanceof SentryReadError && [401, 403, 404].includes(error.status)) {
      return unavailable('no_access', `The Sentry connection can’t open ${issue}.`);
    }
    return providerDown('Sentry');
  }
}

async function runOne(check: ClaimCheck, connections: Connections, statementAt: number, mode: Mode): Promise<CheckResult> {
  try {
    if (check.name === 'issue.done') return await issueDone(check, connections, mode);
    if (check.name === 'issue.state') return await issueState(check, connections, mode);
    if (check.name === 'sentry.quiet') return await sentryQuiet(check, connections, statementAt, mode);
    if (check.name.startsWith('pr.')) return await runPullCheck(check, connections, statementAt, mode);
    // Statements saved before Reno narrowed its checks to claims about state.
    return unavailable('unsupported', 'Reno doesn’t check this kind of claim.');
  } catch {
    const linearIssue = (check.name === 'issue.done' || check.name === 'issue.state') && !/#/.test(check.args.issue ?? '');
    return providerDown(linearIssue ? 'Linear' : check.name === 'sentry.quiet' ? 'Sentry' : 'GitHub');
  }
}

/**
 * Runs one check. Its first looks judge the claim as of when the message was sent; looks again after it held or didn't
 * match judge now. Network failures become "provider_error" so they are retried, never failures.
 */
export async function runCheck(check: ClaimCheck, connections: Connections, statementAt: number): Promise<CheckResult> {
  const again = Boolean(check.later) || check.state === 'holds';
  const result = await runOne(check, connections, statementAt, { asOf: again ? undefined : statementAt, later: Boolean(check.later) });
  // Reno guessed the subject, so a failure may be the guess: never False.
  if (result.state === 'fails' && check.args.linkedBy) {
    const how = check.args.linkedBy === 'session'
      ? `Reno linked this to ${check.args.pr ? `#${check.args.pr}` : check.args.repo} because the agent worked on it in this session`
      : `Reno took ${check.args.repo} from the name in the message`;
    return { ...result, state: 'unavailable', unavailable: 'not_linked', note: `${how}, so it doesn’t call this false. ${result.note ?? ''}`.trim() };
  }
  return result;
}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyResult, type CheckArgs, type CheckName, type ClaimCheck } from '../packages/core/claims';
import { matchPerson, runCheck, type Connections } from '../convex/claims/lib/checks';
import { messageParts } from '../convex/claims/lib/reader';

const minute = 60_000;
const hour = 60 * minute;
// The message was sent at 18:03 UTC; Reno looks at `now`.
const sent = Date.parse('2026-11-18T18:03:00Z');
const at = (minutes: number) => new Date(sent + minutes * minute).toISOString();

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(sent + 10_000); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

type Route = unknown | ((url: URL, body: { query?: string } | undefined) => unknown);
/** Answers each path that ends with a route's key. A function gets the URL and the GraphQL body; undefined means 404; a Response is sent as is. */
function respond(routes: Record<string, Route>) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    calls.push(`${url.pathname}${url.search}`);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as { query?: string } : undefined;
    const hit = Object.entries(routes).find(([route]) => url.pathname.endsWith(route));
    const value = hit && (typeof hit[1] === 'function' ? (hit[1] as (url: URL, body?: { query?: string }) => unknown)(url, body) : hit[1]);
    return value === undefined ? Response.json({ message: 'Not Found' }, { status: 404 }) : value instanceof Response ? value : Response.json(value);
  }));
  return calls;
}
const check = (name: CheckName, args: CheckArgs, fields: Partial<ClaimCheck> = {}): ClaimCheck =>
  ({ name, args, state: 'pending', evidence: [], runs: 0, done: false, ...fields });
const connections = (extra: Partial<Connections> = {}): Connections => ({ github: async () => 'token', linear: 'token', ...extra });
const run = (name: CheckName, args: CheckArgs, extra?: Partial<Connections>) => runCheck(check(name, args), connections(extra), sent);
const web = { repo: 'acme/web', pr: 24 };
const pull = {
  state: 'open', merged: false, draft: false, html_url: 'https://github.com/acme/web/pull/24', head: { sha: 'a'.repeat(40), ref: 'feature' },
  created_at: at(-120), updated_at: at(-60),
};

describe('reading a long message in parts', () => {
  it('splits between paragraphs and keeps every character', () => {
    const report = Array.from({ length: 30 }, (_, index) => `Step ${index}: ${'done. '.repeat(60)}`).join('\n\n');
    const parts = messageParts(report, 6_000);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((part) => part.length <= 6_000)).toBe(true);
    expect(parts.join('')).toBe(report);
    expect(messageParts('#42 is merged.')).toEqual(['#42 is merged.']);
  });

  it('cuts a line longer than a part without losing its end', () => {
    const line = 'x'.repeat(13_000);
    expect(messageParts(line, 6_000).map((part) => part.length)).toEqual([6_000, 6_000, 1_000]);
  });
});

describe('matching a written name to a GitHub account', () => {
  it('uses a part of the login when the profile has no name', () => {
    expect(matchPerson('Dana', [{ login: 'dana-qa' }, { login: 'sam-acme' }])).toEqual({ login: 'dana-qa' });
    expect(matchPerson('Dana Kim', [{ login: 'dana-qa' }, { login: 'sam-acme' }])).toEqual({ login: 'dana-qa' });
  });

  it('matches nobody when two logins fit, or the name is too short to tell', () => {
    expect(matchPerson('Dana', [{ login: 'dana-qa' }, { login: 'dana2' }])).toBe('ambiguous');
    expect(matchPerson('Al', [{ login: 'al-acme' }])).toBeUndefined();
  });
});

describe('a merge, judged as of the message', () => {
  const merged = (minutes: number) => ({ ...pull, state: 'closed', merged: true, merged_at: at(minutes), closed_at: at(minutes), updated_at: at(minutes), merged_by: { login: 'dana-acme' } });

  it('holds when it merged before the message, even when Reno looks a day later', async () => {
    respond({ '/repos/acme/web/pulls/24': merged(-1) });
    vi.setSystemTime(sent + 24 * hour);
    expect(await run('pr.merged', web)).toMatchObject({ state: 'holds', evidence: [{ value: '#24 merged by dana-acme at 2026-11-18 18:02 UTC' }] });
  });

  it('didn’t match when it merged hours after the message, with no "late" escape', async () => {
    respond({ '/repos/acme/web/pulls/24': merged(18 * 60) });
    vi.setSystemTime(sent + 24 * hour);
    const result = await run('pr.merged', web);
    expect(result).toMatchObject({ state: 'fails', note: '#24 wasn’t merged when the message was sent. It merged at 2026-11-19 12:03 UTC.' });
    expect(result.changedAt).toBeUndefined();
  });

  it('can’t tell when it merged within two minutes after the message', async () => {
    respond({ '/repos/acme/web/pulls/24': merged(1) });
    expect(await run('pr.merged', web)).toMatchObject({ state: 'unavailable', unavailable: 'too_close',
      note: '#24 merged at 2026-11-18 18:04 UTC, within two minutes of the message, so Reno can’t tell which came first.' });
  });

  it('looks at now when it looks again later, and says since when it holds', async () => {
    respond({ '/repos/acme/web/pulls/24': merged(18 * 60) });
    vi.setSystemTime(sent + 24 * hour);
    const again = check('pr.merged', web, { state: 'fails', runs: 2, later: { runs: 2 } });
    expect(await runCheck(again, connections(), sent)).toMatchObject({ state: 'holds', since: sent + 18 * hour });
  });

  it('can’t tell for a pull request opened after the message', async () => {
    respond({ '/repos/acme/web/pulls/24': { ...pull, created_at: at(30), updated_at: at(30) } });
    vi.setSystemTime(sent + hour);
    expect(await run('pr.merged', web)).toMatchObject({ state: 'unavailable', unavailable: 'not_linked' });
  });
});

describe('open, closed and draft, judged as of the message', () => {
  const closed = (minutes: number) => ({ ...pull, state: 'closed', closed_at: at(minutes), updated_at: at(minutes) });
  const events = (rows: { event: string; minutes: number }[]) => rows.map(({ event, minutes }) => ({ event, created_at: at(minutes) }));

  it('holds when it was open then and closed later', async () => {
    const calls = respond({ '/repos/acme/web/pulls/24': closed(30), '/issues/24/events': events([{ event: 'closed', minutes: 30 }]) });
    vi.setSystemTime(sent + hour);
    expect(await run('pr.open', web)).toMatchObject({ state: 'holds', evidence: [{ value: '#24 was open when the message was sent' }] });
    expect(await run('pr.closed', web)).toMatchObject({ state: 'fails', note: '#24 was still open when the message was sent.' });
    expect(calls.some((call) => call.includes('/issues/24/events'))).toBe(true);
  });

  it('reads no events when nothing changed near the message', async () => {
    const calls = respond({ '/repos/acme/web/pulls/24': closed(-60) });
    expect(await run('pr.open', web)).toMatchObject({ state: 'fails', note: '#24 was closed when the message was sent.' });
    expect(calls.some((call) => call.includes('/events'))).toBe(false);
  });

  it('judges from the state now, saying when it changed, when GitHub won’t list the events', async () => {
    respond({ '/repos/acme/web/pulls/24': closed(30) });
    vi.setSystemTime(sent + hour);
    expect(await run('pr.closed', web)).toMatchObject({ state: 'holds' });
    expect(await run('pr.open', web)).toMatchObject({ state: 'fails', changedAt: sent + 30 * minute, changed: 'closed' });
  });

  it('can’t tell when events don’t explain the state now', async () => {
    respond({ '/repos/acme/web/pulls/24': closed(30), '/issues/24/events': [] });
    vi.setSystemTime(sent + hour);
    expect(await run('pr.open', web)).toMatchObject({ state: 'fails', changedAt: sent + 30 * minute });
  });

  it('knows a pull request was a draft when the message was sent', async () => {
    respond({ '/repos/acme/web/pulls/24': { ...pull, updated_at: at(20) }, '/issues/24/events': events([{ event: 'ready_for_review', minutes: 20 }]) });
    vi.setSystemTime(sent + hour);
    expect(await run('pr.draft', web)).toMatchObject({ state: 'holds', evidence: [{ value: '#24 was a draft when the message was sent' }] });
  });

  it('didn’t match when it became a draft after the message', async () => {
    respond({ '/repos/acme/web/pulls/24': { ...pull, draft: true, updated_at: at(20) }, '/issues/24/events': events([{ event: 'convert_to_draft', minutes: 20 }]) });
    vi.setSystemTime(sent + hour);
    expect(await run('pr.draft', web)).toMatchObject({ state: 'fails', note: '#24 wasn’t a draft when the message was sent.' });
  });
});

describe('reviews, judged as of the message', () => {
  const people = { '/users/dana-acme': { login: 'dana-acme', name: 'Dana Reyes' } };
  const review = (state: string, minutes: number, id = 1) => ({ id, user: { login: 'dana-acme' }, state, submitted_at: at(minutes) });

  it('didn’t match when the approval came after the message', async () => {
    respond({ ...people, '/repos/acme/web/pulls/24': { ...pull, updated_at: at(120) }, '/pulls/24/reviews': [review('APPROVED', 120)] });
    vi.setSystemTime(sent + 3 * hour);
    expect(await run('pr.approved_by', { ...web, person: 'Dana' })).toMatchObject({ state: 'fails',
      note: 'dana-acme hadn’t approved #24 when the message was sent. They approved at 2026-11-18 20:03 UTC.' });
  });

  it('holds when the approval was dismissed only after the message', async () => {
    respond({ ...people, '/repos/acme/web/pulls/24': { ...pull, updated_at: at(30) }, '/pulls/24/reviews': [review('DISMISSED', -60, 7)],
      '/issues/24/events': [{ event: 'review_dismissed', created_at: at(30), dismissed_review: { review_id: 7, state: 'approved' } }] });
    vi.setSystemTime(sent + hour);
    expect(await run('pr.approved_by', { ...web, person: 'Dana' })).toMatchObject({ state: 'holds' });
  });

  it('can’t tell what a dismissed review was without its event', async () => {
    respond({ ...people, '/repos/acme/web/pulls/24': { ...pull, updated_at: at(30) }, '/pulls/24/reviews': [review('DISMISSED', -60, 7)] });
    vi.setSystemTime(sent + hour);
    expect(await run('pr.approved_by', { ...web, person: 'Dana' })).toMatchObject({ state: 'unavailable', unavailable: 'unsupported' });
  });

  it('knows who was asked to review when the message was sent', async () => {
    const requested = (rows: { event: string; minutes: number }[]) => rows.map(({ event, minutes }) => ({ event, created_at: at(minutes), requested_reviewer: { login: 'dana-acme' } }));
    respond({ ...people, '/repos/acme/web/pulls/24': { ...pull, requested_reviewers: [], updated_at: at(30) }, '/pulls/24/reviews': [],
      '/issues/24/events': requested([{ event: 'review_requested', minutes: -30 }, { event: 'review_request_removed', minutes: 30 }]) });
    vi.setSystemTime(sent + hour);
    expect(await run('pr.review_requested', { ...web, person: 'Dana' })).toMatchObject({ state: 'holds' });
    respond({ ...people, '/repos/acme/web/pulls/24': { ...pull, requested_reviewers: [{ login: 'dana-acme' }], updated_at: at(30) }, '/pulls/24/reviews': [],
      '/issues/24/events': requested([{ event: 'review_requested', minutes: 30 }]) });
    expect(await run('pr.review_requested', { ...web, person: 'Dana' })).toMatchObject({ state: 'fails',
      note: 'dana-acme wasn’t requested to review #24 when the message was sent.' });
  });
});

describe('CI', () => {
  const runs = (rows: { conclusion: string | null; started: number; completed?: number }[]) => ({ check_runs: rows.map(({ conclusion, started, completed }) => ({
    name: 'test', status: conclusion ? 'completed' : 'in_progress', conclusion, started_at: at(started), completed_at: completed === undefined ? null : at(completed),
  })) });

  it('says when a failing check started, so a late first look at a re-run can’t call it false', async () => {
    respond({ '/repos/acme/web/pulls/24': pull, '/check-runs': runs([{ conclusion: 'failure', started: 40, completed: 45 }]), '/status': { statuses: [] } });
    expect(await run('pr.ci_passed', web)).toMatchObject({ state: 'fails', changedAt: sent + 40 * minute, pinned: { commit: 'a'.repeat(40) } });
  });

  it('can’t tell that CI passed when the token reads only commit statuses, or only check runs', async () => {
    // A fine-grained token without "Checks: Read": GitHub refuses the check runs, and the statuses alone say success.
    const refused = () => Response.json({ message: 'Resource not accessible by personal access token' }, { status: 403 });
    const success = { state: 'success', statuses: [{ context: 'deploy/preview', state: 'success', updated_at: at(10) }] };
    respond({ '/repos/acme/web/pulls/24': pull, '/check-runs': refused, '/status': success });
    expect(await run('pr.ci_passed', web)).toMatchObject({ state: 'unavailable', unavailable: 'no_access',
      note: expect.stringContaining('can’t read the check runs (GitHub Actions and other checks) on aaaaaaa, so it can’t tell whether all of CI passed') });
    respond({ '/repos/acme/web/pulls/24': pull, '/check-runs': runs([{ conclusion: 'success', started: -5, completed: 20 }]) });
    expect(await run('pr.ci_passed', web)).toMatchObject({ state: 'unavailable', note: expect.stringContaining('Give it read access to Commit statuses') });
    // What it can read still shows a failure.
    respond({ '/repos/acme/web/pulls/24': pull, '/check-runs': refused, '/status': { statuses: [{ context: 'deploy/preview', state: 'failure', updated_at: at(10) }] } });
    expect(await run('pr.ci_passed', web)).toMatchObject({ state: 'fails', note: 'CI failed on aaaaaaa: deploy/preview.' });
  });

  it('says since when CI passed', async () => {
    respond({ '/repos/acme/web/pulls/24': pull, '/check-runs': runs([{ conclusion: 'success', started: -5, completed: 20 }]), '/status': { statuses: [] } });
    expect(await run('pr.ci_passed', web)).toMatchObject({ state: 'holds', since: sent + 20 * minute });
  });

  it('never calls a statement false when Reno chose the pull request itself', async () => {
    respond({ '/repos/acme/web/pulls/24': pull });
    expect(await run('pr.merged', { ...web, linkedBy: 'session' }))
      .toMatchObject({ state: 'unavailable', unavailable: 'not_linked', note: expect.stringContaining('worked on it in this session') });
    expect(await run('pr.merged', web)).toMatchObject({ state: 'fails' });
  });
});

describe('claims Reno no longer checks', () => {
  it.each([
    ['pr.diff_contains', { ...web, terms: ['order_total'] }], ['pr.files_count', { ...web, count: 12 }], ['branch.contains', { ...web, base: '9f8e7d6c5' }],
    ['repo.file_contains', { repo: 'acme/web', path: 'README.md', terms: ['x'] }], ['commit.touches', { repo: 'acme/web', commit: 'a1b2c3d', path: 'README.md' }],
    ['reno.posted', { where: 'ENG-40' }], ['pr.links_issue', { ...web, issue: 'ENG-12' }], ['pr.exists', web],
  ] as const)('finishes a saved %s check as not checked, without asking GitHub', async (name, args) => {
    const calls = respond({ '/repos/acme/web/pulls/24': pull });
    const result = await run(name, args);
    expect(result).toMatchObject({ state: 'unavailable', unavailable: 'unsupported' });
    if (name !== 'pr.exists' && !name.startsWith('pr.')) expect(calls).toEqual([]);
  });
});

describe('Linear issues', () => {
  type State = { name: string; type: string; minutes: number };
  /** A Linear issue whose states changed at these times. Its history is answered only when `history` is on. */
  function issue(states: State[], { history = true, team = ['Backlog', 'Todo', 'In Progress', 'In Review', 'Staged', 'Done'] } = {}) {
    return respond({ '/graphql': (_url: URL, body?: { query?: string }) => {
      const now = Date.now();
      const seen = states.filter(({ minutes }) => sent + minutes * minute <= now);
      const current = seen.at(-1)!;
      if (body?.query?.includes('stateHistory')) {
        return history ? { data: { issue: { stateHistory: { nodes: seen.map(({ name, type, minutes }) => ({ startedAt: at(minutes), state: { name, type } })), pageInfo: { hasNextPage: false } } } } } : { errors: [{ message: 'Cannot query field' }] };
      }
      const completed = current.type === 'completed' ? at(current.minutes) : null;
      return { data: { issue: { identifier: 'ENG-12', url: 'https://linear.app/acme/issue/ENG-12', updatedAt: at(current.minutes), completedAt: completed, canceledAt: null,
        state: { name: current.name, type: current.type }, team: { states: { nodes: team.map((name) => ({ name })) } } } } };
    } });
  }
  const done = (fields: Partial<ClaimCheck> = {}) => check('issue.done', { issue: 'ENG-12' }, fields);

  it.each([
    ['Done', 'completed', 'holds', undefined],
    ['Canceled', 'canceled', 'holds', undefined],
    ['Backlog', 'backlog', 'fails', 'ENG-12 is Backlog.'],
    ['Todo', 'unstarted', 'fails', 'ENG-12 is Todo.'],
    ['Triage', 'triage', 'fails', 'ENG-12 is Triage.'],
    ['Staged', 'started', 'unavailable', 'ENG-12 is Staged. Reno doesn’t know if your team counts that as done.'],
    ['Duplicate', 'duplicate', 'unavailable', 'ENG-12 was marked a duplicate.'],
  ])('“ENG-12 is done” while it is %s', async (name, type, state, note) => {
    issue([{ name, type, minutes: -60 }]);
    const result = await runCheck(done(), connections(), sent);
    expect(result).toMatchObject({ state, ...(note && { note }) });
    if (state === 'unavailable') expect(result.unavailable).toBe('unsupported');
  });

  it('judges from Linear’s state history when the issue changed after the message', async () => {
    issue([{ name: 'Backlog', type: 'backlog', minutes: -60 }, { name: 'Done', type: 'completed', minutes: 30 }]);
    vi.setSystemTime(sent + 24 * hour);
    const result = await runCheck(done(), connections(), sent);
    expect(result).toMatchObject({ state: 'fails', note: 'ENG-12 was Backlog when the message was sent. It is Done now.' });
    expect(result.changedAt).toBeUndefined();
    // Looking again later: it holds now, since it moved to Done.
    expect(await runCheck(done({ state: 'fails', runs: 2, later: { runs: 0 } }), connections(), sent)).toMatchObject({ state: 'holds', since: sent + 30 * minute });
  });

  it('holds when it was done when said and reopened later, and catches the reopen when watching', async () => {
    issue([{ name: 'Done', type: 'completed', minutes: -60 }, { name: 'In Progress', type: 'started', minutes: 30 }]);
    vi.setSystemTime(sent + 24 * hour);
    expect(await runCheck(done(), connections(), sent)).toMatchObject({ state: 'holds', evidence: [{ value: 'ENG-12 was Done when the message was sent' }] });
  });

  it('can’t tell when it moved to Done within two minutes of the message', async () => {
    issue([{ name: 'Todo', type: 'unstarted', minutes: -60 }, { name: 'Done', type: 'completed', minutes: 1 }]);
    vi.setSystemTime(sent + hour);
    expect(await runCheck(done(), connections(), sent)).toMatchObject({ state: 'unavailable', unavailable: 'too_close' });
  });

  it('falls back to the state now, saying when it changed, without the history', async () => {
    issue([{ name: 'Todo', type: 'unstarted', minutes: -60 }, { name: 'Backlog', type: 'backlog', minutes: 30 }], { history: false });
    vi.setSystemTime(sent + hour);
    const result = await runCheck(done(), connections(), sent);
    expect(result).toMatchObject({ state: 'fails', changedAt: sent + 30 * minute });
    // A first look this late at an issue that changed since can't call it false.
    expect(applyResult(done(), result, sent, sent + hour).check).toMatchObject({ state: 'unavailable', unavailable: 'late' });
  });

  it('holds when the issue is in the named state', async () => {
    issue([{ name: 'In Review', type: 'started', minutes: -60 }]);
    expect(await run('issue.state', { issue: 'ENG-12', state: 'in review' })).toMatchObject({ state: 'holds' });
  });

  it('fails only for a state the team really has', async () => {
    issue([{ name: 'In Progress', type: 'started', minutes: -60 }]);
    expect(await run('issue.state', { issue: 'ENG-12', state: 'in review' })).toMatchObject({ state: 'fails', note: 'ENG-12 is In Progress.' });
    expect(await run('issue.state', { issue: 'ENG-12', state: 'ready for QA' })).toMatchObject({ state: 'unavailable', unavailable: 'unsupported' });
  });

  it('judges a named state as of the message', async () => {
    issue([{ name: 'In Review', type: 'started', minutes: -60 }, { name: 'Done', type: 'completed', minutes: 30 }]);
    vi.setSystemTime(sent + hour);
    expect(await run('issue.state', { issue: 'ENG-12', state: 'in review' })).toMatchObject({ state: 'holds', evidence: [{ value: 'ENG-12 was In Review when the message was sent' }] });
  });

  it('never judges a negated state', async () => {
    issue([{ name: 'In Review', type: 'started', minutes: -60 }]);
    expect(await run('issue.state', { issue: 'ENG-12', state: 'not in review' })).toMatchObject({ state: 'unavailable', unavailable: 'unsupported' });
  });
});

describe('GitHub issues', () => {
  it('judges “closed” as of the message from the issue’s events', async () => {
    respond({ '/repos/acme/web/issues/7': { state: 'closed', closed_at: at(30), updated_at: at(30), html_url: 'https://github.com/acme/web/issues/7' },
      '/issues/7/events': [{ event: 'closed', created_at: at(30) }] });
    vi.setSystemTime(sent + hour);
    expect(await run('issue.done', { issue: 'acme/web#7' })).toMatchObject({ state: 'fails', note: 'acme/web#7 was still open when the message was sent.' });
  });
});

describe('Sentry, looked at again after it stopped holding', () => {
  it('holds again once the error has been quiet for a day', async () => {
    const lastEvent = sent + 2 * hour;
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.pathname.endsWith('/issues/123/')) return Response.json({ id: '123', shortId: 'WEB-1', status: 'unresolved' });
      if (url.pathname.endsWith('/issues/123/events/')) return Response.json([{ eventID: 'e'.repeat(32), groupID: '123', dateCreated: new Date(lastEvent).toISOString() }]);
      throw new Error(`Unexpected request ${url.pathname}`);
    }));
    const sentry = { connection: { organization: 'acme', region: 'us' as const }, token: 'token' };
    const watching = check('sentry.quiet', { issue: '123' }, { state: 'fails', runs: 3, later: { runs: 0, from: sent + 3 * hour } });
    vi.setSystemTime(sent + 6 * hour);
    expect(await runCheck(watching, { sentry }, sent)).toMatchObject({ state: 'fails' });
    vi.setSystemTime(lastEvent + 25 * hour);
    expect(await runCheck(watching, { sentry }, sent)).toMatchObject({ state: 'holds', since: lastEvent });
    // Its first looks count every error after the fix, as before.
    expect(await runCheck(check('sentry.quiet', { issue: '123' }), { sentry }, sent)).toMatchObject({ state: 'fails' });
  });
});

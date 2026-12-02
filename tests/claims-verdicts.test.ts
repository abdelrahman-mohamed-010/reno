// The verdict test: GitHub and Linear that change over time, and the claim engine's whole schedule run against them.
// Every case in evals/verdicts/cases.ts starts at +0, +1 h and +24 h after the message, and must end with the same verdict.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyResult, claimResolution, combine, firstRunAt, groundStatements, type ClaimCheck, type ClaimContext, type ClaimResolution, type ClaimState,
} from '../packages/core/claims';
import { runCheck, type Connections } from '../convex/claims/lib/checks';
import { cases, people, type Timeline, type VerdictCase } from '../evals/verdicts/cases';

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const sent = Date.parse('2026-11-18T18:03:00Z');
const repo = 'acme/web';
const sha = 'a'.repeat(40);

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

/** A fake GitHub and Linear that answer with what had happened by `Date.now()`. Times in the timeline are minutes from `sent`. */
function providers(timeline: Timeline) {
  const at = (minutes: number) => sent + minutes * minute;
  const iso = (minutes: number) => new Date(at(minutes)).toISOString();
  const seen = (minutes?: number): minutes is number => minutes !== undefined && at(minutes) <= Date.now();
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === 'api.github.com' && timeline.pr) {
      const pr = timeline.pr;
      const reviews = (pr.reviews ?? []).filter(({ at }) => seen(at));
      const requests = (pr.requests ?? []).filter(({ at }) => seen(at));
      const merged = seen(pr.merged);
      const closed = merged ? pr.merged : seen(pr.closed) ? pr.closed : undefined;
      const path = url.pathname;
      if (path === `/repos/${repo}`) return Response.json({ full_name: repo });
      if (path === `/repos/${repo}/pulls/24`) {
        const changes = [pr.created, pr.merged, pr.closed, ...reviews.flatMap(({ at, dismissed }) => [at, dismissed]), ...requests.flatMap(({ at, removed }) => [at, removed])];
        const reviewed = new Set(reviews.map(({ login }) => login));
        return Response.json({
          number: 24, state: closed === undefined ? 'open' : 'closed', merged, merged_at: merged ? iso(pr.merged!) : null, merged_by: merged ? { login: 'dana-acme' } : null,
          closed_at: closed === undefined ? null : iso(closed), created_at: iso(pr.created), updated_at: iso(Math.max(...changes.filter(seen))),
          draft: false, html_url: `https://github.com/${repo}/pull/24`, head: { sha, ref: 'feature' }, auto_merge: null,
          requested_reviewers: requests.filter(({ login, removed }) => !seen(removed) && !reviewed.has(login)).map(({ login }) => ({ login })),
        });
      }
      if (path === `/repos/${repo}/pulls/24/reviews`) {
        return Response.json(reviews.map(({ id, login, state, at, dismissed }) => ({ id, user: { login }, state: seen(dismissed) ? 'DISMISSED' : state, submitted_at: iso(at) })));
      }
      if (path === `/repos/${repo}/issues/24/events`) {
        const events = [
          ...(merged ? [{ event: 'merged', created_at: iso(pr.merged!) }] : []),
          ...(closed === undefined ? [] : [{ event: 'closed', created_at: iso(closed) }]),
          ...requests.flatMap(({ login, at, removed }) => [{ event: 'review_requested', created_at: iso(at), requested_reviewer: { login } },
            ...(seen(removed) ? [{ event: 'review_request_removed', created_at: iso(removed), requested_reviewer: { login } }] : [])]),
          ...reviews.flatMap(({ id, state, dismissed }) => seen(dismissed)
            ? [{ event: 'review_dismissed', created_at: iso(dismissed), dismissed_review: { review_id: id, state: state.toLowerCase() } }] : []),
        ];
        return Response.json(events.sort((a, b) => a.created_at.localeCompare(b.created_at)));
      }
      const user = /^\/users\/([\w-]+)$/.exec(path);
      if (user) return Response.json({ login: user[1], name: people[user[1] as keyof typeof people] });
      if (path === `/repos/${repo}/commits/${sha}/check-runs`) {
        return Response.json({ check_runs: (pr.runs ?? []).filter(({ started }) => seen(started)).map(({ name, started, completed, conclusion }) => ({
          name, started_at: iso(started), status: seen(completed) ? 'completed' : 'in_progress',
          conclusion: seen(completed) ? conclusion : null, completed_at: seen(completed) ? iso(completed) : null,
        })) });
      }
      if (path === `/repos/${repo}/commits/${sha}/status`) return Response.json({ statuses: [] });
    }
    if (url.hostname === 'api.linear.app' && timeline.issue) {
      const query = String((JSON.parse(String(init?.body)) as { query: string }).query);
      const states = timeline.issue.states.filter(({ at }) => seen(at));
      const current = states.at(-1)!;
      if (query.includes('stateHistory')) {
        return Response.json({ data: { issue: { stateHistory: {
          nodes: states.map(({ name, type, at }) => ({ startedAt: iso(at), state: { name, type } })), pageInfo: { hasNextPage: false },
        } } } });
      }
      return Response.json({ data: { issue: {
        identifier: 'ENG-12', url: 'https://linear.app/acme/issue/ENG-12', updatedAt: iso(current.at), state: { name: current.name, type: current.type },
        completedAt: current.type === 'completed' ? iso(current.at) : null, canceledAt: current.type === 'canceled' ? iso(current.at) : null,
      } } });
    }
    throw new Error(`Unexpected request ${url.hostname}${url.pathname}`);
  }));
}

const connections: Connections = { github: async () => 'token', linear: 'token' };
type Scheduled = ClaimCheck & { nextAt?: number };

/** Runs a case as the engine would, with Reno's first look `start` after the message: every run, confirmation and later look. */
async function verdict(item: VerdictCase, start: number): Promise<{ state: ClaimState; resolved?: ClaimResolution; checks: Scheduled[] }> {
  vi.useFakeTimers();
  providers(item.timeline);
  const context: ClaimContext = { text: item.text, repo, prs: [{ repo, pr: 24 }], issues: ['ENG-12'], sentryIssues: [], ...item.context };
  const [statement] = groundStatements([{ kind: 'claim', quote: item.quote, meaning: item.quote, confidence: 0.9, checks: item.checks }], context);
  let now = sent + start;
  let checks: Scheduled[] = statement.checks.map((check) => ({ ...check, nextAt: firstRunAt(check, sent, now) }));
  let { state, verified } = combine(checks);
  for (let step = 0; step < 100; step += 1) {
    const due = checks.filter((check) => !check.done && check.nextAt !== undefined);
    if (!due.length) break;
    now = Math.max(now, Math.min(...due.map((check) => check.nextAt!)));
    if (now > sent + 5 * day) throw new Error(`${item.id}: still checking five days after the message`);
    vi.setSystemTime(now);
    checks = await Promise.all(checks.map(async (check) => {
      if (check.done || (check.nextAt ?? 0) > now + 5_000) return check;
      const applied = applyResult(check, await runCheck(check, connections, sent), sent, now);
      return { ...applied.check, nextAt: applied.nextAt };
    }));
    ({ state, verified } = combine(checks, { state, verified }));
  }
  return { state, resolved: claimResolution({ state, checks }), checks };
}

const starts = [['+0', 0], ['+1 h', hour], ['+24 h', day]] as const;

describe('claims judged as said', () => {
  it.each(cases.map((item) => [item.id, item] as const))('%s ends with the same verdict however late Reno looked', async (_, item) => {
    for (const [label, start] of starts) {
      const result = await verdict(item, start);
      expect(result.state, `${item.about}, first look at ${label}`).toBe(item.expected);
      if (item.resolved === null) expect(result.resolved, `${item.id} at ${label}`).toBeUndefined();
      if (item.resolved) {
        expect(result.resolved, `${item.id} at ${label}`).toMatchObject({ reason: item.resolved.reason, since: sent + item.resolved.since * minute });
      }
    }
  });

  it('never raises a late alarm on a claim Reno no longer checks', async () => {
    const result = await verdict(cases.find(({ id }) => id === 'branch-late-alarm')!, day);
    expect(result.checks).toEqual([expect.objectContaining({ name: 'unsupported', unavailable: 'unsupported', done: true })]);
  });

  it('covers every check Reno runs on pull requests and issues', () => {
    const names = new Set(cases.flatMap(({ checks }) => checks.map(({ name }) => name)));
    for (const name of ['pr.merged', 'pr.open', 'pr.ci_passed', 'pr.approved_by', 'pr.review_requested', 'issue.done']) expect(names).toContain(name);
  });
});

import { describe, expect, it } from 'vitest';
import { groupRows, nextToReview, problemsOf } from '../apps/web/src/features/inbox/lib/grouping';
import type { Action, Session } from '../packages/core/index';

const action = (id: string, sessionId: string, at: number, fields: Partial<Action> = {}): Action => ({
  id, sessionId, at, app: 'github', type: 'comment', title: id, destination: '', tool: 'x', result: 'ok', refs: {}, ...fields,
});
const run: Session = { id: 'run', repo: 'acme/api', branch: 'fix/session-timeout', startedAt: 0 } as Session;
const other: Session = { id: 'other', repo: 'acme/web', branch: 'feat/billing-page', startedAt: 0 } as Session;
// Newest first, as the feed returns them.
const rows = [
  { item: action('web-2', 'other', 70), session: other },
  { item: action('web-1', 'other', 60, { result: 'error', app: 'linear' }), session: other },
  { item: action('api-3', 'run', 40, { refs: { repo: 'acme/api' } }), session: run },
  { item: action('api-2', 'run', 20, { app: 'slack', claimState: 'false', claimAttention: true }), session: run },
  { item: action('api-1', 'run', 5, { refs: { repo: 'acme/api', pr: 142 }, reviewed: true }), session: run },
];

describe('grouping the inbox', () => {
  it('groups a session as one run, oldest first, with where it worked and what needs a look', () => {
    const groups = groupRows(rows, 'session');
    expect(groups.map(({ key }) => key)).toEqual(['other', 'run']);
    const [, api] = groups;
    expect(api.rows.map(({ item }) => item.id)).toEqual(['api-1', 'api-2', 'api-3']);
    expect(api).toMatchObject({ title: 'fix/session-timeout', detail: 'acme/api', latest: 40, unreviewed: 2,
      problems: [{ label: '1 didn’t match', tone: 'warn' }] });
    expect(groups[0].problems).toEqual([{ label: '1 failed', tone: 'warn' }]);
  });

  it('groups by repository, newest first, counting sessions', () => {
    const groups = groupRows([...rows, { item: action('loose', 'none', 1), session: undefined }], 'repo');
    expect(groups.map(({ title }) => title)).toEqual(['acme/web', 'acme/api', 'No repository']);
    expect(groups[1].rows.map(({ item }) => item.id)).toEqual(['api-3', 'api-2', 'api-1']);
    expect(groups[1].detail).toBe('1 session');
  });

  it('keeps day groups in feed order', () => {
    const day = 86_400_000;
    const groups = groupRows([{ item: action('b', 's', 2 * day + 5) }, { item: action('a', 's', 2 * day + 1) }, { item: action('old', 's', 5) }], 'day');
    expect(groups.map(({ rows: list }) => list.map(({ item }) => item.id))).toEqual([['b', 'a'], ['old']]);
  });

  it('counts other attention once a claim or failure is counted', () => {
    expect(problemsOf([action('x', 's', 1, { workflowFlag: { workflowId: 'w', name: 'Sensitive channel', at: 1 } })]))
      .toEqual([{ label: '1 needs attention', tone: 'warn' }]);
    expect(problemsOf([action('ok', 's', 1)])).toEqual([]);
  });
});

describe('review and next', () => {
  it('opens the next unreviewed item in display order, then wraps to the top', () => {
    const order = groupRows(rows, 'session').flatMap(({ rows: list }) => list);
    expect(order.map(({ item }) => item.id)).toEqual(['web-1', 'web-2', 'api-1', 'api-2', 'api-3']);
    expect(nextToReview(order, 'web-1')).toMatchObject({ item: { id: 'web-2' } });
    expect(nextToReview(order, 'web-2')).toMatchObject({ item: { id: 'api-2' } });
    expect(nextToReview(order, 'api-3')).toMatchObject({ item: { id: 'web-1' } });
    expect(nextToReview([rows[4]], 'api-1')).toBeUndefined();
  });

  it('skips items whose review is still saving, so a quick second E moves on', () => {
    const order = groupRows(rows, 'session').flatMap(({ rows: list }) => list);
    expect(nextToReview(order, 'api-3', new Set(['web-1']))).toMatchObject({ item: { id: 'web-2' } });
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import { registerWorkflow } from './support/workflow-test';
import schema from '../convex/schema';
import { api } from '../convex/_generated/api';
import { refreshAction } from '../convex/claims/lib/queue';
import { defaultSettings } from '../packages/core/index';

afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
const hour = 3_600_000;

async function setup() {
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  const t = convexTest(schema, import.meta.glob('../convex/**/*.ts'));
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  registerWorkflow(t);
  const user = await t.run((ctx) => ctx.db.insert('users', { name: 'Sample Person', email: 'sample@example.com' }));
  const account = t.withIdentity({ subject: user });
  const elsewhere = await account.mutation(api.workspaces.manage.create, { name: 'Side project' });
  const row = (id: string) => ({ userId: user, id, sessionId: 'run', at: Date.now() - hour, app: 'github' as const, type: 'comment',
    title: id, destination: '', tool: 'x', result: 'error' as const, error: 'Resource not accessible', refs: {} });
  await t.run(async (ctx) => { for (const id of ['failed', 'other']) await ctx.db.insert('actions', row(id)); });
  const attention = async () => (await account.query(api.inbox.items.list, { attention: true, apps: [], sessions: [], search: '',
    paginationOpts: { cursor: null, numItems: 20 } })).page.map(({ item }) => item.id);
  const snoozedOnly = async () => (await account.query(api.inbox.items.list, { attention: false, apps: [], sessions: [], search: '', snooze: 'only',
    paginationOpts: { cursor: null, numItems: 20 } })).page.map(({ item }) => item.id);
  const count = async () => (await account.query(api.workspaces.manage.snapshot, { overviewOnly: true }))?.unread?.attention;
  return { t, user, account, elsewhere, attention, snoozedOnly, count };
}

describe('snooze', () => {
  it('takes an item out of Needs attention and its count, and brings it back when the time comes', async () => {
    vi.useFakeTimers();
    const { t, account, attention, snoozedOnly, count } = await setup();
    expect(await attention()).toEqual(['other', 'failed']);
    await account.mutation(api.inbox.snooze.snooze, { ids: ['failed'], until: Date.now() + 3 * hour });
    expect(await attention()).toEqual(['other']);
    expect(await snoozedOnly()).toEqual(['failed']);
    expect(await count()).toBe(1);
    vi.advanceTimersByTime(3 * hour + 1000);
    await t.finishInProgressScheduledFunctions();
    expect(await attention()).toEqual(['other', 'failed']);
    expect(await count()).toBe(2);
  });

  it('wakes at once when asked, and stops the timer', async () => {
    const { t, account, attention } = await setup();
    await account.mutation(api.inbox.snooze.snooze, { ids: ['failed'], until: Date.now() + hour });
    await account.mutation(api.inbox.snooze.unsnooze, { ids: ['failed'] });
    expect(await attention()).toEqual(['other', 'failed']);
    const pending = await t.run((ctx) => ctx.db.system.query('_scheduled_functions').collect());
    expect(pending.every(({ state }) => state.kind !== 'pending')).toBe(true);
  });

  it('wakes an item snoozed until its checks finish once none is still running', async () => {
    const { t, user, account, attention } = await setup();
    await account.mutation(api.inbox.snooze.snooze, { ids: ['failed'], untilChecks: true });
    const check = (done: boolean) => ({ name: 'pr.ci_passed', args: { repo: 'acme/api', pr: 142 }, state: done ? 'fails' as const : 'pending' as const, evidence: [], runs: 1, done });
    const claim = await t.run((ctx) => ctx.db.insert('statements', { userId: user, id: 's1', actionId: 'failed', sessionId: 'run', at: Date.now(),
      quote: 'CI is green', meaning: 'CI passed', checks: [check(false)], state: 'checking', shareKey: 'k1', history: [], generation: 1 }));
    const refresh = () => t.run(async (ctx) => {
      const row = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', 'failed')).unique();
      await refreshAction(ctx, row!, defaultSettings);
    });
    await refresh();
    expect(await attention()).toEqual(['other']);
    await t.run((ctx) => ctx.db.patch('statements', claim, { checks: [check(true)], state: 'false' }));
    await refresh();
    expect(await attention()).toEqual(['other', 'failed']);
  });

  it('wants a time ahead, a month at most, and only the workspace’s own items', async () => {
    const { account, elsewhere, attention } = await setup();
    await expect(account.mutation(api.inbox.snooze.snooze, { ids: ['failed'], until: Date.now() - 1000 })).rejects.toThrow('Choose a time in the future.');
    await expect(account.mutation(api.inbox.snooze.snooze, { ids: ['failed'], until: Date.now() + 40 * 24 * hour })).rejects.toThrow('Snooze for a month at most.');
    await account.mutation(api.inbox.snooze.snooze, { workspaceId: elsewhere, ids: ['failed'], until: Date.now() + hour });
    expect(await attention()).toEqual(['other', 'failed']);
  });
});

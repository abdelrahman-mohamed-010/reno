import { afterEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import { registerWorkflow } from './support/workflow-test';
import schema from '../convex/schema';
import { api, internal } from '../convex/_generated/api';
import { refreshAction } from '../convex/claims/lib/queue';
import { activityRetention, claimNotes, defaultSettings } from '../packages/core/index';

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
  const row = (id: string, fields: Record<string, unknown> = {}) => ({ userId: user, id, sessionId: 'run', at: Date.now() - hour, app: 'github' as const,
    type: 'comment', title: id, destination: '', tool: 'x', result: 'error' as const, error: 'Resource not accessible', refs: {}, ...fields });
  await t.run(async (ctx) => {
    await ctx.db.insert('actions', row('failed'));
    await ctx.db.insert('actions', row('other'));
    await ctx.db.insert('actions', row('checking', { app: 'slack', result: 'ok', error: undefined, claimNote: claimNotes.checking }));
  });
  const attention = async () => (await account.query(api.inbox.items.list, { attention: true, apps: [], sessions: [], search: '',
    paginationOpts: { cursor: null, numItems: 20 } })).page.map(({ item }) => item.id).sort();
  const snoozedOnly = async () => (await account.query(api.inbox.items.list, { attention: false, apps: [], sessions: [], search: '', snooze: 'only',
    paginationOpts: { cursor: null, numItems: 20 } })).page.map(({ item }) => item.id);
  const count = async () => (await account.query(api.workspaces.manage.snapshot, { overviewOnly: true }))?.unread?.attention;
  const action = (id: string) => t.run((ctx) => ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', id)).unique());
  const pending = () => t.run(async (ctx) => (await ctx.db.system.query('_scheduled_functions').collect()).filter(({ state }) => state.kind === 'pending'));
  return { t, user, account, elsewhere, attention, snoozedOnly, count, action, pending };
}

/** A claim on the "checking" item, as the checker leaves it: one CI check, still running or failed and watched. */
async function claim(t: Awaited<ReturnType<typeof setup>>['t'], user: string, failed: boolean) {
  const check = { name: 'pr.ci_passed', args: { repo: 'acme/api', pr: 142 }, state: failed ? 'fails' as const : 'pending' as const,
    evidence: [], runs: 1, done: false, strike: !failed, nextAt: Date.now() + hour };
  return t.run((ctx) => ctx.db.insert('statements', { userId: user, id: 'checking#0', actionId: 'checking', sessionId: 'run', at: Date.now() - hour,
    quote: 'CI is green', meaning: 'CI passed', checks: [check], state: failed ? 'false' : 'checking', shareKey: 'k1', history: [], generation: 0 }));
}

describe('snooze', () => {
  it('takes an item out of Needs attention and its count, and brings it back when the time comes', async () => {
    vi.useFakeTimers();
    const { t, account, attention, snoozedOnly, count } = await setup();
    expect(await attention()).toEqual(['failed', 'other']);
    await account.mutation(api.inbox.snooze.snooze, { ids: ['failed'], until: Date.now() + 3 * hour });
    expect(await attention()).toEqual(['other']);
    expect(await snoozedOnly()).toEqual(['failed']);
    expect(await count()).toBe(1);
    vi.advanceTimersByTime(3 * hour + 1000);
    await t.finishInProgressScheduledFunctions();
    expect(await attention()).toEqual(['failed', 'other']);
    expect(await count()).toBe(2);
  });

  it('keeps one wake-up per item, whether snoozed again, twice in one go, or woken early', async () => {
    const { account, attention, pending } = await setup();
    await account.mutation(api.inbox.snooze.snooze, { ids: ['failed', 'failed'], until: Date.now() + hour });
    expect(await pending()).toHaveLength(1);
    await account.mutation(api.inbox.snooze.snooze, { ids: ['failed'], until: Date.now() + 2 * hour });
    expect(await pending()).toHaveLength(1);
    await account.mutation(api.inbox.snooze.unsnooze, { ids: ['failed'] });
    expect(await pending()).toEqual([]);
    expect(await attention()).toEqual(['failed', 'other']);
  });

  it('never sends the wake-up job to the app', async () => {
    const { account, action } = await setup();
    await account.mutation(api.inbox.snooze.snooze, { ids: ['failed'], until: Date.now() + hour });
    const { item } = (await account.query(api.inbox.items.item, { id: 'failed' }))!;
    expect(item.snoozed).toEqual({ until: (await action('failed'))!.snoozed!.until, untilChecks: undefined });
  });

  it('wakes an item snoozed until its checks finish once a claim fails, though the check keeps watching', async () => {
    const { t, user, account, action } = await setup();
    await account.mutation(api.inbox.snooze.snooze, { ids: ['checking'], untilChecks: true });
    const id = await claim(t, user, false);
    const refresh = () => t.run(async (ctx) => refreshAction(ctx, (await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', 'checking')).unique())!, defaultSettings));
    await refresh();
    expect((await action('checking'))?.snoozed).toBeDefined();
    await t.run(async (ctx) => {
      const row = (await ctx.db.get('statements', id))!;
      await ctx.db.patch('statements', id, { state: 'false', checks: row.checks.map((check) => ({ ...check, state: 'fails' as const })) });
    });
    await refresh();
    expect((await action('checking'))?.snoozed).toBeUndefined();
  });

  it('wakes it when the read ends without claims, and refuses it when nothing is being checked', async () => {
    const { t, user, account, action } = await setup();
    await account.mutation(api.inbox.snooze.snooze, { ids: ['checking'], untilChecks: true });
    await t.mutation(internal.claims.reading.noteAction, { userId: user, actionId: 'checking', note: 'Reno couldn’t read the claims: Google Gemini was too busy to answer.' });
    expect((await action('checking'))?.snoozed).toBeUndefined();
    await expect(account.mutation(api.inbox.snooze.snooze, { ids: ['failed'], untilChecks: true }))
      .rejects.toThrow('Nothing is being checked on this item now. Choose a time instead.');
  });

  it('wakes a snoozed item when a check finds a new problem', async () => {
    const { t, user, account, action } = await setup();
    await account.mutation(api.inbox.snooze.snooze, { ids: ['checking'], until: Date.now() + 24 * hour });
    const id = await claim(t, user, false);
    await t.mutation(internal.claims.checking.record, { claimId: id, generation: 0, results: [{ index: 0, runs: 1, result: { state: 'fails', note: 'CI failed: lint.', evidence: [] } }] });
    expect((await t.run((ctx) => ctx.db.get('statements', id)))?.state).toBe('false');
    expect((await action('checking'))?.snoozed).toBeUndefined();
  });

  it('wants a time ahead, before Reno deletes the item, and only the workspace’s own items', async () => {
    const { t, user, account, elsewhere, attention } = await setup();
    await expect(account.mutation(api.inbox.snooze.snooze, { ids: ['failed'], until: Date.now() - 1000 })).rejects.toThrow('Choose a time in the future.');
    await t.run((ctx) => ctx.db.insert('actions', { userId: user, id: 'old', sessionId: 'run', at: Date.now() - activityRetention + 12 * hour,
      app: 'github', type: 'comment', title: 'old', destination: '', tool: 'x', result: 'error', refs: {} }));
    await expect(account.mutation(api.inbox.snooze.snooze, { ids: ['old'], until: Date.now() + 24 * hour })).rejects.toThrow('Reno deletes activity after 14 days');
    await account.mutation(api.inbox.snooze.snooze, { ids: ['old'], until: Date.now() + 3 * hour });
    await account.mutation(api.inbox.snooze.snooze, { workspaceId: elsewhere, ids: ['failed'], until: Date.now() + hour });
    expect(await attention()).toEqual(['failed', 'other']);
  });
});

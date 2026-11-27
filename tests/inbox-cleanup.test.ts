// "Delete reviewed" and "Delete all" in the list's menu: only what the list shows, only what was there when confirmed,
// never an item being undone, and each action with its claims.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import schema from '../convex/schema';
import { api } from '../convex/_generated/api';
import { loadModules } from './support/convex-modules';

const modules = import.meta.glob('../convex/**/*.ts');
beforeAll(() => loadModules(modules), 60_000);
afterEach(() => { vi.useRealTimers(); });

async function setup() {
  vi.useFakeTimers();
  const t = convexTest(schema, modules);
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  const userId = await t.run((ctx) => ctx.db.insert('users', { name: 'Test user' }));
  const account = t.withIdentity({ subject: userId });
  const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Acme' });
  const add = (id: string, fields: Record<string, unknown> = {}) => t.run((ctx) => ctx.db.insert('actions', {
    userId, workspaceId, id, sessionId: 's', at: Date.now(), title: id, destination: '', tool: 'Fixture', result: 'ok', app: 'github', type: 'comment',
    refs: {}, ...fields,
  } as never));
  const claim = (actionId: string) => t.run((ctx) => ctx.db.insert('statements', {
    userId, workspaceId, id: `${actionId}#0`, actionId, sessionId: 's', at: Date.now(), quote: '#24 is merged.', meaning: '#24 is merged.',
    state: 'true', checks: [], shareKey: `${actionId}#0`, history: [], generation: 1,
  } as never));
  const ids = async () => (await t.run((ctx) => ctx.db.query('actions').collect())).map(({ id }) => id).sort();
  const list = { workspaceId, attention: false, apps: [], sessions: [], search: '' };
  const run = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  /** Deletes what the list shows, a moment after the items were captured, as a person's click always is. */
  const remove = async (args: Record<string, unknown>) => {
    vi.advanceTimersByTime(1000);
    await account.mutation(api.inbox.cleanup.remove, { ...list, ...args } as never);
  };
  return { t, account, add, claim, ids, list, run, remove, workspaceId };
}

describe('deleting what a list shows', () => {
  it('deletes only reviewed items, counts first, and takes their claims along', async () => {
    const { t, account, add, claim, ids, list, run, remove } = await setup();
    await add('seen', { reviewed: true });
    await add('fresh');
    await claim('seen');
    await claim('fresh');
    await expect(account.query(api.inbox.cleanup.count, { ...list, reviewedOnly: true })).resolves.toEqual({ count: 1, unreviewed: 0, more: false });
    await expect(account.query(api.inbox.cleanup.count, { ...list, reviewedOnly: false })).resolves.toEqual({ count: 2, unreviewed: 1, more: false });
    await remove({ reviewedOnly: true });
    await run();
    expect(await ids()).toEqual(['fresh']);
    expect((await t.run((ctx) => ctx.db.query('statements').collect())).map(({ actionId }) => actionId)).toEqual(['fresh']);
  });

  it('follows the list’s filters and search, and never reviewed items in a list of ones to review', async () => {
    const { account, add, ids, list, run, remove } = await setup();
    await add('github-failed', { result: 'error' });
    await add('github-ok');
    await add('slack-failed', { app: 'slack', type: 'message', result: 'error' });
    await add('github-search', { content: 'Deploy the checkout fix' });
    await remove({ apps: ['github'], result: 'error', reviewedOnly: false });
    await run();
    expect(await ids()).toEqual(['github-ok', 'github-search', 'slack-failed']);
    await remove({ search: 'checkout', reviewedOnly: false });
    await run();
    expect(await ids()).toEqual(['github-ok', 'slack-failed']);
    // Needs attention lists only items to review: "Delete reviewed" there has nothing to delete.
    await expect(account.query(api.inbox.cleanup.count, { ...list, attention: true, reviewedOnly: true })).resolves.toEqual({ count: 0, unreviewed: 0, more: false });
  });

  it('leaves what arrived after the confirm, and an item being undone right now', async () => {
    const { t, add, ids, run, remove } = await setup();
    await add('old');
    await add('undoing', { undoLease: { id: 'undo_fixture', until: Date.now() + 60_000 } });
    await remove({ reviewedOnly: false });
    // Captured after the person confirmed, before the delete ran.
    vi.advanceTimersByTime(5);
    await add('newer');
    await run();
    expect(await ids()).toEqual(['newer', 'undoing']);
    await t.run(async (ctx) => {
      const row = (await ctx.db.query('actions').collect()).find(({ id }) => id === 'undoing')!;
      expect(row.undoLease?.id).toBe('undo_fixture');
    });
  });

  it('works through a long list in batches', async () => {
    const { account, add, ids, list, run, remove } = await setup();
    for (let index = 0; index < 230; index++) await add(`item-${index}`, { reviewed: true });
    await expect(account.query(api.inbox.cleanup.count, { ...list, reviewedOnly: true })).resolves.toMatchObject({ count: 230, more: false });
    await remove({ reviewedOnly: true });
    await run();
    expect(await ids()).toEqual([]);
  });

  it('only for the person’s own workspace', async () => {
    const { t, list } = await setup();
    const stranger = await t.run((ctx) => ctx.db.insert('users', { name: 'Someone else' }));
    await expect(t.withIdentity({ subject: stranger }).mutation(api.inbox.cleanup.remove, { ...list, reviewedOnly: false })).rejects.toThrow();
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import { registerWorkflow } from './support/workflow-test';
import schema from '../convex/schema';
import { api } from '../convex/_generated/api';
import { matchesAdvancedFilters, readAdvancedFilters } from '../apps/web/src/features/inbox/lib/filters';
import { reviewPrompt } from '../apps/web/src/features/inbox/lib/review-prompt';
import { noteLimit, type Action } from '../packages/core/index';

afterEach(() => { vi.unstubAllEnvs(); });

async function setup() {
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  const t = convexTest(schema, import.meta.glob('../convex/**/*.ts'));
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  registerWorkflow(t);
  const [user, other] = await t.run(async (ctx) => [
    await ctx.db.insert('users', { name: 'Sample Person' }), await ctx.db.insert('users', { name: 'Other Person' }),
  ]);
  const account = t.withIdentity({ subject: user });
  const stranger = t.withIdentity({ subject: other });
  const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Acme' });
  const elsewhere = await account.mutation(api.workspaces.manage.create, { name: 'Side project' });
  const theirs = await stranger.mutation(api.workspaces.manage.create, { name: 'Theirs' });
  await t.run(async (ctx) => {
    for (const [id, at] of [['merged', 2_000], ['opened', 1_000]] as const) {
      await ctx.db.insert('actions', { userId: user, workspaceId, id, sessionId: 'run', at, app: 'github', type: 'comment',
        title: `Comment ${id}`, destination: '', tool: 'x', result: 'ok', refs: {} });
    }
  });
  const noteOf = (id: string) => t.run(async (ctx) =>
    (await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', id)).unique())?.note);
  const list = (filters: { note?: 'with'; search?: string } = {}) => account.query(api.inbox.items.list, {
    workspaceId, attention: false, apps: [], sessions: [], search: filters.search ?? '', note: filters.note, paginationOpts: { cursor: null, numItems: 20 },
  }).then(({ page }) => page.map(({ item }) => item.id));
  return { account, stranger, workspaceId, elsewhere, theirs, noteOf, list };
}

describe('notes on an item', () => {
  it('saves trimmed text, keeps the time when nothing changed, and an empty note deletes it', async () => {
    const { account, workspaceId, noteOf } = await setup();
    await account.mutation(api.inbox.notes.save, { workspaceId, actionId: 'merged', text: '  Asked Sam to post a correction.\n' });
    const saved = await noteOf('merged');
    expect(saved?.text).toBe('Asked Sam to post a correction.');
    await account.mutation(api.inbox.notes.save, { workspaceId, actionId: 'merged', text: 'Asked Sam to post a correction.' });
    expect((await noteOf('merged'))?.at).toBe(saved?.at);
    await account.mutation(api.inbox.notes.save, { workspaceId, actionId: 'merged', text: '   ' });
    expect(await noteOf('merged')).toBeNull();
  });

  it('refuses a note over the limit', async () => {
    const { account, workspaceId, noteOf } = await setup();
    await expect(account.mutation(api.inbox.notes.save, { workspaceId, actionId: 'merged', text: 'x'.repeat(noteLimit + 1) }))
      .rejects.toThrow('Keep the note under 4,000 characters.');
    await account.mutation(api.inbox.notes.save, { workspaceId, actionId: 'merged', text: 'x'.repeat(noteLimit) });
    expect((await noteOf('merged'))?.text).toHaveLength(noteLimit);
  });

  it('only writes on the person’s own item, in its workspace', async () => {
    const { account, stranger, workspaceId, elsewhere, theirs, noteOf } = await setup();
    await expect(account.mutation(api.inbox.notes.save, { workspaceId: elsewhere, actionId: 'merged', text: 'Wrong place' }))
      .rejects.toThrow('This action is unavailable.');
    await expect(account.mutation(api.inbox.notes.save, { workspaceId, actionId: 'missing', text: 'Nothing here' }))
      .rejects.toThrow('This action is unavailable.');
    await expect(stranger.mutation(api.inbox.notes.save, { workspaceId: theirs, actionId: 'merged', text: 'Not mine' }))
      .rejects.toThrow('This action is unavailable.');
    await expect(stranger.mutation(api.inbox.notes.save, { workspaceId, actionId: 'merged', text: 'Not mine' })).rejects.toThrow();
    expect(await noteOf('merged')).toBeNull();
  });

  it('filters the inbox to items with a note, and finds items by their note', async () => {
    const { account, workspaceId, list } = await setup();
    await account.mutation(api.inbox.notes.save, { workspaceId, actionId: 'opened', text: 'Check the deploy on Monday' });
    expect(await list()).toEqual(['merged', 'opened']);
    expect(await list({ note: 'with' })).toEqual(['opened']);
    expect(await list({ search: 'deploy on monday' })).toEqual(['opened']);
  });
});

describe('notes in the app', () => {
  const item: Action = { id: 'merged', sessionId: 's', at: 0, app: 'github', type: 'comment', title: 'Comment', destination: '', tool: 'x', result: 'ok', refs: {} };
  const noted = { ...item, note: { text: 'Asked Sam to post a correction.', at: 1 } };

  it('matches the Has a note filter on a pinned item', () => {
    const filters = readAdvancedFilters(new URLSearchParams('note=with'));
    expect(matchesAdvancedFilters(noted, filters)).toBe(true);
    expect(matchesAdvancedFilters(item, filters)).toBe(false);
  });

  it('puts the note in the prompt the person copies', () => {
    expect(reviewPrompt({ item: noted, reviewUrl: 'http://localhost/review' })).toContain('## My note\n\n');
    expect(reviewPrompt({ item, reviewUrl: 'http://localhost/review' })).not.toContain('My note');
  });
});

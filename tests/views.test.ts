import { afterEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import { registerWorkflow } from './support/workflow-test';
import schema from '../convex/schema';
import { api } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import { viewName } from '../apps/web/src/features/inbox/lib/filters';
import { currentView, viewGlyph } from '../apps/web/src/lib/views';
import { viewQuery } from '../packages/core/index';

afterEach(() => { vi.unstubAllEnvs(); });

async function setup() {
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  const t = convexTest(schema, import.meta.glob('../convex/**/*.ts'));
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  registerWorkflow(t);
  const [user, other] = await t.run(async (ctx) => [
    await ctx.db.insert('users', { name: 'Sample Person', email: 'sample@example.com' }),
    await ctx.db.insert('users', { name: 'Other Person', email: 'other@example.com' }),
  ]);
  const account = t.withIdentity({ subject: user });
  const stranger = t.withIdentity({ subject: other });
  const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Acme' });
  const views = async () => (await account.query(api.workspaces.manage.snapshot, { workspaceId }))?.views ?? [];
  return { t, account, stranger, workspaceId, views };
}

describe('saved views', () => {
  it('keep the filters only, in a stable order, and can be renamed and deleted', async () => {
    const { account, workspaceId, views } = await setup();
    await account.mutation(api.inbox.views.save, { workspaceId, name: '  False claims  in Slack ', path: 'all', query: 'claims=false&item=a1&app=slack&workspace=x' });
    const [view] = await views();
    expect(view).toMatchObject({ name: 'False claims in Slack', path: 'all', query: 'app=slack&claims=false' });
    await account.mutation(api.inbox.views.rename, { workspaceId, id: view.id as Id<'views'>, name: 'Slack lies' });
    expect((await views())[0].name).toBe('Slack lies');
    await account.mutation(api.inbox.views.remove, { workspaceId, id: view.id as Id<'views'> });
    expect(await views()).toEqual([]);
  });

  it('belong to their workspace and person, with a name and at most 30', async () => {
    const { account, stranger, workspaceId, views } = await setup();
    const id = await account.mutation(api.inbox.views.save, { workspaceId, name: 'Failed writes', path: 'inbox', query: 'result=error' });
    expect((await account.query(api.workspaces.manage.snapshot, {}))?.views).toEqual([]);
    await expect(stranger.mutation(api.inbox.views.remove, { id })).rejects.toThrow('This view is unavailable.');
    await expect(account.mutation(api.inbox.views.save, { workspaceId, name: '   ', path: 'all', query: '' })).rejects.toThrow('Name the view.');
    for (let n = 1; n < 30; n += 1) await account.mutation(api.inbox.views.save, { workspaceId, name: `View ${n}`, path: 'all', query: `q=${n}` });
    await expect(account.mutation(api.inbox.views.save, { workspaceId, name: 'One more', path: 'all', query: '' })).rejects.toThrow('Keep up to 30 views');
    expect(await views()).toHaveLength(30);
  });

  it('go with the workspace or the account when it is deleted', async () => {
    const { t, account, stranger, workspaceId } = await setup();
    await account.mutation(api.inbox.views.save, { workspaceId, name: 'Failed writes', path: 'inbox', query: 'result=error' });
    await account.mutation(api.workspaces.manage.remove, { workspaceId });
    await t.finishAllScheduledFunctions(() => {});
    expect(await t.run((ctx) => ctx.db.query('views').collect())).toEqual([]);
    await stranger.mutation(api.inbox.views.save, { name: 'Mine', path: 'all', query: '' });
    await stranger.mutation(api.account.data.deleteData, {});
    await t.finishAllScheduledFunctions(() => {});
    expect(await t.run((ctx) => ctx.db.query('views').collect())).toEqual([]);
  });
});

describe('views in the app', () => {
  it('match a page by its filters, whatever their order or the open item', () => {
    const views = [{ id: 'v1', name: 'Slack lies', path: 'all' as const, query: 'app=slack&claims=false' }];
    expect(viewQuery(new URLSearchParams('claims=false&app=slack&item=a1&workspace=w'))).toBe('app=slack&claims=false');
    expect(viewQuery('app=slack&app=github')).toBe(viewQuery('app=github&app=slack'));
    expect(currentView(views, '/all', new URLSearchParams('claims=false&item=a9&app=slack'))?.id).toBe('v1');
    expect(currentView(views, '/inbox', new URLSearchParams('claims=false&app=slack'))).toBeUndefined();
  });

  it('suggest a name from the filters', () => {
    const none = { review: undefined, result: undefined, agent: undefined, claims: undefined, note: undefined, snooze: undefined };
    expect(viewName({ attention: false, apps: ['slack'], sessions: [], search: '', advanced: { ...none, claims: 'false' }, date: { preset: '7d' } }))
      .toBe('Claims that didn’t match in Slack · Last 7 days');
    expect(viewName({ attention: true, apps: [], sessions: [], search: '', advanced: { ...none, result: 'error' } })).toBe('Failed writes');
  });

  it('get an icon from their own filters: what they’re about, and the state they narrow to', () => {
    const glyph = (query: string, path: 'all' | 'inbox' = 'all') => viewGlyph({ path, query });
    expect(glyph('app=slack&claims=false')).toEqual({ logo: 'slack', badge: { icon: 'bad', tone: 'warn' } });
    expect(glyph('app=slack&result=error')).toEqual({ logo: 'slack', badge: { icon: 'alert', tone: 'warn' } });
    expect(glyph('app=github')).toEqual({ logo: 'github', badge: undefined });
    expect(glyph('agent=cursor&snooze=only')).toEqual({ logo: 'cursor', badge: { icon: 'snooze', tone: 'mute' } });
    expect(glyph('app=github&app=slack&when=7d')).toEqual({ icon: 'layers', badge: { icon: 'calendar', tone: 'mute' } });
    expect(glyph('app=operations')).toEqual({ logo: 'operations', badge: undefined });
    // Only a state: the state is the icon. No filters: the page's own icon.
    expect(glyph('claims=cant_tell')).toEqual({ icon: 'help' });
    expect(glyph('note=with')).toEqual({ icon: 'note' });
    expect(glyph('', 'inbox')).toEqual({ icon: 'attention' });
    expect(glyph('app=unknown')).toEqual({ icon: 'layers' });
  });
});

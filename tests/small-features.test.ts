import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import schema from '../convex/schema';
import { api, internal } from '../convex/_generated/api';
import { registerWorkflow } from './support/workflow-test';
import { loadModules } from './support/convex-modules';

const modules = import.meta.glob('../convex/**/*.ts');
beforeAll(() => loadModules(modules), 60_000);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function setupConvex() {
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  const t = convexTest(schema, modules);
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  registerWorkflow(t);
  const userId = await t.run((ctx) => ctx.db.insert('users', { name: 'Sample Person', email: 'sample@example.com' }));
  const account = t.withIdentity({ subject: userId });
  const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Acme' });
  return { t, userId, account, workspaceId };
}

describe('a workspace’s own secret formats (#20)', () => {
  it('saves a prefix or exact text, and refuses regular expressions and short patterns', async () => {
    const { account, workspaceId } = await setupConvex();
    await expect(account.mutation(api.workspaces.settings.update, {
      workspaceId, value: { redactions: [{ pattern: '(a+)+', mode: 'regex' as never }] },
    })).rejects.toThrow();
    await expect(account.mutation(api.workspaces.settings.update, {
      workspaceId, value: { redactions: [{ pattern: 'abc', mode: 'prefix' }] },
    })).rejects.toThrow(/at least 4/);

    await account.mutation(api.workspaces.settings.update, {
      workspaceId, value: { redactions: [{ pattern: ' acme_live_ ', mode: 'prefix', label: ' Internal API key ' }] },
    });
    const snapshot = await account.query(api.workspaces.manage.snapshot, { workspaceId });
    expect(snapshot?.settings.redactions).toEqual([{ pattern: 'acme_live_', mode: 'prefix', label: 'Internal API key' }]);
  });
});

describe('a workspace’s own secret formats at capture (#20)', () => {
  it('hides them before the action is saved, so claims, the inbox and workflows never see them', async () => {
    const { t, userId, account, workspaceId } = await setupConvex();
    vi.stubGlobal('fetch', vi.fn(async (input: string) => { throw new Error(`Unexpected request ${input}`); }));
    const machineId = await t.run((ctx) => ctx.db.insert('machines', { userId, label: 'Laptop', tokenHash: 'test-hash', createdAt: Date.now() }));
    const folderId = await account.mutation(api.capture.folders.link, { workspaceId, machineId, path: '/work/acme' });
    const before = await t.mutation(internal.capture.folders.sync, { tokenHash: 'test-hash', checks: [] });
    const routes = await t.mutation(internal.capture.folders.sync, { tokenHash: 'test-hash', revision: before?.revision, checks: [{ id: folderId, status: 'linked' }] });
    await account.mutation(api.workspaces.settings.update, {
      workspaceId, value: { redactions: [{ pattern: 'acme_live_', mode: 'prefix' }, { pattern: 'internal.acme.corp', mode: 'exact' }] },
    });

    await t.mutation(internal.capture.ingest.ingest, {
      tokenHash: 'test-hash', folderLinkId: folderId, folderRevision: routes!.revision,
      capture: {
        id: 'note-1', sessionId: 'session-1', at: Date.now(), kind: 'tool', result: 'ok', tool: 'mcp__linear__save_comment',
        content: 'Deployed with acme_live_9xK2pQ8 to Internal.Acme.Corp, see ENG-12.',
        refs: { commentId: '0f5c1b2a-1111-4222-8333-444455556666', issue: 'ENG-12' },
      } as never,
    });
    const row = await t.run(async (ctx) => ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', `workspace:${workspaceId}:machine:${machineId}:note-1`)).unique());
    expect(row?.content).toBe('Deployed with [redacted] to [redacted], see ENG-12.');
  });
});

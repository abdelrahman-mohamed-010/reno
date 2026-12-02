import { afterEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import { registerWorkflow } from './support/workflow-test';
import schema from '../convex/schema';
import { api, internal } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function setup() {
  vi.useFakeTimers();
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  const t = convexTest(schema, import.meta.glob('../convex/**/*.ts'));
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  registerWorkflow(t);
  const { user, machineId } = await t.run(async (ctx) => {
    const user = await ctx.db.insert('users', { name: 'Test user' });
    const machineId = await ctx.db.insert('machines', { userId: user, label: 'Laptop', tokenHash: 'test-hash', createdAt: Date.now() });
    return { user, machineId };
  });
  const account = t.withIdentity({ subject: user });
  // A workspace with a linked folder, a captured action, a claim, an integration and a workflow; Personal has an action too.
  const fill = async (workspaceId: Id<'workspaces'> | undefined, path: string, id: string) => {
    const folderId = await account.mutation(api.capture.folders.link, { workspaceId, machineId, path });
    const before = await t.mutation(internal.capture.folders.sync, { tokenHash: 'test-hash', checks: [] });
    const routes = await t.mutation(internal.capture.folders.sync, { tokenHash: 'test-hash', revision: before?.revision, checks: [{ id: folderId, status: 'linked' }] });
    const createdAt = (await t.run((ctx) => ctx.db.get('folderLinks', folderId)))!.createdAt;
    vi.advanceTimersByTime(1_000);
    await t.mutation(internal.capture.ingest.ingest, { tokenHash: 'test-hash', folderLinkId: folderId, folderRevision: routes!.revision, capture: {
      id, sessionId: `${id}-session`, at: Math.max(createdAt + 1, Date.now()), kind: 'tool', tool: 'mcp__slack__post_message', result: 'ok',
      content: '#42 is merged.', destination: '#eng', refs: { channel: 'C1', messageId: '1.1' },
    } });
    const [action] = await t.run((ctx) => ctx.db.query('actions').withIndex('by_user_workspace_at', (q) => q.eq('userId', user).eq('workspaceId', workspaceId)).collect());
    await t.run(async (ctx) => {
      await ctx.db.insert('statements', { userId: user, workspaceId, id: `${action.id}#0`, actionId: action.id, sessionId: action.sessionId, at: Date.now(),
        quote: '#42 is merged', meaning: '#42 is merged', checks: [], state: 'cant_tell', shareKey: id, history: [], generation: 0 });
      // Your answer on a claim outlives retention, but not the workspace.
      await ctx.db.insert('claimFeedback', { userId: user, workspaceId, actionId: action.id, statementId: `${action.id}#0`, shareKey: id,
        check: 'pr.merged', verdict: 'false', lagMs: 0, right: false, at: Date.now() });
      await ctx.db.insert('integrations', { userId: user, workspaceId, provider: 'github', encryptedToken: 'fixture' });
    });
    await account.mutation(api.workflows.manage.create, { workspaceId });
  };
  return { t, user, machineId, account, fill };
}

const tables = ['folderLinks', 'workspace', 'integrations', 'sessions', 'events', 'actions', 'statements', 'claimFeedback', 'workflows'] as const;

describe('deleting a workspace', () => {
  it('removes everything in it, keeps Personal, and stops the device sending to it', async () => {
    const { t, user, machineId, account, fill } = await setup();
    const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Acme' });
    await fill(workspaceId, '/work/acme', 'acme-post');
    await fill(undefined, '/work/personal', 'personal-post');
    const revision = (await t.run((ctx) => ctx.db.get('machines', machineId)))!.folderRevision ?? 0;

    await account.mutation(api.workspaces.manage.remove, { workspaceId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect((await account.query(api.workspaces.manage.list, {})).map(({ name }) => name)).toEqual(['Personal']);
    const left = await t.run(async (ctx) => Object.fromEntries(await Promise.all(tables.map(async (table) =>
      [table, (await ctx.db.query(table).collect()).filter((row) => (row as { userId?: string }).userId === user).map((row) => (row as { workspaceId?: string }).workspaceId ?? 'personal')] as const))));
    for (const table of tables) expect(left[table], table).not.toContain(workspaceId);
    expect(left.actions).toEqual(['personal']);
    expect(left.folderLinks).toEqual(['personal']);
    const machine = await t.run((ctx) => ctx.db.get('machines', machineId));
    expect(machine!.revokedAt).toBeUndefined();
    expect(machine!.folderRevision).toBeGreaterThan(revision);
    await expect(account.query(api.workspaces.manage.snapshot, { workspaceId })).rejects.toThrow('Workspace unavailable');
  });

  it('only deletes your own workspaces', async () => {
    const { t, account } = await setup();
    const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Acme' });
    const someone = await t.run((ctx) => ctx.db.insert('users', { name: 'Someone else' }));
    await expect(t.withIdentity({ subject: someone }).mutation(api.workspaces.manage.remove, { workspaceId })).rejects.toThrow('Workspace unavailable');
    expect((await account.query(api.workspaces.manage.list, {})).map(({ name }) => name)).toEqual(['Personal', 'Acme']);
  });
});

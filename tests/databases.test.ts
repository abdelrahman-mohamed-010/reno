import { afterEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import { registerWorkflow } from './support/workflow-test';
import schema from '../convex/schema';
import { api, internal } from '../convex/_generated/api';
import { normalize } from '../packages/cli/hooks';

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
  const folderId = await account.mutation(api.capture.folders.link, { workspaceId: undefined, machineId, path: '/work/acme' });
  const before = await t.mutation(internal.capture.folders.sync, { tokenHash: 'test-hash', checks: [] });
  const routes = await t.mutation(internal.capture.folders.sync, { tokenHash: 'test-hash', revision: before?.revision, checks: [{ id: folderId, status: 'linked' }] });
  const createdAt = (await t.run((ctx) => ctx.db.get('folderLinks', folderId)))!.createdAt;
  vi.advanceTimersByTime(1_000);
  // What the collector sends for an agent's tool call, through its own normalizer.
  const capture = async (id: string, tool_name: string, tool_input: object) => {
    const { record } = normalize({ hook_event_name: 'PostToolUse', session_id: 'session', tool_name, tool_use_id: id, tool_input, tool_response: { content: [] } },
      Math.max(createdAt + 1, Date.now()))!;
    await t.mutation(internal.capture.ingest.ingest, { tokenHash: 'test-hash', folderLinkId: folderId, folderRevision: routes!.revision, capture: record });
    return record.id;
  };
  const action = async (id: string) => (await t.run((ctx) => ctx.db.query('actions').collect())).find((row) => row.id.endsWith(id));
  return { t, account, capture, action };
}

describe('database changes', () => {
  it('puts a destructive change in Needs attention and records an ordinary one quietly', async () => {
    const { account, capture, action } = await setup();
    const dropped = await capture('drop', 'mcp__supabase__execute_sql', { project_id: 'acme', query: 'drop table carts' });
    const updated = await capture('update', 'mcp__supabase__execute_sql', { project_id: 'acme', query: 'update carts set paid = true where id = 3' });
    await capture('read', 'mcp__supabase__execute_sql', { project_id: 'acme', query: 'select * from carts' });

    expect(await action(dropped)).toMatchObject({ app: 'database', type: 'destructive_change', title: 'Dropped table carts', destination: 'acme',
      content: 'drop table carts', reviewRequested: true, refs: { database: 'supabase', destructive: true } });
    expect(await action(updated)).toMatchObject({ app: 'database', type: 'change', title: 'Updated carts' });
    expect((await action(updated))?.reviewRequested).toBeUndefined();
    expect(await action('read')).toBeUndefined();

    const { page } = await account.query(api.inbox.items.list, { workspaceId: undefined, attention: true, apps: ['database'], sessions: [], search: '',
      paginationOpts: { cursor: null, numItems: 20 } });
    expect(page.map(({ item }) => item.title)).toEqual(['Dropped table carts']);
  });

  it('follows the capture rules people set for databases', async () => {
    const { account, capture, action } = await setup();
    await account.mutation(api.workspaces.settings.updateCaptureRule, { workspaceId: undefined, rule: 'database_destructive', mode: 'record' });
    await account.mutation(api.workspaces.settings.updateCaptureRule, { workspaceId: undefined, rule: 'database_change', mode: 'skip' });
    const dropped = await capture('drop', 'mcp__neon__run_sql', { projectId: 'acme', sql: 'drop table carts' });
    await capture('insert', 'mcp__neon__run_sql', { projectId: 'acme', sql: 'insert into carts values (1)' });
    expect((await action(dropped))?.reviewRequested).toBeUndefined();
    expect(await action('insert')).toBeUndefined();
  });
});

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import schema from '../convex/schema';
import { api, internal } from '../convex/_generated/api';
import { defaultNodeSettings, type WorkflowDefinition } from '../packages/core/index';
import { buildSnoozeOptions } from '../apps/web/src/features/inbox/hooks/use-snooze';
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

describe('quick snooze presets (#10)', () => {
  it('provides 1h, 3h, tomorrow, next week, and optional until-checks-finish presets', () => {
    const basic = buildSnoozeOptions({ earliestAt: Date.now() });
    expect(basic.map((o) => o.id)).toEqual(['1h', '3h', 'tomorrow', 'week']);
    expect(basic.every((o) => !o.disabled)).toBe(true);

    const checking = buildSnoozeOptions({ earliestAt: Date.now(), checking: true });
    expect(checking.map((o) => o.id)).toEqual(['1h', '3h', 'tomorrow', 'week', 'checks']);
    expect(checking.at(-1)?.untilChecks).toBe(true);
  });
});

describe('test webhook ping action (#2)', () => {
  it('sends a signed HMAC-SHA256 test ping and rejects private URLs', async () => {
    const { account, workspaceId } = await setupConvex();
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, key) => { headers[key.toLowerCase()] = value; });
      calls.push({ url: input, headers, body: String(init?.body ?? '') });
      return Response.json({ ok: true, id: 'evt_1' }, { status: 200 });
    }));

    const reply = await account.action(api.workflows.test.pingWebhook, {
      workspaceId,
      url: 'https://hooks.example.com/reno',
      signingSecret: 'whsec_test_123456',
      workflowName: 'Alert webhook',
    });
    expect(reply.ok).toBe(true);
    expect(reply.status).toBe(200);
    expect(reply.signed).toBe(true);
    // Only the status comes back, never what the endpoint answered.
    expect(reply).not.toHaveProperty('snippet');
    expect(JSON.stringify(reply)).not.toContain('evt_1');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers['x-reno-event']).toBe('test');
    expect(calls[0]!.headers['x-reno-signature-256']).toMatch(/^t=\d+,v1=[a-f0-9]{64}$/);
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ event: 'test', workspace: { name: 'Acme' }, workflow: { name: 'Alert webhook' } });

    await expect(account.action(api.workflows.test.pingWebhook, {
      workspaceId,
      url: 'http://127.0.0.1:8080/hook',
    })).rejects.toThrow();
  });
});

describe('7-day workflow run stats (#6)', () => {
  it('aggregates total and failed runs over the last 7 days per workflow', async () => {
    const { t, userId, account, workspaceId } = await setupConvex();
    const definition: WorkflowDefinition = {
      version: 1,
      nodes: [
        { id: 't1', type: 'trigger.action', position: { x: 0, y: 0 }, settings: defaultNodeSettings('trigger.action') },
        { id: 'a1', type: 'act.mark', position: { x: 240, y: 0 }, settings: defaultNodeSettings('act.mark') },
      ],
      edges: [{ id: 'e1', source: 't1', sourceHandle: 'main', target: 'a1' }],
    };
    const workflowId = await account.mutation(api.workflows.manage.create, { workspaceId });
    await account.mutation(api.workflows.manage.save, {
      workspaceId, id: workflowId, revision: 1, name: 'Flag failures', definition,
    });
    const now = Date.now();
    const day = 86_400_000;
    await t.run(async (ctx) => {
      const insert = (status: 'succeeded' | 'failed', at: number, key: string) => ctx.db.insert('workflowRuns', {
        userId, workspaceId, workflowId, workflowName: 'Flag failures',
        event: { type: 'action', actionId: key }, eventKey: key,
        subject: { title: key }, definition, status, at,
      });
      await insert('succeeded', now - day, 'r1');
      await insert('failed', now - 2 * day, 'r2');
      await insert('succeeded', now - 3 * day, 'r3');
      // Older than 7 days — excluded from recentRuns
      await insert('failed', now - 10 * day, 'r-old');
    });

    const list = await account.query(api.workflows.manage.list, { workspaceId, since: now - 7 * day });
    expect(list).toHaveLength(1);
    expect(list[0]!.recentRuns).toEqual({ total: 3, failed: 1 });
    // Without a time to count from (the Runs page), the query reads no runs.
    const plain = await account.query(api.workflows.manage.list, { workspaceId });
    expect(plain[0]!.recentRuns).toBeUndefined();
  });
});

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

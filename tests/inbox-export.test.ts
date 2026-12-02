// Backend CSV and JSON export (convex/inbox/exports.ts): follows the list's own filters and search across all pages,
// includes session metadata, and enforces user and workspace boundaries.
import { beforeAll, describe, expect, it } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import schema from '../convex/schema';
import { api } from '../convex/_generated/api';
import { loadModules } from './support/convex-modules';

const modules = import.meta.glob('../convex/**/*.ts');
beforeAll(() => loadModules(modules), 60_000);

async function setup() {
  const t = convexTest(schema, modules);
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  const userId = await t.run((ctx) => ctx.db.insert('users', { name: 'Maya Chen' }));
  const account = t.withIdentity({ subject: userId });
  const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Acme' });
  const addSession = (id: string, fields: Record<string, unknown> = {}) => t.run((ctx) => ctx.db.insert('sessions', {
    userId, workspaceId, id, repo: 'acme/web', branch: 'fix/checkout', startedAt: Date.parse('2026-12-01T09:00:00Z'), ...fields,
  } as never));
  const addAction = (id: string, fields: Record<string, unknown> = {}) => t.run((ctx) => ctx.db.insert('actions', {
    userId, workspaceId, id, sessionId: 'sess-1', at: Date.parse('2026-12-01T09:30:00Z'), title: id,
    destination: '#general', tool: 'Fixture', result: 'ok', app: 'github', type: 'comment', refs: {}, ...fields,
  } as never));
  const list = { workspaceId, attention: false, apps: [] as ('github' | 'slack')[], sessions: [] as string[], search: '' };
  return { t, account, userId, workspaceId, addSession, addAction, list };
}

describe('backend inbox export', () => {
  it('exports matching actions as CSV and JSON with session metadata and respects filters + branch search', async () => {
    const { account, addSession, addAction, list } = await setup();
    await addSession('sess-1', { repo: 'acme/web', branch: 'fix/checkout' });
    await addSession('sess-2', { repo: 'acme/api', branch: 'feat/billing' });
    await addAction('act-slack-flagged', {
      sessionId: 'sess-1',
      at: Date.parse('2026-12-01T09:42:00Z'),
      app: 'slack',
      type: 'message',
      title: 'Sent a message in #customers',
      destination: '#customers',
      content: '=SUM(A1:A2) retry fix is live',
      refs: { url: 'https://acme.slack.com/archives/C1/p1' },
      workflowFlag: { workflowId: 'wf-1', name: 'Sensitive channels', at: Date.parse('2026-12-01T09:42:01Z') },
    });
    await addAction('act-github-ok', {
      sessionId: 'sess-2',
      at: Date.parse('2026-12-01T09:45:00Z'),
      app: 'github',
      type: 'pull_request',
      title: 'Opened pull request #318',
      reviewed: true,
    });

    const csvResult = await account.action(api.inbox.exports.generate, {
      ...list,
      attention: true,
      format: 'csv',
      view: 'Needs attention',
    });
    expect(csvResult.count).toBe(1);
    expect(csvResult.truncated).toBe(false);
    expect(csvResult.mimeType).toBe('text/csv;charset=utf-8');
    expect(csvResult.filename).toMatch(/^reno-needs-attention-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(csvResult.content.startsWith('\uFEFFtime_iso,agent,service,')).toBe(true);
    expect(csvResult.content).toContain("'=SUM(A1:A2) retry fix is live");
    expect(csvResult.content).toContain('acme/web,fix/checkout');
    expect(csvResult.content).not.toContain('Opened pull request #318');

    // Search matches against the session branch on the backend.
    const jsonResult = await account.action(api.inbox.exports.generate, {
      ...list,
      search: 'feat/billing',
      format: 'json',
      view: 'All actions',
    });
    expect(jsonResult.count).toBe(1);
    expect(jsonResult.mimeType).toBe('application/json;charset=utf-8');
    const parsed = JSON.parse(jsonResult.content);
    expect(parsed.view).toBe('All actions');
    expect(parsed.partial).toBe(false);
    expect(parsed.actions).toHaveLength(1);
    expect(parsed.actions[0]).toMatchObject({
      title: 'Opened pull request #318',
      repo: 'acme/api',
      branch: 'feat/billing',
      status: 'reviewed',
    });
  });

  it('pages across multiple backend pages to export more than one UI page of actions', async () => {
    const { account, addAction, list } = await setup();
    const baseAt = Date.parse('2026-12-01T10:00:00Z');
    for (let i = 0; i < 240; i++) {
      await addAction(`item-${i}`, { at: baseAt + i * 1000, title: `Action #${i}` });
    }
    const result = await account.action(api.inbox.exports.generate, {
      ...list,
      format: 'json',
      view: 'All actions',
    });
    expect(result.count).toBe(240);
    expect(result.truncated).toBe(false);
    const parsed = JSON.parse(result.content);
    expect(parsed.actions).toHaveLength(240);
    expect(parsed.actions[0].title).toBe('Action #239');
    expect(parsed.actions[239].title).toBe('Action #0');
  });

  it('blocks unauthenticated callers and other users’ workspaces', async () => {
    const { t, workspaceId, list } = await setup();
    await expect(t.action(api.inbox.exports.generate, {
      ...list,
      format: 'csv',
      view: 'All actions',
    })).rejects.toThrow('Sign in to continue.');

    const strangerId = await t.run((ctx) => ctx.db.insert('users', { name: 'Other user' }));
    const stranger = t.withIdentity({ subject: strangerId });
    await expect(stranger.action(api.inbox.exports.generate, {
      ...list,
      workspaceId,
      format: 'json',
      view: 'All actions',
    })).rejects.toThrow('Workspace unavailable.');
  });
});

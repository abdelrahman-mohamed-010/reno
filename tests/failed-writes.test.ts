// A failed write that isn't one: the agent redid it, Reno can't pin the failure on it, or GitHub shows a review request
// in place. Each stays in the record and leaves Needs attention (packages/core/write-checks.ts).
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import { registerWorkflow } from './support/workflow-test';
import schema from '../convex/schema';
import { api, internal } from '../convex/_generated/api';
import { encrypt } from '../convex/model/crypto';
import { loadModules } from './support/convex-modules';

const modules = import.meta.glob('../convex/**/*.ts');
beforeAll(() => loadModules(modules), 60_000);
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const requested = 'https://api.github.com/repos/acme/web/pulls/24/requested_reviewers';

async function setup(asked: { users: { login: string }[]; teams: { slug: string }[] } = { users: [], teams: [] }) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-27T14:50:00Z'));
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
    calls.push(String(input));
    if (String(input) === requested) return Response.json(asked);
    throw new Error(`Unexpected request ${String(input)}`);
  }));
  const t = convexTest(schema, modules);
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  registerWorkflow(t);
  const { user, machineId } = await t.run(async (ctx) => {
    const user = await ctx.db.insert('users', { name: 'Sample Person' });
    return { user, machineId: await ctx.db.insert('machines', { userId: user, label: 'Laptop', tokenHash: 'test-hash', createdAt: Date.now() }) };
  });
  const account = t.withIdentity({ subject: user });
  const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Acme' });
  await t.run(async (ctx) => { await ctx.db.insert('integrations', { userId: user, workspaceId, provider: 'github', encryptedToken: await encrypt('github-token') }); });
  const folderId = await account.mutation(api.capture.folders.link, { workspaceId, machineId, path: '/work/acme' });
  const before = await t.mutation(internal.capture.folders.sync, { tokenHash: 'test-hash', checks: [] });
  const routes = await t.mutation(internal.capture.folders.sync, { tokenHash: 'test-hash', revision: before?.revision, checks: [{ id: folderId, status: 'linked' }] });
  const route = { tokenHash: 'test-hash', folderLinkId: folderId, folderRevision: routes!.revision };
  const prefix = `workspace:${workspaceId}:machine:${machineId}:`;
  /** One write in the session, a few seconds after the one before. */
  const capture = async (id: string, fields: Record<string, unknown>) => {
    vi.advanceTimersByTime(5_000);
    await t.mutation(internal.capture.ingest.ingest, { ...route, capture: {
      id, sessionId: 'session', at: Date.now(), kind: 'tool', tool: 'Bash', result: 'ok', ...fields,
    } as never });
    return `${prefix}${id}`;
  };
  const item = (id: string) => t.run(async (ctx) => (await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', id)).unique())!);
  const attention = async () => (await account.query(api.inbox.items.list, {
    workspaceId, attention: true, apps: [], sessions: [], search: '', paginationOpts: { numItems: 20, cursor: null },
  })).page.map(({ item: row }) => row.id);
  const settle = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  return { calls, capture, item, attention, settle };
}

const comment = { command: 'gh pr comment', content: 'Ready for review.', refs: { repo: 'acme/web', pr: 24 } };
const reviewRequest = { command: 'gh pr edit --add-reviewer', refs: { repo: 'acme/web', pr: 24, reviewers: ['sam', 'acme/web-team'] } };

describe('a failed write the agent did again', () => {
  it('stays in the record, links to the retry, and leaves Needs attention', async () => {
    const { capture, item, attention, settle } = await setup();
    const failed = await capture('first', { ...comment, result: 'error', error: 'GraphQL: Something went wrong' });
    expect(await attention()).toEqual([failed]);
    const retry = await capture('second', comment);
    await settle();
    expect(await item(failed)).toMatchObject({ result: 'error', redoneBy: { actionId: retry } });
    expect(await attention()).toEqual([]);
  });

  it('doesn’t count a different message, or another failure, as doing it again', async () => {
    const { capture, item, attention } = await setup();
    const failed = await capture('first', { ...comment, result: 'error', error: 'GraphQL: Something went wrong' });
    await capture('other', { ...comment, content: 'Tests pass.' });
    await capture('again', { ...comment, result: 'error', error: 'GraphQL: Something went wrong' });
    expect((await item(failed)).redoneBy).toBeUndefined();
    expect(await attention()).toContain(failed);
  });
});

describe('a failed call Reno can’t pin on the write', () => {
  it('isn’t a failed write: it stays in the record and out of Needs attention', async () => {
    const { capture, item, attention, calls } = await setup();
    const edited = await capture('edit', { command: 'gh pr edit', refs: { repo: 'acme/web', pr: 24 }, result: 'error', resultUnsure: true, error: 'failed to parse jq expression' });
    expect(await item(edited)).toMatchObject({ result: 'error', resultUnsure: true, error: 'failed to parse jq expression' });
    expect(await attention()).toEqual([]);
    // Only review requests are looked up on GitHub.
    expect(calls).not.toContain(requested);
  });

  it('counts a review request as done when GitHub shows everyone it named asked now', async () => {
    const { capture, item, attention, settle, calls } = await setup({ users: [{ login: 'Sam' }], teams: [{ slug: 'web-team' }] });
    const asked = await capture('ask', { ...reviewRequest, result: 'error', resultUnsure: true, error: 'failed to parse jq expression' });
    await settle();
    expect(calls).toContain(requested);
    expect(await item(asked)).toMatchObject({
      result: 'ok', title: 'Requested a review from sam, acme/web-team on #24',
      githubConfirmed: { note: '@sam and @acme/web-team are asked to review #24' }, error: 'failed to parse jq expression',
    });
    expect((await item(asked)).resultUnsure).toBeUndefined();
    expect(await attention()).toEqual([]);
  });

  it('leaves it as can’t tell when GitHub doesn’t show everyone', async () => {
    const { capture, item, settle } = await setup({ users: [{ login: 'sam' }], teams: [] });
    const asked = await capture('ask', { ...reviewRequest, result: 'error', resultUnsure: true });
    await settle();
    expect(await item(asked)).toMatchObject({ result: 'error', resultUnsure: true });
    expect((await item(asked)).githubConfirmed).toBeUndefined();
  });

  it('doesn’t look up a review request whose failure was surely its own', async () => {
    const { capture, item, settle, calls, attention } = await setup({ users: [{ login: 'sam' }], teams: [{ slug: 'web-team' }] });
    const asked = await capture('ask', { ...reviewRequest, result: 'error', error: 'GraphQL: Something went wrong' });
    await settle();
    expect(calls).not.toContain(requested);
    expect(await item(asked)).toMatchObject({ result: 'error' });
    expect(await attention()).toEqual([asked]);
  });
});

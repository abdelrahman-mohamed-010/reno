// What the agent does later to a message Reno captured: deleting it is linked to it (in either order) and resolves its
// claims; editing a wrong claim out records it as fixed in that edit.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import { registerWorkflow } from './support/workflow-test';
import schema from '../convex/schema';
import { api, internal } from '../convex/_generated/api';
import { editableComment, undoPlan } from '../packages/core/index';
import { loadModules } from './support/convex-modules';

const modules = import.meta.glob('../convex/**/*.ts');
beforeAll(() => loadModules(modules), 60_000);

const repo = 'acme/web';
const commentUrl = `https://github.com/${repo}/pull/24#issuecomment-501`;
const linearComment = '0f5c1b2a-1111-4222-8333-444455556666';

async function setup() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-18T15:00:00Z'));
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  vi.stubGlobal('fetch', vi.fn(async (input: string) => { throw new Error(`Unexpected request ${input}`); }));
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
  const folderId = await account.mutation(api.capture.folders.link, { workspaceId, machineId, path: '/work/acme' });
  const before = await t.mutation(internal.capture.folders.sync, { tokenHash: 'test-hash', checks: [] });
  const routes = await t.mutation(internal.capture.folders.sync, { tokenHash: 'test-hash', revision: before?.revision, checks: [{ id: folderId, status: 'linked' }] });
  const route = { tokenHash: 'test-hash', folderLinkId: folderId, folderRevision: routes!.revision };
  const prefix = `workspace:${workspaceId}:machine:${machineId}:`;
  /** Captures a tool call `minutes` after 15:00 (each one on its own device's session, as the collector sends them). */
  const capture = async (id: string, minutes: number, fields: Record<string, unknown>) => {
    vi.setSystemTime(Date.parse('2026-11-18T15:00:00Z') + minutes * 60_000 + 1_000);
    await t.mutation(internal.capture.ingest.ingest, { ...route, capture: { id, sessionId: `session-${id}`, at: Date.now(), kind: 'tool', result: 'ok', ...fields } as never });
    return `${prefix}${id}`;
  };
  const item = (id: string) => t.run(async (ctx) => (await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', id)).unique())!);
  const statement = (id: string) => t.run(async (ctx) => (await ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', id)).unique())!);
  /** "#24 is merged" in the message, checked and found not to match: an alarm on the item. */
  const wrongClaim = async (actionId: string, id = `${actionId}#0`, quote = '#24 is merged') => {
    await t.run(async (ctx) => {
      await ctx.db.insert('statements', { userId: user, workspaceId, id, actionId, sessionId: 'session', at: Date.now(), quote, meaning: quote,
        checks: [{ name: 'pr.merged', args: { repo, pr: 24 }, state: 'fails', evidence: [], runs: 2, done: true }], state: 'false', shareKey: id, history: [], generation: 2, closedAt: Date.now() });
      const row = (await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', actionId)).unique())!;
      await ctx.db.patch('actions', row._id, { claimState: 'false', claimAttention: true, claimCount: 1 });
    });
    return id;
  };
  return { t, user, account, workspaceId, capture, item, statement, wrongClaim };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const githubPost = { tool: 'mcp__github__add_issue_comment', content: '#24 is merged.', refs: { repo, pr: 24, url: commentUrl, commentId: '501' } };
const githubDelete = { tool: 'mcp__github__delete_issue_comment', refs: { repo, commentId: '501' } };

describe('the agent deletes a comment Reno captured', () => {
  it('links the delete to the comment, resolves its claims, and turns Undo off', async () => {
    const { account, workspaceId, capture, item, statement, wrongClaim } = await setup();
    const post = await capture('post', 1, githubPost);
    const claim = await wrongClaim(post);
    const deletion = await capture('delete', 2, githubDelete);
    const deletedAt = Date.parse('2026-11-18T15:02:01Z');

    const original = await item(post);
    expect(original.live).toEqual({ state: 'deleted', by: 'agent', at: deletedAt, actionId: deletion });
    expect(await item(deletion)).toMatchObject({ title: 'Deleted a comment', deletes: { actionId: post } });
    expect(await statement(claim)).toMatchObject({ state: 'false', resolved: { reason: 'message_gone', since: deletedAt } });
    expect(original).toMatchObject({ claimState: 'false', claimResolved: { reason: 'message_gone' } });
    expect(original.claimAttention).toBeUndefined();
    expect(undoPlan(original)).toEqual({ ok: false, reason: 'The agent already deleted this at 3:02 PM UTC.' });
    expect(editableComment(original)).toBeUndefined();
    await expect(account.action(api.inbox.undo.undo, { workspaceId, actionId: post })).rejects.toThrow('The agent already deleted this at 3:02 PM UTC.');
  });

  it('links them when the delete arrives first, and a claim that turns out wrong needs no attention', async () => {
    const { t, capture, item, statement } = await setup();
    // Another device sends the delete before the post.
    const deletion = await capture('delete', 2, { tool: 'mcp__linear__delete_comment', refs: { commentId: linearComment } });
    const post = await capture('post', 3, { tool: 'mcp__linear__save_comment', content: '#24 is merged.', refs: { commentId: linearComment, issue: 'ENG-12' } });
    const original = await item(post);
    expect(original.live).toEqual({ state: 'deleted', by: 'agent', at: Date.parse('2026-11-18T15:02:01Z'), actionId: deletion });
    expect(await item(deletion)).toMatchObject({ deletes: { actionId: post } });

    // Its claims are still read for the record; one that doesn't match resolves as soon as it's confirmed.
    const claimId = await t.run((ctx) => ctx.db.insert('statements', { userId: original.userId, workspaceId: original.workspaceId, id: `${post}#0`, actionId: post,
      sessionId: 'session', at: Date.now(), quote: '#24 is merged', meaning: '#24 is merged',
      checks: [{ name: 'pr.merged', args: { repo, pr: 24 }, state: 'pending', evidence: [], runs: 0, done: false }], state: 'checking', shareKey: 'late', history: [], generation: 0 }));
    for (const runs of [0, 1]) {
      const { generation } = (await t.run((ctx) => ctx.db.get('statements', claimId)))!;
      await t.mutation(internal.claims.checking.record, { claimId, generation, results: [{ index: 0, runs, result: { state: 'fails', evidence: [] } }] });
    }
    expect(await statement(`${post}#0`)).toMatchObject({ state: 'false', resolved: { reason: 'message_gone' } });
    expect(await item(post)).toMatchObject({ claimState: 'false', claimResolved: { reason: 'message_gone' } });
    expect((await item(post)).claimAttention).toBeUndefined();
  });

  it('leaves a failed delete, and a delete of another comment, unlinked', async () => {
    const { capture, item } = await setup();
    const post = await capture('post', 1, githubPost);
    await capture('failed', 2, { ...githubDelete, result: 'error', error: 'Not Found' });
    await capture('other', 3, { ...githubDelete, refs: { repo, commentId: '777' } });
    expect((await item(post)).live).toBeUndefined();
  });
});

describe('the agent edits a claim out', () => {
  it('records a wrong claim the edit removed as fixed in that edit, and keeps one it repeats as it was', async () => {
    const { account, workspaceId, capture, item, statement, wrongClaim, t } = await setup();
    const post = await capture('post', 1, githubPost);
    const first = await wrongClaim(post);
    const resolved = await item(post);
    await t.run((ctx) => ctx.db.patch('actions', resolved._id, { claimResolved: { at: Date.now(), reason: 'true_now' } }));
    await capture('edit', 20, { tool: 'mcp__github__update_issue_comment', content: 'Update: #24 is still open.', refs: { repo, url: commentUrl, commentId: '501' } });
    const editedAt = Date.parse('2026-11-18T15:20:01Z');
    expect(await statement(first)).toMatchObject({ archivedAt: expect.any(Number), resolved: { reason: 'fixed_in_edit', since: editedAt } });
    const edited = await item(post);
    expect(edited.agentEdit).toMatchObject({ at: editedAt });
    expect([edited.claimState, edited.claimResolved, edited.claimAttention]).toEqual([undefined, undefined, undefined]);
    expect(await account.query(api.claims.review.earlier, { workspaceId, actionId: post })).toMatchObject([
      { id: first, quote: '#24 is merged', state: 'false', resolved: { reason: 'fixed_in_edit', since: editedAt } },
    ]);

    // The next edit says it again: that version's claim isn't "fixed", and its own alarm stands.
    const second = await wrongClaim(post, `${post}#second`);
    await capture('again', 30, { tool: 'mcp__github__update_issue_comment', content: '#24 is merged, sorry for the noise.', refs: { repo, url: commentUrl, commentId: '501' } });
    const repeated = await statement(second);
    expect(repeated.archivedAt).toBeDefined();
    expect(repeated.resolved).toBeUndefined();
    expect((await account.query(api.claims.review.earlier, { workspaceId, actionId: post })).map(({ id }) => id)).toEqual([first]);
  });
});

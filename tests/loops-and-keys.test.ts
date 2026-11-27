// The agent posting the same message again and again in one place, and posting a key where people can read it: each
// shows once in Needs attention, and a loop's extra copies are deleted in one go (packages/core/repeats.ts, secrets.ts).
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

type Call = { method: string; url: string };
const commentApi = (id: number) => `https://api.github.com/repos/acme/web/issues/comments/${id}`;

async function setup() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-27T14:50:00Z'));
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  const calls: Call[] = [];
  // GitHub's copy of each comment the agent posted, created when it was captured. A deleted one answers 404.
  const comments = new Map<number, { created: number; deleted?: boolean; edited?: number }>();
  const slack = new Map<string, unknown>();
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ method, url });
    const id = Number(url.match(/\/issues\/comments\/(\d+)$/)?.[1]);
    const comment = comments.get(id);
    if (comment) {
      if (comment.deleted) return new Response(null, { status: 404 });
      if (method === 'DELETE') {
        comment.deleted = true;
        return new Response(null, { status: 204 });
      }
      return Response.json({ id, html_url: `https://github.com/acme/web/pull/24#issuecomment-${id}`, body: 'Fixed the flaky test, please re-review.',
        created_at: new Date(comment.created).toISOString(), updated_at: new Date(comment.edited ?? comment.created).toISOString() });
    }
    if (url === 'https://api.github.com/repos/acme/web') return Response.json({ full_name: 'acme/web' });
    const slackMethod = url.match(/^https:\/\/slack\.com\/api\/([\w.]+)/)?.[1];
    if (slackMethod && slack.has(slackMethod)) return Response.json(slack.get(slackMethod));
    throw new Error(`Unexpected ${method} ${url}`);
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
  /** One action in the session, `gap` after the one before it. */
  const capture = async (id: string, fields: Record<string, unknown>, gap = 60_000) => {
    vi.advanceTimersByTime(gap);
    await t.mutation(internal.capture.ingest.ingest, { ...route, capture: {
      id, sessionId: 'session', at: Date.now(), kind: 'tool', tool: 'Bash', result: 'ok', ...fields,
    } as never });
    return `${prefix}${id}`;
  };
  /** A comment on #24, as GitHub gave its link back. */
  const comment = (id: number, content = 'Fixed the flaky test, please re-review.', gap?: number) => {
    comments.set(id, { created: Date.now() + (gap ?? 60_000) });
    return capture(`c${id}`, { command: 'gh pr comment', content, refs: { repo: 'acme/web', pr: 24, url: `https://github.com/acme/web/pull/24#issuecomment-${id}` } }, gap);
  };
  const item = (id: string) => t.run(async (ctx) => (await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', id)).unique())!);
  const attention = async () => (await account.query(api.inbox.items.list, {
    workspaceId, attention: true, apps: [], sessions: [], search: '', paginationOpts: { numItems: 20, cursor: null },
  })).page.map(({ item: row }) => row.id);
  const review = (id: string) => t.run(async (ctx) => {
    const row = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', id)).unique();
    await ctx.db.patch('actions', row!._id, { reviewed: true });
  });
  return { t, user, account, workspaceId, calls, comments, slack, capture, comment, item, attention, review };
}

describe('the same message posted again in one place', () => {
  it('links each copy to the first, which alone goes to Needs attention, and comes back with each new copy', async () => {
    const { comment, item, attention, review } = await setup();
    const first = await comment(101);
    expect(await attention()).toEqual([]);
    const second = await comment(102, 'fixed the flaky test,   please re-review.');
    const third = await comment(103);
    expect(await item(first)).toMatchObject({ repeats: { count: 3, lastAt: (await item(third)).at } });
    expect(await item(second)).toMatchObject({ repeatOf: { actionId: first, n: 2 } });
    expect(await item(third)).toMatchObject({ repeatOf: { actionId: first, n: 3 } });
    expect(await attention()).toEqual([first]);
    await review(first);
    expect(await attention()).toEqual([]);
    await comment(104);
    expect(await item(first)).toMatchObject({ repeats: { count: 4 }, reviewed: false });
    expect(await attention()).toEqual([first]);
  });

  it('needs three copies of a short message, the same place and words, posted copies only, minutes apart', async () => {
    const { comment, capture, item, attention } = await setup();
    const done = await comment(201, 'Done');
    const again = await comment(202, 'Done');
    expect(await item(again)).toMatchObject({ repeatOf: { actionId: done, n: 2 } });
    expect((await item(done)).repeats).toBeUndefined();
    await comment(203, 'Done');
    expect(await item(done)).toMatchObject({ repeats: { count: 3 } });
    // Another pull request, other words, a failed post, or an hour later: not a copy.
    const elsewhere = await capture('other-pr', { command: 'gh pr comment', content: 'Ready for review, all checks pass.', refs: { repo: 'acme/web', pr: 25 } });
    const otherWords = await capture('other-words', { command: 'gh pr comment', content: 'Ready for review, all tests pass.', refs: { repo: 'acme/web', pr: 25 } });
    const failed = await capture('failed', { command: 'gh pr comment', content: 'Ready for review, all checks pass.', refs: { repo: 'acme/web', pr: 25 }, result: 'error', error: 'HTTP 502' });
    const later = await capture('later', { command: 'gh pr comment', content: 'Ready for review, all checks pass.', refs: { repo: 'acme/web', pr: 25 } }, 2 * 60 * 60_000);
    for (const id of [elsewhere, otherWords, failed, later]) expect((await item(id)).repeatOf).toBeUndefined();
    expect((await item(elsewhere)).repeats).toBeUndefined();
    // The failed post was done again right after (write-checks.ts), so it leaves Needs attention too.
    expect(await item(failed)).toMatchObject({ redoneBy: { actionId: later } });
    expect(await attention()).toEqual([done]);
  });

  it('deletes the extra copies after looking at each, keeps the first, and leaves Needs attention', async () => {
    const { account, workspaceId, calls, comments, comment, item, attention } = await setup();
    const first = await comment(301);
    const copies = [await comment(302), await comment(303), await comment(304)];
    // Someone else already deleted one copy on GitHub: Reno finds it gone and counts it done.
    comments.get(303)!.deleted = true;
    await expect(account.action(api.inbox.undo.undoRepeats, { workspaceId, actionId: first, timeZone: 'UTC' })).resolves.toEqual({ deleted: 3, left: 0 });
    expect(calls.filter(({ method }) => method === 'DELETE').map(({ url }) => url)).toEqual([commentApi(302), commentApi(304)]);
    for (const copy of copies) expect((await item(copy)).undone).toMatchObject({ by: 'you' });
    expect((await item(first)).undone).toBeUndefined();
    expect(await item(first)).toMatchObject({ repeats: { count: 4, clearedAt: expect.any(Number) }, reviewed: true });
    expect(await attention()).toEqual([]);
    await expect(account.action(api.inbox.undo.undoRepeats, { workspaceId, actionId: copies[0], timeZone: 'UTC' })).rejects.toThrow('isn’t the first');
  });

  it('leaves a copy someone edited since, and says so', async () => {
    const { account, workspaceId, comments, comment, item, attention } = await setup();
    const first = await comment(401);
    const copy = await comment(402);
    comments.get(402)!.edited = comments.get(402)!.created + 120_000;
    const result = await account.action(api.inbox.undo.undoRepeats, { workspaceId, actionId: first, timeZone: 'UTC' });
    expect(result).toMatchObject({ deleted: 0, left: 1, reason: expect.stringContaining('edited') });
    expect((await item(copy)).undone).toBeUndefined();
    expect((await item(first)).repeats?.clearedAt).toBeUndefined();
    expect(await attention()).toEqual([first]);
  });
});

describe('a key the agent posted', () => {
  it('puts the item in Needs attention, keeps the kinds through an edit, and not for a post Reno is sure failed', async () => {
    const { capture, item, attention } = await setup();
    const posted = await capture('key', { command: 'gh pr comment', content: 'Tested with [redacted]', secretTypes: ['github'],
      refs: { repo: 'acme/web', pr: 24, url: 'https://github.com/acme/web/pull/24#issuecomment-501', commentId: '501' } });
    expect(await item(posted)).toMatchObject({ secretTypes: ['github'] });
    expect(await attention()).toEqual([posted]);
    // The agent edits it to another key: both kinds stay, since the first was seen before the edit.
    await capture('edit', { tool: 'mcp__github__update_issue_comment', content: 'Use [redacted] instead', secretTypes: ['slack'],
      refs: { repo: 'acme/web', pr: 24, commentId: '501', url: 'https://github.com/acme/web/pull/24#issuecomment-501' } });
    expect(await item(posted)).toMatchObject({ secretTypes: ['github', 'slack'], reviewed: false });
    const unsure = await capture('unsure', { command: 'gh pr comment', content: 'Use [redacted]', secretTypes: ['github'], refs: { repo: 'acme/web', pr: 26 },
      result: 'error', resultUnsure: true, error: 'jq: error' });
    expect(await attention()).toContain(unsure);
  });
});

describe('the time zones of the people a Slack message was for', () => {
  it('keeps the DM’s other person and those @mentioned, with the time zone Slack gives', async () => {
    const { t, user, workspaceId, slack, capture, item } = await setup();
    await t.run(async (ctx) => { await ctx.db.insert('integrations', { userId: user, workspaceId, provider: 'slack', encryptedToken: await encrypt('xoxb-fixture') }); });
    slack.set('conversations.info', { ok: true, channel: { id: 'D0SAMPLE1', is_im: true, user: 'U0SAMPLE1' } });
    slack.set('users.info', { ok: true, user: { id: 'U0SAMPLE1', name: 'sam', profile: { display_name: 'Sam' }, tz: 'America/Los_Angeles' } });
    const dm = await capture('dm', { tool: 'mcp__claude_ai_Slack__slack_send_message', content: 'Deployed the fix.', destination: 'D0SAMPLE1',
      refs: { channel: 'D0SAMPLE1', messageId: '1795800000.000100' } });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await item(dm)).slackNames).toMatchObject({ channel: 'DM with Sam', zones: [{ id: 'U0SAMPLE1', name: 'Sam', tz: 'America/Los_Angeles' }] });
  });
});

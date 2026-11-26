// Post correction looks first: a claim that holds now, or that Reno can't check again, gets no correction.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import schema from '../convex/schema';
import { api } from '../convex/_generated/api';
import { encrypt } from '../convex/model/crypto';
import { loadModules } from './support/convex-modules';

const modules = import.meta.glob('../convex/**/*.ts');
beforeAll(() => loadModules(modules), 60_000);

const repo = 'acme/web';
const said = Date.parse('2026-11-18T15:01:00Z');
const commentUrl = `https://github.com/${repo}/pull/24#issuecomment-501`;

/** A fake GitHub: #24 as it is now, and the comment a correction posts. */
function github() {
  const state = { pull: { state: 'open', merged: false } as Record<string, unknown>, status: 200 };
  const posts: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === `/repos/${repo}/pulls/24`) return state.status === 200 ? Response.json({ ...state.pull, html_url: `https://github.com/${repo}/pull/24` }) : new Response(null, { status: state.status });
    if (url.pathname === `/repos/${repo}/issues/24/comments` && init?.method !== 'GET') {
      posts.push(JSON.parse(String(init?.body)));
      return Response.json({ html_url: commentUrl.replace('501', '502') }, { status: 201 });
    }
    throw new Error(`Unexpected request ${url}`);
  }));
  return { state, posts };
}

async function setup() {
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  const fake = github();
  const t = convexTest(schema, modules);
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  const user = await t.run((ctx) => ctx.db.insert('users', { name: 'Sample Person' }));
  const account = t.withIdentity({ subject: user });
  const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Acme' });
  await account.mutation(api.account.preferences.update, { timeFormat: '12h' });
  const githubId = await t.run(async (ctx) => ctx.db.insert('integrations', { userId: user, workspaceId, provider: 'github', encryptedToken: await encrypt('github-fixture-token') }));
  /** A comment whose claim "#24 is merged" didn't match when it was posted, at 3:01 PM UTC. */
  const wrong = async (actionId: string) => {
    await t.run(async (ctx) => {
      await ctx.db.insert('actions', { userId: user, workspaceId, id: actionId, sessionId: 'session', at: said, app: 'github', type: 'add_issue_comment',
        title: 'Commented on a pull request', destination: 'PR #24', tool: 'mcp__github__add_issue_comment', result: 'ok', content: '#24 is merged.',
        refs: { repo, pr: 24, url: commentUrl }, claimState: 'false', claimAttention: true, claimCount: 1 });
      await ctx.db.insert('statements', { userId: user, workspaceId, id: `${actionId}#0`, actionId, sessionId: 'session', at: said, quote: '#24 is merged', meaning: '#24 is merged',
        checks: [{ name: 'pr.merged', args: { repo, pr: 24 }, state: 'fails', note: '#24 is open.', evidence: [{ label: 'Pull request', value: '#24 is open', at: said }], runs: 2, done: true }],
        state: 'false', shareKey: actionId, history: [], generation: 2, closedAt: said });
    });
    return `${actionId}#0`;
  };
  const claims = (actionId: string) => account.query(api.claims.review.forAction, { workspaceId, actionId, timeZone: 'UTC' });
  const post = (id: string) => account.action(api.claims.review.postCorrection, { workspaceId, id, timeZone: 'UTC' });
  const item = (actionId: string) => t.run(async (ctx) => (await ctx.db.query('actions').collect()).find(({ id }) => id === actionId)!);
  const statement = (id: string) => t.run(async (ctx) => (await ctx.db.query('statements').collect()).find((row) => row.id === id)!);
  return { t, fake, account, workspaceId, githubId, wrong, claims, post, item, statement };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('post correction', () => {
  it('checks GitHub again right before posting, and says when the message was posted, as whom', async () => {
    const { fake, wrong, claims, post } = await setup();
    const id = await wrong('comment');
    expect((await claims('comment'))[0]).toMatchObject({
      correction: 'Correction: #24 wasn’t merged when this was posted (3:01 PM).', offered: true, postAs: 'you',
    });
    await expect(post(id)).resolves.toEqual({ url: commentUrl.replace('501', '502') });
    expect(fake.posts).toEqual([{ body: 'Correction: #24 wasn’t merged when this was posted (3:01 PM).' }]);
    expect((await claims('comment'))[0]).toMatchObject({ offered: false, posted: { at: expect.any(Number) } });
  });

  it('posts nothing for a claim that is true now, and takes it out of Needs attention', async () => {
    const { fake, wrong, claims, post, item, statement } = await setup();
    const id = await wrong('merged');
    fake.state.pull = { state: 'closed', merged: true, merged_at: '2026-11-18T15:15:00Z' };
    await expect(post(id)).rejects.toThrow('It’s true now (#24 merged at 3:15 PM). Nothing to correct.');
    expect(fake.posts).toEqual([]);
    expect(await statement(id)).toMatchObject({ state: 'false', resolved: { reason: 'true_now', since: Date.parse('2026-11-18T15:15:00Z') } });
    expect(await item('merged')).toMatchObject({ claimState: 'false', claimResolved: { reason: 'true_now' } });
    expect((await item('merged')).claimAttention).toBeUndefined();
    // From now on it's refused from what Reno recorded, and never offered.
    fake.state.status = 500;
    await expect(post(id)).rejects.toThrow('It’s true now (#24 merged at 3:15 PM). Nothing to correct.');
    const [view] = await claims('merged');
    expect(view).toMatchObject({ resolved: { reason: 'true_now', since: Date.parse('2026-11-18T15:15:00Z') }, offered: false });
    expect([view.correction, view.postAs]).toEqual([undefined, undefined]);
  });

  it('posts nothing when it can’t check the claim again, and says why', async () => {
    const { fake, wrong, post, statement } = await setup();
    const id = await wrong('unchecked');
    fake.state.status = 401;
    await expect(post(id)).rejects.toThrow('Reno couldn’t check this claim again just now, so it didn’t post the correction. GitHub rejected the connected token. Reconnect GitHub.');
    fake.state.status = 502;
    await expect(post(id)).rejects.toThrow(/^.*so it didn’t post the correction\. GitHub didn’t respond\.$/);
    expect(fake.posts).toEqual([]);
    expect((await statement(id)).resolved).toBeUndefined();
  });

  it('refuses a claim you marked wrong, and says the GitHub App would post it', async () => {
    const { t, fake, account, workspaceId, githubId, wrong, claims, post } = await setup();
    const id = await wrong('rated');
    await t.run(async (ctx) => ctx.db.patch('integrations', githubId, {
      encryptedToken: await encrypt('reno:github-app'), githubApp: { installations: [{ id: 1, account: 'acme', type: 'Organization', selection: 'all' }] },
    }));
    expect((await claims('rated'))[0]).toMatchObject({ offered: true, postAs: 'app' });
    await account.mutation(api.claims.feedback.rate, { workspaceId, id, right: false, reason: 'was_true' });
    await expect(post(id)).rejects.toThrow('You marked Reno’s result wrong. Nothing to correct.');
    expect(fake.posts).toEqual([]);
  });
});

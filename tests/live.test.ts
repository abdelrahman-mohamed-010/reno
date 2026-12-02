// Seeing changes made outside Reno: one look at the comment or Slack message the agent sent, when you open the item,
// on a schedule while it's in Needs attention, and right before Undo or a correction. Only proof changes anything.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import { registerWorkflow } from './support/workflow-test';
import schema from '../convex/schema';
import { api, internal } from '../convex/_generated/api';
import { encrypt } from '../convex/model/crypto';
import { firstLiveLook, liveLease, livePerConnection } from '../convex/inbox/lib/live';
import { undoPlan } from '../packages/core/index';
import { loadModules } from './support/convex-modules';

type Call = { method: string; url: string; body?: { query?: string; variables?: Record<string, string> } };

const modules = import.meta.glob('../convex/**/*.ts');
beforeAll(() => loadModules(modules), 60_000);

const minute = 60_000;
const hour = 60 * minute;
const repo = 'acme/web';
const commentUrl = `https://github.com/${repo}/pull/24#issuecomment-501`;
const commentApi = `https://api.github.com/repos/${repo}/issues/comments/501`;
const repoApi = `https://api.github.com/repos/${repo}`;
const linearComment = '0f5c1b2a-1111-4222-8333-444455556666';
const channel = 'C0ACMEENG1';
const ts = '1795000000.000100';

async function setup(routes: (call: Call) => Response, options: { slackAccount?: { scopes: string[] } } = {}) {
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const raw = init?.body === undefined ? undefined : String(init.body);
    const call = { method: init?.method ?? (raw ? 'POST' : 'GET'), url: input, body: raw?.startsWith('{') ? JSON.parse(raw) : undefined };
    calls.push(call);
    return routes(call);
  }));
  const t = convexTest(schema, modules);
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  registerWorkflow(t);
  const userId = await t.run((ctx) => ctx.db.insert('users', { name: 'Sample Person' }));
  const account = t.withIdentity({ subject: userId });
  const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Acme' });
  await t.run(async (ctx) => {
    await ctx.db.insert('integrations', { userId, workspaceId, provider: 'github', encryptedToken: await encrypt('github-token') });
    await ctx.db.insert('integrations', { userId, workspaceId, provider: 'linear', encryptedToken: await encrypt('lin_api_fixture') });
    await ctx.db.insert('integrations', {
      userId, workspaceId, provider: 'slack', encryptedToken: await encrypt('xoxb-fixture-bot'), team: 'T0ACME',
      ...(options.slackAccount && { slackAccount: {
        encryptedToken: await encrypt('xoxp-fixture-person'), id: 'U0SAMPLE01', scopes: options.slackAccount.scopes, correctionsAsYou: false,
      } }),
    });
  });
  const add = (id: string, fields: Record<string, unknown>) => t.run((ctx) => ctx.db.insert('actions', {
    userId, workspaceId, id, sessionId: 's', at: Date.now() - 2 * hour, title: id, destination: '', tool: 'Fixture', result: 'ok', refs: {}, ...fields,
  } as never));
  /** "#24 is merged" in the message, checked and found not to match: an alarm on the item. */
  const wrongClaim = async (actionId: string, quote = '#24 is merged') => {
    const id = `${actionId}#0`;
    await t.run(async (ctx) => {
      await ctx.db.insert('statements', { userId, workspaceId, id, actionId, sessionId: 's', at: Date.now() - 2 * hour, quote, meaning: quote,
        checks: [{ name: 'pr.merged', args: { repo, pr: 24 }, state: 'fails', evidence: [], runs: 2, done: true }], state: 'false', shareKey: id, history: [], generation: 2, closedAt: Date.now() });
      const row = (await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique())!;
      await ctx.db.patch('actions', row._id, { claimState: 'false', claimAttention: true, claimCount: 1 });
    });
    return id;
  };
  const item = (id: string) => t.run(async (ctx) => (await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique())!);
  const statement = (id: string) => t.run(async (ctx) => (await ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique())!);
  const refresh = (actionId: string) => account.action(api.inbox.comments.refreshLive, { workspaceId, actionId });
  const attention = async () => (await account.query(api.inbox.items.list, {
    workspaceId, attention: true, apps: [], sessions: [], search: '', paginationOpts: { numItems: 50, cursor: null },
  })).page.map(({ item }) => item.id);
  return { t, calls, account, workspaceId, add, wrongClaim, item, statement, refresh, attention };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const missing = () => new Response(null, { status: 404 });
/** GitHub's comment as it is now: posted at `posted`, and updated `edited` ms later. */
const githubComment = (posted: number, body = '#24 is merged.', edited = 0) => Response.json({
  id: 501, html_url: commentUrl, body, created_at: new Date(posted).toISOString(), updated_at: new Date(posted + edited).toISOString(),
});
/** A fake GitHub: the comment (or a 404) and the repository (visible, hidden or down). */
const github = (comment: () => Response, repoStatus = 200) => ({ method, url }: Call) => {
  if (url === commentApi && method === 'GET') return comment();
  if (url === repoApi) return repoStatus === 200 ? Response.json({ full_name: repo }) : new Response(null, { status: repoStatus });
  throw new Error(`Unexpected ${method} ${url}`);
};
const githubPost = (at: number) => ({ app: 'github' as const, type: 'add_issue_comment', at, content: '#24 is merged.', refs: { repo, pr: 24, url: commentUrl, commentId: '501' } });

describe('a comment deleted outside Reno', () => {
  it('records it as deleted by someone when the repository is still visible, and the item leaves Needs attention', async () => {
    const { add, wrongClaim, item, statement, refresh, attention } = await setup(github(missing));
    await add('post', githubPost(Date.now() - 2 * hour));
    const claim = await wrongClaim('post');
    expect(await attention()).toEqual(['post']);

    const live = await refresh('post');
    expect(live).toEqual({ state: 'deleted', by: 'someone', at: expect.any(Number), checkedAt: live!.at });
    expect(await statement(claim)).toMatchObject({ state: 'false', resolved: { reason: 'message_gone', since: live!.at, by: 'someone' } });
    const row = await item('post');
    expect(row).toMatchObject({ claimState: 'false', claimResolved: { reason: 'message_gone' } });
    expect(row.claimAttention).toBeUndefined();
    expect(row.content).toBe('#24 is merged.');
    expect(await attention()).toEqual([]);
    expect(undoPlan(row, { timeZone: 'UTC' })).toEqual({ ok: false, reason: expect.stringMatching(/^Already deleted \(seen at \d{1,2}:\d{2} [AP]M\)\.$/) });
  });

  it('can’t tell when the connection can’t see the repository, and changes nothing', async () => {
    const { add, wrongClaim, item, statement, refresh, attention } = await setup(github(missing, 404));
    await add('post', githubPost(Date.now() - 2 * hour));
    const claim = await wrongClaim('post');
    const live = await refresh('post');
    expect(live).toMatchObject({ state: 'unknown', note: expect.stringContaining('can’t see this comment') });
    expect((await statement(claim)).resolved).toBeUndefined();
    expect((await item('post')).claimAttention).toBe(true);
    expect(await attention()).toEqual(['post']);
  });

  it('can’t tell when GitHub is down', async () => {
    const { add, wrongClaim, statement, refresh } = await setup(github(missing, 503));
    await add('post', githubPost(Date.now() - 2 * hour));
    const claim = await wrongClaim('post');
    expect(await refresh('post')).toMatchObject({ state: 'unknown' });
    expect((await statement(claim)).resolved).toBeUndefined();
  });

  it('counts a Linear comment as deleted only while its issue is visible', async () => {
    const linear = (issueVisible: boolean) => ({ url, body }: Call) => {
      if (url !== 'https://api.linear.app/graphql') throw new Error(`Unexpected ${url}`);
      if (body?.query?.includes('RenoUndoComment')) return Response.json({ errors: [{ message: 'Entity not found', extensions: { code: 'INVALID_INPUT' } }] });
      if (body?.query?.includes('RenoUndoParent')) return Response.json(issueVisible ? { data: { issue: { id: 'issue-1', identifier: 'ENG-12' } } } : { errors: [{ message: 'Entity not found' }] });
      if (body?.query?.includes('RenoUndoTeam')) return Response.json({ data: { teams: { nodes: [] } } });
      throw new Error(`Unexpected query ${body?.query}`);
    };
    const post = { app: 'linear', type: 'save_comment', content: '#24 is merged.', refs: { commentId: linearComment, issue: 'ENG-12' } };
    const visible = await setup(linear(true));
    await visible.add('post', post);
    const claim = await visible.wrongClaim('post');
    expect(await visible.refresh('post')).toMatchObject({ state: 'deleted', by: 'someone' });
    expect(await visible.statement(claim)).toMatchObject({ resolved: { reason: 'message_gone' } });
    vi.unstubAllGlobals();

    const hidden = await setup(linear(false));
    await hidden.add('post', post);
    const hiddenClaim = await hidden.wrongClaim('post');
    expect(await hidden.refresh('post')).toMatchObject({ state: 'unknown' });
    expect((await hidden.statement(hiddenClaim)).resolved).toBeUndefined();
  });

  it('keeps the agent’s own delete as it is, without looking', async () => {
    const { calls, add, refresh } = await setup(github(missing));
    const deleted = { state: 'deleted', by: 'agent', at: Date.now() - hour, actionId: 'delete' };
    await add('post', { ...githubPost(Date.now() - 2 * hour), live: deleted });
    expect(await refresh('post')).toEqual(deleted);
    expect(calls).toEqual([]);
  });
});

describe('a comment edited outside Reno', () => {
  it('records the edit, and a wrong claim the edit took out is fixed in that edit, without replacing the record’s text', async () => {
    const posted = Date.now() - 2 * hour;
    const { add, wrongClaim, item, statement, refresh, attention } = await setup(github(() => githubComment(posted, 'Update: #24 is still open.', 30 * minute)));
    await add('post', githubPost(posted));
    const claim = await wrongClaim('post');
    const live = await refresh('post');
    expect(live).toEqual({ state: 'edited', by: 'someone', at: posted + 30 * minute, checkedAt: expect.any(Number) });
    expect(await statement(claim)).toMatchObject({ state: 'false', resolved: { reason: 'fixed_in_edit', since: posted + 30 * minute, by: 'someone' } });
    const row = await item('post');
    expect(row).toMatchObject({ content: '#24 is merged.', claimResolved: { reason: 'fixed_in_edit' } });
    expect(row.claimAttention).toBeUndefined();
    expect(await attention()).toEqual([]);
  });

  it('keeps the alarm when the edit still says it', async () => {
    const posted = Date.now() - 2 * hour;
    const { add, wrongClaim, item, statement, refresh } = await setup(github(() => githubComment(posted, '**#24 is merged.** Also, CI is green.', 30 * minute)));
    await add('post', githubPost(posted));
    const claim = await wrongClaim('post');
    expect(await refresh('post')).toMatchObject({ state: 'edited', by: 'someone', at: posted + 30 * minute });
    expect((await statement(claim)).resolved).toBeUndefined();
    expect((await item('post')).claimAttention).toBe(true);
  });

  it('doesn’t count the agent’s own edit, or one made in Reno, as someone else’s', async () => {
    const posted = Date.now() - 2 * hour;
    const { add, refresh } = await setup(github(() => githubComment(posted, 'Update: #24 is still open.', 30 * minute)));
    await add('agent', { ...githubPost(posted), agentEdit: { at: posted + 30 * minute, tool: 'Fixture', sessionId: 's' } });
    expect(await refresh('agent')).toMatchObject({ state: 'present' });
    await add('reno', { ...githubPost(posted), commentEdit: { at: posted + 30 * minute, body: 'Update: #24 is still open.' } });
    expect(await refresh('reno')).toMatchObject({ state: 'present' });
  });

  it('doesn’t call it edited when GitHub moved its time but the text is what the agent sent', async () => {
    const posted = Date.now() - 2 * hour;
    const { add, refresh } = await setup(github(() => githubComment(posted, '#24 is merged.', 30 * minute)));
    await add('post', githubPost(posted));
    expect(await refresh('post')).toMatchObject({ state: 'present' });
  });

  it('keeps an edit it saw when a later look can’t tell', async () => {
    const posted = Date.now() - 2 * hour;
    let up = true;
    const { t, add, item, refresh } = await setup(github(() => up ? githubComment(posted, 'Changed.', 30 * minute) : new Response(null, { status: 503 })));
    await add('post', githubPost(posted));
    const edited = await refresh('post');
    expect(edited).toMatchObject({ state: 'edited' });
    up = false;
    const row = await item('post');
    await t.run((ctx) => ctx.db.patch('actions', row._id, { live: { ...row.live!, checkedAt: Date.now() - 10 * minute } }));
    expect(await refresh('post')).toMatchObject({ state: 'edited', at: posted + 30 * minute });
  });
});

describe('looking when you open an item', () => {
  it('looks at most once every five minutes', async () => {
    const posted = Date.now() - 2 * hour;
    const { t, calls, add, item, refresh } = await setup(github(() => githubComment(posted)));
    await add('post', githubPost(posted));
    expect(await refresh('post')).toMatchObject({ state: 'present', checkedAt: expect.any(Number) });
    expect(calls).toHaveLength(1);
    await refresh('post');
    expect(calls).toHaveLength(1);
    const row = await item('post');
    await t.run((ctx) => ctx.db.patch('actions', row._id, { live: { ...row.live!, checkedAt: Date.now() - 4 * minute } }));
    await refresh('post');
    expect(calls).toHaveLength(1);
    await t.run((ctx) => ctx.db.patch('actions', row._id, { live: { ...row.live!, checkedAt: Date.now() - 6 * minute } }));
    await refresh('post');
    expect(calls).toHaveLength(2);
  });

  it('looks only at an exact message the agent sent', async () => {
    const { calls, add, refresh, account, workspaceId } = await setup(github(missing));
    await add('push', { app: 'github', type: 'push', refs: { repo } });
    expect(await refresh('push')).toBeNull();
    expect(calls).toEqual([]);
    await expect(account.action(api.inbox.comments.refreshLive, { workspaceId, actionId: 'nothing' })).rejects.toThrow('This action is unavailable.');
  });
});

describe('Slack messages', () => {
  const slackMessage = { app: 'slack', type: 'message', content: '#24 is merged.', refs: { channel, messageId: ts } };
  /** A fake Slack for the person's token: the message (or none), and whether the conversation is in sight. */
  const slack = (reply: () => object, history = true) => ({ url }: Call) => {
    const { pathname } = new URL(url);
    if (pathname === '/api/conversations.replies') return Response.json(reply());
    if (pathname === '/api/conversations.history') return Response.json(history ? { ok: true, messages: [] } : { ok: false, error: 'channel_not_found' });
    throw new Error(`Unexpected ${url}`);
  };

  it('can’t tell without the person’s Slack account, and never asks with the bot', async () => {
    const { calls, add, wrongClaim, statement, refresh } = await setup(slack(() => ({ ok: true, messages: [] })));
    await add('message', slackMessage);
    const claim = await wrongClaim('message');
    expect(await refresh('message')).toMatchObject({ state: 'unknown', note: expect.stringContaining('only with your own Slack account') });
    expect(calls).toEqual([]);
    expect((await statement(claim)).resolved).toBeUndefined();
  });

  it('can’t tell for a DM without im:history, before asking Slack', async () => {
    const { calls, add, refresh } = await setup(slack(() => ({ ok: true, messages: [] })), { slackAccount: { scopes: ['chat:write', 'channels:history'] } });
    await add('dm', { ...slackMessage, refs: { channel: 'D0ACMEDM01', messageId: ts } });
    expect(await refresh('dm')).toMatchObject({ state: 'unknown', note: expect.stringContaining('im:history') });
    expect(calls).toEqual([]);
  });

  it('can’t tell when Slack says the token is missing the history scope', async () => {
    const { add, refresh } = await setup(slack(() => ({ ok: false, error: 'missing_scope', needed: 'groups:history' })), { slackAccount: { scopes: [] } });
    await add('message', slackMessage);
    expect(await refresh('message')).toMatchObject({ state: 'unknown', note: expect.stringContaining('groups:history') });
  });

  it('sees an edit, and a deleted message only while the conversation is in sight', async () => {
    const at = Date.parse('2026-11-18T15:00:00Z');
    const editedTs = `${(at + 20 * minute) / 1000}.000000`;
    const edited = await setup(slack(() => ({ ok: true, messages: [{ ts, user: 'U0SAMPLE01', text: 'CI is green.', edited: { user: 'U0SAMPLE01', ts: editedTs } }] })),
      { slackAccount: { scopes: ['chat:write', 'channels:history'] } });
    await edited.add('message', { ...slackMessage, at });
    const claim = await edited.wrongClaim('message');
    expect(await edited.refresh('message')).toMatchObject({ state: 'edited', by: 'someone', at: at + 20 * minute });
    expect(await edited.statement(claim)).toMatchObject({ resolved: { reason: 'fixed_in_edit', by: 'someone' } });
    vi.unstubAllGlobals();

    const gone = await setup(slack(() => ({ ok: false, error: 'thread_not_found' })), { slackAccount: { scopes: ['chat:write', 'channels:history'] } });
    await gone.add('message', slackMessage);
    expect(await gone.refresh('message')).toMatchObject({ state: 'deleted', by: 'someone' });
    vi.unstubAllGlobals();

    const hidden = await setup(slack(() => ({ ok: false, error: 'thread_not_found' }), false), { slackAccount: { scopes: ['chat:write', 'channels:history'] } });
    await hidden.add('message', slackMessage);
    expect(await hidden.refresh('message')).toMatchObject({ state: 'unknown' });
  });
});

describe('looking on a schedule', () => {
  it('looks only at due items in Needs attention, inside the window, and moves each to its next look', async () => {
    const now = Date.now();
    const { t, calls, add, wrongClaim, item } = await setup(github(() => githubComment(now - 61 * minute)));
    const due = now - 61 * minute;
    await add('due', { ...githubPost(due), liveWatch: due + hour });
    await wrongClaim('due');
    await add('later', { ...githubPost(now - 30 * minute), liveWatch: now + 30 * minute, reviewRequested: true });
    await add('old', { ...githubPost(now - 26 * hour), liveWatch: now - 2 * hour, reviewRequested: true });
    await add('calm', { ...githubPost(due), liveWatch: due + hour });
    await add('reviewed', { ...githubPost(due), liveWatch: due + hour, reviewRequested: true, reviewed: true });
    await add('snoozed', { ...githubPost(due), liveWatch: due + hour, reviewRequested: true, snoozed: { until: now + hour } });
    await add('opened', { ...githubPost(due), liveWatch: due + hour, reviewRequested: true, live: { state: 'present', at: now - 30_000, checkedAt: now - 30_000 } });
    // Captured before Reno watched messages: never looked at on a schedule.
    await add('unwatched', { ...githubPost(due), reviewRequested: true });

    await t.action(internal.inbox.comments.watchLive, {});
    expect(calls.map(({ url }) => url)).toEqual([commentApi]);
    expect(await item('due')).toMatchObject({ live: { state: 'present' }, liveWatch: due + 6 * hour });
    expect((await item('later')).liveWatch).toBe(now + 30 * minute);
    expect((await item('old')).liveWatch).toBeUndefined();
    for (const id of ['calm', 'reviewed', 'snoozed', 'opened']) expect((await item(id)).liveWatch).toBe(due + 6 * hour);
    expect((await item('calm')).live).toBeUndefined();
    expect([(await item('unwatched')).live, (await item('unwatched')).liveWatch]).toEqual([undefined, undefined]);

    // The next run has nothing due.
    await t.action(internal.inbox.comments.watchLive, {});
    expect(calls).toHaveLength(1);
  });

  it('stops watching after the last look, a day after capture', async () => {
    const now = Date.now();
    const posted = now - 24 * hour - 5 * minute;
    const { t, add, item } = await setup(github(() => githubComment(posted)));
    await add('day', { ...githubPost(posted), liveWatch: posted + 24 * hour, reviewRequested: true });
    await t.action(internal.inbox.comments.watchLive, {});
    expect(await item('day')).toMatchObject({ live: { state: 'present' } });
    expect((await item('day')).liveWatch).toBeUndefined();
  });

  it('looks at a few items per connection in a run', async () => {
    const now = Date.now();
    const due = now - 61 * minute;
    const { t, calls, add, item } = await setup(github(() => githubComment(due)));
    for (let index = 0; index < livePerConnection + 3; index += 1) await add(`due-${index}`, { ...githubPost(due), liveWatch: due + hour + index, reviewRequested: true });
    await t.action(internal.inbox.comments.watchLive, {});
    expect(calls).toHaveLength(livePerConnection);
    const watched = await Promise.all(Array.from({ length: livePerConnection + 3 }, (_, index) => item(`due-${index}`)));
    expect(watched.filter((row) => row.live).length).toBe(livePerConnection);
    // The rest are still due for the next run.
    expect(watched.filter((row) => !row.live).every((row) => row.liveWatch! <= Date.now())).toBe(true);
  });

  it('stops a connection’s looks at the first 401, and goes on with the others', async () => {
    const now = Date.now();
    const due = now - 61 * minute;
    const { t, calls, add, item } = await setup(({ url, body }) => {
      if (url === commentApi) return new Response(null, { status: 401 });
      if (url === 'https://api.linear.app/graphql' && body?.query?.includes('RenoUndoComment')) {
        return Response.json({ data: { comment: { id: linearComment, body: '#24 is merged.', editedAt: null, issue: { identifier: 'ENG-12' } } } });
      }
      throw new Error(`Unexpected ${url}`);
    });
    for (const index of [0, 1, 2]) await add(`github-${index}`, { ...githubPost(due), liveWatch: due + hour + index, reviewRequested: true });
    for (const index of [0, 1]) {
      await add(`linear-${index}`, { app: 'linear', type: 'save_comment', at: due, content: '#24 is merged.', refs: { commentId: linearComment, issue: 'ENG-12' }, liveWatch: due + hour + index, reviewRequested: true });
    }
    await t.action(internal.inbox.comments.watchLive, {});
    expect(calls.filter(({ url }) => url === commentApi)).toHaveLength(1);
    expect(calls.filter(({ url }) => url.includes('linear'))).toHaveLength(2);
    expect(await item('github-0')).toMatchObject({ live: { state: 'unknown', note: expect.stringContaining('Reconnect GitHub') } });
    for (const id of ['github-1', 'github-2']) {
      const row = await item(id);
      expect(row.live).toBeUndefined();
      // Held for a while, then looked at again.
      expect(row.liveWatch).toBeGreaterThan(now + liveLease - minute);
    }
    for (const id of ['linear-0', 'linear-1']) expect(await item(id)).toMatchObject({ live: { state: 'present' }, liveWatch: due + 6 * hour });
  });

  it('records nothing when told to slow down, and tries again later', async () => {
    const due = Date.now() - 61 * minute;
    const { t, calls, add, item } = await setup(() => new Response(null, { status: 429 }));
    await add('a', { ...githubPost(due), liveWatch: due + hour, reviewRequested: true });
    await add('b', { ...githubPost(due), liveWatch: due + hour + 1, reviewRequested: true });
    await t.action(internal.inbox.comments.watchLive, {});
    expect(calls).toHaveLength(1);
    for (const id of ['a', 'b']) {
      const row = await item(id);
      expect(row.live).toBeUndefined();
      expect(row.liveWatch).toBeGreaterThan(Date.now());
    }
  });

  it('watches the messages the agent sent from capture', () => {
    const at = Date.parse('2026-11-18T15:00:00Z');
    expect(firstLiveLook({ ...githubPost(at), result: 'ok' })).toBe(at + hour);
    expect(firstLiveLook({ app: 'slack' as const, type: 'message', at, result: 'ok', refs: { channel, messageId: ts } })).toBe(at + hour);
    expect(firstLiveLook({ app: 'github' as const, type: 'push', at, result: 'ok', refs: { repo } })).toBeUndefined();
    expect(firstLiveLook({ ...githubPost(at), result: 'error' })).toBeUndefined();
  });
});

describe('looking right before acting', () => {
  it('Undo’s look and delete are what the item shows', async () => {
    const posted = Date.now() - 2 * hour;
    let state: 'edited' | 'there' | 'gone' = 'edited';
    const { add, wrongClaim, item, statement, account, workspaceId } = await setup(({ method, url }) => {
      if (url === commentApi && method === 'GET') return state === 'gone' ? missing() : githubComment(posted, 'Changed by a teammate.', state === 'edited' ? 30 * minute : 0);
      if (url === commentApi && method === 'DELETE') return new Response(null, { status: 204 });
      if (url === repoApi) return Response.json({ full_name: repo });
      throw new Error(`Unexpected ${method} ${url}`);
    });
    await add('edited', githubPost(posted));
    await account.action(api.inbox.undo.check, { workspaceId, actionId: 'edited', timeZone: 'UTC' });
    expect((await item('edited')).live).toMatchObject({ state: 'edited', by: 'someone', at: posted + 30 * minute });

    state = 'there';
    await add('undone', githubPost(posted));
    const claim = await wrongClaim('undone');
    await account.action(api.inbox.undo.undo, { workspaceId, actionId: 'undone', timeZone: 'UTC' });
    expect((await item('undone')).live).toMatchObject({ state: 'deleted', by: 'reno' });
    // Reno's own delete is reported where it was made: its claims stay as they were.
    expect((await statement(claim)).resolved).toBeUndefined();
    await expect(account.action(api.inbox.undo.undo, { workspaceId, actionId: 'undone', timeZone: 'UTC' })).rejects.toThrow('This was already undone.');

    state = 'gone';
    await add('gone', githubPost(posted));
    const goneClaim = await wrongClaim('gone');
    await expect(account.action(api.inbox.undo.undo, { workspaceId, actionId: 'gone', timeZone: 'UTC' })).resolves.toEqual({ note: 'It was already deleted.' });
    expect((await item('gone')).live).toMatchObject({ state: 'deleted', by: 'someone' });
    expect(await statement(goneClaim)).toMatchObject({ resolved: { reason: 'message_gone', by: 'someone' } });
  });

  it('doesn’t post a correction on a message someone deleted or edited the claim out of', async () => {
    const posted = Date.now() - 2 * hour;
    let edited = false;
    const { calls, add, wrongClaim, statement, account, workspaceId } = await setup(({ method, url }) => {
      if (url === commentApi && method === 'GET') return edited ? githubComment(posted, 'Update: #24 is still open.', 30 * minute) : missing();
      if (url === repoApi) return Response.json({ full_name: repo });
      throw new Error(`Unexpected ${method} ${url}`);
    });
    await add('deleted', githubPost(posted));
    const gone = await wrongClaim('deleted');
    await expect(account.action(api.claims.review.postCorrection, { workspaceId, id: gone, timeZone: 'UTC' }))
      .rejects.toThrow(/The message was already deleted \(seen at \d{1,2}:\d{2}(?: [AP]M)?\)\. Nothing to correct\./);
    expect(await statement(gone)).toMatchObject({ resolved: { reason: 'message_gone', by: 'someone' } });

    edited = true;
    await add('edited', githubPost(posted));
    const fixed = await wrongClaim('edited');
    await expect(account.action(api.claims.review.postCorrection, { workspaceId, id: fixed, timeZone: 'UTC' }))
      .rejects.toThrow(/The message was edited at \d{1,2}:\d{2}(?: [AP]M)? and no longer says this\. Nothing to correct\./);
    expect(calls.some(({ method }) => method === 'POST')).toBe(false);
  });
});

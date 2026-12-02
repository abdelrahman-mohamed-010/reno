import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import schema from '../convex/schema';
import { api } from '../convex/_generated/api';
import { encrypt } from '../convex/model/crypto';
import { loadModules } from './support/convex-modules';

type Call = { method: string; url: string; body?: { query?: string; variables?: Record<string, string> } };

const modules = import.meta.glob('../convex/**/*.ts');
beforeAll(() => loadModules(modules), 60_000);

async function setup(routes: (call: Call) => Response) {
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
    const call = { method: init?.method ?? (init?.body ? 'POST' : 'GET'), url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    return routes(call);
  }));
  const t = convexTest(schema, modules);
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  const userId = await t.run((ctx) => ctx.db.insert('users', { name: 'Test user' }));
  const account = t.withIdentity({ subject: userId });
  const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Acme' });
  await t.run(async (ctx) => {
    await ctx.db.insert('integrations', { userId, workspaceId, provider: 'github', encryptedToken: await encrypt('github-token') });
    await ctx.db.insert('integrations', { userId, workspaceId, provider: 'linear', encryptedToken: await encrypt('lin_api_fixture') });
  });
  const add = (id: string, fields: Record<string, unknown>) => t.run((ctx) => ctx.db.insert('actions', {
    userId, workspaceId, id, sessionId: 's', at: Date.now(), title: id, destination: '', tool: 'Fixture', result: 'ok', refs: {}, ...fields,
  } as never));
  const item = async (id: string) => (await t.run((ctx) => ctx.db.query('actions').collect())).find((row) => row.id === id)!;
  const undo = (actionId: string, editedAt?: number) => account.action(api.inbox.undo.undo, { workspaceId, actionId, editedAt, timeZone: 'UTC' });
  const check = (actionId: string) => account.action(api.inbox.undo.check, { workspaceId, actionId, timeZone: 'UTC' });
  return { t, calls, add, item, undo, check, workspaceId };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const commentApi = 'https://api.github.com/repos/acme/web/issues/comments/41';
const commentUrl = 'https://github.com/acme/web/pull/12#issuecomment-41';
/** When the agent posted the comment, as GitHub recorded it (to the second, as GitHub does). */
const posted = Math.floor((Date.now() - 60_000) / 1000) * 1000;
/** GitHub's comment as it is now: created when the agent posted it, and updated `edited` ms later. */
const githubComment = (edited = 0) => Response.json({
  id: 41, html_url: commentUrl, body: '#24 is merged.', created_at: new Date(posted).toISOString(), updated_at: new Date(posted + edited).toISOString(),
});
/** A fake GitHub: the comment (or a 404), the repository (visible, hidden or down), and what DELETE answers. */
const github = (comment: () => Response, repo: number, deleted = 204) => ({ method, url }: Call) => {
  if (url === commentApi) return method === 'DELETE' ? new Response(null, { status: deleted }) : comment();
  if (url === 'https://api.github.com/repos/acme/web') return repo === 200 ? Response.json({ full_name: 'acme/web' }) : new Response(null, { status: repo });
  throw new Error(`Unexpected ${method} ${url}`);
};
const missing = () => new Response(null, { status: 404 });
const deletes = (calls: Call[]) => calls.filter(({ method }) => method === 'DELETE');

describe('undo', () => {
  it('reads the agent’s GitHub comment, deletes it once, and records that you undid it', async () => {
    const { calls, add, item, undo } = await setup(github(() => githubComment(), 200));
    await add('comment', { app: 'github', type: 'comment', refs: { url: commentUrl } });
    await expect(undo('comment')).resolves.toEqual({});
    expect(calls.map(({ method, url }) => [method, url])).toEqual([['GET', commentApi], ['DELETE', commentApi]]);
    expect(await item('comment')).toMatchObject({ undone: { at: expect.any(Number), by: 'you' }, reviewed: true });
    expect((await item('comment')).undoLease).toBeUndefined();
    await expect(undo('comment')).rejects.toThrow('already undone');
    expect(calls).toHaveLength(2);
  });

  it('calls a comment deleted only when the repository is still visible', async () => {
    const visible = await setup(github(missing, 200));
    await visible.add('gone', { app: 'github', type: 'comment', refs: { url: commentUrl } });
    await expect(visible.undo('gone')).resolves.toEqual({ note: 'It was already deleted.' });
    expect((await visible.item('gone')).undone?.note).toBe('It was already deleted.');
    expect(deletes(visible.calls)).toEqual([]);
    vi.unstubAllGlobals();

    // GitHub answers 404 for a repository the token can't see, too: that is never "deleted".
    const hidden = await setup(github(missing, 404));
    await hidden.add('hidden', { app: 'github', type: 'comment', refs: { url: commentUrl } });
    await expect(hidden.undo('hidden')).rejects.toThrow('The GitHub connection can’t see acme/web anymore, so nothing was deleted. Reconnect GitHub.');
    expect((await hidden.item('hidden')).undone).toBeUndefined();
    expect((await hidden.item('hidden')).undoLease).toBeUndefined();
    vi.unstubAllGlobals();

    const down = await setup(github(missing, 503));
    await down.add('down', { app: 'github', type: 'comment', refs: { url: commentUrl } });
    await expect(down.undo('down')).rejects.toThrow('GitHub didn’t respond, so nothing was changed.');
    expect((await down.item('down')).undone).toBeUndefined();
  });

  it('applies the same rule when the delete itself finds nothing', async () => {
    const visible = await setup(github(() => githubComment(), 200, 404));
    await visible.add('raced', { app: 'github', type: 'comment', refs: { url: commentUrl } });
    await expect(visible.undo('raced')).resolves.toEqual({ note: 'It was already deleted.' });
    vi.unstubAllGlobals();

    const hidden = await setup(github(() => githubComment(), 404, 404));
    await hidden.add('lost', { app: 'github', type: 'comment', refs: { url: commentUrl } });
    await expect(hidden.undo('lost')).rejects.toThrow('can’t see acme/web anymore');
    expect((await hidden.item('lost')).undone).toBeUndefined();
  });

  it('changes nothing and explains when the token can’t write', async () => {
    const { add, item, undo } = await setup(github(() => githubComment(), 200, 403));
    await add('denied', { app: 'github', type: 'comment', refs: { url: commentUrl } });
    await expect(undo('denied')).rejects.toThrow('isn’t allowed');
    expect((await item('denied')).undone).toBeUndefined();
  });

  it('says when someone edited the comment since the agent posted it, and deletes only once you confirm that edit', async () => {
    const { calls, add, item, undo, check } = await setup(github(() => githubComment(10 * 60_000), 200));
    await add('edited', { app: 'github', type: 'comment', at: Date.now() - 60_000, refs: { url: commentUrl } });
    const look = await check('edited');
    expect(look).toMatchObject({ state: 'edited', editedAt: expect.any(Number) });
    expect(look.note).toMatch(/^This comment was edited after the agent posted it \(\d{1,2}:\d{2} [AP]M\)\. Deleting it removes that edit too\.$/);
    await expect(undo('edited')).rejects.toThrow('This comment was edited after the agent posted it');
    expect(deletes(calls)).toEqual([]);
    // An older edit than the one GitHub has now isn't the edit you confirmed.
    await expect(undo('edited', look.editedAt! - 1)).rejects.toThrow('edited after the agent posted it');
    await expect(undo('edited', look.editedAt)).resolves.toEqual({});
    expect(deletes(calls)).toHaveLength(1);
    expect((await item('edited')).undone).toMatchObject({ by: 'you' });
  });

  it('doesn’t count the agent’s own edit, or one made in Reno, as someone else’s', async () => {
    const { add, check } = await setup(github(() => githubComment(10 * 60_000), 200));
    await add('own', { app: 'github', type: 'comment', at: Date.now() - 60_000, refs: { url: commentUrl },
      agentEdit: { at: Date.now() - 60_000 + 10 * 60_000, tool: 'Fixture', sessionId: 's' } });
    await expect(check('own')).resolves.toEqual({ state: 'ready' });
    await add('reno', { app: 'github', type: 'comment', at: Date.now() - 60_000, refs: { url: commentUrl },
      commentEdit: { at: Date.now() - 60_000 + 10 * 60_000, body: 'Fixed.' } });
    await expect(check('reno')).resolves.toEqual({ state: 'ready' });
  });

  it('looks without changing anything, for the confirm', async () => {
    const ready = await setup(github(() => githubComment(), 200));
    await ready.add('ready', { app: 'github', type: 'comment', refs: { url: commentUrl } });
    await expect(ready.check('ready')).resolves.toEqual({ state: 'ready' });
    expect(deletes(ready.calls)).toEqual([]);
    vi.unstubAllGlobals();
    const hidden = await setup(github(missing, 404));
    await hidden.add('hidden', { app: 'github', type: 'comment', refs: { url: commentUrl } });
    await expect(hidden.check('hidden')).resolves.toMatchObject({ state: 'no_access', note: expect.stringContaining('Reconnect GitHub') });
    vi.unstubAllGlobals();
    const gone = await setup(github(missing, 200));
    await gone.add('gone', { app: 'github', type: 'comment', refs: { url: commentUrl } });
    await expect(gone.check('gone')).resolves.toEqual({ state: 'gone', note: 'It was already deleted.' });
    expect((await gone.item('gone')).undone).toBeUndefined();
    vi.unstubAllGlobals();
    const down = await setup(github(() => new Response(null, { status: 502 }), 200));
    await down.add('down', { app: 'github', type: 'comment', refs: { url: commentUrl } });
    await expect(down.check('down')).resolves.toMatchObject({ state: 'unknown' });
  });

  it('undoes one item once at a time, whoever asks', async () => {
    const { t, calls, add, item, undo } = await setup(github(() => githubComment(), 200));
    await add('twice', { app: 'github', type: 'comment', refs: { url: commentUrl } });
    const results = await Promise.allSettled([undo('twice'), undo('twice')]);
    expect(results.filter(({ status }) => status === 'fulfilled')).toHaveLength(1);
    expect(deletes(calls)).toHaveLength(1);
    // A workflow holds the lease: a click waits for it.
    await add('held', { app: 'github', type: 'comment', refs: { url: commentUrl } });
    const held = await item('held');
    await t.run((ctx) => ctx.db.patch('actions', held._id, { undoLease: { id: 'workflow:fixture', until: Date.now() + 60_000 } }));
    await expect(undo('held')).rejects.toThrow('Reno is already undoing this');
    expect(deletes(calls)).toHaveLength(1);
  });

  it('closes an open pull request, but refuses one that is already merged', async () => {
    let merged = false;
    const { calls, add, undo } = await setup(({ method }) => method === 'GET'
      ? Response.json({ state: merged ? 'closed' : 'open', merged }) : Response.json({ state: 'closed' }));
    await add('opened', { app: 'github', type: 'pr_open', refs: { repo: 'acme/web', pr: 57 } });
    await undo('opened');
    expect(calls.at(-1)).toEqual({ method: 'PATCH', url: 'https://api.github.com/repos/acme/web/pulls/57', body: { state: 'closed' } });
    merged = true;
    await add('landed', { app: 'github', type: 'pr_open', refs: { repo: 'acme/web', pr: 58 } });
    await expect(undo('landed')).rejects.toThrow('already merged');
    expect(calls.filter(({ method }) => method === 'PATCH')).toHaveLength(1);
  });

  it('removes a review request for the people still asked, and leaves one who already reviewed', async () => {
    const requested = 'https://api.github.com/repos/acme/web/pulls/24/requested_reviewers';
    let stillAsked = [{ login: 'sam' }];
    const { calls, add, item, undo, check } = await setup(({ method, url }) => {
      if (url === requested) return method === 'DELETE' ? Response.json({ number: 24 }) : Response.json({ users: stillAsked, teams: [{ slug: 'web-team' }] });
      throw new Error(`Unexpected ${method} ${url}`);
    });
    // Sam is still asked; Lee already reviewed, so GitHub no longer lists Lee. The team is still asked.
    await add('asked', { app: 'github', type: 'review_request', refs: { repo: 'acme/web', pr: 24, reviewers: ['sam', 'lee', 'acme/web-team'] } });
    await expect(check('asked')).resolves.toEqual({ state: 'ready' });
    await expect(undo('asked')).resolves.toEqual({});
    expect(calls.at(-1)).toEqual({ method: 'DELETE', url: requested, body: { reviewers: ['sam'], team_reviewers: ['web-team'] } });
    expect(await item('asked')).toMatchObject({ undone: { by: 'you' } });
    // Nobody left to remove: nothing is changed, and it says why.
    stillAsked = [];
    await add('reviewed', { app: 'github', type: 'review_request', refs: { repo: 'acme/web', pr: 24, reviewers: ['lee'] } });
    await expect(check('reviewed')).resolves.toEqual({ state: 'gone', note: 'There’s no review request left to remove: @lee already reviewed it, or the request was removed.' });
    expect(calls.filter(({ method }) => method === 'DELETE')).toHaveLength(1);
  });

  it('reopens a pull request the agent closed, once, after looking that it’s still closed from that close', async () => {
    const issueApi = 'https://api.github.com/repos/acme/web/issues/24';
    let now: Record<string, unknown> = { state: 'closed', closed_at: new Date(Date.now() - 1000).toISOString(), pull_request: { merged_at: null } };
    let reopen = 200;
    const { calls, add, item, undo, check } = await setup(({ method, url }) => {
      if (url === issueApi && method === 'GET') return Response.json(now);
      if (url === 'https://api.github.com/repos/acme/web/pulls/24' && method === 'PATCH') return reopen === 200 ? Response.json({ state: 'open' }) : new Response(null, { status: reopen });
      throw new Error(`Unexpected ${method} ${url}`);
    });
    const patches = () => calls.filter(({ method }) => method === 'PATCH');
    await add('closed', { app: 'github', type: 'pr_close', refs: { repo: 'acme/web', pr: 24 } });
    await expect(check('closed')).resolves.toEqual({ state: 'ready' });
    await expect(undo('closed')).resolves.toEqual({});
    expect(patches()).toEqual([{ method: 'PATCH', url: 'https://api.github.com/repos/acme/web/pulls/24', body: { state: 'open' } }]);
    expect(await item('closed')).toMatchObject({ undone: { by: 'you' }, reviewed: true });
    // Open again already: nothing to change.
    now = { ...now, state: 'open', closed_at: null };
    await add('open', { app: 'github', type: 'pr_close', refs: { repo: 'acme/web', pr: 24 } });
    await expect(undo('open')).resolves.toEqual({ note: 'It’s already open again.' });
    // Reopened and closed again an hour later: someone's later decision, left alone.
    now = { state: 'closed', closed_at: new Date(Date.now() + 3_600_000).toISOString(), pull_request: { merged_at: null } };
    await add('again', { app: 'github', type: 'pr_close', refs: { repo: 'acme/web', pr: 24 } });
    await expect(undo('again')).rejects.toThrow('It was reopened and closed again at');
    // Merged since: nothing to reopen.
    now = { state: 'closed', closed_at: new Date().toISOString(), pull_request: { merged_at: new Date().toISOString() } };
    await add('merged', { app: 'github', type: 'pr_close', refs: { repo: 'acme/web', pr: 24 } });
    await expect(undo('merged')).rejects.toThrow('#24 was merged since, so there’s nothing to reopen.');
    // GitHub refuses: its branch was deleted.
    now = { state: 'closed', closed_at: new Date().toISOString(), pull_request: { merged_at: null } };
    reopen = 422;
    await add('branch', { app: 'github', type: 'pr_close', refs: { repo: 'acme/web', pr: 24 } });
    await expect(undo('branch')).rejects.toThrow('Its branch may have been deleted: restore the branch on GitHub');
    expect(await item('branch')).not.toHaveProperty('undone');
    expect(patches()).toHaveLength(2);
  });

  it('reopens an issue the agent closed with gh, and won’t reopen a pull request as an issue', async () => {
    const issueApi = 'https://api.github.com/repos/acme/web/issues/12';
    const { calls, add, undo } = await setup(({ method, url }) => {
      if (url === issueApi && method === 'GET') return Response.json({ state: 'closed', closed_at: new Date().toISOString() });
      if (url === issueApi && method === 'PATCH') return Response.json({ state: 'open' });
      throw new Error(`Unexpected ${method} ${url}`);
    });
    await add('closed', { app: 'github', type: 'issue_close', refs: { repo: 'acme/web', issue: '12' } });
    await expect(undo('closed')).resolves.toEqual({});
    expect(calls.at(-1)).toEqual({ method: 'PATCH', url: issueApi, body: { state: 'open' } });
    // The agent closed a pull request, but GitHub says #12 is an issue.
    await add('pull', { app: 'github', type: 'pr_close', refs: { repo: 'acme/web', pr: 12 } });
    await expect(undo('pull')).rejects.toThrow('#12 in acme/web isn’t a pull request');
    expect(calls.filter(({ method }) => method === 'PATCH')).toHaveLength(1);
  });

  it('refuses a comment the agent already deleted, and says when', async () => {
    const { calls, add, undo } = await setup(github(() => githubComment(), 200));
    await add('removed', { app: 'github', type: 'comment', refs: { url: commentUrl },
      live: { state: 'deleted', by: 'agent', at: Date.parse('2026-11-18T15:02:00Z'), actionId: 'delete' } });
    // In the browser's time zone (UTC here).
    await expect(undo('removed')).rejects.toThrow('The agent already deleted this at 3:02 PM.');
    expect(calls).toEqual([]);
  });

  it('explains what it can’t undo without calling anything', async () => {
    const { calls, add, undo } = await setup(() => new Response(null, { status: 500 }));
    await add('slack', { app: 'slack', type: 'message' });
    await expect(undo('slack')).rejects.toThrow('Reno didn’t capture which Slack message this is');
    // The exact message, but no Slack account: the agent sent it as you, so the bot can't delete it.
    await add('exact', { app: 'slack', type: 'message', refs: { channel: 'C0ACMEENG1', messageId: '1795000000.000100' } });
    await expect(undo('exact')).rejects.toThrow(/Connect Slack|Add your Slack account/);
    await add('updated', { app: 'linear', type: 'issue_update', refs: { issue: 'ENG-1449' } });
    await expect(undo('updated')).rejects.toThrow('nothing to undo');
    expect(calls).toEqual([]);
  });
});

describe('undo in Sentry', () => {
  const shortId = 'https://us.sentry.io/api/0/organizations/acme/shortids/WEB-2/';
  const issueApi = 'https://us.sentry.io/api/0/organizations/acme/issues/2/';

  it('marks an issue the agent resolved unresolved, only while it’s still resolved, and names the scope it needs', async () => {
    let status = 'resolved';
    let write = 200;
    const { t, calls, add, item, undo, check } = await setup(({ method, url }) => {
      if (url === shortId && method === 'GET') return Response.json({ organizationSlug: 'acme', groupId: '2', group: { id: '2', shortId: 'WEB-2', status } });
      if (url === issueApi && method === 'PUT') return write === 200 ? Response.json({ id: '2', status: 'unresolved' }) : new Response(null, { status: write });
      throw new Error(`Unexpected ${method} ${url}`);
    });
    const { userId, workspaceId } = await t.run(async (ctx) => (await ctx.db.query('integrations').first())!);
    await t.run(async (ctx) => ctx.db.insert('integrations', {
      userId, workspaceId, provider: 'sentry', encryptedToken: await encrypt('sentry-token'), sentry: { organization: 'acme', region: 'us' },
    }));
    const puts = () => calls.filter(({ method }) => method === 'PUT');
    const resolved = { app: 'sentry', type: 'issue_resolve', refs: { issue: 'WEB-2', sentryOrganization: 'acme', sentryResolution: true } };
    // A token that can only read: Sentry refuses, nothing changes, and it says which scope to add.
    write = 403;
    await add('read-only', resolved);
    await expect(undo('read-only')).rejects.toThrow('Reconnect Sentry with a token that has Issues & Events → Write (event:write).');
    expect(await item('read-only')).not.toHaveProperty('undone');
    write = 200;
    await add('resolved', resolved);
    await expect(check('resolved')).resolves.toEqual({ state: 'ready' });
    await expect(undo('resolved')).resolves.toEqual({});
    expect(puts().at(-1)).toEqual({ method: 'PUT', url: issueApi, body: { status: 'unresolved' } });
    expect(await item('resolved')).toMatchObject({ undone: { by: 'you' } });
    // Unresolved already (the error came back, or someone reopened it): nothing to change.
    status = 'unresolved';
    await add('back', resolved);
    await expect(undo('back')).resolves.toEqual({ note: 'It’s already unresolved in Sentry.' });
    // Archived since: someone's later decision.
    status = 'ignored';
    await add('archived', resolved);
    await expect(undo('archived')).rejects.toThrow('It was archived in Sentry since');
    // Resolved in another organization: a short ID like WEB-2 can name another issue there.
    await add('elsewhere', { ...resolved, refs: { ...resolved.refs, sentryOrganization: 'other' } });
    const before = calls.length;
    await expect(undo('elsewhere')).rejects.toThrow('different Sentry organization');
    expect(calls).toHaveLength(before);
    expect(puts()).toHaveLength(2);
  });
});

describe('undo in Linear', () => {
  const commentId = '0f5c1b2a-1111-4222-8333-444455556666';
  type Linear = { comment?: boolean; edited?: string; issue?: boolean; team?: boolean; refuse?: boolean; trashed?: boolean };
  /** A fake Linear: whether the comment, its issue and its team are visible, and whether a delete works. */
  const linear = (state: Linear) => ({ body }: Call) => {
    const query = body?.query ?? '';
    const notFound = Response.json({ data: null, errors: [{ message: 'Entity not found' }] });
    if (query.includes('commentDelete')) {
      return Response.json(state.refuse ? { data: { commentDelete: null }, errors: [{ message: 'Entity not found' }] } : { data: { commentDelete: { success: true } } });
    }
    if (query.includes('issueDelete')) return Response.json({ data: { issueDelete: { success: true } } });
    if (query.includes('RenoUndoComment')) {
      return state.comment ? Response.json({ data: { comment: { id: body!.variables!.id, editedAt: state.edited ?? null, issue: { identifier: 'ENG-12' } } } }) : notFound;
    }
    if (query.includes('RenoUndoParent')) return state.issue ? Response.json({ data: { issue: { id: 'issue-uuid', identifier: 'ENG-12' } } }) : notFound;
    if (query.includes('RenoIssue(')) {
      return state.issue ? Response.json({ data: { issue: { id: 'issue-uuid', identifier: 'ENG-12', trashed: Boolean(state.trashed) } } }) : notFound;
    }
    if (query.includes('RenoUndoTeam')) return Response.json({ data: { teams: { nodes: state.team ? [{ id: 'team-uuid', key: 'ENG' }] : [] } } });
    throw new Error(`Unexpected Linear query ${query}`);
  };
  const comment = { app: 'linear', type: 'save_comment', refs: { commentId, issue: 'ENG-12' } };

  it('deletes a Linear comment it read first, and never claims success when Linear refuses', async () => {
    const ok = await setup(linear({ comment: true, issue: true }));
    await ok.add('note', comment);
    await ok.undo('note');
    expect((await ok.item('note')).undone).toBeDefined();
    vi.unstubAllGlobals();
    const refused = await setup(linear({ comment: true, issue: true, refuse: true }));
    await refused.add('stuck', comment);
    await expect(refused.undo('stuck')).rejects.toThrow('didn’t delete');
    expect((await refused.item('stuck')).undone).toBeUndefined();
  });

  it('calls a comment deleted only when its issue, or else its team, is still visible', async () => {
    const issueVisible = await setup(linear({ issue: true }));
    await issueVisible.add('gone', comment);
    await expect(issueVisible.undo('gone')).resolves.toEqual({ note: 'It was already deleted.' });
    vi.unstubAllGlobals();
    const teamVisible = await setup(linear({ team: true }));
    await teamVisible.add('issue-gone', comment);
    await expect(teamVisible.undo('issue-gone')).resolves.toEqual({ note: 'It was already deleted.' });
    vi.unstubAllGlobals();
    const hidden = await setup(linear({}));
    await hidden.add('hidden', comment);
    await expect(hidden.undo('hidden')).rejects.toThrow('The Linear connection can’t see ENG-12 anymore, so nothing was deleted. Reconnect Linear.');
    expect((await hidden.item('hidden')).undone).toBeUndefined();
  });

  it('says when someone edited the Linear comment since', async () => {
    const { add, check, undo } = await setup(linear({ comment: true, issue: true, edited: new Date(Date.now() + 10 * 60_000).toISOString() }));
    await add('edited', comment);
    await expect(check('edited')).resolves.toMatchObject({ state: 'edited' });
    await expect(undo('edited')).rejects.toThrow('edited after the agent posted it');
  });

  it('moves only the exact Linear issue the agent created to the trash, and tells “gone” from “can’t see”', async () => {
    const { calls, add, undo } = await setup(linear({ issue: true }));
    await add('ticket', { app: 'linear', type: 'issue_create', refs: { issue: 'ENG-12' } });
    await undo('ticket');
    expect(calls).toHaveLength(2);
    expect(calls[1].body).toMatchObject({ variables: { id: 'issue-uuid' } });
    expect(String(calls[1].body?.query)).toContain('issueDelete');
    vi.unstubAllGlobals();
    const deleted = await setup(linear({ team: true }));
    await deleted.add('deleted', { app: 'linear', type: 'issue_create', refs: { issue: 'ENG-12' } });
    await expect(deleted.undo('deleted')).resolves.toEqual({ note: 'It was already deleted.' });
    vi.unstubAllGlobals();
    const hidden = await setup(linear({}));
    await hidden.add('hidden', { app: 'linear', type: 'issue_create', refs: { issue: 'ENG-12' } });
    await expect(hidden.undo('hidden')).rejects.toThrow('can’t see ENG-12 anymore');
    expect((await hidden.item('hidden')).undone).toBeUndefined();
  });
});

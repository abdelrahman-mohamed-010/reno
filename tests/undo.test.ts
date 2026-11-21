import { afterEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import schema from '../convex/schema';
import { api } from '../convex/_generated/api';
import { encrypt } from '../convex/model/crypto';

type Call = { method: string; url: string; body?: unknown };

async function setup(routes: (call: Call) => Response) {
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const call = { method: init?.method ?? 'GET', url: input, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    return routes(call);
  }));
  const t = convexTest(schema, import.meta.glob('../convex/**/*.ts'));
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
  const undo = (actionId: string) => account.action(api.inbox.undo.undo, { workspaceId, actionId });
  return { calls, add, item, undo };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('undo', () => {
  it('deletes the agent’s GitHub comment once, marks it undone and reviewed', async () => {
    const { calls, add, item, undo } = await setup(() => new Response(null, { status: 204 }));
    await add('comment', { app: 'github', type: 'comment', refs: { url: 'https://github.com/acme/web/pull/12#issuecomment-41' } });
    await expect(undo('comment')).resolves.toEqual({});
    expect(calls).toEqual([{ method: 'DELETE', url: 'https://api.github.com/repos/acme/web/issues/comments/41', body: undefined }]);
    expect(await item('comment')).toMatchObject({ undone: { at: expect.any(Number) }, reviewed: true });
    await expect(undo('comment')).rejects.toThrow('already undone');
    expect(calls).toHaveLength(1);
  });

  it('treats a comment that is already gone as undone, and says so', async () => {
    const { add, item, undo } = await setup(() => new Response(null, { status: 404 }));
    await add('gone', { app: 'github', type: 'comment', refs: { url: 'https://github.com/acme/web/pull/12#discussion_r77' } });
    await expect(undo('gone')).resolves.toEqual({ note: 'It was already deleted.' });
    expect((await item('gone')).undone?.note).toBe('It was already deleted.');
  });

  it('changes nothing and explains when the token can’t write', async () => {
    const { add, item, undo } = await setup(() => new Response(null, { status: 403 }));
    await add('denied', { app: 'github', type: 'comment', refs: { url: 'https://github.com/acme/web/pull/12#issuecomment-41' } });
    await expect(undo('denied')).rejects.toThrow('isn’t allowed');
    expect((await item('denied')).undone).toBeUndefined();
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

  it('moves only the exact Linear issue the agent created to the trash', async () => {
    const { calls, add, undo } = await setup(({ body }) => {
      const query = (body as { query: string }).query;
      if (query.includes('issue(id')) return Response.json({ data: { issue: { id: 'uuid-1463', identifier: 'ENG-1463', trashed: false } } });
      return Response.json({ data: { issueDelete: { success: true } } });
    });
    await add('ticket', { app: 'linear', type: 'issue_create', refs: { issue: 'ENG-1463' } });
    await undo('ticket');
    expect(calls).toHaveLength(2);
    expect(calls[1].body).toMatchObject({ variables: { id: 'uuid-1463' } });
    expect(String((calls[1].body as { query: string }).query)).toContain('issueDelete');
  });

  it('deletes a Linear comment, and never claims success when Linear refuses', async () => {
    let refuse = false;
    const { add, item, undo } = await setup(({ body }) => {
      const query = (body as { query: string }).query;
      if (query.includes('commentDelete')) return Response.json(refuse ? { data: { commentDelete: null }, errors: [{ message: 'Entity not found' }] } : { data: { commentDelete: { success: true } } });
      return Response.json({ data: { comment: { id: 'still-here' } } });
    });
    await add('note', { app: 'linear', type: 'save_comment', refs: { commentId: '0f5c1b2a-1111-4222-8333-444455556666', issue: 'ENG-1387' } });
    await undo('note');
    expect((await item('note')).undone).toBeDefined();
    refuse = true;
    await add('stuck', { app: 'linear', type: 'save_comment', refs: { commentId: '1f5c1b2a-1111-4222-8333-444455556666', issue: 'ENG-1387' } });
    await expect(undo('stuck')).rejects.toThrow('didn’t delete');
    expect((await item('stuck')).undone).toBeUndefined();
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

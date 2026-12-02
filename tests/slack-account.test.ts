// Your Slack account: a user token so Reno can delete or edit what the agent sent as you. See docs/slack-as-you.md.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import schema from '../convex/schema';
import { api, internal } from '../convex/_generated/api';
import { encrypt } from '../convex/model/crypto';
import { registerWorkflow } from './support/workflow-test';

const channel = 'C0ACMEENG1';
const ts = '1795000000.000100';
const original = '<@U0SAMRIVERA> CI is green &amp; #42 is merged.';
// What each fixture token is: its Slack workspace, its user and its scopes.
const accounts: Record<string, [string, string, string]> = {
  'xoxb-fixture-bot': ['T0ACME', 'B0RENOBOT1', 'chat:write,users:read'],
  'xoxp-fixture-maya': ['T0ACME', 'U0MAYACHEN', 'chat:write,channels:history'],
  'xoxp-fixture-extra': ['T0ACME', 'U0MAYACHEN', 'chat:write,channels:history,files:write'],
  'xoxp-fixture-nohistory': ['T0ACME', 'U0MAYACHEN', 'chat:write'],
  'xoxp-fixture-readonly': ['T0ACME', 'U0MAYACHEN', 'channels:history'],
  'xoxp-fixture-other': ['T0OTHER', 'U0MAYACHEN', 'chat:write'],
};

/** A fake Slack that keeps messages and records every call with the token it came with. */
function fakeSlack() {
  const calls: { method: string; token: string; body: Record<string, string> }[] = [];
  const messages = new Map<string, { user: string; text: string; edited?: string }>([
    [`${channel}:${ts}`, { user: 'U0MAYACHEN', text: original }],
    [`${channel}:1795000000.000300`, { user: 'U0SOMEONE1', text: 'Not yours.' }],
  ]);
  const reply = (data: object, scopes?: string) =>
    new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json', ...(scopes && { 'x-oauth-scopes': scopes }) } });
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    // A correction checks its claim at GitHub again right before posting: #42 is still open.
    if (url.hostname === 'api.github.com' && url.pathname === '/repos/acme/web/pulls/42') return Response.json({ state: 'open', merged: false });
    const method = url.pathname.replace('/api/', '');
    const token = String(new Headers(init?.headers).get('Authorization')).replace('Bearer ', '');
    const raw = init?.body === undefined ? url.search.slice(1) : String(init.body);
    const body = (raw.startsWith('{') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw))) as Record<string, string>;
    calls.push({ method, token, body });
    const account = accounts[token];
    if (!account) return reply({ ok: false, error: 'invalid_auth' });
    const key = `${body.channel}:${body.ts ?? body.oldest}`;
    switch (method) {
      case 'auth.test': return reply({ ok: true, team_id: account[0], user_id: account[1], user: 'maya' }, account[2]);
      case 'chat.delete':
        if (body.channel === 'C0LOCKED01') return reply({ ok: false, error: 'cant_delete_message' });
        if (!messages.delete(key)) return reply({ ok: false, error: 'message_not_found' });
        return reply({ ok: true });
      case 'conversations.replies': {
        if (!account[2].split(',').includes('channels:history')) return reply({ ok: false, error: 'missing_scope', needed: 'channels:history' });
        const message = messages.get(key);
        return reply({ ok: true, messages: message ? [{ ts: body.oldest, ...message, ...(message.edited && { edited: { ts: message.edited } }) }] : [] });
      }
      case 'chat.update':
        messages.set(key, { ...messages.get(key)!, text: body.text, edited: '1795000001.000000' });
        return reply({ ok: true, text: body.text });
      case 'chat.postMessage': return reply({ ok: true, ts: '1795000002.000100' });
    }
    throw new Error(`Unexpected Slack call ${method}`);
  }));
  return { calls, messages, of: (method: string) => calls.filter((call) => call.method === method) };
}

async function setup() {
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  const slack = fakeSlack();
  const t = convexTest(schema, import.meta.glob('../convex/**/*.ts'));
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  registerWorkflow(t);
  const user = await t.run((ctx) => ctx.db.insert('users', { name: 'Maya Chen', email: 'maya@example.com' }));
  const account = t.withIdentity({ subject: user });
  const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Acme' });
  await t.run(async (ctx) => ctx.db.insert('integrations', {
    userId: user, workspaceId, provider: 'slack', encryptedToken: await encrypt('xoxb-fixture-bot'), team: 'T0ACME', lastSyncAt: Date.now(),
  }));
  const message = (id: string, refs: Record<string, string> = { channel, messageId: ts }) => t.run((ctx) => ctx.db.insert('actions', {
    userId: user, workspaceId, id, sessionId: 'session', at: Date.now(), app: 'slack', type: 'message', title: 'Sent a message in #eng',
    destination: '#eng', tool: 'mcp__claude_ai_Slack__slack_send_message', result: 'ok', content: original, refs,
    slackNames: { channel: '#eng', people: [{ id: 'U0SAMRIVERA', name: 'Sam Rivera' }] },
  }));
  const connect = (token: string) => account.action(api.integrations.connections.connectSlackAccount, { workspaceId, token });
  const snapshot = async () => (await account.query(api.workspaces.manage.snapshot, { workspaceId }))!.integrations.find(({ provider }) => provider === 'slack')!;
  return { t, user, account, workspaceId, slack, message, connect, snapshot };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('your Slack account', () => {
  it('is added only when the token is yours, from the same Slack workspace, and can write', async () => {
    const { t, user, workspaceId, connect, snapshot } = await setup();
    await expect(connect('xoxb-fixture-bot')).rejects.toThrow('That’s the bot token.');
    await expect(connect('xoxe.xoxp-1-fixture')).rejects.toThrow('token rotation is on');
    await expect(connect('not-a-token')).rejects.toThrow('It starts with xoxp-.');
    await expect(connect('xoxp-fixture-unknown')).rejects.toThrow('Slack didn’t accept this token.');
    await expect(connect('xoxp-fixture-other')).rejects.toThrow('different Slack workspace');
    await expect(connect('xoxp-fixture-readonly')).rejects.toThrow('Add chat:write under User Token Scopes');
    expect((await snapshot()).slackAccount).toBeUndefined();

    await connect('xoxp-fixture-extra');
    const added = (await snapshot()).slackAccount!;
    expect(added).toMatchObject({ id: 'U0MAYACHEN', name: 'maya', correctionsAsYou: true, scopes: ['chat:write', 'channels:history', 'files:write'] });
    expect(added.warning).toContain('files:write');
    // The token never reaches the app.
    expect(JSON.stringify(added)).not.toContain('encryptedToken');

    // Reconnecting the bot to the same Slack workspace keeps your account; to another one, it goes.
    const save = (team: string) => t.mutation(internal.integrations.connections.save, {
      userId: user, workspaceId, provider: 'slack', encryptedToken: 'replaced', team,
    });
    await save('T0ACME');
    expect((await snapshot()).slackAccount?.id).toBe('U0MAYACHEN');
    await save('T0OTHER');
    expect((await snapshot()).slackAccount).toBeUndefined();
  });

  it('deletes the agent’s message with your own account, never the bot', async () => {
    const { account, workspaceId, slack, message, connect, t } = await setup();
    await message('sent');
    const undo = (actionId: string) => account.action(api.inbox.undo.undo, { workspaceId, actionId });
    await expect(undo('sent')).rejects.toThrow('Add your Slack account in Settings → Integrations → Slack');
    expect(slack.of('chat.delete')).toEqual([]);

    await connect('xoxp-fixture-maya');
    await undo('sent');
    expect(slack.of('chat.delete')).toEqual([{ method: 'chat.delete', token: 'xoxp-fixture-maya', body: { channel, ts } }]);
    const item = await t.run(async (ctx) => (await ctx.db.query('actions').collect()).find(({ id }) => id === 'sent'));
    expect(item).toMatchObject({ undone: { at: expect.any(Number) }, reviewed: true });

    await message('gone', { channel, messageId: '1795000000.000999' });
    await expect(undo('gone')).resolves.toEqual({ note: 'It was already deleted.' });
    await message('locked', { channel: 'C0LOCKED01', messageId: ts });
    await expect(undo('locked')).rejects.toThrow('Your Slack workspace doesn’t let you delete this message.');
    // Without the exact message, nothing is deleted.
    await message('unknown', { channel: '#eng' });
    await expect(undo('unknown')).rejects.toThrow('Reno didn’t capture which Slack message this is');
  });

  it('edits a message in place only when it’s yours and unchanged, keeping mentions', async () => {
    const { account, workspaceId, slack, message, connect, t } = await setup();
    await message('sent');
    await message('theirs', { channel, messageId: '1795000000.000300' });
    const prepare = (id: string) => account.action(api.inbox.commentEdits.prepare, { workspaceId, id });
    const save = (id: string, body: string, version: string) => account.action(api.inbox.commentEdits.save, { workspaceId, id, body, version });
    await expect(prepare('sent')).rejects.toThrow('Add your Slack account');

    await connect('xoxp-fixture-nohistory');
    await expect(prepare('sent')).rejects.toThrow('To edit messages here, add channels:history');

    await connect('xoxp-fixture-maya');
    const draft = await prepare('sent');
    expect(draft.body).toBe('@Sam Rivera CI is green & #42 is merged.');
    await expect(prepare('theirs')).rejects.toThrow('sent from another Slack account');

    const edit = await save('sent', '@Sam Rivera CI is still running & #42 is open.', draft.version);
    expect(slack.of('chat.update')).toEqual([{ method: 'chat.update', token: 'xoxp-fixture-maya',
      body: { channel, ts, text: '<@U0SAMRIVERA> CI is still running &amp; #42 is open.' } }]);
    expect(edit.body).toBe('<@U0SAMRIVERA> CI is still running &amp; #42 is open.');
    const item = await t.run(async (ctx) => (await ctx.db.query('actions').collect()).find(({ id }) => id === 'sent'));
    expect(item?.commentEdit?.body).toBe(edit.body);
    // The message changed since that draft was opened (by the save above), so an old draft can't overwrite it.
    await expect(save('sent', 'Something else.', draft.version)).rejects.toThrow('This message changed since you opened it.');
  });

  it('posts a correction as you, or from the Reno app when you switch that off', async () => {
    const { account, workspaceId, slack, message, connect, t, user } = await setup();
    const falseStatement = async (actionId: string) => {
      await message(actionId);
      await t.run((ctx) => ctx.db.insert('statements', {
        userId: user, workspaceId, id: `${actionId}#0`, actionId, sessionId: 'session', at: Date.now(), quote: '#42 is merged', meaning: '#42 is merged',
        checks: [{ name: 'pr.merged', args: { repo: 'acme/web', pr: 42 }, state: 'fails', evidence: [{ label: 'Pull request', value: '#42 is open', at: Date.now() }], runs: 2, done: true }],
        state: 'false', shareKey: actionId, history: [], generation: 0, closedAt: Date.now(),
      }));
      return `${actionId}#0`;
    };
    await connect('xoxp-fixture-maya');
    await t.run(async (ctx) => ctx.db.insert('integrations', { userId: user, workspaceId, provider: 'github', encryptedToken: await encrypt('github-fixture-token') }));
    await account.action(api.claims.review.postCorrection, { workspaceId, id: await falseStatement('first') });
    expect(slack.of('chat.postMessage').map(({ token, body }) => [token, body.thread_ts])).toEqual([['xoxp-fixture-maya', ts]]);

    await account.mutation(api.integrations.connections.setSlackCorrections, { workspaceId, asYou: false });
    await account.action(api.claims.review.postCorrection, { workspaceId, id: await falseStatement('second') });
    expect(slack.of('chat.postMessage').at(-1)?.token).toBe('xoxb-fixture-bot');
  });
});

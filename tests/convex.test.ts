import { afterEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import schema from '../convex/schema';
import { api, internal } from '../convex/_generated/api';
import { encrypt } from '../convex/model/crypto';
import { defaultSettings, needsAttention, type Action } from '../packages/core/index';
import { normalize } from '../packages/cli/hooks';

function instance() {
  const t = convexTest(schema, import.meta.glob('../convex/**/*.ts'));
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  return t;
}
async function setup() {
  const t = instance();
  const { user, other, machineId } = await t.run(async (ctx) => {
    const user = await ctx.db.insert('users', { name: 'Test user' });
    const other = await ctx.db.insert('users', { name: 'Other user' });
    const machineId = await ctx.db.insert('machines', { userId: user, label: 'Test machine', tokenHash: 'test-hash', createdAt: Date.now() });
    return { user, other, machineId };
  });
  const account = t.withIdentity({ subject: user });
  return { t, user, other, machineId, account };
}

async function confirmRoute(t: ReturnType<typeof instance>, tokenHash: string, folderLinkId: string) {
  const before = await t.mutation(internal.capture.folders.sync, { tokenHash, checks: [] });
  const routes = await t.mutation(internal.capture.folders.sync, { tokenHash, revision: before?.revision, checks: [{ id: folderLinkId, status: 'linked' }] });
  if (!routes) throw new Error('Expected a linked device');
  return { tokenHash, folderLinkId, folderRevision: routes.revision };
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Convex collector and workspace capture', () => {
  const linearId = 'bab2bab2-0101-4101-8101-bab2bab2bab2';
  const githubUrl = 'https://github.com/example/fixture/pull/13#issuecomment-4100';
  const slackRefs = { channel: 'C0FIXTURE42', ts: '1795102554.223949' };
  const messageEdits = [
    { app: 'Slack', post: 'mcp__claude_ai_Slack__slack_send_message', edit: 'mcp__claude_ai_Slack__slack_edit_message', input: slackRefs, output: slackRefs },
    { app: 'Linear', post: 'mcp__claude_ai_Linear__save_comment', edit: 'mcp__claude_ai_Linear__save_comment', input: { id: linearId }, output: { comment: { id: linearId, issue: { identifier: 'ENG-42' } } } },
    { app: 'GitHub', post: 'mcp__github__add_issue_comment', edit: 'PowerShell', input: { command: "gh api -X PATCH repos/example/fixture/issues/comments/4100 -F body=@fixture.md" }, output: { id: 4100, html_url: githubUrl } },
  ];

  it.each(messageEdits)('updates the original $app card and rejects stale claims from an earlier revision', async ({ app, post, edit, input, output }) => {
    const { t, user, account, machineId } = await setup();
    const folderId = await account.mutation(api.capture.folders.link, { machineId, path: '/fixture/edits' });
    const route = await confirmRoute(t, 'test-hash', folderId);
    const at = Date.now();
    const before = 'The original claim to check.';
    const after = 'A different claim to verify.';
    const send = (tool: string, session: string, id: string, delta: number, args: unknown, response: unknown) => {
      const { record } = normalize({ hook_event_name: 'PostToolUse', session_id: session, tool_name: tool, tool_use_id: id,
        tool_input: args, tool_response: response }, at + delta)!;
      return t.mutation(internal.capture.ingest.ingest, { ...route, capture: record });
    };
    await send(post, 'posted', 'post-1', 0, { body: before }, output);
    const [original] = await t.run((ctx) => ctx.db.query('actions').collect());
    const claimScope = { userId: user, actionId: original.id };
    const claimFor = (quote: string) => [{ quote, meaning: quote, checks: [], shareKey: quote }];
    await t.mutation(internal.claims.reading.save, { ...claimScope, statements: claimFor(before) });
    await t.run((ctx) => ctx.db.patch('actions', original._id, { reviewed: true }));
    const editedOutput = app === 'GitHub' ? { ...output, body: after } : output;
    const change = () => send(edit, 'edited-in-other-session', 'edit-3', 20, { ...input, body: after }, editedOutput);
    await change();
    await change();
    await send(edit, 'edited-in-other-session', 'edit-2', 10, { ...input, body: 'Older edit.' }, app === 'GitHub' ? { ...output, body: 'Older edit.' } : output);
    const [updated, ...duplicates] = await t.run((ctx) => ctx.db.query('actions').collect());
    expect(duplicates).toEqual([]);
    expect(updated).toMatchObject({ id: original.id, sessionId: original.sessionId, content: after, reviewed: false,
      agentEdit: { original: before, tool: edit, at: at + 20 } });
    expect(await account.query(api.claims.review.forAction, { actionId: original.id })).toEqual([]);
    expect(await t.query(internal.notifications.delivery.claimContext, { userId: user, id: `${original.id}#0` })).toBeNull();
    await t.mutation(internal.claims.reading.save, { ...claimScope, statements: claimFor('In-flight old extraction') });
    const revision = updated.agentEdit?.revision;
    await t.mutation(internal.claims.reading.save, { ...claimScope, revision, statements: claimFor(after) });
    await send(edit, 'edited-in-other-session', 'same-text', 30, { ...input, body: after }, editedOutput);
    expect(await account.query(api.claims.review.forAction, { actionId: original.id })).toMatchObject([{ quote: after }]);
    const stored = await t.run((ctx) => ctx.db.query('statements').collect());
    expect(stored).toHaveLength(2);
    expect(stored.find(({ quote }) => quote === before)?.archivedAt).toEqual(expect.any(Number));
  });

  it('keeps the exact Slack message together when the original arrives late and separates other channels and failed edits', async () => {
    const { t, account, machineId } = await setup();
    const folderId = await account.mutation(api.capture.folders.link, { machineId, path: '/fixture/late-post' });
    const route = await confirmRoute(t, 'test-hash', folderId);
    const at = Date.now();
    const send = (id: string, time: number, tool: string, content: string, refs: Action['refs'], result: Action['result'] = 'ok') =>
      t.mutation(internal.capture.ingest.ingest, { ...route, capture: { kind: 'tool', id, sessionId: id, at: at + time, tool, content, refs, result } });
    const refs = { channel: slackRefs.channel, messageId: slackRefs.ts };
    await send('edit', 20, 'mcp__slack__chat_update', 'A new version of the message.', refs);
    const [firstCard] = await t.run((ctx) => ctx.db.query('actions').collect());
    await send('post', 0, 'mcp__slack__chat_postMessage', 'The message as first sent.', refs);
    await send('other-channel', 25, 'mcp__slack__chat_update', 'The update in another channel.', { ...refs, channel: 'C0FIXTURE43' });
    await send('failed', 30, 'mcp__slack__chat_update', 'This update was not accepted.', refs, 'error');
    const cards = await t.run((ctx) => ctx.db.query('actions').collect());
    expect(cards).toHaveLength(3);
    expect(cards.find(({ id }) => id === firstCard.id)).toMatchObject({ type: 'message', content: 'A new version of the message.',
      agentEdit: { original: 'The message as first sent.' } });
  });

  it('fills in a previously captured Slack channel after permission is granted and keeps existing mention names', async () => {
    vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
    const { t, user, other, account } = await setup();
    const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Fixture Slack lookup' });
    const token = 'fixture-slack-bot-token';
    const channel = 'C0FIXTURE42';
    const member = { id: 'U0FIXTURE42', name: 'Fixture User' };
    const content = `Posted an update for <@${member.id}>.`;
    const args = { workspaceId, actionId: 'old-slack-message' };
    await t.run((ctx) => ctx.db.insert('actions', {
      userId: user, workspaceId, id: args.actionId, sessionId: 'fixture', at: Date.now(), app: 'slack', type: 'message',
      title: 'Sent a Slack message', tool: 'slack_send_message', result: 'ok', destination: channel,
      content, refs: { channel }, slackNames: { people: [member] },
    }));
    let permitted = false;
    const fetch = vi.fn<(url: string, options?: RequestInit) => Promise<Response>>(async (url, options) => {
      expect(options?.headers).toMatchObject({ Authorization: `Bearer ${token}` });
      expect(url).toBe(`https://slack.com/api/conversations.info?channel=${channel}`);
      return Response.json(permitted ? { ok: true, channel: { id: channel, name: 'release-notes' } }
        : { ok: false, error: 'missing_scope' });
    });
    vi.stubGlobal('fetch', fetch);
    await expect(account.action(api.integrations.slackDirectory.loadNames, args)).resolves.toMatchObject({ error: expect.stringContaining('Connect Slack') });
    await t.mutation(internal.integrations.connections.save, { userId: user, workspaceId, provider: 'slack', encryptedToken: await encrypt(token) });
    await expect(t.withIdentity({ subject: other }).action(api.integrations.slackDirectory.loadNames, args)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    await expect(account.action(api.integrations.slackDirectory.loadNames, args)).resolves.toMatchObject({ error: expect.stringContaining('channels:read') });
    permitted = true;
    await expect(account.action(api.integrations.slackDirectory.loadNames, args)).resolves.toEqual({ channel: '#release-notes' });
    await expect(account.query(api.inbox.items.item, { workspaceId, id: args.actionId })).resolves.toMatchObject({
      item: { title: 'Sent a message in #release-notes', destination: '#release-notes', content,
        refs: { channel }, slackNames: { channel: '#release-notes', people: [member] } },
    });
    await expect(account.action(api.integrations.slackDirectory.loadNames, args)).resolves.toEqual({});
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('looks up the Slack member from a captured DM without reading the private conversation', async () => {
    vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
    const { t, user, account } = await setup();
    const token = 'fixture-slack-bot-token';
    const recipient = 'U0FIXTURE42';
    const args = { actionId: 'slack-direct-message' };
    await t.mutation(internal.integrations.connections.save, { userId: user, provider: 'slack', encryptedToken: await encrypt(token) });
    await t.run((ctx) => ctx.db.insert('actions', {
      userId: user, id: args.actionId, sessionId: 'fixture', at: Date.now(), app: 'slack', type: 'message',
      title: 'Sent a Slack message', tool: 'slack_send_message', result: 'ok', destination: recipient,
      refs: { channel: 'D0FIXTURE42' },
    }));
    let permitted = false;
    const fetch = vi.fn<(url: string, options?: RequestInit) => Promise<Response>>(async (url, options) => {
      expect(options?.headers).toMatchObject({ Authorization: `Bearer ${token}` });
      expect(url).toBe(`https://slack.com/api/users.info?user=${recipient}`);
      return Response.json(permitted ? { ok: true, user: { id: recipient, profile: { display_name: null, real_name: 'Fixture User' } } }
        : { ok: false, error: 'missing_scope' });
    });
    vi.stubGlobal('fetch', fetch);
    await expect(account.action(api.integrations.slackDirectory.loadNames, args)).resolves.toMatchObject({ error: expect.stringContaining('users:read') });
    permitted = true;
    await expect(account.action(api.integrations.slackDirectory.loadNames, args)).resolves.toEqual({ channel: 'DM with Fixture User' });
    await expect(account.query(api.inbox.items.item, { id: args.actionId })).resolves.toMatchObject({
      item: { title: 'Sent a message to Fixture User', destination: 'DM with Fixture User', refs: { channel: 'D0FIXTURE42' } },
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('paginates scoped inbox and session results without losing older or sparse matches', async () => {
    const { t, account, user: userId, machineId, other } = await setup();
    const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Fixture inbox' });
    const anotherWorkspace = await account.mutation(api.workspaces.manage.create, { name: 'Outside inbox' });
    const now = Date.now();
    await t.run(async (ctx) => {
      const base = { userId, workspaceId, startedAt: now };
      async function addAction(id: string, at: number, app: 'github' | 'linear' | 'slack' | 'sentry', sessionId: string,
        overrides: { result?: 'ok' | 'error'; reviewed?: boolean; sentryOutcome?: { events: number; checkedAt: number; capped: boolean; url: string; issueStatus: 'resolved' } } = {}) {
        await ctx.db.insert('actions', { userId, workspaceId, id, sessionId, at, app, type: 'fixture', title: id, tool: 'Fixture',
          destination: '', result: 'ok', refs: {}, ...overrides });
      }
      await ctx.db.insert('sessions', { ...base, id: 'alpha', branch: 'fix/older', repo: 'fixtures/rena', machineId });
      await ctx.db.insert('sessions', { ...base, id: 'beta', branch: 'feat/newer', startedAt: now + 1 });
      await ctx.db.insert('sessions', { ...base, id: 'external', branch: 'not-in-this-workspace', workspaceId: anotherWorkspace });
      for (let i = 0; i < 220; i++) await addAction(`recent-${i}`, now + i + 10, 'slack', 'beta');
      await addAction('old-github', now - 10, 'github', 'alpha', { result: 'error' });
      await addAction('old-linear', now - 12, 'linear', 'beta');
      await addAction('reviewed', now - 14, 'github', 'alpha', { result: 'error', reviewed: true });
      await addAction('more-events', now - 15, 'sentry', 'beta', { sentryOutcome: { events: 3, checkedAt: now, capped: false,
        url: 'https://fixture.sentry.io/issues/1/', issueStatus: 'resolved' } });
    });
    const args = { workspaceId, attention: false, apps: [], sessions: [], search: '' };
    const first = await account.query(api.inbox.items.list, { ...args, paginationOpts: { cursor: null, numItems: 30 } });
    expect(first.page).toHaveLength(30);
    expect(first.page[0].item.id).toBe('recent-219');
    expect(first.isDone).toBe(false);
    const second = await account.query(api.inbox.items.list, { ...args, paginationOpts: { cursor: first.continueCursor, numItems: 30 } });
    expect(second.page[0].item.id).toBe('recent-189');
    const filtered = await account.query(api.inbox.items.list, { ...args, apps: ['github', 'linear'], sessions: ['alpha', 'beta'],
      paginationOpts: { cursor: null, numItems: 10 } });
    expect(filtered.page.map(({ item }) => item.id)).toEqual(['old-github', 'old-linear', 'reviewed']);
    expect(filtered.page[0].session?.machineLabel).toBe('Test machine');
    const attention = await account.query(api.inbox.items.list, { ...args, attention: true, paginationOpts: { cursor: null, numItems: 10 } });
    expect(attention.page.map(({ item }) => item.id)).toEqual(['old-github', 'more-events']);
    const pendingMatch = await account.query(api.inbox.items.list, { ...args, search: 'fix/Older', paginationOpts: { cursor: null, numItems: 30 } });
    expect(pendingMatch.page).toEqual([]);
    expect(pendingMatch.isDone).toBe(false);
    const oldMatch = await account.query(api.inbox.items.list, { ...args, search: 'fix/Older', sessions: ['alpha'],
      paginationOpts: { cursor: null, numItems: 10 } });
    expect(oldMatch.page.map(({ item }) => item.id)).toEqual(['old-github', 'reviewed']);
    const sessions = await account.query(api.inbox.sessions.options, { workspaceId, search: 'test machine', paginationOpts: { cursor: null, numItems: 1 } });
    expect(sessions.page).toEqual([]);
    const nextSessions = await account.query(api.inbox.sessions.options, { workspaceId, search: 'test machine',
      paginationOpts: { cursor: sessions.continueCursor, numItems: 1 } });
    expect(nextSessions.page).toMatchObject([{ id: 'alpha', branch: 'fix/older' }]);
    expect(await account.query(api.inbox.sessions.selected, { workspaceId, ids: ['alpha', 'external'] })).toMatchObject([{ id: 'alpha' }]);
    await expect(t.withIdentity({ subject: other }).query(api.inbox.items.list, { ...args, paginationOpts: { cursor: null, numItems: 10 } })).rejects.toThrow();
    const overview = await account.query(api.workspaces.manage.snapshot, { workspaceId, overviewOnly: true });
    expect(overview).toMatchObject({ actions: [], sessions: [], activity: { total: 50, partial: true } });
  });

  it('checks a captured Sentry resolution on demand with the workspace token and stores evidence on the same action', async () => {
    vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
    const { t, account, machineId, other } = await setup();
    const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Fixture Sentry workspace' });
    const link = await account.mutation(api.capture.folders.link, { machineId, workspaceId, path: '/fixture/sentry' });
    const route = await confirmRoute(t, 'test-hash', link);
    const token = 'fixture-sentry-read-only-token';
    const at = (await t.run((ctx) => ctx.db.get('folderLinks', link)))!.createdAt + 1000;
    vi.spyOn(Date, 'now').mockReturnValue(at + 6000);
    const event = (id: number, time: number) => ({ groupID: '247', eventID: id.toString(16).padStart(32, '0'), dateCreated: new Date(time).toISOString() });
    let returnedStatus = 'unresolved';
    let hasEvents = true;
    const fetch = vi.fn(async (input: URL, init?: RequestInit) => {
      const url = new URL(input);
      expect(url.origin).toBe('https://de.sentry.io');
      expect(init).toMatchObject({ method: 'GET', redirect: 'error', headers: { Authorization: `Bearer ${token}` } });
      const root = '/api/0/organizations/fixture-sentry';
      if (url.pathname === `${root}/issues/`) return Response.json([]);
      if (url.pathname === `${root}/shortids/WEB-42/`) return Response.json({ organizationSlug: 'fixture-sentry', groupId: '247',
        group: { id: '247', shortId: 'WEB-42', status: returnedStatus } });
      expect(url.pathname).toBe(`${root}/issues/247/events/`);
      expect(url.searchParams.get('start')).toBe(new Date(at).toISOString());
      expect(url.searchParams.get('end')).toBe(new Date(Date.now()).toISOString());
      if (!hasEvents) return Response.json([]);
      const first = event(1, at + 1000);
      if (url.searchParams.get('cursor') === '0:100:0') return Response.json([first, event(2, at + 2000), event(4, at + 9000)]);
      return Response.json([first, event(3, at)], { headers: { Link: '<https://example.invalid/never-follow>; rel="next"; results="true"; cursor="0:100:0"' } });
    });
    vi.stubGlobal('fetch', fetch);
    try {
      await account.action(api.integrations.connections.connect, { provider: 'sentry', workspaceId, token, sentry: { organization: ' Fixture-Sentry ', region: 'de' } });
      expect(fetch).toHaveBeenCalledTimes(1);
      const capture = { id: 'sentry-resolve', sessionId: 'fixture-session', at, kind: 'tool' as const, tool: 'mcp__sentry__update_issue', result: 'ok' as const,
        refs: { issue: 'WEB-42', sentryOrganization: 'fixture-sentry', sentryResolution: true } };
      await t.mutation(internal.capture.ingest.ingest, { ...route, capture });
      await t.mutation(internal.capture.ingest.ingest, { ...route, capture });
      expect(fetch).toHaveBeenCalledTimes(1);
      const snapshot = () => account.query(api.workspaces.manage.snapshot, { workspaceId });
      const [action] = (await snapshot())!.actions;
      expect(action).toMatchObject({ app: 'sentry', type: 'issue_resolve' });
      expect(action.sentryOutcome).toBeUndefined();
      await expect(account.action(api.integrations.sentry.check, { id: action.id })).rejects.toThrow();
      await expect(t.withIdentity({ subject: other }).action(api.integrations.sentry.check, { id: action.id, workspaceId })).rejects.toThrow();
      expect(fetch).toHaveBeenCalledTimes(1);
      await account.action(api.integrations.sentry.check, { id: action.id, workspaceId });
      const actions = (await snapshot())!.actions;
      expect(actions).toHaveLength(1);
      expect(actions[0]).toMatchObject({ id: action.id, result: 'ok', sentryOutcome: { events: 2, latestAt: at + 2000,
        checkedAt: at + 6000, issueStatus: 'unresolved', capped: false, url: 'https://fixture-sentry.sentry.io/issues/247/' } });
      expect(needsAttention(actions[0])).toBe(true);
      await account.mutation(api.inbox.items.review, { workspaceId, ids: [action.id], reviewed: true });
      expect(needsAttention((await snapshot())!.actions[0])).toBe(false);

      await t.mutation(internal.capture.ingest.ingest, { ...route, capture: { ...capture, id: 'wrong-org', refs: { ...capture.refs, sentryOrganization: 'another-organization' } } });
      const mismatched = (await snapshot())!.actions.find(({ id }) => id.endsWith(':wrong-org'))!;
      await expect(account.action(api.integrations.sentry.check, { id: mismatched.id, workspaceId })).rejects.toThrow(/different Sentry organization/);
      expect(fetch).toHaveBeenCalledTimes(4);

      hasEvents = false;
      returnedStatus = 'resolved';
      vi.spyOn(Date, 'now').mockReturnValue(at + 12_000);
      await account.action(api.integrations.sentry.check, { id: action.id, workspaceId });
      expect((await snapshot())!.actions.find(({ id }) => id === action.id)).toMatchObject({ reviewed: true,
        sentryOutcome: { events: 0, checkedAt: at + 12_000, issueStatus: 'resolved' } });
    } finally { vi.restoreAllMocks(); }
  });

  it('loads exact GitHub and Linear comments using only the action’s workspace connection', async () => {
    vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
    const { t, user, account, other } = await setup();
    const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Fixture comments' });
    const personalToken = 'personal-token-for-fixture';
    const token = 'workspace-token-for-fixture';
    for (const provider of ['github', 'linear'] as const) {
      await t.mutation(internal.integrations.connections.save, { userId: user, workspaceId, provider, encryptedToken: await encrypt(token) });
    }
    await t.mutation(internal.integrations.connections.save, { userId: user, provider: 'github', encryptedToken: await encrypt(personalToken) });
    const githubUrl = 'https://github.com/example/fixture/pull/12#issuecomment-4100';
    const linearUrl = 'https://linear.app/example/issue/DEMO-42/task#comment-bab2bab2';
    const linearId = 'bab2bab2-0101-4101-8101-bab2bab2bab2';
    const base = { userId: user, workspaceId, sessionId: 'fixture', at: Date.now(), title: 'Commented', result: 'ok' as const, destination: '' };
    await t.run(async (ctx) => {
      await ctx.db.insert('actions', { ...base, id: 'github-comment', app: 'github', tool: 'PowerShell', type: 'comment', refs: { url: githubUrl } });
      await ctx.db.insert('actions', { ...base, id: 'linear-comment', app: 'linear', tool: 'mcp__linear__create_comment', type: 'create_comment', refs: { url: linearUrl, issue: 'DEMO-42' } });
      await ctx.db.insert('actions', { ...base, id: 'github-parent', app: 'github', tool: 'Bash', type: 'comment', refs: { url: 'https://github.com/example/fixture/pull/12' } });
    });
    const fetch = vi.fn<(url: string, options?: RequestInit) => Promise<Response>>(async (url, options) => {
      expect(options?.headers).toMatchObject({ Authorization: `Bearer ${token}` });
      if (url === 'https://api.github.com/repos/example/fixture/issues/comments/4100') {
        expect(options?.method ?? 'GET').toBe('GET');
        return Response.json({ body: 'Fixture body', html_url: githubUrl, user: { login: 'fixture-user' } });
      }
      expect(url).toBe('https://api.linear.app/graphql');
      expect(JSON.parse(String(options?.body))).toMatchObject({ variables: { hash: 'bab2bab2' } });
      return Response.json({ data: { comment: { id: linearId, body: 'Fixture Linear body', url: linearUrl,
        issue: { identifier: 'DEMO-42', id: 'fixture-issue' }, user: { name: 'Fixture User' } } } });
    });
    vi.stubGlobal('fetch', fetch);
    await expect(account.action(api.inbox.comments.load, { id: 'github-comment' })).rejects.toThrow();
    await expect(account.action(api.inbox.comments.load, { id: 'github-parent', workspaceId })).rejects.toThrow();
    await expect(t.withIdentity({ subject: other }).action(api.inbox.comments.load, { id: 'github-comment', workspaceId })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    await expect(account.action(api.inbox.comments.load, { id: 'github-comment', workspaceId })).resolves.toEqual({ body: 'Fixture body', url: githubUrl, author: 'fixture-user' });
    await expect(account.action(api.inbox.comments.load, { id: 'linear-comment', workspaceId })).resolves.toEqual({ body: 'Fixture Linear body', url: linearUrl, author: 'Fixture User', destination: 'DEMO-42' });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(await account.query(api.inbox.items.item, { id: 'linear-comment', workspaceId })).toMatchObject({
      item: { content: 'Fixture Linear body', refs: { url: linearUrl, commentId: linearId, author: 'Fixture User' } },
    });
  });

  it('counts aged unreviewed actions and combines review, tool result and agent filters', async () => {
    const { t, user, account } = await setup();
    const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Fixture triage' });
    const now = Date.now();
    const base = { userId: user, workspaceId, sessionId: 'triage-session', title: 'Fixture activity',
      app: 'slack' as const, type: 'message', tool: 'Fixture', result: 'ok' as const, destination: '', refs: {} };
    await t.run(async (ctx) => {
      for (let i = 0; i < 52; i++) await ctx.db.insert('actions', { ...base, id: `reviewed-${i}`, at: now + i, reviewed: true });
      await ctx.db.insert('actions', { ...base, id: 'cursor-failure', at: now - 1, agent: 'cursor', result: 'error' });
      await ctx.db.insert('actions', { ...base, id: 'claude-failure', at: now - 2, reviewed: false, result: 'error' });
      await ctx.db.insert('actions', { ...base, id: 'cursor-success', at: now - 3, agent: 'cursor' });
    });
    const pending = () => account.query(api.workspaces.manage.snapshot, { workspaceId, overviewOnly: true });
    expect((await pending())?.unread).toEqual({ total: 3, attention: 2, partial: false });
    const page = await account.query(api.inbox.items.list, { workspaceId, attention: false, review: 'unreviewed', agent: 'cursor',
      result: 'error', apps: ['slack'], sessions: [], search: '', paginationOpts: { cursor: null, numItems: 10 } });
    expect(page.page.map(({ item }) => item.id)).toEqual(['cursor-failure']);
    await account.mutation(api.inbox.items.review, { workspaceId, ids: ['cursor-failure'], reviewed: true });
    expect((await pending())?.unread).toEqual({ total: 2, attention: 1, partial: false });
  });

  it('keeps two devices separate even when they report the same Claude session and tool call', async () => {
    const { t, user, account, machineId } = await setup();
    const secondMachine = await t.run((ctx) => ctx.db.insert('machines', {
      userId: user, label: 'Second machine', tokenHash: 'second-hash', createdAt: Date.now(),
    }));
    const first = await account.mutation(api.capture.folders.link, { machineId, path: '/fixture/projects' });
    const second = await account.mutation(api.capture.folders.link, { machineId: secondMachine, path: '/fixture/projects' });
    const routes = [await confirmRoute(t, 'test-hash', first), await confirmRoute(t, 'second-hash', second)];
    const capture = {
      id: 'shared-tool', sessionId: 'shared-session', kind: 'tool' as const, at: Date.now(),
      tool: 'PowerShell', command: 'git push', result: 'ok' as const, refs: { repo: 'example/reno' },
    };
    for (const route of [...routes, routes[0]]) {
      expect(await t.mutation(internal.capture.ingest.ingest, { capture, ...route })).toBe('accepted');
    }
    const snapshot = await t.withIdentity({ subject: user }).query(api.workspaces.manage.snapshot, {});
    expect(snapshot?.actions).toHaveLength(2);
    expect(new Set(snapshot?.actions.map(({ sessionId }) => sessionId)).size).toBe(2);
    expect(snapshot?.sessions.map(({ machineLabel }) => machineLabel).sort()).toEqual(['Second machine', 'Test machine']);
  });

  it('accepts multiple one-time codes and checks that repair stays on the original account', async () => {
    const { t, user, other } = await setup();
    await t.mutation(internal.capture.ingest.storeCode, { userId: user, codeHash: 'first' });
    await t.mutation(internal.capture.ingest.storeCode, { userId: user, codeHash: 'second' });
    await t.mutation(internal.capture.ingest.storeCode, { userId: other, codeHash: 'other' });
    await expect(t.mutation(internal.capture.ingest.confirmPair, { codeHash: 'other', tokenHash: 'test-hash' })).resolves.toBe('wrong-account');
    await expect(t.mutation(internal.capture.ingest.confirmPair, { codeHash: 'first', tokenHash: 'test-hash' })).resolves.toBe('paired');
    await expect(t.mutation(internal.capture.ingest.confirmPair, { codeHash: 'first', tokenHash: 'test-hash' })).resolves.toBe('invalid');
    expect(await t.mutation(internal.capture.ingest.redeem, { codeHash: 'second', label: 'New device', tokenHash: 'new-hash' })).toBe(true);
    const snapshot = await t.withIdentity({ subject: user }).query(api.workspaces.manage.snapshot, {});
    expect(snapshot?.machines).toHaveLength(2);
  });

  it('rejects unknown and revoked machine tokens, scopes activity, and avoids duplicate actions', async () => {
    const { t, user, other, account, machineId } = await setup();
    const folderLinkId = await account.mutation(api.capture.folders.link, { machineId, path: '/fixture/projects' });
    const route = await confirmRoute(t, 'test-hash', folderLinkId);
    const capture = {
      id: 'write', sessionId: 'session', kind: 'tool' as const, at: Date.now(),
      tool: 'Bash', command: 'git push', result: 'ok' as const, refs: { repo: 'example/demo' },
    };
    expect(await t.mutation(internal.capture.ingest.ingest, { ...route, capture, tokenHash: 'unknown' })).toBe('unauthorized');
    expect(await t.mutation(internal.capture.ingest.ingest, { ...route, capture })).toBe('accepted');
    expect(await t.mutation(internal.capture.ingest.ingest, { ...route, capture })).toBe('accepted');
    expect(await t.mutation(internal.capture.ingest.ingest, { ...route, capture: { ...capture, id: 'read', tool: 'Read' } })).toBe('accepted');
    const own = await t.withIdentity({ subject: user }).query(api.workspaces.manage.snapshot, {});
    expect(own?.actions).toHaveLength(1);
    expect(own?.actions[0].type).toBe('push');
    const outsider = t.withIdentity({ subject: other });
    expect(await outsider.query(api.workspaces.manage.snapshot, {})).toMatchObject({ actions: [] });
    expect(await outsider.query(api.inbox.sessions.detail, { id: 'session' })).toBeNull();
    expect(await outsider.query(api.inbox.items.item, { kind: 'action', id: 'write' })).toBeNull();
    await t.mutation(internal.capture.ingest.logout, { tokenHash: 'test-hash' });
    expect(await t.mutation(internal.capture.ingest.ingest, { ...route, capture })).toBe('unauthorized');
  });

  it('isolates workspaces, keeps legacy history in Personal, and rejects stale folder routes', async () => {
    vi.useFakeTimers();
    const { t, user, other, account, machineId } = await setup();
    const alpha = await account.mutation(api.workspaces.manage.create, { name: 'Sample Alpha' });
    const beta = await account.mutation(api.workspaces.manage.create, { name: 'Sample Beta' });
    const outsider = t.withIdentity({ subject: other });
    await expect(outsider.query(api.workspaces.manage.snapshot, { workspaceId: alpha })).rejects.toThrow();
    await expect(outsider.mutation(api.capture.folders.link, { machineId, path: '/fixture/other' })).rejects.toThrow();
    await expect(account.mutation(api.workspaces.manage.create, { name: ' sample   alpha  ' })).rejects.toThrow();
    await t.run((ctx) => ctx.db.insert('sessions', { userId: user, id: 'legacy', startedAt: Date.now() }));
    const parent = await account.mutation(api.capture.folders.link, { workspaceId: alpha, machineId, path: '"C:\\Example"' });
    await expect(account.mutation(api.capture.folders.link, { workspaceId: beta, machineId, path: 'c:/example/' })).rejects.toThrow();
    const first = await confirmRoute(t, 'test-hash', parent);
    const child = await account.mutation(api.capture.folders.link, { workspaceId: beta, machineId, path: 'C:/Example/Nested' });
    const second = await confirmRoute(t, 'test-hash', child);
    const synced = await t.mutation(internal.capture.folders.sync, { tokenHash: 'test-hash', checks: [] });
    const linkedAt = synced?.folders.find(({ id }) => id === child)?.createdAt;
    if (!linkedAt) throw new Error('Expected the linked folder timestamp');
    const capture = { id: 'operation', sessionId: 'shared', kind: 'tool' as const, at: linkedAt, tool: 'Bash', command: 'git push', refs: {} };
    await expect(t.mutation(internal.capture.ingest.ingest, { ...first, capture })).resolves.toBe('stale');
    await expect(t.mutation(internal.capture.ingest.ingest, { ...second, capture: { ...capture, at: capture.at - 1 } })).resolves.toBe('unlinked');
    await expect(t.mutation(internal.capture.ingest.ingest, { ...second, capture })).resolves.toBe('accepted');
    await expect(t.mutation(internal.capture.ingest.ingest, { ...second, folderLinkId: parent, capture })).resolves.toBe('accepted');
    const read = (workspaceId?: typeof alpha) => account.query(api.workspaces.manage.snapshot, { workspaceId });
    expect((await read())?.sessions.map(({ id }) => id)).toEqual(['legacy']);
    const left = (await read(alpha))?.actions[0];
    const right = (await read(beta))?.actions[0];
    if (!left || !right) throw new Error('Expected an action in each workspace');
    expect(left.sessionId).not.toBe(right.sessionId);
    await expect(account.query(api.inbox.sessions.detail, { workspaceId: beta, id: left.sessionId })).resolves.toBeNull();
    await expect(account.query(api.inbox.items.item, { workspaceId: alpha, kind: 'action', id: right.id })).resolves.toBeNull();
    await account.mutation(api.inbox.items.review, { workspaceId: beta, ids: [left.id], reviewed: true });
    expect((await read(alpha))?.actions[0].reviewed).not.toBe(true);
    await account.mutation(api.capture.folders.unlink, { workspaceId: beta, id: child });
    const afterUnlink = await t.mutation(internal.capture.folders.sync, { tokenHash: 'test-hash', checks: [] });
    if (!afterUnlink?.removedAt) throw new Error('Expected the unlink timestamp');
    const folderRevision = afterUnlink.revision;
    const later = { ...capture, id: 'later', at: afterUnlink.removedAt + 1 };
    await expect(t.mutation(internal.capture.ingest.ingest, { ...second, folderRevision, capture: later })).resolves.toBe('unlinked');
    await expect(t.mutation(internal.capture.ingest.ingest, { ...first, folderRevision, capture: { ...later, at: afterUnlink.removedAt - 1 } })).resolves.toBe('unlinked');
    await expect(t.mutation(internal.capture.ingest.ingest, { ...first, folderRevision, capture: later })).resolves.toBe('accepted');
    expect((await read(beta))?.sessions).toHaveLength(1);
    await t.finishInProgressScheduledFunctions();
  });

  it('keeps connection credentials and notification settings in their own workspace', async () => {
    vi.stubEnv('RENO_ENCRYPTION_KEY', 'example-test-encryption-key-abcdefghijklmnopqrstuvwxyz');
    vi.stubEnv('SITE_URL', 'https://reno.example.com');
    const person = { id: 'U123456789', name: 'sample', profile: { display_name: 'Sample Person', email: 'sample@example.com' } };
    const fetch = vi.fn<(url: string, options?: RequestInit) => Promise<Response>>(async (url) => {
      const request = new URL(url);
      if (request.pathname === '/api/users.list') return Response.json({
        ok: true, members: request.searchParams.has('cursor') ? [{ id: 'W234567890', real_name: 'Sample Teammate' }] :
          [person, { id: 'U000000000', is_bot: true }, { id: 'U000000001', deleted: true }],
        response_metadata: { next_cursor: request.searchParams.has('cursor') ? '' : 'example-next' },
      });
      if (request.pathname === '/api/users.lookupByEmail') {
        expect(request.searchParams.get('email')).toBe('sample@example.com');
        return Response.json({ ok: true, user: person });
      }
      if (request.pathname === '/api/users.info') return Response.json({ ok: true, user: person });
      return Response.json({ ok: true, team_id: 'T123456789', channel: { id: 'D123456789' } });
    });
    vi.stubGlobal('fetch', fetch);
    const { t, user, other, account } = await setup();
    await t.run((ctx) => ctx.db.patch(user, { email: 'sample@example.com' }));
    const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Sample Team' });
    const connect = { workspaceId, provider: 'slack' as const, token: 'synthetic-slack-token' };
    await expect(t.withIdentity({ subject: other }).action(api.integrations.connections.connect, connect)).rejects.toThrow();
    await expect(t.withIdentity({ subject: other }).action(api.integrations.slackDirectory.members, { workspaceId })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    await account.action(api.integrations.connections.connect, connect);
    expect(fetch).toHaveBeenCalledTimes(1);
    const page = await account.action(api.integrations.slackDirectory.members, { workspaceId });
    expect(page).toEqual({ me: { id: person.id, name: 'Sample Person', handle: 'sample' }, members: [{ id: person.id, name: 'Sample Person', handle: 'sample' }], nextCursor: 'example-next' });
    const next = await account.action(api.integrations.slackDirectory.members, { workspaceId, cursor: page.nextCursor });
    expect(next).toEqual({ members: [{ id: 'W234567890', name: 'Sample Teammate' }], nextCursor: '' });
    await account.action(api.integrations.slackDirectory.selectRecipient, { workspaceId, memberId: person.id });
    await account.mutation(api.workspaces.settings.update, { workspaceId, value: { summaries: true } });
    await account.mutation(api.integrations.connections.disconnect, { provider: 'slack' });
    const personal = await account.query(api.workspaces.manage.snapshot, {});
    expect(personal?.settings.summaries).toBe(false);
    expect(personal?.integrations.find(({ provider }) => provider === 'slack')?.connected).toBe(false);
    const team = await account.query(api.workspaces.manage.snapshot, { workspaceId });
    expect(team?.settings).toMatchObject({ slackUser: person.id, slackRecipientName: 'Sample Person', summaries: true });
    expect(team?.integrations.find(({ provider }) => provider === 'slack')?.connected).toBe(true);
    const stored = await t.query(internal.integrations.connections.get, { userId: user, workspaceId, provider: 'slack' });
    expect(stored?.encryptedToken).toBeTruthy();
    expect(stored?.encryptedToken).not.toContain(connect.token);
    const sessionId = 'sample-session';
    await t.run(async (ctx) => {
      await ctx.db.insert('sessions', { userId: user, workspaceId, id: sessionId, startedAt: Date.now(), endedAt: Date.now() });
      await ctx.db.insert('actions', { userId: user, workspaceId, id: 'sample-action', sessionId, at: Date.now(), app: 'github',
        type: 'push', title: 'Pushed to GitHub', destination: '', result: 'ok', tool: 'Bash', refs: {} });
    });
    fetch.mockClear();
    await t.action(internal.notifications.delivery.notify, { userId: user, sessionId });
    expect(fetch).not.toHaveBeenCalled();
    await t.action(internal.notifications.delivery.notify, { userId: user, workspaceId, sessionId });
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://slack.com/api/conversations.open', 'https://slack.com/api/chat.postMessage',
    ]);
    const message = fetch.mock.calls[1][1];
    expect(message?.headers).toMatchObject({ Authorization: `Bearer ${connect.token}` });
    expect(message?.body).toContain(`https://reno.example.com/sessions/${sessionId}?workspace=${workspaceId}`);
    await account.mutation(api.integrations.connections.disconnect, { provider: 'slack', workspaceId });
    const disconnected = await account.query(api.workspaces.manage.snapshot, { workspaceId });
    expect(disconnected?.settings.slackUser).toBe('');
  });

  it('identifies a folder’s workspace and moves its route without moving history', async () => {
    const { t, user, other, account, machineId } = await setup();
    const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Fixture destination' });
    const id = await account.mutation(api.capture.folders.link, { machineId, path: 'C:/Fixture/Shared folder' });
    const before = await confirmRoute(t, 'test-hash', id);
    const draft = { id: 'captured-before-move', sessionId: 'fixture-session', kind: 'start' as const, at: Date.now(), refs: {} };
    await expect(t.mutation(internal.capture.ingest.ingest, { ...before, capture: draft })).resolves.toBe('accepted');
    await expect(account.mutation(api.capture.folders.link, { machineId, workspaceId, path: '"c:\\fixture\\shared folder"' })).rejects.toMatchObject({
      data: { code: 'folder_in_another_workspace', folderId: id, workspaceId: 'personal', workspaceName: 'Personal' },
    });
    await expect(t.withIdentity({ subject: other }).mutation(api.capture.folders.move, { id })).rejects.toThrow();
    await account.mutation(api.capture.folders.move, { id, workspaceId });
    await account.mutation(api.capture.folders.move, { id, workspaceId });
    const personal = await account.query(api.workspaces.manage.snapshot, {});
    expect(personal?.folders).toEqual([]);
    expect(personal?.sessions).toHaveLength(1);
    const destination = await account.query(api.workspaces.manage.snapshot, { workspaceId });
    expect(destination?.folders).toEqual([expect.objectContaining({ id, status: 'linked' })]);
    expect(destination?.sessions).toEqual([]);
    const route = await t.mutation(internal.capture.folders.sync, { tokenHash: before.tokenHash, checks: [] });
    if (!route) throw new Error('Expected the moved route');
    const inputs = { ...before, folderRevision: route.revision };
    await expect(t.mutation(internal.capture.ingest.ingest, { ...before, capture: draft })).resolves.toBe('stale');
    await expect(t.mutation(internal.capture.ingest.ingest, { ...inputs, capture: { ...draft, at: route.folders[0].createdAt - 1 } })).resolves.toBe('unlinked');
    await expect(t.mutation(internal.capture.ingest.ingest, { ...inputs, capture: { ...draft, at: route.folders[0].createdAt + 1 } })).resolves.toBe('accepted');
    expect(await t.run((ctx) => ctx.db.query('sessions').withIndex('by_user_workspace_start', (q) => q.eq('userId', user).eq('workspaceId', workspaceId)).collect())).toHaveLength(1);
  });

  it('alerts a DM only for review activity, then sends all recorded actions to a selected Slack channel', async () => {
    vi.useFakeTimers();
    vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
    vi.stubEnv('SITE_URL', 'https://reno.example.com');
    const person = { id: 'U123456789', real_name: 'Sample Person' };
    const channel = { id: 'C123456789', name: 'my-reno', is_member: true, is_private: true };
    const inaccessible = { ...channel, id: 'C234567890', name: 'other-channel', is_member: false };
    const writes: { channel: string; text: string; blocks: unknown[] }[] = [];
    let rateLimit = false;
    const fetch = vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      switch (url.pathname) {
        case '/api/auth.test': return Response.json({ ok: true, team_id: 'T123456789' });
        case '/api/users.info': return Response.json({ ok: true, user: person });
        case '/api/conversations.open': return Response.json({ ok: true, channel: { id: 'D123456789' } });
        case '/api/conversations.list':
          return Response.json({ ok: true, channels: [channel, inaccessible], response_metadata: { next_cursor: 'next' } });
        case '/api/conversations.info':
          return Response.json({ ok: true, channel: url.searchParams.get('channel') === channel.id ? channel : inaccessible });
        case '/api/chat.postMessage':
          if (rateLimit) {
            rateLimit = false;
            return new Response(null, { status: 429, headers: { 'Retry-After': '2' } });
          }
          writes.push(JSON.parse(String(init?.body)));
          return Response.json({ ok: true });
        default: throw new Error(`Unexpected fixture request ${url.pathname}`);
      }
    });
    vi.stubGlobal('fetch', fetch);
    const { t, user, other, account, machineId } = await setup();
    const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Fixture alerts' });
    const folderId = await account.mutation(api.capture.folders.link, { workspaceId, machineId, path: '/fixture/notifications' });
    const route = await confirmRoute(t, 'test-hash', folderId);
    const captureTime = (await t.run((ctx) => ctx.db.get('folderLinks', folderId)))!.createdAt + 1;
    const read = () => account.query(api.inbox.items.list, { workspaceId, attention: true, apps: [], sessions: [], search: '',
      paginationOpts: { cursor: null, numItems: 20 } });
    function send(id: string, command: string, result: 'ok' | 'error' = 'ok') {
      return t.mutation(internal.capture.ingest.ingest, { ...route, capture: { id, sessionId: 'fixture-session', at: Math.max(captureTime, Date.now()),
        kind: 'tool', tool: 'Bash', command, result, content: 'private tool output', error: result === 'error' ? 'private error' : undefined, refs: {} } });
    }
    const runJobs = () => t.finishAllScheduledFunctions(vi.runAllTimers);
    const change = (activityNotifications: 'off' | 'attention' | 'all') =>
      account.mutation(api.workspaces.settings.update, { workspaceId, value: { activityNotifications } });

    await account.action(api.integrations.connections.connect, { workspaceId, provider: 'slack', token: 'fixture-token' });
    await account.action(api.integrations.slackDirectory.selectRecipient, { workspaceId, memberId: person.id });
    await account.mutation(api.workspaces.settings.updateCaptureRule, { workspaceId, rule: 'github_force_push', mode: 'attention' });
    await account.mutation(api.workspaces.settings.updateCaptureRule, { workspaceId, rule: 'github_comment', mode: 'skip' });
    await expect(send('off', 'git push --force')).resolves.toBe('accepted');
    expect((await account.query(api.workspaces.manage.snapshot, { workspaceId }))?.actions).toMatchObject([
      { type: 'force_push', result: 'ok', reviewRequested: true },
    ]);
    await runJobs();
    expect(writes).toHaveLength(0);
    expect((await read()).page).toMatchObject([{ item: { result: 'ok', reviewRequested: true } }]);

    await change('attention');
    await send('routine', 'git push');
    await send('skipped', 'gh pr comment 5');
    await send('flagged', 'git push --force');
    await send('flagged', 'git push --force');
    await send('failed', 'git push', 'error');
    await runJobs();
    expect(writes).toHaveLength(2);
    expect(writes.every(({ channel }) => channel === 'D123456789')).toBe(true);
    expect(writes.map(({ text }) => text).join('\n')).toContain('Your capture rule requires review.');
    expect(writes.map(({ text }) => text).join('\n')).toContain('The tool call returned an error.');
    expect(JSON.stringify(writes)).not.toContain('private');
    expect(JSON.stringify(writes)).toContain(`?workspace=${workspaceId}`);
    expect(JSON.stringify(writes)).toContain('https://reno.example.com/actions/');
    const flagged = (await read()).page.find(({ item }) => item.id.endsWith(':flagged'))!.item;
    await account.mutation(api.inbox.items.review, { workspaceId, ids: [flagged.id], reviewed: true });
    expect((await read()).page.some(({ item }) => item.id === flagged.id)).toBe(false);

    await expect(t.withIdentity({ subject: other }).action(api.integrations.slackDirectory.channels, { workspaceId })).rejects.toThrow();
    await expect(account.action(api.integrations.slackDirectory.channels, { workspaceId })).resolves.toEqual({
      channels: [{ id: channel.id, name: channel.name, private: true }], nextCursor: 'next',
    });
    await expect(account.action(api.integrations.slackDirectory.selectChannel, { workspaceId, channelId: inaccessible.id })).rejects.toThrow();
    await account.action(api.integrations.slackDirectory.selectChannel, { workspaceId, channelId: channel.id });
    await change('all');
    rateLimit = true;
    await send('routine-all', 'git push');
    await send('still-skipped', 'gh pr comment 5');
    await runJobs();
    expect(writes).toHaveLength(3);
    expect(writes[2]).toMatchObject({ channel: channel.id, text: expect.stringContaining('Fixture alerts') });
    expect(writes[2].text).not.toContain('Needs attention');
    const settings = (await account.query(api.workspaces.manage.snapshot, { workspaceId }))?.settings;
    expect(settings).toMatchObject({ slackUser: '', slackChannel: { id: channel.id, name: channel.name } });

    const sentryConnection = await t.run((ctx) => ctx.db.insert('integrations', {
      userId: user, workspaceId, provider: 'sentry', encryptedToken: 'fixture-sentry',
    }));
    await t.mutation(internal.capture.ingest.ingest, { ...route, capture: { id: 'sentry', sessionId: 'fixture-session', at: Date.now(),
      kind: 'tool', tool: 'mcp__sentry__update_issue', refs: { issue: 'WEB-2', sentryResolution: true } } });
    await runJobs();
    expect(writes).toHaveLength(4);
    const sentry = (await account.query(api.workspaces.manage.snapshot, { workspaceId }))!.actions.find(({ app }) => app === 'sentry')!;
    const check = { id: sentry.id, connectionId: sentryConnection, encryptedToken: 'fixture-sentry',
      outcome: { checkedAt: Date.now(), events: 1, capped: false, url: 'https://fixture.sentry.io/issues/2/', issueStatus: 'unresolved' as const } };
    await t.mutation(internal.integrations.sentry.saveCheck, check);
    await t.mutation(internal.integrations.sentry.saveCheck, { ...check, outcome: { ...check.outcome, events: 2, checkedAt: Date.now() + 1 } });
    await runJobs();
    expect(writes).toHaveLength(5);
    expect(writes[4].text).toContain('Sentry found new events after resolution.');
    expect((await read()).page.some(({ item }) => item.id === sentry.id)).toBe(true);

    const quietTime = new Date(Date.now() + 24 * 60 * 60 * 1_000);
    quietTime.setUTCHours(22, 0, 0, 0);
    vi.setSystemTime(quietTime);
    await account.mutation(api.workspaces.settings.update, { workspaceId,
      value: { quietStart: '22:00', quietEnd: '22:01', timeZone: 'UTC' } });
    await send('during-quiet-hours', 'git push');
    await vi.advanceTimersByTimeAsync(1);
    await t.finishInProgressScheduledFunctions();
    expect(writes).toHaveLength(5);
    await runJobs();
    expect(writes).toHaveLength(6);
    expect(writes[5].channel).toBe(channel.id);
    vi.setSystemTime(new Date(quietTime.getTime() + 24 * 60 * 60 * 1_000));
    await account.mutation(api.workspaces.settings.update, { workspaceId, value: { quietHoursEnabled: false } });
    expect((await account.query(api.workspaces.manage.snapshot, { workspaceId }))?.settings).toMatchObject({
      quietHoursEnabled: false, quietStart: '22:00', quietEnd: '22:01', timeZone: 'UTC',
    });
    await send('quiet-hours-off', 'git push');
    await vi.advanceTimersByTimeAsync(1);
    await t.finishInProgressScheduledFunctions();
    expect(writes).toHaveLength(7);
    await account.mutation(api.integrations.connections.disconnect, { provider: 'slack', workspaceId });
    expect((await account.query(api.workspaces.manage.snapshot, { workspaceId }))?.settings.slackChannel).toBeUndefined();
  });

  it('edits exact GitHub discussion and review comments while preserving captured text', async () => {
    vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
    const { t, user, account } = await setup();
    const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Fixture comments' });
    const encryptedToken = await encrypt('fixture-edit-token');
    const targets = [
      { id: 'discussion', path: '/repos/acme/web/issues/comments/41', url: 'https://github.com/acme/web/pull/12#issuecomment-41' },
      { id: 'review', path: '/repos/acme/web/pulls/comments/77', url: 'https://github.com/acme/web/pull/12#discussion_r77' },
    ];
    await t.run(async (ctx) => {
      await ctx.db.insert('integrations', { userId: user, workspaceId, provider: 'github', encryptedToken });
      for (const { id, url } of targets) await ctx.db.insert('actions', {
        userId: user, workspaceId, id, sessionId: 'fixture', at: Date.now(), app: 'github', type: 'comment',
        title: 'Commented on a pull request', tool: 'fixture', result: 'ok', destination: 'PR #12',
        refs: { url }, content: 'Captured **original**.', claimState: 'false',
      });
    });
    let external = 'Latest **comment**.';
    let denied = false;
    const patches: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const target = targets.find(({ path }) => path === url.pathname);
      if (url.hostname !== 'api.github.com' || !target) throw new Error('Unexpected GitHub request');
      if (init?.method === 'PATCH') {
        patches.push(target.path);
        if (denied) return new Response(null, { status: 403 });
        external = JSON.parse(String(init.body)).body;
      }
      return Response.json({ body: external, html_url: target.url });
    }));

    for (const { id } of targets) {
      const scope = { workspaceId, id };
      const draft = await account.action(api.inbox.commentEdits.prepare, scope);
      expect(draft.body).toBe(external);
      const body = `Updated ${id} with \`code\`.`;
      await expect(account.action(api.inbox.commentEdits.save, { ...scope, version: draft.version, body }))
        .resolves.toEqual({ body, at: expect.any(Number) });
      await expect(account.query(api.inbox.items.item, scope)).resolves.toMatchObject({
        item: { content: 'Captured **original**.', claimState: 'false', commentEdit: { body } },
      });
    }
    expect(patches).toEqual(targets.map(({ path }) => path));

    const scope = { workspaceId, id: 'discussion' };
    const outdated = await account.action(api.inbox.commentEdits.prepare, scope);
    external = 'Changed by the author on GitHub.';
    await expect(account.action(api.inbox.commentEdits.save, { ...scope, version: outdated.version, body: 'Stale draft' }))
      .rejects.toThrow('changed since you opened it');
    expect(patches).toHaveLength(2);
    denied = true;
    const draft = await account.action(api.inbox.commentEdits.prepare, scope);
    await expect(account.action(api.inbox.commentEdits.save, { ...scope, version: draft.version, body: 'New draft' }))
      .rejects.toThrow('permissions');
    await expect(account.query(api.inbox.items.item, scope)).resolves.toMatchObject({
      item: { commentEdit: { body: 'Updated discussion with `code`.' } },
    });
    expect((await t.run((ctx) => ctx.db.query('actions').collect())).every(({ commentEditLease }) => !commentEditLease)).toBe(true);
  });

  it('edits a Linear issue comment by its verified ID and rejects a code review comment', async () => {
    vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
    const { t, user, other, account } = await setup();
    const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Fixture Linear comments' });
    const encryptedToken = await encrypt('lin_api_fixture');
    const url = 'https://linear.app/example/issue/WEB-42/task#comment-e12ab345';
    const id = '0f5c1b2a-1111-4222-8333-444455556666';
    const writes: unknown[] = [];
    const fetch = vi.fn(async (input: string, init?: RequestInit) => {
      expect(input).toBe('https://api.linear.app/graphql');
      const { query, variables } = JSON.parse(String(init?.body));
      const issue = { id: 'fixture-issue-id', identifier: 'WEB-42' };
      if (query.includes('commentUpdate')) {
        writes.push(variables);
        return Response.json({ data: { commentUpdate: { success: true, comment: { id, url, issue, body: variables.body } } } });
      }
      expect(variables).toEqual({ hash: 'e12ab345' });
      return Response.json({ data: { comment: { id, url, issue, body: 'Latest Linear text' } } });
    });
    vi.stubGlobal('fetch', fetch);
    await t.run(async (ctx) => {
      await ctx.db.insert('integrations', { userId: user, workspaceId, provider: 'linear', encryptedToken });
      const input = { userId: user, workspaceId, app: 'linear' as const, type: 'create_comment', result: 'ok' as const, content: 'Captured Linear text',
        title: 'Commented on WEB-42', destination: 'WEB-42', tool: 'fixture', sessionId: 'fixture', at: Date.now() };
      await ctx.db.insert('actions', { ...input, id: 'issue-comment', refs: { url } });
      await ctx.db.insert('actions', { ...input, id: 'review-comment', refs: { url, review: 'https://linear.app/example/review/task-123456abcdef' } });
    });
    const scope = { id: 'issue-comment', workspaceId };
    await expect(t.withIdentity({ subject: other }).action(api.inbox.commentEdits.prepare, scope)).rejects.toThrow();
    await expect(account.action(api.inbox.commentEdits.prepare, { workspaceId, id: 'review-comment' })).rejects.toThrow('exact ID');
    expect(fetch).not.toHaveBeenCalled();
    const draft = await account.action(api.inbox.commentEdits.prepare, scope);
    await account.action(api.inbox.commentEdits.save, { ...scope, body: 'Updated Linear comment', version: draft.version });
    expect(writes).toEqual([{ id, body: 'Updated Linear comment' }]);
    await expect(account.query(api.inbox.items.item, scope)).resolves.toMatchObject({
      item: { content: 'Captured Linear text', commentEdit: { body: 'Updated Linear comment' } },
    });
  });

  it('links Slack activity titles to their source and falls back to the Reno action', async () => {
    vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
    vi.stubEnv('SITE_URL', 'https://reno.example.com');
    const { t, user, account } = await setup();
    const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Fixture alerts' });
    const destination = { kind: 'channel' as const, id: 'C0FIXTURE42' };
    const encryptedToken = await encrypt('fixture-slack-token');
    const linearToken = await encrypt('lin_api_fixture');
    const channel = 'C0RELEASE42';
    const readableChannel = 'C0READABLE42';
    const thread = '1790000000.000001';
    const timestamp = '1790000000.000002';
    const writes: { text: string; blocks: unknown[] }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.pathname === '/api/conversations.info') {
        return Response.json(url.searchParams.get('channel') === readableChannel
          ? { ok: true, channel: { id: readableChannel, name: 'release-notes' } }
          : { ok: false, error: 'no_permission' });
      }
      if (url.pathname === '/api/chat.getPermalink') {
        expect(url.searchParams.get('channel')).toBe(channel);
        const ts = url.searchParams.get('message_ts');
        return Response.json(ts === timestamp ? {
          ok: true, permalink: `https://fixture.slack.com/archives/${channel}/p1790000000000002?thread_ts=${thread}&cid=${channel}`,
        } : { ok: false, error: 'no_permission' });
      }
      if (url.hostname === 'api.linear.app') {
        expect(JSON.parse(String(init?.body)).variables).toEqual({ id: 'WEB-42' });
        return Response.json({ data: { issue: { id: 'fixture-issue-id', identifier: 'WEB-42', url: 'https://linear.app/example/issue/WEB-42/task' } } });
      }
      if (url.pathname === '/api/chat.postMessage') {
        writes.push(JSON.parse(String(init?.body)));
        return Response.json({ ok: true });
      }
      throw new Error(`Unexpected fixture request ${url}`);
    }));
    await t.run(async (ctx) => {
      await ctx.db.insert('integrations', { userId: user, workspaceId, provider: 'slack', encryptedToken });
      await ctx.db.insert('integrations', { userId: user, workspaceId, provider: 'linear', encryptedToken: linearToken });
      await ctx.db.insert('workspace', { userId: user, workspaceId, settings: {
        ...defaultSettings, activityNotifications: 'all', slackChannel: { id: destination.id, name: 'fixture-alerts', private: true },
      } });
    });
    const cases: { action: Pick<Action, 'app' | 'type' | 'refs' | 'title'>; url?: string; label?: string; source?: string }[] = [
      {
        action: { app: 'linear', type: 'submit_diff_review', title: 'Submitted a Linear code review', refs: {
          review: 'https://linear.app/example/review/task-123456abcdef',
        } },
        url: 'https://linear.app/example/review/task-123456abcdef',
      },
      {
        action: { app: 'slack', type: 'message', title: 'Sent a Slack message', refs: { channel: readableChannel } },
        label: 'Sent a Slack message · #release-notes', source: readableChannel,
      },
      {
        action: { app: 'github', type: 'pr_open', title: 'Opened PR #42', refs: { repo: 'example/target', pr: 42 } },
        url: 'https://github.com/example/target/pull/42',
      },
      {
        action: { app: 'github', type: 'comment', title: 'Commented on PR #42', refs: {
          repo: 'example/target', pr: 42, url: 'https://github.com/example/target/pull/42?ignored=1#issuecomment-210',
        } },
        url: 'https://github.com/example/target/pull/42#issuecomment-210',
      },
      {
        action: { app: 'github', type: 'comment', title: 'Commented on PR #42', refs: {
          repo: 'example/target', pr: 42, url: 'https://github.com/example/target/pull/43#issuecomment-210',
        } },
        url: 'https://github.com/example/target/pull/42',
      },
      {
        action: { app: 'linear', type: 'comment', title: 'Commented on WEB-42', refs: { issue: 'WEB-42' } },
        url: 'https://linear.app/example/issue/WEB-42/task',
      },
      {
        action: { app: 'linear', type: 'comment', title: 'Commented on WEB-42', refs: {
          issue: 'WEB-42', url: 'https://linear.app/example/issue/WEB-42/task#comment-example42',
        } },
        url: 'https://linear.app/example/issue/WEB-42/task#comment-example42',
      },
      {
        action: { app: 'slack', type: 'message', title: 'Sent a Slack message', refs: { channel, messageId: timestamp } },
        url: `https://fixture.slack.com/archives/${channel}/p1790000000000002?thread_ts=${thread}&cid=${channel}`,
      },
      {
        action: { app: 'slack', type: 'message', title: 'Sent a Slack message', refs: {
          channel, messageId: timestamp, url: `https://fixture.slack.com/archives/${channel}/p1790000000000002?unexpected=secret`, threadId: thread,
        } },
        url: `https://fixture.slack.com/archives/${channel}/p1790000000000002?thread_ts=${thread}&cid=${channel}`,
      },
      {
        action: { app: 'slack', type: 'message', title: 'Sent a Slack message <!here>', refs: {
          channel, messageId: thread, url: `https://slack.com.example.com/archives/${channel}/p1790000000000001`,
        } },
        source: channel,
      },
    ];
    for (const [index, { action, url, label = action.title, source = '' }] of cases.entries()) {
      const id = `action-${index}`;
      await t.run((ctx) => ctx.db.insert('actions', {
        userId: user, workspaceId, id, sessionId: 'fixture-session', at: Date.now(), result: 'ok', destination: source, tool: 'fixture', ...action,
      }));
      await t.action(internal.notifications.delivery.deliverNotification, {
        notification: { kind: 'activity', id, userId: user, workspaceId, destination },
      });
      const reno = `https://reno.example.com/actions/${id}?workspace=${workspaceId}`;
      expect(writes.at(-1)).toMatchObject({
        text: `Fixture alerts · ${label}`,
        blocks: [
          { type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [
            { type: 'text', text: 'Fixture alerts · ' }, { type: 'link', text: label, url: url ?? reno },
          ] }] },
          { type: 'actions', elements: [{ type: 'button', url: reno }] },
        ],
      });
    }
    expect(writes).toHaveLength(cases.length);
  });

  it('summarizes ended sessions only when a recorded action succeeded', async () => {
    vi.useFakeTimers();
    vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
    const fetch = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal('fetch', fetch);
    const { t, user, account, machineId } = await setup();
    const encryptedToken = await encrypt('fixture-slack-token');
    await t.run(async (ctx) => {
      await ctx.db.insert('integrations', { userId: user, provider: 'slack', encryptedToken });
      await ctx.db.insert('workspace', { userId: user, settings: {
        ...defaultSettings, summaries: true, slackChannel: { id: 'C0FIXTURE42', name: 'fixture-alerts', private: true },
      } });
    });
    const folder = await account.mutation(api.capture.folders.link, { machineId, path: '/fixture/summary' });
    const route = await confirmRoute(t, 'test-hash', folder);
    const captureTime = (await t.run((ctx) => ctx.db.get('folderLinks', folder)))!.createdAt + 1;
    const capture = (sessionId: string, kind: 'start' | 'tool' | 'end', result?: 'ok' | 'error') =>
      expect(t.mutation(internal.capture.ingest.ingest, { ...route, capture: {
        id: `${sessionId}-${kind}`, sessionId, kind, at: Math.max(captureTime, Date.now()), refs: {},
        ...(kind === 'tool' && { tool: 'Bash', command: 'git push', result }),
      } })).resolves.toBe('accepted');
    await capture('empty', 'start');
    await capture('empty', 'end');
    await capture('failed', 'tool', 'error');
    await capture('failed', 'end');
    await capture('open', 'start');
    await capture('open', 'tool', 'ok');
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(fetch).not.toHaveBeenCalled();

    await capture('open', 'end');
    await capture('open', 'end');
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(fetch).toHaveBeenCalledExactlyOnceWith('https://slack.com/api/chat.postMessage', expect.objectContaining({
      body: expect.stringContaining('1 action reached shared tools (github: 1).'),
    }));
  });

  it('applies capture rules at ingestion and keeps Slack settings and other workspaces separate', async () => {
    const { t, user, other, account, machineId } = await setup();
    const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Sample Capture' });
    const firstFolder = await account.mutation(api.capture.folders.link, { workspaceId, machineId, path: '/fixture/first' });
    const personalFolder = await account.mutation(api.capture.folders.link, { machineId, path: '/fixture/personal' });
    const route = await confirmRoute(t, 'test-hash', firstFolder);
    const personal = await confirmRoute(t, 'test-hash', personalFolder);
    await t.run((ctx) => ctx.db.insert('workspace', { userId: user, workspaceId, settings: {
      ...defaultSettings, notificationRules: { github_comment: false }, summaries: true,
    } }));
    const { folders } = (await t.mutation(internal.capture.folders.sync, { tokenHash: route.tokenHash, checks: [] }))!;
    const at = Math.max(...folders.map((folder) => folder.createdAt)) + 1;
    const base = { id: 'first-comment', sessionId: 'sample', kind: 'tool' as const, at, tool: 'Bash', command: 'gh pr comment 5', refs: {} };
    const send = (capture: typeof base) => t.mutation(internal.capture.ingest.ingest, { ...route, capture });
    await expect(send(base)).resolves.toBe('accepted');
    const rule = 'github_comment';
    await expect(t.withIdentity({ subject: other }).mutation(api.workspaces.settings.updateCaptureRule, { workspaceId, rule, enabled: false })).rejects.toThrow();
    await account.mutation(api.workspaces.settings.updateCaptureRule, { workspaceId, rule, enabled: false });
    await send({ ...base, id: 'skipped-shell' });
    await send({ ...base, id: 'skipped-mcp', tool: 'mcp__github__add_issue_comment', command: '' });
    await send({ ...base, id: 'still-pushed', command: 'git push' });
    await t.mutation(internal.capture.ingest.ingest, { ...personal, capture: { ...base, id: 'personal-comment' } });
    const events = await t.run((ctx) => ctx.db.query('events').collect());
    expect(events.map(({ capture }) => capture.id.split(':').at(-1)).sort()).toEqual(['first-comment', 'personal-comment', 'still-pushed']);
    const named = await account.query(api.workspaces.manage.snapshot, { workspaceId });
    expect(named?.actions.map(({ type }) => type).sort()).toEqual(['comment', 'push']);
    expect(named?.settings.summaries).toBe(true);
    expect((await account.query(api.workspaces.manage.snapshot, {}))?.actions.map(({ type }) => type)).toEqual(['comment']);
    await account.mutation(api.workspaces.settings.updateCaptureRule, { workspaceId, rule, enabled: true });
    await send({ ...base, id: 'enabled-again' });
    expect((await account.query(api.workspaces.manage.snapshot, { workspaceId }))?.actions).toHaveLength(3);
  });

  it('discards legacy final responses', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    const { t, account, machineId } = await setup();
    const folderLinkId = await account.mutation(api.capture.folders.link, { machineId, path: '/fixture/legacy-collector' });
    const route = await confirmRoute(t, 'test-hash', folderLinkId);
    const response = { id: 'old-stop', kind: 'stop' as const, sessionId: 'old-session', at: Date.now(), refs: {}, content: 'Released to production.' };
    await expect(t.mutation(internal.capture.ingest.ingest, { ...route, capture: response })).resolves.toBe('accepted');
    expect(await t.run((ctx) => ctx.db.query('events').collect())).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
    expect(await t.run((ctx) => ctx.db.query('claims').collect())).toEqual([]);
    expect((await account.query(api.workspaces.manage.snapshot, {}))?.sessions).toEqual([]);
  });
});

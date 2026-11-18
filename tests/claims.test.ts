import { afterEach, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import schema from '../convex/schema';
import { api, internal } from '../convex/_generated/api';

const repo = 'acme/web';
const sha = 'a'.repeat(40);
const slackText = `@Fahad all three are up:
#308 is merged. Your round 7 note is pinned in https://github.com/acme/web/pull/309
Brief reads calls_answered and calls_ai_answered (F-1388): https://github.com/acme/web/pull/311
@Muhammad Razi #310 and #311 are on you for review.`;

type Statement = { quote: string; meaning: string; confidence: number; checks: Record<string, unknown>[] };
const said = (quote: string, checks: Record<string, unknown>[]): Statement => ({ quote, meaning: quote, confidence: 0.95, checks });

function fixtures(statements: () => Statement[]) {
  const slack: Record<string, unknown>[] = [];
  const github: { path: string; body?: unknown }[] = [];
  let ai = 0;
  let ts = 0;
  const pulls: Record<number, Record<string, unknown>> = {
    308: { state: 'open', merged: false, html_url: `https://github.com/${repo}/pull/308`, head: { sha, ref: 'feat/a' }, title: 'Refetch', body: '' },
    309: { state: 'open', merged: false, html_url: `https://github.com/${repo}/pull/309`, head: { sha, ref: 'feat/b' }, title: 'Pin note', body: '' },
    310: { state: 'open', merged: false, html_url: `https://github.com/${repo}/pull/310`, head: { sha, ref: 'feat/c' }, title: 'Export', body: '', requested_reviewers: [{ login: 'mrazi' }] },
    311: { state: 'open', merged: false, html_url: `https://github.com/${repo}/pull/311`, head: { sha, ref: 'feat/d' }, title: 'F-1388 brief split', body: '', requested_reviewers: [] },
    42: { state: 'closed', merged: true, merged_at: '2026-11-18T10:00:00Z', merged_by: { login: 'dev' }, html_url: `https://github.com/${repo}/pull/42`, head: { sha, ref: 'fix' } },
  };
  const fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === 'generativelanguage.googleapis.com') {
      ai += 1;
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ statements: statements() }) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } });
    }
    if (url.hostname === 'slack.com') {
      switch (url.pathname) {
        case '/api/auth.test': return Response.json({ ok: true, team_id: 'T1' });
        case '/api/users.info': return Response.json({ ok: true, user: { id: 'U123456789', real_name: 'Me' } });
        case '/api/conversations.open': return Response.json({ ok: true, channel: { id: 'D123456789' } });
        case '/api/chat.postMessage': {
          const body = JSON.parse(String(init?.body));
          slack.push(body);
          ts += 1;
          return Response.json({ ok: true, ts: `1700000000.00000${ts}` });
        }
      }
    }
    if (url.hostname === 'api.github.com') {
      const path = url.pathname;
      github.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (path === '/user') return Response.json({ login: 'me' });
      if (path === `/repos/${repo}`) return Response.json({ full_name: repo });
      const pull = /^\/repos\/acme\/web\/pulls\/(\d+)$/.exec(path);
      if (pull) return pulls[Number(pull[1])] ? Response.json(pulls[Number(pull[1])]) : new Response(null, { status: 404 });
      if (path === `/repos/${repo}/pulls/311/files`) return Response.json([{ filename: 'brief.ts', status: 'modified', patch: '@@\n+const a = calls_answered;\n+const b = calls_ai_answered;' }]);
      if (/\/pulls\/\d+\/reviews$/.test(path)) return Response.json([]);
      if (/\/pulls\/\d+\/commits$/.test(path)) return Response.json([]);
      if (path === '/users/mrazi') return Response.json({ login: 'mrazi', name: 'Muhammad Razi' });
      if (path.endsWith('/check-runs')) return Response.json({ total_count: 1, check_runs: [{ name: 'test', status: 'completed', conclusion: 'success' }] });
      if (path.endsWith('/status')) return Response.json({ state: 'success', statuses: [] });
      if (/\/issues\/\d+\/comments$/.test(path)) return Response.json({ html_url: `https://github.com/${repo}/pull/308#issuecomment-1` }, { status: 201 });
    }
    throw new Error(`Unexpected request ${url.hostname}${url.pathname}`);
  });
  vi.stubGlobal('fetch', fetch);
  return { slack, github, calls: () => ai, pulls };
}

async function setup() {
  vi.useFakeTimers();
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  vi.stubEnv('GOOGLE_GENERATIVE_AI_API_KEY', 'fixture-ai-key');
  vi.stubEnv('SITE_URL', 'https://reno.example.com');
  const t = convexTest(schema, import.meta.glob('../convex/**/*.ts'));
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  const { user, machineId } = await t.run(async (ctx) => {
    const user = await ctx.db.insert('users', { name: 'Test user' });
    const machineId = await ctx.db.insert('machines', { userId: user, label: 'Laptop', tokenHash: 'test-hash', createdAt: Date.now() });
    return { user, machineId };
  });
  const account = t.withIdentity({ subject: user });
  const workspaceId = await account.mutation(api.workspace.create, { name: 'Acme' });
  const folderId = await account.mutation(api.folders.link, { workspaceId, machineId, path: '/work/acme' });
  const before = await t.mutation(internal.folders.sync, { tokenHash: 'test-hash', checks: [] });
  const routes = await t.mutation(internal.folders.sync, { tokenHash: 'test-hash', revision: before?.revision, checks: [{ id: folderId, status: 'linked' }] });
  const route = { tokenHash: 'test-hash', folderLinkId: folderId, folderRevision: routes!.revision };
  const createdAt = (await t.run((ctx) => ctx.db.get('folderLinks', folderId)))!.createdAt;
  const runJobs = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  return { t, account, workspaceId, route, at: () => Math.max(createdAt + 1, Date.now()), runJobs };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('claim checks', () => {
  it('checks every statement in a Slack update, alerts once in the item’s thread, and posts a correction on request', async () => {
    const fake = fixtures(() => [
      said('#308 is merged', [{ name: 'pr.merged', pr: 308 }]),
      said('Brief reads calls_answered and calls_ai_answered (F-1388)', [
        { name: 'pr.links_issue', pr: 311, issue: 'F-1388' }, { name: 'pr.diff_contains', pr: 311, terms: ['calls_answered', 'calls_ai_answered'] },
      ]),
      said('#310 and #311 are on you for review', [{ name: 'pr.review_requested', pr: 310, person: 'Muhammad Razi' }]),
      // Invented by the model: #999 is nowhere in the message, so it is dropped.
      said('#308 is merged', [{ name: 'pr.merged', pr: 999 }]),
      said('all three are up', [{ name: 'unsupported', what: 'every pull request is open' }, { name: 'pr.open', pr: 309 }]),
    ]);
    const { t, account, workspaceId, route, at, runJobs } = await setup();
    await account.action(api.sources.connect, { workspaceId, provider: 'slack', token: 'xoxb-fixture-token' });
    await account.action(api.sources.selectSlackRecipient, { workspaceId, memberId: 'U123456789' });
    await account.action(api.sources.connect, { workspaceId, provider: 'github', token: 'github-fixture-token' });
    await account.mutation(api.workspace.updateSettings, { workspaceId, value: { claimChecks: true, activityNotifications: 'all' } });

    await t.mutation(internal.capture.ingest, { ...route, capture: {
      id: 'post', sessionId: 'session', at: at(), kind: 'tool', tool: 'mcp__slack__post_message', result: 'ok',
      content: slackText, destination: '#eng', repo, refs: { channel: 'C111', messageId: '1700000000.111111' },
    } });
    await runJobs();
    expect(fake.calls()).toBe(1);

    const [item] = (await account.query(api.workspace.inbox, { workspaceId, attention: true, apps: [], sessions: [], search: '',
      paginationOpts: { cursor: null, numItems: 20 } })).page.map(({ item }) => item);
    expect(item).toMatchObject({ app: 'slack', claimState: 'false', claimAttention: true, claimCount: 4 });

    const claims = await account.query(api.claims.forAction, { workspaceId, actionId: item.id });
    expect(claims.map(({ quote, state }) => [quote, state])).toEqual([
      ['#308 is merged', 'false'],
      ['Brief reads calls_answered and calls_ai_answered (F-1388)', 'true'],
      ['#310 and #311 are on you for review', 'true'],
      ['all three are up', 'partly'],
    ]);
    expect(claims[0].checks[0]).toMatchObject({ state: 'fails', note: '#308 is open.', evidence: [{ value: '#308 is open', url: `https://github.com/${repo}/pull/308` }] });
    expect(claims[0].correction).toBe('Correction: #308 isn’t merged yet. I’ll update you when it is.');
    expect(claims[3].checks[0]).toMatchObject({ state: 'unavailable', unavailable: 'unsupported' });

    // One activity notification, then one claim alert as a reply in its thread.
    expect(fake.slack).toHaveLength(2);
    expect(fake.slack[0].thread_ts).toBeUndefined();
    expect(fake.slack[1]).toMatchObject({ channel: 'D123456789', thread_ts: '1700000000.000001' });
    expect(String(fake.slack[1].text)).toContain('A claim isn’t true');
    expect(String(fake.slack[1].text)).toContain('Suggested correction: Correction: #308 isn’t merged yet.');

    await account.mutation(api.workspace.review, { workspaceId, ids: [item.id], reviewed: true });
    await expect(account.action(api.claims.postCorrection, { workspaceId, id: claims[1].id })).rejects.toThrow('There is no correction');
    await account.action(api.claims.postCorrection, { workspaceId, id: claims[0].id });
    expect(fake.slack.at(-1)).toMatchObject({ channel: 'C111', thread_ts: '1700000000.111111', text: 'Correction: #308 isn’t merged yet. I’ll update you when it is.' });
    await expect(account.action(api.claims.postCorrection, { workspaceId, id: claims[0].id })).rejects.toThrow('already posted');
    expect((await account.query(api.claims.forAction, { workspaceId, actionId: item.id }))[0].posted).toBeDefined();
  });

  it('keeps final reports only when they contain claims, and verifies them against the session', async () => {
    let reply: Statement[] = [];
    const fake = fixtures(() => reply);
    const { t, account, workspaceId, route, at, runJobs } = await setup();
    await account.action(api.sources.connect, { workspaceId, provider: 'github', token: 'github-fixture-token' });
    await account.mutation(api.workspace.updateSettings, { workspaceId, value: { claimChecks: true } });
    const send = (id: string, kind: 'tool' | 'report', content?: string, extra = {}) => t.mutation(internal.capture.ingest, { ...route, capture: {
      id, sessionId: 'session', at: at(), kind, content, repo, refs: {}, ...extra,
    } });
    await send('merge', 'tool', undefined, { tool: 'Bash', command: 'gh pr merge 42', result: 'ok', refs: { pr: 42, repo } });

    await send('quiet', 'report', 'I renamed the helper and tidied the imports in the module.');
    reply = [];
    await send('nothing', 'report', 'Merged #42 earlier. Nothing else changed in the branch today.');
    await runJobs();
    expect(fake.calls()).toBe(1); // The first report had no claim words, so the model never saw it.

    reply = [said('Merged #42 and CI is green', [{ name: 'pr.merged', pr: 42 }, { name: 'pr.ci_passed', pr: 42 }])];
    await send('done', 'report', 'Merged #42 and CI is green, so the fix is in main now.');
    await runJobs();
    const { page } = await account.query(api.workspace.inbox, { workspaceId, attention: false, apps: [], sessions: [], search: '', paginationOpts: { cursor: null, numItems: 20 } });
    const reports = page.filter(({ item }) => item.type === 'report');
    expect(reports).toHaveLength(1);
    expect(reports[0].item).toMatchObject({ app: 'other', title: 'Reported to you', claimState: 'true', claimCount: 1 });
    const [claim] = await account.query(api.claims.forAction, { workspaceId, actionId: reports[0].item.id });
    expect(claim).toMatchObject({ audience: 'you', state: 'true' });
    expect(claim.correction).toBeUndefined();
    expect(claim.checks.map(({ state }) => state)).toEqual(['holds', 'holds']);
  });

  it('does nothing when claim checks are off, and says why a check could not run', async () => {
    const fake = fixtures(() => [said('#308 is merged', [{ name: 'pr.merged', pr: 308 }])]);
    const { t, account, workspaceId, route, at, runJobs } = await setup();
    const post = (id: string) => t.mutation(internal.capture.ingest, { ...route, capture: {
      id, sessionId: 'session', at: at(), kind: 'tool', tool: 'mcp__slack__post_message', result: 'ok', content: slackText, repo, refs: {},
    } });
    await post('off');
    await runJobs();
    expect(fake.calls()).toBe(0);

    await account.mutation(api.workspace.updateSettings, { workspaceId, value: { claimChecks: true } });
    await post('no-github');
    await runJobs();
    const { page } = await account.query(api.workspace.inbox, { workspaceId, attention: false, apps: [], sessions: [], search: '', paginationOpts: { cursor: null, numItems: 20 } });
    const item = page.find(({ item }) => item.id.endsWith(':no-github'))!.item;
    expect(item).toMatchObject({ claimState: 'cant_tell' });
    expect(item.claimAttention).toBeUndefined();
    const [claim] = await account.query(api.claims.forAction, { workspaceId, actionId: item.id });
    expect(claim.checks[0]).toMatchObject({ state: 'unavailable', unavailable: 'not_connected', note: 'GitHub isn’t connected in this workspace.' });
    expect(fake.github).toEqual([]);
  });

  it('flags a Sentry fix that stops holding, counting errors only after the pull request merged', async () => {
    fixtures(() => []);
    const { t, account, workspaceId } = await setup();
    const userId = (await t.run((ctx) => ctx.db.query('users').first()))!._id;
    const mergedAt = Date.parse('2026-11-18T10:00:00Z');
    const events: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input);
      if (url.pathname === `/repos/${repo}/pulls/42`) return Response.json({ state: 'closed', merged: true, merged_at: new Date(mergedAt).toISOString(), head: { sha } });
      if (url.pathname.endsWith('/issues/123/')) return Response.json({ id: '123', shortId: 'WEB-1', status: 'unresolved' });
      if (url.pathname.endsWith('/issues/123/events/')) {
        events.push(url.searchParams.get('start')!);
        return Response.json(events.length > 1 ? [{ eventID: 'e'.repeat(32), groupID: '123', dateCreated: new Date().toISOString() }] : []);
      }
      throw new Error(`Unexpected request ${url.pathname}`);
    }));
    vi.setSystemTime(mergedAt + 60 * 60_000);
    await t.run(async (ctx) => {
      await ctx.db.insert('actions', { userId, workspaceId, id: 'msg', sessionId: 'session', at: mergedAt, app: 'slack', type: 'message', title: 'Sent a message',
        destination: '#eng', tool: 'mcp__slack__post_message', result: 'ok', content: 'Fixed the crash in #42', refs: {} });
    });
    const { encrypt } = await import('../convex/lib');
    await t.run(async (ctx) => {
      await ctx.db.insert('integrations', { userId, workspaceId, provider: 'github', encryptedToken: await encrypt('github-token') });
      await ctx.db.insert('integrations', { userId, workspaceId, provider: 'sentry', encryptedToken: await encrypt('sentry-token'), sentry: { organization: 'acme', region: 'us' } });
    });
    await t.mutation(internal.claims.save, { userId, workspaceId, actionId: 'msg', audience: 'others', statements: [{
      quote: 'Fixed the crash in #42', meaning: 'The crash is fixed.', shareKey: 'k',
      checks: [{ name: 'sentry.quiet', args: { issue: '123', repo, pr: 42 }, state: 'pending', evidence: [], runs: 0, done: false }],
    }] });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const [claim] = await account.query(api.claims.forAction, { workspaceId, actionId: 'msg' });
    // The first window had no events (True); later events made it stop holding.
    expect(claim.state).toBe('broke_later');
    expect(Date.parse(events[0])).toBe(mergedAt + 15 * 60_000);
    expect(claim.checks[0].note).toContain('new events');
  });
});

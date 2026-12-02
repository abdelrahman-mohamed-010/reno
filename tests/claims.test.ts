import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import { registerWorkflow } from './support/workflow-test';
import { loadModules } from './support/convex-modules';
import schema from '../convex/schema';
import { api, internal } from '../convex/_generated/api';
import { activityRetention, defaultSettings } from '../packages/core/index';

const modules = import.meta.glob('../convex/**/*.ts');
beforeAll(() => loadModules(modules), 60_000);

const repo = 'acme/web';
const sha = 'a'.repeat(40);
const slackText = `@Jordan all three are up:
#308 is merged. See https://github.com/acme/web/pull/308. Your round 7 note is pinned in https://github.com/acme/web/pull/309
Report reads orders_paid and orders_refunded (ENG-1388): https://github.com/acme/web/pull/311
@Sam Rivera #310 and #311 are on you for review. The export is at https://github.com/acme/web/pull/310.`;

type Statement = { quote: string; meaning: string; confidence: number; checks: Record<string, unknown>[] };
const said = (quote: string, checks: Record<string, unknown>[]): Statement => ({ quote, meaning: quote, confidence: 0.95, checks });

function fixtures(statements: () => Statement[], attachments: string[] = []) {
  const slack: Record<string, unknown>[] = [];
  const github: { path: string; body?: unknown }[] = [];
  let ai = 0;
  let ts = 0;
  const pulls: Record<number, Record<string, unknown>> = {
    308: { state: 'open', merged: false, html_url: `https://github.com/${repo}/pull/308`, head: { sha, ref: 'feat/a' }, title: 'Refetch', body: '' },
    309: { state: 'open', merged: false, html_url: `https://github.com/${repo}/pull/309`, head: { sha, ref: 'feat/b' }, title: 'Pin note', body: '' },
    310: { state: 'open', merged: false, html_url: `https://github.com/${repo}/pull/310`, head: { sha, ref: 'feat/c' }, title: 'Export', body: '', requested_reviewers: [{ login: 'srivera' }] },
    311: { state: 'open', merged: false, html_url: `https://github.com/${repo}/pull/311`, head: { sha, ref: 'feat/d' }, title: 'ENG-1388 report split', body: '', requested_reviewers: [] },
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
      if (path === '/repos/acme/mobile/pulls/2175') {
        return Response.json({ state: 'closed', merged: true, html_url: 'https://github.com/acme/mobile/pull/2175' });
      }
      if (path === `/repos/${repo}`) return Response.json({ full_name: repo });
      const pull = /^\/repos\/acme\/web\/pulls\/(\d+)$/.exec(path);
      if (pull) return pulls[Number(pull[1])] ? Response.json(pulls[Number(pull[1])]) : new Response(null, { status: 404 });
      if (path === `/repos/${repo}/pulls/311/files`) return Response.json([{ filename: 'report.ts', status: 'modified', patch: '@@\n+const a = orders_paid;\n+const b = orders_refunded;' }]);
      if (/\/pulls\/\d+\/reviews$/.test(path)) return Response.json([]);
      if (/\/pulls\/\d+\/commits$/.test(path)) return Response.json([]);
      if (/\/issues\/\d+\/events$/.test(path)) return Response.json([]);
      if (path === '/users/srivera') return Response.json({ login: 'srivera', name: 'Sam Rivera' });
      if (path.endsWith('/check-runs')) return Response.json({ total_count: 1, check_runs: [{ name: 'test', status: 'completed', conclusion: 'success' }] });
      if (path.endsWith('/status')) return Response.json({ state: 'success', statuses: [] });
      if (/\/issues\/\d+\/comments$/.test(path)) return Response.json({ html_url: `https://github.com/${repo}/pull/308#issuecomment-1` }, { status: 201 });
    }
    if (url.hostname === 'api.linear.app') {
      const request = JSON.parse(String(init?.body));
      if (request.query.includes('viewer')) return Response.json({ data: { viewer: { id: 'fixture-viewer' } } });
      // The issue a comment is on; a comment on a document has none.
      if (request.query.includes('RenoCommentIssue')) {
        return Response.json({ data: { comment: request.variables.id === 'comment-9' ? { issue: { identifier: 'ENG-41' } } : { issue: null } } });
      }
      if (request.query.includes('RenoIssueAttachments') && request.variables.id === 'ENG-42') {
        return Response.json({ data: { issue: { identifier: 'ENG-42', attachments: { nodes: attachments.map((url) => ({ url })) } } } });
      }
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
  const t = convexTest(schema, modules);
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  registerWorkflow(t);
  const { user, machineId } = await t.run(async (ctx) => {
    const user = await ctx.db.insert('users', { name: 'Test user' });
    const machineId = await ctx.db.insert('machines', { userId: user, label: 'Laptop', tokenHash: 'test-hash', createdAt: Date.now() });
    return { user, machineId };
  });
  const account = t.withIdentity({ subject: user });
  const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Acme' });
  const folderId = await account.mutation(api.capture.folders.link, { workspaceId, machineId, path: '/work/acme' });
  const before = await t.mutation(internal.capture.folders.sync, { tokenHash: 'test-hash', checks: [] });
  const routes = await t.mutation(internal.capture.folders.sync, { tokenHash: 'test-hash', revision: before?.revision, checks: [{ id: folderId, status: 'linked' }] });
  const route = { tokenHash: 'test-hash', folderLinkId: folderId, folderRevision: routes!.revision };
  const createdAt = (await t.run((ctx) => ctx.db.get('folderLinks', folderId)))!.createdAt;
  const runJobs = () => t.finishAllScheduledFunctions(vi.runAllTimers);
  /** Lets `seconds` of real time pass, so work due now (such as a workflow run) finishes before later checks. */
  const settle = async (seconds = 30) => {
    for (let second = 0; second < seconds; second += 1) {
      vi.advanceTimersByTime(1_000);
      await t.finishInProgressScheduledFunctions();
    }
  };
  return { t, user, account, workspaceId, route, at: () => Math.max(createdAt + 1, Date.now()), runJobs, settle };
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
      said('Report reads orders_paid and orders_refunded (ENG-1388)', [
        { name: 'pr.links_issue', pr: 311, issue: 'ENG-1388' }, { name: 'pr.diff_contains', pr: 311, terms: ['orders_paid', 'orders_refunded'] },
      ]),
      said('#310 and #311 are on you for review', [{ name: 'pr.review_requested', pr: 310, person: 'Sam Rivera' }]),
      // Invented by the model: #999 is nowhere in the message, so it is dropped.
      said('#308 is merged', [{ name: 'pr.merged', pr: 999 }]),
      said('all three are up', [{ name: 'unsupported', what: 'every pull request is open' }, { name: 'pr.open', pr: 309 }]),
    ]);
    const { t, user, account, workspaceId, route, at, runJobs, settle } = await setup();
    // Notification settings from before workflows: alerts for every action to a DM. They become workflows that send
    // exactly the same messages, and the old settings are cleared in the same step.
    await t.run((ctx) => ctx.db.insert('workspace', { userId: user, workspaceId, settings: {
      ...defaultSettings, workflowsMigrated: undefined, claimChecks: true, activityNotifications: 'all', slackUser: 'U123456789', slackRecipientName: 'Me',
    } }));
    await account.action(api.integrations.connections.connect, { workspaceId, provider: 'slack', token: 'xoxb-fixture-token' });
    await account.action(api.integrations.connections.connect, { workspaceId, provider: 'github', token: 'github-fixture-token' });
    const settings = (await account.query(api.workspaces.manage.snapshot, { workspaceId }))!.settings;
    expect(settings).toMatchObject({ workflowsMigrated: true, slackUser: '', summaries: false, claimChecks: true });
    expect(settings.activityNotifications).toBeUndefined();
    expect((await account.query(api.workflows.manage.list, { workspaceId })).map(({ name, enabled }) => [name, enabled])).toEqual([
      ['Slack alert when a Sentry error comes back', true], ['Slack alert when a claim isn’t true', true], ['Slack alert for every action', true],
    ]);

    await t.mutation(internal.capture.ingest.ingest, { ...route, capture: {
      id: 'post', sessionId: 'session', at: at(), kind: 'tool', tool: 'mcp__slack__post_message', result: 'ok',
      content: slackText, destination: '#eng', repo, refs: { channel: 'C111', messageId: '1700000000.111111' },
    } });
    // Before the AI answers, a new message says it is being checked, never that it was captured before checks were on.
    const queued = (await t.run((ctx) => ctx.db.query('actions').collect())).find((row) => row.id.endsWith(':post'));
    expect(queued?.claimNote).toBe('Checking claims…');
    // Jobs due now (the activity notification, reading the claims) finish before the clock jumps to later checks,
    // as in real time, where a failed claim is only confirmed minutes later.
    await settle();
    await runJobs();
    expect(fake.calls()).toBe(1);

    const [item] = (await account.query(api.inbox.items.list, { workspaceId, attention: true, apps: [], sessions: [], search: '',
      paginationOpts: { cursor: null, numItems: 20 } })).page.map(({ item }) => item);
    expect(item).toMatchObject({ app: 'slack', claimState: 'false', claimAttention: true, claimCount: 3 });

    const claims = await account.query(api.claims.review.forAction, { workspaceId, actionId: item.id });
    expect(claims.map(({ quote, state }) => [quote, state])).toEqual([
      ['#308 is merged', 'false'],
      // What a change contains isn't a claim about state: listed as not checked.
      ['Report reads orders_paid and orders_refunded (ENG-1388)', 'cant_tell'],
      ['#310 and #311 are on you for review', 'true'],
      ['all three are up', 'partly'],
    ]);
    expect(claims[0].checks[0]).toMatchObject({ state: 'fails', note: '#308 wasn’t merged when the message was sent. It is open.',
      evidence: [{ value: '#308 is open', url: `https://github.com/${repo}/pull/308` }] });
    expect(claims[0].correction).toBe('Correction: #308 wasn’t merged when this was posted.');
    expect(claims[1].checks.map(({ name, unavailable }) => [name, unavailable])).toEqual([['unsupported', 'unsupported'], ['unsupported', 'unsupported']]);
    expect(claims[3].checks[0]).toMatchObject({ state: 'unavailable', unavailable: 'unsupported' });

    // One activity alert, then one claim alert as a reply in its thread: the same as before workflows, never twice.
    expect(fake.slack).toHaveLength(2);
    expect(fake.slack[0].thread_ts).toBeUndefined();
    expect(fake.slack[1]).toMatchObject({ channel: 'D123456789', thread_ts: '1700000000.000001' });
    expect(String(fake.slack[1].text)).toContain('A claim didn’t match when sent');
    expect(String(fake.slack[1].text)).toContain('Suggested correction: Correction: #308 wasn’t merged when this was posted.');

    await account.mutation(api.inbox.items.review, { workspaceId, ids: [item.id], reviewed: true });
    await expect(account.action(api.claims.review.postCorrection, { workspaceId, id: claims[1].id })).rejects.toThrow('There is no correction');
    await account.action(api.claims.review.postCorrection, { workspaceId, id: claims[0].id });
    expect(fake.slack.at(-1)).toMatchObject({ channel: 'C111', thread_ts: '1700000000.111111', text: 'Correction: #308 wasn’t merged when this was posted.' });
    await expect(account.action(api.claims.review.postCorrection, { workspaceId, id: claims[0].id })).rejects.toThrow('already posted');
    expect((await account.query(api.claims.review.forAction, { workspaceId, actionId: item.id }))[0].posted).toBeDefined();
  });

  it('checks only what the agent sends: its final message to the user is dropped', async () => {
    const fake = fixtures(() => [said('Merged #42 and CI is green', [{ name: 'pr.merged', pr: 42 }])]);
    const { t, account, workspaceId, route, at, runJobs } = await setup();
    await account.mutation(api.workspaces.settings.update, { workspaceId, value: { claimChecks: true } });
    for (const kind of ['report', 'stop'] as const) {
      await expect(t.mutation(internal.capture.ingest.ingest, { ...route, capture: {
        id: kind, sessionId: 'session', at: at(), kind, content: 'Merged #42 and CI is green, so the fix is in main now.', refs: {},
      } })).resolves.toBe('accepted');
    }
    await runJobs();
    expect(fake.calls()).toBe(0);
    const { page } = await account.query(api.inbox.items.list, { workspaceId, attention: false, apps: [], sessions: [], search: '', paginationOpts: { cursor: null, numItems: 20 } });
    expect(page).toEqual([]);
  });

  it('does nothing when claim checks are off, and says why a check could not run', async () => {
    const fake = fixtures(() => [said('#308 is merged', [{ name: 'pr.merged', pr: 308 }])]);
    const { t, account, workspaceId, route, at, runJobs } = await setup();
    const post = (id: string) => t.mutation(internal.capture.ingest.ingest, { ...route, capture: {
      id, sessionId: 'session', at: at(), kind: 'tool', tool: 'mcp__slack__post_message', result: 'ok', content: slackText, repo, refs: {},
    } });
    await post('off');
    await runJobs();
    expect(fake.calls()).toBe(0);

    await account.mutation(api.workspaces.settings.update, { workspaceId, value: { claimChecks: true } });
    await post('no-github');
    await runJobs();
    const { page } = await account.query(api.inbox.items.list, { workspaceId, attention: false, apps: [], sessions: [], search: '', paginationOpts: { cursor: null, numItems: 20 } });
    const item = page.find(({ item }) => item.id.endsWith(':no-github'))!.item;
    expect(item).toMatchObject({ claimState: 'cant_tell' });
    expect(item.claimAttention).toBeUndefined();
    const [claim] = await account.query(api.claims.review.forAction, { workspaceId, actionId: item.id });
    expect(claim.checks[0]).toMatchObject({ state: 'unavailable', unavailable: 'not_connected', note: 'GitHub isn’t connected in this workspace.' });
    expect(fake.github).toEqual([]);
  });

  it('checks a bare PR number using its Linear attachment across repositories', async () => {
    const fake = fixtures(() => [said('#2175 is merged', [{ name: 'pr.merged', repo, pr: 2175 }])],
      ['https://github.com/acme/mobile/pull/2175', 'https://github.com/acme/web/pull/317']);
    const { t, account, workspaceId, route, at, runJobs } = await setup();
    await account.action(api.integrations.connections.connect, { workspaceId, provider: 'linear', token: 'lin_api_fixture' });
    await account.action(api.integrations.connections.connect, { workspaceId, provider: 'github', token: 'github-fixture-token' });
    await account.mutation(api.workspaces.settings.update, { workspaceId, value: { claimChecks: true } });
    await t.mutation(internal.capture.ingest.ingest, { ...route, capture: {
      id: 'linear-message', kind: 'tool', sessionId: 'frontend-session', tool: 'mcp__linear__save_comment',
      at: at(), result: 'ok', content: '#2175 is merged. Can I start step 2?', repo, destination: 'ENG-42', refs: { repo, issue: 'ENG-42' },
    } });
    await runJobs();
    const item = (await account.query(api.workspaces.manage.snapshot, { workspaceId }))?.actions[0];
    expect(item).toMatchObject({ claimState: 'true' });
    const [claim] = await account.query(api.claims.review.forAction, { workspaceId, actionId: item!.id });
    expect(claim.checks[0]).toMatchObject({ state: 'holds', args: { repo: 'acme/mobile', pr: 2175 } });
    expect(fake.github.map(({ path }) => path)).toContain('/repos/acme/mobile/pulls/2175');
    expect(fake.github.map(({ path }) => path)).not.toContain('/repos/acme/web/pulls/2175');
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
    const { encrypt } = await import('../convex/model/crypto');
    await t.run(async (ctx) => {
      await ctx.db.insert('integrations', { userId, workspaceId, provider: 'github', encryptedToken: await encrypt('github-token') });
      await ctx.db.insert('integrations', { userId, workspaceId, provider: 'sentry', encryptedToken: await encrypt('sentry-token'), sentry: { organization: 'acme', region: 'us' } });
    });
    await t.mutation(internal.claims.reading.save, { userId, workspaceId, actionId: 'msg', statements: [{
      quote: 'Fixed the crash in #42', meaning: 'The crash is fixed.', shareKey: 'k',
      checks: [{ name: 'sentry.quiet', args: { issue: '123', repo, pr: 42 }, state: 'pending', evidence: [], runs: 0, done: false }],
    }] });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const [claim] = await account.query(api.claims.review.forAction, { workspaceId, actionId: 'msg' });
    // The first window had no events (True); later events made it stop holding.
    expect(claim.state).toBe('broke_later');
    expect(Date.parse(events[0])).toBe(mergedAt + 15 * 60_000);
    expect(claim.checks[0].note).toContain('new events');
  });
});

describe('reading what was sent', () => {
  const actions = (t: Awaited<ReturnType<typeof setup>>['t']) => t.run((ctx) => ctx.db.query('actions').collect());

  it('reads a pull request description the agent wrote to a file from GitHub', async () => {
    const fake = fixtures(() => [said('#43 is ready for review', [{ name: 'pr.open', pr: 43 }])]);
    fake.pulls[43] = { state: 'open', merged: false, html_url: `https://github.com/${repo}/pull/43`, head: { sha, ref: 'fix' }, title: 'Fix checkout', body: '#43 is ready for review.' };
    const { t, account, workspaceId, route, at, runJobs } = await setup();
    await account.action(api.integrations.connections.connect, { workspaceId, provider: 'github', token: 'github-fixture-token' });
    await account.mutation(api.workspaces.settings.update, { workspaceId, value: { claimChecks: true } });
    await t.mutation(internal.capture.ingest.ingest, { ...route, capture: {
      id: 'opened', sessionId: 'session', at: at(), kind: 'tool', tool: 'Bash', command: 'gh pr create --title "Fix checkout" --body-file body.md',
      result: 'ok', repo, refs: { repo, pr: 43, url: `https://github.com/${repo}/pull/43` },
    } });
    await runJobs();
    const item = (await actions(t)).find((row) => row.id.endsWith(':opened'))!;
    expect(item.content).toBe('Fix checkout\n\n#43 is ready for review.');
    expect(fake.calls()).toBe(1);
    const [claim] = await account.query(api.claims.review.forAction, { workspaceId, actionId: item.id });
    expect(claim).toMatchObject({ quote: '#43 is ready for review', state: 'true' });
  });

  it('reads the description when only the title was in the command, and checks its claims once', async () => {
    const fake = fixtures(() => [said('CI is green on all three shards', [{ name: 'pr.ci_passed', pr: 43 }])]);
    fake.pulls[43] = { state: 'open', merged: false, html_url: `https://github.com/${repo}/pull/43`, head: { sha, ref: 'fix' }, title: 'Fix checkout retries', body: 'CI is green on all three shards.' };
    const { t, account, workspaceId, route, at, runJobs } = await setup();
    await account.action(api.integrations.connections.connect, { workspaceId, provider: 'github', token: 'github-fixture-token' });
    await account.mutation(api.workspaces.settings.update, { workspaceId, value: { claimChecks: true } });
    await t.mutation(internal.capture.ingest.ingest, { ...route, capture: {
      id: 'titled', sessionId: 'session', at: at(), kind: 'tool', tool: 'Bash', command: 'gh pr create --title "Fix checkout retries" --body-file body.md',
      result: 'ok', repo, content: 'Fix checkout retries', refs: { repo, pr: 43, url: `https://github.com/${repo}/pull/43` },
    } });
    expect((await actions(t)).find((row) => row.id.endsWith(':titled'))).toMatchObject({ claimNote: 'Checking claims…' });
    await runJobs();
    const item = (await actions(t)).find((row) => row.id.endsWith(':titled'))!;
    expect(item.content).toBe('Fix checkout retries\n\nCI is green on all three shards.');
    expect(fake.calls()).toBe(1);
    const [claim] = await account.query(api.claims.review.forAction, { workspaceId, actionId: item.id });
    expect(claim).toMatchObject({ quote: 'CI is green on all three shards', state: 'true' });
  });

  it('still checks the title when GitHub never returns the description', async () => {
    const fake = fixtures(() => [said('Fixes the checkout retries', [{ name: 'unsupported', what: 'what the change fixes' }])]);
    const { t, account, workspaceId, route, at, runJobs } = await setup();
    await account.action(api.integrations.connections.connect, { workspaceId, provider: 'github', token: 'github-fixture-token' });
    await account.mutation(api.workspaces.settings.update, { workspaceId, value: { claimChecks: true } });
    await t.mutation(internal.capture.ingest.ingest, { ...route, capture: {
      id: 'missing', sessionId: 'session', at: at(), kind: 'tool', tool: 'Bash', command: 'gh pr create --title "Fixes the checkout retries" --body-file body.md',
      result: 'ok', repo, content: 'Fixes the checkout retries', refs: { repo, pr: 44, url: `https://github.com/${repo}/pull/44` },
    } });
    await runJobs();
    const item = (await actions(t)).find((row) => row.id.endsWith(':missing'))!;
    expect(item.content).toBe('Fixes the checkout retries');
    expect(fake.calls()).toBe(1);
    expect(item.claimNote).not.toBe('Checking claims…');
  });

  it('finds the issue a Linear reply is about from the comment it answers', async () => {
    fixtures(() => []);
    const { t, route, at } = await setup();
    const comment = (id: string, content: string, refs: Record<string, string>, destination?: string) => t.mutation(internal.capture.ingest.ingest, { ...route, capture: {
      id, sessionId: 'session', at: at(), kind: 'tool', tool: 'mcp__linear__save_comment', result: 'ok', content, destination, refs,
    } });
    await comment('first', 'The export is ready.', { issue: 'ENG-40', commentId: 'comment-1' }, 'ENG-40');
    await comment('reply', 'Yes, it sends totals now.', { parentId: 'comment-1', commentId: 'comment-2' });
    expect((await actions(t)).find((row) => row.id.endsWith(':reply'))).toMatchObject({ destination: 'ENG-40', refs: { issue: 'ENG-40', parentId: 'comment-1' } });
  });

  it('asks Linear which issue a reply is on when Reno didn’t record the comment it answers, and never places it on the repository', async () => {
    fixtures(() => []);
    const { t, account, workspaceId, route, at, runJobs } = await setup();
    const reply = (id: string, parentId: string) => t.mutation(internal.capture.ingest.ingest, { ...route, capture: {
      id, sessionId: 'session', at: at(), kind: 'tool', tool: 'mcp__linear__save_comment', result: 'ok', repo, content: 'Yes, it sends totals now.', refs: { parentId },
    } });
    const row = async (id: string) => (await actions(t)).find((item) => item.id.endsWith(`:${id}`))!;
    // Linear isn't connected: no place, rather than the repository the agent worked in.
    await reply('unplaced', 'comment-9');
    await runJobs();
    expect(await row('unplaced')).toMatchObject({ destination: '', refs: { parentId: 'comment-9' } });
    expect((await row('unplaced')).refs.issue).toBeUndefined();
    await account.action(api.integrations.connections.connect, { workspaceId, provider: 'linear', token: 'lin_api_fixture' });
    await reply('placed', 'comment-9');
    await reply('on-a-document', 'comment-on-a-document');
    await runJobs();
    expect(await row('placed')).toMatchObject({ destination: 'ENG-41', refs: { issue: 'ENG-41', parentId: 'comment-9' } });
    expect(await row('on-a-document')).toMatchObject({ destination: '' });
    expect((await row('on-a-document')).refs.issue).toBeUndefined();
  });

  it('leaves out statements Reno has no way to check', async () => {
    fixtures(() => [
      said('#309 is open', [{ name: 'pr.open', pr: 309 }]),
      said('The sign-in page says the user can’t be found', [{ name: 'unsupported', what: 'what the agent saw on a web page' }]),
    ]);
    const { t, account, workspaceId, route, at, runJobs } = await setup();
    await account.action(api.integrations.connections.connect, { workspaceId, provider: 'github', token: 'github-fixture-token' });
    await account.mutation(api.workspaces.settings.update, { workspaceId, value: { claimChecks: true } });
    // Every message with claims goes to Needs attention, so a statement that counted would show there.
    await account.mutation(api.workspaces.settings.updateClaimRule, { workspaceId, mode: 'attention' });
    const send = (id: string, content: string) => t.mutation(internal.capture.ingest.ingest, { ...route, capture: {
      id, sessionId: 'session', at: at(), kind: 'tool', tool: 'mcp__slack__post_message', result: 'ok', content, repo, refs: {},
    } });
    await send('seen', 'The sign-in page says the user can’t be found. Is the account missing?');
    await send('mixed', '#309 is open: https://github.com/acme/web/pull/309. The sign-in page says the user can’t be found.');
    await runJobs();

    const seen = (await actions(t)).find((row) => row.id.endsWith(':seen'))!;
    expect(seen).toMatchObject({ claimNote: 'Reno read this message and found no claims it can check.' });
    expect(seen.claimState ?? seen.claimCount ?? seen.claimAttention).toBeUndefined();

    const mixed = (await actions(t)).find((row) => row.id.endsWith(':mixed'))!;
    expect(mixed).toMatchObject({ claimState: 'true', claimCount: 1, claimAttention: true });
    const claims = await account.query(api.claims.review.forAction, { workspaceId, actionId: mixed.id });
    expect(claims.map(({ quote, state }) => [quote, state])).toEqual([
      ['#309 is open', 'true'], ['The sign-in page says the user can’t be found', 'cant_tell'],
    ]);
  });

  it('reads a message again when it is still being checked long after every retry', async () => {
    const fake = fixtures(() => [said('#308 is merged', [{ name: 'pr.merged', pr: 308 }])]);
    const { t, account, workspaceId, route, at, runJobs } = await setup();
    await account.mutation(api.workspaces.settings.update, { workspaceId, value: { claimChecks: true } });
    await t.mutation(internal.capture.ingest.ingest, { ...route, capture: {
      id: 'stuck', sessionId: 'session', at: at(), kind: 'tool', tool: 'mcp__slack__post_message', result: 'ok', content: '#308 is merged.', repo, refs: {},
    } });
    // The read never ran: the scheduled job is dropped, as when a deployment restarts mid-run.
    await t.run(async (ctx) => {
      for (const job of await ctx.db.system.query('_scheduled_functions').collect()) await ctx.scheduler.cancel(job._id);
    });
    const sweep = async (minutes: number) => {
      vi.advanceTimersByTime(minutes * 60_000);
      await t.mutation(internal.claims.reading.sweep, {});
      await runJobs();
    };
    await sweep(30);
    expect(fake.calls()).toBe(0);
    await sweep(15);
    expect(fake.calls()).toBe(1);
    expect((await actions(t)).find((row) => row.id.endsWith(':stuck'))).toMatchObject({ claimCount: 1 });
    await sweep(10);
    expect(fake.calls()).toBe(1);
  });
});

describe('claims that resolve themselves', () => {
  type Setup = Awaited<ReturnType<typeof setup>>;
  const merged = { name: 'pr.merged', args: { repo, pr: 24 }, state: 'pending' as const, evidence: [], runs: 0, done: false };

  /** A Slack message with one statement, saved as the claim engine saves it, and a way to record a run of a statement's check. */
  async function said(t: Setup['t'], workspaceId: Setup['workspaceId'], actionId: string) {
    const userId = (await t.run((ctx) => ctx.db.query('users').first()))!._id;
    const at = Date.now();
    await t.run((ctx) => ctx.db.insert('actions', { userId, workspaceId, id: actionId, sessionId: 'session', at, app: 'slack', type: 'message', title: 'Sent a Slack message',
      destination: '#eng', tool: 'mcp__slack__post_message', result: 'ok', content: '#24 is merged.', refs: { channel: 'C111', messageId: `${Math.floor(at / 1000) - 30}.000100` } }));
    // The runs are recorded by hand here, so the engine's own scheduled runs never start.
    const unschedule = () => t.run(async (ctx) => {
      for (const job of await ctx.db.system.query('_scheduled_functions').collect()) if (job.state.kind === 'pending') await ctx.scheduler.cancel(job._id);
    });
    await t.mutation(internal.claims.reading.save, { userId, workspaceId, actionId, statements: [{ quote: '#24 is merged', meaning: '#24 is merged', shareKey: `share-${actionId}`, checks: [merged] }] });
    await unschedule();
    const claim = (id = `${actionId}#0`) => t.run(async (ctx) => (await ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique())!);
    const item = () => t.run(async (ctx) => (await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique())!);
    const record = async (result: { state: 'fails' | 'holds'; since?: number }, id?: string) => {
      const row = await claim(id);
      await t.mutation(internal.claims.checking.record, { claimId: row._id, generation: row.generation, results: [{ index: 0, runs: row.checks[0].runs, result: { ...result, evidence: [] } }] });
      await unschedule();
    };
    return { userId, at, claim, item, record };
  }
  const attention = async (account: Setup['account'], workspaceId: Setup['workspaceId']) =>
    (await account.query(api.inbox.items.list, { workspaceId, attention: true, apps: [], sessions: [], search: '', paginationOpts: { cursor: null, numItems: 20 } })).page.map(({ item }) => item.id);

  it('judges a statement as of Slack’s own time for the message', async () => {
    fixtures(() => []);
    const { t, workspaceId } = await setup();
    const { claim, at } = await said(t, workspaceId, 'timed');
    expect((await claim()).at).toBe((Math.floor(at / 1000) - 30) * 1000);
  });

  it('leaves Needs attention once the claim holds, keeping what was said and never touching reviewed', async () => {
    fixtures(() => []);
    const { t, account, workspaceId } = await setup();
    const { userId, claim, item, record } = await said(t, workspaceId, 'merged-later');
    await record({ state: 'fails' });
    await record({ state: 'fails' });
    expect(await item()).toMatchObject({ claimState: 'false', claimAttention: true });
    expect((await claim()).checks[0].later).toEqual({ runs: 0 });
    expect(await attention(account, workspaceId)).toEqual(['merged-later']);

    vi.advanceTimersByTime(60 * 60_000);
    const mergedAt = Date.now() - 20 * 60_000;
    await record({ state: 'holds', since: mergedAt });
    expect(await claim()).toMatchObject({ state: 'false', resolved: { reason: 'true_now', since: mergedAt, at: expect.any(Number) } });
    const resolved = await item();
    expect(resolved).toMatchObject({ claimState: 'false', claimResolved: { reason: 'true_now', at: expect.any(Number) } });
    expect(resolved.claimAttention).toBeUndefined();
    expect(resolved.reviewed).toBeUndefined();
    expect(await attention(account, workspaceId)).toEqual([]);

    // A new alarm on the same item brings it back, no longer resolved.
    await t.run((ctx) => ctx.db.insert('statements', { userId, workspaceId, id: 'merged-later#1', actionId: 'merged-later', sessionId: 'session', at: Date.now(),
      quote: '#24 is merged', meaning: '#24 is merged', checks: [merged], state: 'checking', shareKey: 'share-second', history: [], generation: 0 }));
    await record({ state: 'fails' }, 'merged-later#1');
    await record({ state: 'fails' }, 'merged-later#1');
    const raised = await item();
    expect(raised).toMatchObject({ claimState: 'false', claimAttention: true });
    expect(raised.claimResolved).toBeUndefined();
  });

  it('takes a claim you marked wrong out of Needs attention, keeps your answer past retention, and lets you change it', async () => {
    fixtures(() => []);
    const { t, account, workspaceId } = await setup();
    const { claim, item, record } = await said(t, workspaceId, 'wrong-alarm');
    await record({ state: 'fails' });
    await expect(account.mutation(api.claims.feedback.rate, { workspaceId, id: 'wrong-alarm#0', right: false })).rejects.toThrow('Only claims that didn’t match');
    vi.advanceTimersByTime(2 * 60_000);
    await record({ state: 'fails' });

    await account.mutation(api.claims.feedback.rate, { workspaceId, id: 'wrong-alarm#0', right: false, reason: 'too_late' });
    expect(await claim()).toMatchObject({ state: 'false', resolved: { reason: 'marked_wrong' } });
    expect(await item()).toMatchObject({ claimState: 'false', claimResolved: { reason: 'marked_wrong' } });
    expect(await attention(account, workspaceId)).toEqual([]);
    expect(await account.query(api.claims.feedback.forAction, { workspaceId, actionId: 'wrong-alarm' }))
      .toEqual([{ statementId: 'wrong-alarm#0', right: false, reason: 'too_late', at: expect.any(Number) }]);
    const [row] = await t.run((ctx) => ctx.db.query('claimFeedback').collect());
    // No message text: the check, the verdict, and how long after the message Reno first looked.
    expect(row).toMatchObject({ check: 'pr.merged', verdict: 'false', right: false, reason: 'too_late', shareKey: 'share-wrong-alarm', actionId: 'wrong-alarm' });
    expect(row.lagMs).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(row)).not.toContain('#24 is merged');

    await account.mutation(api.claims.feedback.rate, { workspaceId, id: 'wrong-alarm#0', right: true });
    expect((await claim()).resolved).toBeUndefined();
    expect(await item()).toMatchObject({ claimAttention: true });
    expect(await attention(account, workspaceId)).toEqual(['wrong-alarm']);
    const [changed] = await t.run((ctx) => ctx.db.query('claimFeedback').collect());
    expect(changed).toMatchObject({ right: true });
    expect(changed.reason).toBeUndefined();

    // Retention removes the item and its claims; the answer stays.
    vi.advanceTimersByTime(activityRetention + 24 * 60 * 60_000);
    await t.mutation(internal.system.maintenance.retention, {});
    expect(await t.run((ctx) => ctx.db.query('statements').collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query('claimFeedback').collect())).toHaveLength(1);
    // Deleting your data takes your answers with it.
    await account.mutation(api.account.data.deleteData, {});
    expect(await t.run((ctx) => ctx.db.query('claimFeedback').collect())).toEqual([]);
  });
});

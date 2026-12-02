import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import agent from '@convex-dev/agent/test';
import schema from '../convex/schema';
import { api, internal } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import { encrypt } from '../convex/model/crypto';
import {
  defaultNodeSettings, defaultSettings, type NodeType, type WorkflowDefinition, type WorkflowEvent, type WorkflowNode,
} from '../packages/core/index';
import { registerWorkflow } from './support/workflow-test';
import { playbooks } from './support/workflow-playbooks';
import { loadModules } from './support/convex-modules';
import { mockModel } from '@convex-dev/agent';
import { builderModel } from '../convex/workflows/builder';

// The first test used to time out under the full suite's load: it paid for loading the whole backend.
const modules = import.meta.glob('../convex/**/*.ts');
beforeAll(() => loadModules(modules), 60_000);

const repo = 'acme/web';
const sha = 'a'.repeat(40);
const commentUrl = `https://github.com/${repo}/pull/42#issuecomment-1001`;
const channel = { kind: 'channel' as const, id: 'C0FIXTURE1', name: '#agent-alerts', team: 'T0FIXTURE' };

type Request = { method: string; path: string; body?: Record<string, unknown> };
type WebhookCall = { url: string; headers: Record<string, string>; body: Record<string, unknown>; raw: string };

/** Fake GitHub, Linear, Slack, Resend, and custom webhook endpoints that record what Reno sent. */
function providers() {
  const slack: Record<string, unknown>[] = [];
  const slackDeletes: { token: string; body: Record<string, unknown> }[] = [];
  const emails: Record<string, unknown>[] = [];
  const github: Request[] = [];
  const linearComments: { issueId: string; body: string }[] = [];
  const webhooks: WebhookCall[] = [];
  const state = {
    slackLimited: 0, ts: 0, ci: 'success' as 'success' | 'failure' | 'in_progress',
    pull: { state: 'open', merged: false, draft: false, node_id: 'PR_kwDO_42', user: { login: 'agent-bot' }, base: { ref: 'main' }, requested_reviewers: [], requested_teams: [] } as Record<string, unknown>,
    pullFiles: ['src/auth/login.ts', 'db/migrations/001.sql'] as string[],
    codeowners: '* @fallback-owner\nsrc/auth/ @alice @acme/security\ndb/migrations/ @dba-lead\n' as string | null,
    sentryEvents: 3,
    commentEditedAt: undefined as string | undefined, commentGone: false, repoHidden: false, slackThreadGone: false,
  };
  const fetch = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    // Slack's form methods (conversations.open) send fields; everything else sends JSON.
    const raw = init?.body === undefined ? undefined : String(init.body);
    const body = raw === undefined ? undefined
      : (raw.startsWith('{') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw))) as Record<string, unknown>;
    if (url.hostname === 'hooks.example.com') {
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, key) => { headers[key.toLowerCase()] = value; });
      webhooks.push({ url: input, headers, body: body!, raw: raw ?? '' });
      return Response.json({ received: true }, { status: 202 });
    }
    if (url.hostname === 'api.linear.app' && url.pathname === '/graphql') {
      const query = String(body?.query ?? '');
      const vars = (body?.variables ?? {}) as Record<string, string>;
      if (query.includes('issue(id:')) {
        if (vars.id === 'MISSING-999') return Response.json({ data: { issue: null } });
        return Response.json({ data: { issue: { id: `lin-uuid-${vars.id}`, identifier: vars.id.toUpperCase() } } });
      }
      if (query.includes('commentCreate')) {
        linearComments.push({ issueId: vars.issueId, body: vars.body });
        return Response.json({ data: { commentCreate: { success: true, comment: { url: `https://linear.app/acme/issue/${vars.issueId}#comment-1` } } } });
      }
    }
    if (url.hostname === 'slack.com') {
      if (url.pathname === '/api/conversations.open') return Response.json({ ok: true, channel: { id: 'D0FIXTURE1' } });
      if (url.pathname === '/api/chat.delete') {
        slackDeletes.push({ token: String(new Headers(init?.headers).get('Authorization')).replace('Bearer ', ''), body: body! });
        return Response.json({ ok: true });
      }
      if (url.pathname === '/api/chat.postMessage') {
        if (state.slackLimited > 0) { state.slackLimited -= 1; return new Response(null, { status: 429, headers: { 'Retry-After': '3' } }); }
        if (state.slackThreadGone && body?.thread_ts) return Response.json({ ok: false, error: 'thread_not_found' });
        slack.push(body!);
        state.ts += 1;
        return Response.json({ ok: true, ts: `1790000000.00000${state.ts}` });
      }
    }
    if (url.hostname === 'api.resend.com') {
      const key = String(new Headers(init?.headers).get('Authorization')).replace('Bearer ', '');
      if (key === 're_revoked') return Response.json({ name: 'validation_error', message: 'API key is invalid' }, { status: 400 });
      // A send-only key, the kind Reno asks for: it can't list domains.
      if (url.pathname === '/domains') return Response.json({ name: 'restricted_api_key', message: 'This API key is restricted to only send emails' }, { status: 401 });
      if (String(body?.from).includes('unverified.dev')) {
        return Response.json({ name: 'validation_error', message: 'The unverified.dev domain is not verified. Please, add and verify your domain.' }, { status: 403 });
      }
      emails.push({ ...body!, key });
      return Response.json({ id: `email-${emails.length}` });
    }
    if (url.hostname === 'api.github.com') {
      const method = init?.method ?? (body ? 'POST' : 'GET');
      github.push({ method, path: url.pathname, body });
      if (url.pathname === '/graphql') {
        if (String(body?.query ?? '').includes('convertPullRequestToDraft')) {
          return Response.json({
            data: { convertPullRequestToDraft: { pullRequest: { id: (body?.variables as { pullRequestId?: string })?.pullRequestId, number: 42, isDraft: true, url: `https://github.com/${repo}/pull/42` } } },
          });
        }
      }
      if (url.pathname === `/repos/${repo}/pulls/42`) {
        if (method === 'PATCH') return Response.json({ ...state.pull, ...body });
        return Response.json({ ...state.pull, html_url: `https://github.com/${repo}/pull/42`, head: { sha, ref: 'fix' } });
      }
      if (url.pathname === `/repos/${repo}/pulls/42/files`) {
        return Response.json(state.pullFiles.map((filename) => ({ filename })));
      }
      if (url.pathname === `/repos/${repo}/pulls/42/requested_reviewers` && method === 'POST') {
        return Response.json({ number: 42, requested_reviewers: body?.reviewers ?? [], requested_teams: body?.team_reviewers ?? [] }, { status: 201 });
      }
      if (url.pathname === `/repos/${repo}/contents/.github/CODEOWNERS`) {
        if (state.codeowners === null) return new Response(null, { status: 404 });
        return Response.json({ encoding: 'base64', content: btoa(state.codeowners) });
      }
      if (url.pathname === `/repos/${repo}/collaborators`) {
        return Response.json([
          { login: 'alice', name: 'Alice Chen', avatar_url: 'https://avatars.githubusercontent.com/u/1', type: 'User' },
          { login: 'dependabot[bot]', type: 'Bot' },
        ]);
      }
      if (url.pathname === '/user') {
        return Response.json({ login: 'owner-me', name: 'Workspace Owner', avatar_url: 'https://avatars.githubusercontent.com/u/2', type: 'User' });
      }
      if (url.pathname === '/search/users') {
        return Response.json({
          items: [
            { login: 'alice', avatar_url: 'https://avatars.githubusercontent.com/u/1', type: 'User' },
            { login: 'alison-dev', avatar_url: 'https://avatars.githubusercontent.com/u/3', type: 'User' },
          ],
        });
      }
      if (url.pathname === '/user/teams') {
        return Response.json([
          { slug: 'security', name: 'Security Team', organization: { login: 'acme' } },
          { slug: 'payments', name: 'Payments', organization: { login: 'acme' } },
        ]);
      }
      if (url.pathname === '/orgs/acme/teams') {
        return Response.json([
          { slug: 'security', name: 'Security Team', organization: { login: 'acme' } },
          { slug: 'platform', name: 'Platform', organization: { login: 'acme' } },
        ]);
      }
      if (url.pathname === '/user/repos') {
        return Response.json([
          { full_name: repo, private: true },
          { full_name: 'acme/api', private: true },
          { full_name: 'acme/docs', private: false },
        ]);
      }
      if (url.pathname === '/search/repositories') {
        return Response.json({
          items: [
            { full_name: 'acme/api', private: true },
            { full_name: 'acme/billing-api', private: true },
          ],
        });
      }
      if (url.pathname === '/user/orgs') {
        return Response.json([
          { login: 'acme', avatar_url: 'https://avatars.githubusercontent.com/u/10' },
          { login: 'acme-labs', avatar_url: 'https://avatars.githubusercontent.com/u/11' },
        ]);
      }
      if (url.pathname.startsWith(`/repos/${repo}/contents/`)) return new Response(null, { status: 404 });
      if (url.pathname === `/repos/${repo}/issues/comments/1001`) {
        if (state.commentGone) return new Response(null, { status: 404 });
        if (method === 'DELETE') return new Response(null, { status: 204 });
        // Undo reads the comment first: unchanged since the agent posted it, unless a test edits it.
        const created = '2026-11-18T11:00:00Z';
        return Response.json({ id: 1001, html_url: commentUrl, created_at: created, updated_at: state.commentEditedAt ?? created });
      }
      if (url.pathname.endsWith('/check-runs')) {
        return Response.json({ check_runs: [{ name: 'test', status: state.ci === 'in_progress' ? 'in_progress' : 'completed', conclusion: state.ci === 'in_progress' ? null : state.ci }] });
      }
      if (url.pathname.endsWith('/status')) return Response.json({ statuses: [] });
      if (url.pathname === `/repos/${repo}/issues/42/comments`) return Response.json({ html_url: `${commentUrl.replace('1001', '2002')}` }, { status: 201 });
      if (url.pathname === `/repos/${repo}`) return state.repoHidden ? new Response(null, { status: 404 }) : Response.json({ full_name: repo, default_branch: 'main' });
      if (url.pathname === `/repos/${repo}/compare/main...fix-login`) return Response.json({ status: 'ahead', ahead_by: 2 });
      if (url.pathname === `/repos/${repo}/compare/main...gone`) return new Response(null, { status: 404 });
    }
    if (url.hostname === 'us.sentry.io') {
      if (url.pathname === '/api/0/organizations/acme/shortids/WEB-2/') {
        return Response.json({ organizationSlug: 'acme', groupId: '2', group: { id: '2', shortId: 'WEB-2', status: 'resolved' } });
      }
      if (url.pathname === '/api/0/organizations/acme/issues/2/events/') {
        // A minute before the end of the window Reno asked for, so the events count however far fake time has moved.
        const at = new Date(Date.parse(url.searchParams.get('end') ?? '') - 60_000).toISOString();
        return Response.json(Array.from({ length: state.sentryEvents }, (_, n) => ({ eventID: (n + 1).toString(16).padStart(32, '0'), groupID: '2', dateCreated: at })));
      }
    }
    throw new Error(`Unexpected request ${init?.method ?? 'GET'} ${url}`);
  });
  vi.stubGlobal('fetch', fetch);
  return { slack, slackDeletes, emails, github, linearComments, webhooks, state, fetch };
}

const node = (id: string, type: NodeType, settings: object = {}, x = 0, y = 0) =>
  ({ id, type, position: { x, y }, settings: { ...defaultNodeSettings(type), ...settings } }) as WorkflowNode;
/** A workflow whose steps run one after the other. `ports` names the output each connection leaves from. */
function line(steps: WorkflowNode[], ports: Record<string, string> = {}): WorkflowDefinition {
  const nodes = steps.map((step, index) => ({ ...step, position: { x: index * 260, y: step.position.y } }));
  return { version: 1, nodes, edges: nodes.slice(1).map((step, index) => ({ id: `e${index}`, source: nodes[index].id, sourceHandle: ports[step.id] ?? 'main', target: step.id })) };
}

async function setup() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-18T12:00:00Z'));
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  vi.stubEnv('SITE_URL', 'https://reno.example.com');
  vi.stubEnv('AUTH_RESEND_KEY', 're_fixture');
  vi.stubEnv('RENO_AUTH_FROM', 'Reno <reno@example.com>');
  const fake = providers();
  const t = convexTest(schema, modules);
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  registerWorkflow(t);
  agent.register(t);
  const { user, other, machineId } = await t.run(async (ctx) => ({
    user: await ctx.db.insert('users', { name: 'Sample Person', email: 'sample@example.com' }),
    other: await ctx.db.insert('users', { name: 'Other Person', email: 'other@example.com' }),
    machineId: await ctx.db.insert('machines', { userId: '', label: 'Laptop', tokenHash: 'test-hash', createdAt: Date.now() }),
  }));
  await t.run((ctx) => ctx.db.patch('machines', machineId, { userId: user }));
  const account = t.withIdentity({ subject: user });
  const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Acme' });
  const scope = { userId: user, workspaceId };
  const folderId = await account.mutation(api.capture.folders.link, { workspaceId, machineId, path: '/work/acme' });
  const before = await t.mutation(internal.capture.folders.sync, { tokenHash: 'test-hash', checks: [] });
  const routes = await t.mutation(internal.capture.folders.sync, { tokenHash: 'test-hash', revision: before?.revision, checks: [{ id: folderId, status: 'linked' }] });
  const route = { tokenHash: 'test-hash', folderLinkId: folderId, folderRevision: routes!.revision };
  const linkedAt = (await t.run((ctx) => ctx.db.get('folderLinks', folderId)))!.createdAt;

  /** Lets `seconds` of real time pass, one second at a time. */
  const settle = async (seconds = 20) => {
    for (let second = 0; second < seconds; second += 1) {
      vi.advanceTimersByTime(1_000);
      await t.finishInProgressScheduledFunctions();
    }
  };
  // Steps hop through the engine's work pool, so a run that polls (CI, a re-check) takes many scheduled functions.
  const runAll = () => t.finishAllScheduledFunctions(vi.runAllTimers, 2_000);
  const connect = async (provider: 'slack' | 'github' | 'linear' | 'sentry', fields: object = {}) => t.run(async (ctx) =>
    ctx.db.insert('integrations', { userId: user, workspaceId, provider, encryptedToken: await encrypt(`${provider}-fixture-token`), team: provider === 'slack' ? 'T0FIXTURE' : undefined, ...fields }));
  const workflow = async (definition: WorkflowDefinition, { enabled = true, name = 'Fixture workflow' } = {}) => {
    const id = await account.mutation(api.workflows.manage.create, { workspaceId });
    await account.mutation(api.workflows.manage.save, { workspaceId, id, revision: 1, name, definition });
    if (enabled) await account.mutation(api.workflows.manage.setEnabled, { workspaceId, id, enabled: true });
    return id;
  };
  const capture = (id: string, fields: Record<string, unknown>) => t.mutation(internal.capture.ingest.ingest, {
    ...route, capture: { id, sessionId: 'session-1', at: Math.max(linkedAt + 1, Date.now()), kind: 'tool', refs: {}, ...fields } as never,
  });
  const action = (id: string, fields: Record<string, unknown> = {}) => t.run((ctx) => ctx.db.insert('actions', {
    userId: user, workspaceId, id, sessionId: 'session-1', at: Date.now(), app: 'github', type: 'add_issue_comment', title: 'Commented on a pull request',
    destination: `PR #42`, tool: 'mcp__github__add_issue_comment', result: 'ok', content: '#42 is merged and live.',
    refs: { repo, pr: 42, url: commentUrl }, ...fields,
  }));
  const dispatch = (event: WorkflowEvent) => t.mutation(internal.workflows.dispatch.dispatch, { ...scope, event });
  const runs = async (workflowId: Id<'workflows'>) =>
    (await account.query(api.workflows.runs.list, { workspaceId, workflowId, paginationOpts: { cursor: null, numItems: 20 } })).page;
  const item = (id: string) => t.run(async (ctx) => ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', id)).unique());

  /** A statement Reno checked and confirmed false, through the claim engine's own two runs. */
  async function falseClaim(actionId: string, { quote = '#42 is merged', share = `share-${actionId}`, about = repo } = {}) {
    const claimId = await t.run((ctx) => ctx.db.insert('statements', {
      userId: user, workspaceId, id: `${actionId}#0`, actionId, sessionId: 'session-1', at: Date.now(), quote, meaning: quote,
      checks: [{ name: 'pr.merged', args: { repo: about, pr: 42 }, state: 'pending', evidence: [], runs: 0, done: false }],
      state: 'checking', shareKey: share, history: [], generation: 0,
    }));
    const fails = (runs: number) => ({ index: 0, runs, result: { state: 'fails' as const, note: '#42 is open.', evidence: [{ label: 'Pull request', value: '#42 is open', at: Date.now() }] } });
    await t.mutation(internal.claims.checking.record, { claimId, generation: 0, results: [fails(0)] });
    await t.mutation(internal.claims.checking.record, { claimId, generation: 1, results: [fails(1)] });
    return claimId;
  }
  /** A workflow from a template, with its blanks filled by `fill`, turned on. */
  /** A workflow from a template, or from a playbook that used to be one, with its blanks filled in and turned on. */
  const fromTemplate = async (template: string, fill: (step: WorkflowNode) => object | undefined) => {
    const playbook = playbooks[template];
    const id = await account.mutation(api.workflows.manage.create, { workspaceId, timeZone: 'UTC', ...(playbook ? {} : { template }) });
    const saved = (await account.query(api.workflows.manage.get, { workspaceId, id }))!;
    const start = (playbook?.build() ?? saved.definition) as WorkflowDefinition;
    const definition = { ...start, nodes: start.nodes.map((step) => ({ ...step, settings: { ...step.settings, ...fill(step) } })) as WorkflowNode[] };
    await account.mutation(api.workflows.manage.save, { workspaceId, id, revision: saved.revision, name: playbook?.name ?? saved.name, definition });
    await account.mutation(api.workflows.manage.setEnabled, { workspaceId, id, enabled: true });
    return id;
  };
  return { t, fake, user, other, account, workspaceId, scope, settle, runAll, connect, workflow, capture, action, dispatch, runs, item, falseClaim, fromTemplate };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('triggers', () => {
  it('runs on captured actions that match the trigger, and on failed writes', async () => {
    const { capture, workflow, runAll, runs, t } = await setup();
    const forcePush = await workflow(line([node('t', 'trigger.action', { categories: ['github_force_push'] }), node('m', 'act.mark')]));
    const failures = await workflow(line([node('t', 'trigger.write_failed'), node('m', 'act.mark')]));
    await capture('push', { tool: 'Bash', command: 'git push origin main', result: 'ok' });
    await capture('force', { tool: 'Bash', command: 'git push --force', result: 'ok' });
    await capture('failed', { tool: 'Bash', command: 'git push origin main', result: 'error', error: 'rejected' });
    await runAll();
    expect((await runs(forcePush)).map(({ title, status }) => [title, status])).toEqual([['Force-pushed a branch', 'succeeded']]);
    expect((await runs(failures)).map(({ status }) => status)).toEqual(['succeeded']);
    const flagged = (await t.run((ctx) => ctx.db.query('actions').collect())).filter((row) => row.workflowFlag);
    expect(flagged.map(({ type, result }) => [type, result]).sort()).toEqual([['force_push', 'ok'], ['push', 'error']]);
  });

  it('runs when a claim is confirmed false, and again only if it later stops holding', async () => {
    const { workflow, action, falseClaim, runAll, runs, t, user, workspaceId } = await setup();
    const id = await workflow(line([node('t', 'trigger.claim_false'), node('m', 'act.mark')]));
    const broke = await workflow(line([node('t', 'trigger.claim_broke'), node('m', 'act.mark')]));
    await action('comment');
    await falseClaim('comment');
    await runAll();
    expect(await runs(id)).toHaveLength(1);
    expect(await runs(broke)).toHaveLength(0);
    // The first run of the claim engine only suspects the failure: nothing runs until the second confirms it.
    const suspected = await t.run((ctx) => ctx.db.insert('statements', {
      userId: user, workspaceId, id: 'comment#1', actionId: 'comment', sessionId: 'session-1', at: Date.now(), quote: 'CI is green', meaning: 'CI is green',
      checks: [{ name: 'pr.ci_passed', args: { repo, pr: 42 }, state: 'pending', evidence: [], runs: 0, done: false }],
      state: 'checking', shareKey: 'ci', history: [], generation: 0,
    }));
    await t.mutation(internal.claims.checking.record, { claimId: suspected, generation: 0, results: [{ index: 0, runs: 0, result: { state: 'fails', evidence: [] } }] });
    await runAll();
    expect(await runs(id)).toHaveLength(1);
  });

  it('runs for claims Reno couldn’t check, for Sentry errors that came back, and when a session ends', async () => {
    const { t, user, workspaceId, workflow, action, capture, runAll, runs, connect } = await setup();
    const unsure = await workflow(line([node('t', 'trigger.claim_unsure', { states: ['cant_tell'] }), node('m', 'act.mark')]));
    const sentry = await workflow(line([node('t', 'trigger.sentry_returned'), node('m', 'act.mark')]));
    const sessions = await workflow(line([node('t', 'trigger.session_ended'), node('m', 'act.email')]));
    await action('message');
    await t.mutation(internal.claims.reading.save, { userId: user, workspaceId, actionId: 'message', statements: [
      { quote: '#42 is merged', meaning: 'Merged', shareKey: 'merged', checks: [{ name: 'pr.merged', args: { repo, pr: 42 }, state: 'unavailable', unavailable: 'not_connected', evidence: [], runs: 0, done: true }] },
      // Nothing could ever check this one, so it starts no workflow.
      { quote: 'The sign-in page shows an error', meaning: 'Saw an error', shareKey: 'seen', checks: [{ name: 'unsupported', args: { what: 'what the agent saw' }, state: 'unavailable', unavailable: 'unsupported', evidence: [], runs: 0, done: true }] },
    ] });
    const connection = await connect('sentry', { sentry: { organization: 'acme', region: 'us' } });
    const resolved = await action('resolved', { app: 'sentry', type: 'issue_resolve', title: 'Resolved a Sentry issue', refs: { issue: 'WEB-2' } });
    const outcome = { checkedAt: Date.now(), events: 3, capped: false, url: 'https://acme.sentry.io/issues/2/', issueStatus: 'unresolved' as const };
    const encryptedToken = (await t.run((ctx) => ctx.db.get('integrations', connection)))!.encryptedToken;
    await t.mutation(internal.integrations.sentry.saveCheck, { id: 'resolved', connectionId: connection, encryptedToken, outcome });
    await t.mutation(internal.integrations.sentry.saveCheck, { id: 'resolved', connectionId: connection, encryptedToken, outcome: { ...outcome, events: 5, checkedAt: Date.now() + 1 } });
    expect(resolved).toBeDefined();
    await capture('ended', { kind: 'end' });
    await runAll();
    expect(await runs(unsure)).toHaveLength(1);
    expect(await runs(sentry)).toHaveLength(1);
    expect((await runs(sessions)).map(({ title }) => title)).toEqual(['Session ended']);
  });

  it('runs a schedule at its time, then schedules the next run', async () => {
    const { workflow, runs, fake, connect, t, settle } = await setup();
    await connect('slack');
    const id = await workflow(line([node('t', 'trigger.schedule', { frequency: 'daily', time: '09:00', timeZone: 'UTC' }), node('s', 'act.slack', { to: channel })]));
    const first = (await t.run((ctx) => ctx.db.get('workflows', id)))!.schedule;
    expect(first?.at).toBe(Date.parse('2026-11-19T09:00:00Z'));
    // Each run schedules the next, so time moves to just after 09:00 rather than through every future run.
    vi.advanceTimersByTime(Date.parse('2026-11-19T09:00:01Z') - Date.now());
    await t.finishInProgressScheduledFunctions();
    await settle(60);
    expect((await runs(id)).map(({ title }) => title)).toEqual(['Scheduled run']);
    expect(String(fake.slack[0].text)).toContain('Acme · Digest for the last 24 hours');
    expect((await t.run((ctx) => ctx.db.get('workflows', id)))!.schedule?.at).toBe(Date.parse('2026-11-20T09:00:00Z'));
  });
});

describe('the runner', () => {
  it('waits, survives edits to the workflow, and runs the steps the run started with', async () => {
    const { workflow, action, dispatch, settle, runAll, runs, item, account, workspaceId } = await setup();
    const id = await workflow(line([node('t', 'trigger.action'), node('w', 'logic.wait', { amount: 1, unit: 'hours' }), node('m', 'act.mark')]));
    await action('later');
    await dispatch({ type: 'action', actionId: 'later' });
    await settle();
    const [run] = await runs(id);
    expect(run.status).toBe('running');
    expect((await account.query(api.workflows.runs.detail, { workspaceId, runId: run.id }))!.steps).toMatchObject([{ nodeId: 'w', status: 'waiting' }]);
    // Editing the workflow while the run waits changes only later runs.
    const saved = (await account.query(api.workflows.manage.get, { workspaceId, id }))!;
    await account.mutation(api.workflows.manage.save, { workspaceId, id, revision: saved.revision, name: saved.name,
      definition: line([node('t', 'trigger.action'), node('w', 'logic.wait', { amount: 1, unit: 'hours' }), node('m', 'act.mark', { as: 'reviewed' })]) });
    expect((await item('later'))?.workflowFlag).toBeUndefined();
    await runAll();
    expect((await item('later'))?.workflowFlag).toMatchObject({ name: 'Fixture workflow' });
    const detail = await account.query(api.workflows.runs.detail, { workspaceId, runId: run.id });
    expect(detail?.run.status).toBe('succeeded');
    expect(detail?.steps.map(({ nodeId, status, summary }) => [nodeId, status, summary])).toEqual([
      ['w', 'done', 'Waited.'], ['m', 'done', 'Put it in Needs attention.'],
    ]);
  });

  it('takes one branch of an If, stops at a Filter that doesn’t match, and runs a step once when branches meet', async () => {
    const { workflow, action, dispatch, runAll, item, runs, account, workspaceId } = await setup();
    const definition: WorkflowDefinition = { version: 1, nodes: [
      node('t', 'trigger.action', {}, 0, 0),
      node('if', 'logic.if', { condition: { match: 'all', rules: [{ field: 'repository', op: 'is', values: [repo] }] } }, 200, 0),
      node('yes', 'act.mark', { as: 'attention' }, 400, 0),
      node('no', 'act.email', {}, 400, 200),
      node('stop', 'logic.filter', { condition: { match: 'all', rules: [{ field: 'app', op: 'is', values: ['slack'] }] } }, 600, 0),
      node('never', 'act.email', {}, 800, 0),
    ], edges: [
      { id: 'a', source: 't', sourceHandle: 'main', target: 'if' }, { id: 'b', source: 'if', sourceHandle: 'true', target: 'yes' },
      { id: 'c', source: 'if', sourceHandle: 'false', target: 'no' }, { id: 'd', source: 'yes', sourceHandle: 'main', target: 'stop' },
      { id: 'e', source: 'no', sourceHandle: 'main', target: 'stop' }, { id: 'f', source: 'stop', sourceHandle: 'main', target: 'never' },
    ] };
    const id = await workflow(definition);
    await action('branching');
    await dispatch({ type: 'action', actionId: 'branching' });
    await runAll();
    expect((await item('branching'))?.workflowFlag).toBeDefined();
    const [run] = await runs(id);
    const detail = await account.query(api.workflows.runs.detail, { workspaceId, runId: run.id });
    expect(detail?.steps.map(({ nodeId, status, ports }) => [nodeId, status, ports])).toEqual([
      ['if', 'done', ['true']], ['yes', 'done', ['main']], ['stop', 'done', []],
    ]);
  });
});

describe('steps', () => {
  it('sends Slack once per event, waits out quiet hours, retries a rate limit, and replies in the item’s thread', async () => {
    const { workflow, connect, action, dispatch, settle, runAll, fake, account, workspaceId, falseClaim } = await setup();
    await connect('slack');
    await workflow(line([node('t', 'trigger.action'), node('s', 'act.slack', { to: channel, note: 'From the fixture workflow' })]));
    await workflow(line([node('t', 'trigger.claim_false'), node('s', 'act.slack', { to: channel, quietHours: 'send' })]));
    await account.mutation(api.workspaces.settings.update, { workspaceId, value: { quietStart: '11:00', quietEnd: '13:00', timeZone: 'UTC' } });
    await action('comment');
    await dispatch({ type: 'action', actionId: 'comment' });
    await dispatch({ type: 'action', actionId: 'comment' });
    await settle(60);
    expect(fake.slack).toHaveLength(0);
    fake.state.slackLimited = 1;
    await runAll();
    expect(fake.slack).toHaveLength(1);
    expect(fake.slack[0]).toMatchObject({ channel: 'C0FIXTURE1' });
    expect(String(fake.slack[0].text)).toContain('From the fixture workflow\nAcme · Commented on a pull request');
    expect(JSON.stringify(fake.slack[0].blocks)).toContain(commentUrl);
    // Claim alerts were set to send during quiet hours, as a reply under the item's alert.
    vi.setSystemTime(Date.parse('2026-11-19T12:00:00Z'));
    await falseClaim('comment');
    await settle(30);
    expect(fake.slack).toHaveLength(2);
    expect(fake.slack[1]).toMatchObject({ channel: 'C0FIXTURE1', thread_ts: '1790000000.000001' });
    // The workspace has a time zone (set with its quiet hours), so the correction says when the message was posted, on
    // the person's 24-hour clock.
    expect(String(fake.slack[1].text)).toContain('Suggested correction: Correction: #42 wasn’t merged when this was posted (12:00).');
  });

  it('emails the account owner, and fails clearly when Slack isn’t connected', async () => {
    const { workflow, action, dispatch, runAll, fake, runs, account, workspaceId } = await setup();
    const id = await workflow(line([node('t', 'trigger.action'), node('e', 'act.email'), node('s', 'act.slack', { to: channel })]), { enabled: false });
    await expect(account.mutation(api.workflows.manage.setEnabled, { workspaceId, id, enabled: true })).rejects.toThrow('Fix this problem first: Connect Slack to use this.');
    await action('emailed');
    const workflowId = await account.mutation(api.workflows.manage.create, { workspaceId });
    await account.mutation(api.workflows.manage.save, { workspaceId, id: workflowId, revision: 1, name: 'Email', definition: line([node('t', 'trigger.action'), node('e', 'act.email')]) });
    await account.mutation(api.workflows.manage.setEnabled, { workspaceId, id: workflowId, enabled: true });
    await dispatch({ type: 'action', actionId: 'emailed' });
    await runAll();
    expect(fake.emails).toMatchObject([{ to: ['sample@example.com'], subject: 'Acme · New agent action' }]);
    expect(String(fake.emails[0].text)).toContain('Commented on a pull request');
    expect((await runs(workflowId))[0].status).toBe('succeeded');
  });

  it('sends from the workspace’s own Email connection, after a test email proves the sender', async () => {
    const { t, workflow, action, dispatch, runAll, fake, runs, account, workspaceId } = await setup();
    vi.stubEnv('AUTH_RESEND_KEY', '');
    const blocked = await workflow(line([node('t', 'trigger.action'), node('e', 'act.email')]), { enabled: false });
    await expect(account.mutation(api.workflows.manage.setEnabled, { workspaceId, id: blocked, enabled: true })).rejects.toThrow('Connect Email to use this.');

    const connect = (token: string, sender: string) => account.action(api.integrations.connections.connect, { workspaceId, provider: 'email', token, sender });
    await expect(connect('re_workspace_key', 'not an address')).rejects.toThrow('Enter a sender such as reno@acme.dev or Reno <reno@acme.dev>.');
    await expect(connect('re_revoked', 'Reno <reno@acme.dev>')).rejects.toThrow('Resend didn’t accept the API key.');
    await expect(connect('re_workspace_key', 'Reno <reno@unverified.dev>')).rejects.toThrow('Resend didn’t send the test email: The unverified.dev domain is not verified. Please, add and verify your domain.');
    expect(await t.run((ctx) => ctx.db.query('integrations').collect())).toEqual([]);

    await connect('re_workspace_key', 'Reno <reno@acme.dev>');
    expect(fake.emails).toMatchObject([{ to: ['sample@example.com'], from: 'Reno <reno@acme.dev>', key: 're_workspace_key', subject: 'Reno can send email' }]);
    expect((await account.query(api.workspaces.manage.snapshot, { workspaceId }))!.integrations.find(({ provider }) => provider === 'email'))
      .toMatchObject({ connected: true, sender: 'Reno <reno@acme.dev>' });

    await account.mutation(api.workflows.manage.setEnabled, { workspaceId, id: blocked, enabled: true });
    await action('emailed');
    await dispatch({ type: 'action', actionId: 'emailed' });
    await runAll();
    expect(fake.emails[1]).toMatchObject({ to: ['sample@example.com'], from: 'Reno <reno@acme.dev>', key: 're_workspace_key', subject: 'Acme · New agent action' });
    expect((await runs(blocked))[0].status).toBe('succeeded');
  });

  it('shows a refused email on the Email connection, and falls back to the server’s sender without one', async () => {
    const { t, user, workflow, action, dispatch, runAll, fake, runs, account, workspaceId } = await setup();
    const id = await workflow(line([node('t', 'trigger.action'), node('e', 'act.email')]));
    await action('server');
    await dispatch({ type: 'action', actionId: 'server' });
    await runAll();
    expect(fake.emails).toMatchObject([{ from: 'Reno <reno@example.com>', key: 're_fixture' }]);

    // The domain was verified when connecting, and removed from Resend later.
    const connection = await t.run(async (ctx) => ctx.db.insert('integrations', {
      userId: user, workspaceId, provider: 'email', encryptedToken: await encrypt('re_workspace_key'), sender: 'Reno <reno@unverified.dev>', lastSyncAt: Date.now(),
    }));
    await action('refused');
    await dispatch({ type: 'action', actionId: 'refused' });
    await runAll();
    const failure = 'Resend didn’t send the email: The unverified.dev domain is not verified. Please, add and verify your domain. Check the Email connection in Settings → Integrations.';
    expect((await runs(id)).find(({ actionId }) => actionId === 'refused')).toMatchObject({ status: 'failed' });
    expect((await t.run((ctx) => ctx.db.get('integrations', connection)))!.error).toBe(failure);
    expect(fake.emails).toHaveLength(1);

    await account.mutation(api.integrations.connections.disconnect, { workspaceId, provider: 'email' });
    await action('again');
    await dispatch({ type: 'action', actionId: 'again' });
    await runAll();
    expect(fake.emails[1]).toMatchObject({ from: 'Reno <reno@example.com>', key: 're_fixture' });
  });

  it('marks items for review without hiding problems Reno found', async () => {
    const { workflow, action, dispatch, runAll, item, runs, account, workspaceId } = await setup();
    const id = await workflow(line([node('t', 'trigger.action'), node('m', 'act.mark', { as: 'reviewed' })]));
    await action('safe');
    await action('broken', { result: 'error', error: 'rejected' });
    await dispatch({ type: 'action', actionId: 'safe' });
    await dispatch({ type: 'action', actionId: 'broken' });
    await runAll();
    expect((await item('safe'))?.reviewed).toBe(true);
    expect((await item('broken'))?.reviewed).toBeUndefined();
    const broken = (await runs(id)).find(({ actionId }) => actionId === 'broken')!;
    expect((await account.query(api.workflows.runs.detail, { workspaceId, runId: broken.id }))?.steps[0])
      .toMatchObject({ status: 'skipped', summary: 'Left in Needs attention: The tool call returned an error.' });
  });

  it('checks CI and continues on the branch that matches, with “Can’t tell” when CI never settles', async () => {
    const { workflow, connect, action, dispatch, runAll, item, fake } = await setup();
    await connect('github');
    await workflow(line([node('t', 'trigger.action'), node('ci', 'ev.ci', { waitForResult: true }), node('m', 'act.mark')], { m: 'failed' }));
    fake.state.ci = 'failure';
    await action('failing');
    await dispatch({ type: 'action', actionId: 'failing' });
    await runAll();
    expect((await item('failing'))?.workflowFlag).toBeDefined();
    fake.state.ci = 'in_progress';
    await action('running');
    await dispatch({ type: 'action', actionId: 'running' });
    await runAll();
    expect((await item('running'))?.workflowFlag).toBeUndefined();
    expect(fake.github.filter(({ path }) => path.endsWith('/check-runs')).length).toBeGreaterThan(10);
  });

  it('checks a pull request, a branch and Sentry, and says “Can’t tell” when it can’t be sure', async () => {
    const { workflow, connect, action, dispatch, runAll, runs, account, workspaceId, t, user, fake } = await setup();
    await connect('github');
    await connect('sentry', { sentry: { organization: 'acme', region: 'us' } });
    const pullFlow = await workflow(line([node('t', 'trigger.action', { apps: ['github'] }), node('p', 'ev.pull_request')]));
    const branchFlow = await workflow(line([node('t', 'trigger.action', { apps: ['github'] }), node('b', 'ev.branch')]));
    const sentryFlow = await workflow(line([node('t', 'trigger.action', { apps: ['sentry'] }), node('s', 'ev.sentry', { threshold: 2, window: 'last_hour' })]));
    await t.run(async (ctx) => {
      for (const [id, branch] of [['session-1', 'fix-login'], ['session-2', 'gone'], ['session-3', 'main']]) {
        await ctx.db.insert('sessions', { userId: user, workspaceId, id, repo, branch, startedAt: Date.now() });
      }
    });
    const results = async (workflowId: Id<'workflows'>) => {
      const found = await Promise.all((await runs(workflowId)).map(async ({ id, actionId }) => {
        const [step] = (await account.query(api.workflows.runs.detail, { workspaceId, runId: id }))!.steps;
        return [actionId, step.ports, step.summary];
      }));
      return found.sort(([a], [b]) => String(a).localeCompare(String(b)));
    };
    await action('open', { sessionId: 'session-1' });
    await dispatch({ type: 'action', actionId: 'open' });
    await runAll();
    fake.state.pull = { state: 'closed', merged: true };
    await action('merged', { sessionId: 'session-2' });
    await action('main', { sessionId: 'session-3', refs: { repo, url: commentUrl } });
    await action('sentry', { app: 'sentry', type: 'issue_resolve', title: 'Resolved a Sentry issue', refs: { issue: 'web-2' } });
    await action('elsewhere', { app: 'sentry', type: 'issue_resolve', title: 'Resolved a Sentry issue', refs: { issue: 'WEB-2', sentryOrganization: 'other' } });
    for (const actionId of ['merged', 'main', 'sentry', 'elsewhere']) await dispatch({ type: 'action', actionId });
    await runAll();
    // "main" has no pull request number of its own: Reno finds #42 from the comment's link.
    expect(await results(pullFlow)).toEqual([
      ['main', ['merged'], '#42 is merged.'], ['merged', ['merged'], '#42 is merged.'], ['open', ['open'], '#42 is open.'],
    ]);
    expect(await results(branchFlow)).toEqual([
      ['main', ['merged'], 'main is the default branch.'],
      ['merged', ['unknown'], 'gone isn’t on GitHub. It may have been deleted, so Reno can’t compare it.'],
      ['open', ['unmerged'], 'fix-login has 2 commits that aren’t in main.'],
    ]);
    expect(await results(sentryFlow)).toEqual([
      ['elsewhere', ['unknown'], 'The issue belongs to a different Sentry organization.'],
      ['sentry', ['above'], 'Sentry WEB-2 had 3 events.'],
    ]);
  });
});

describe('safety rules', () => {
  const undoFlow = (settings: object = {}) => line([
    node('t', 'trigger.claim_false', { alsoWhenItBreaks: false }),
    node('u', 'act.undo', { optIn: true, cancelMinutes: 10, ...settings }),
    node('s', 'act.slack', { to: channel, quietHours: 'send' }),
  ]);

  it('deletes a wrong comment only after the cancel window, then says what it removed and keeps its text', async () => {
    const { workflow, connect, action, falseClaim, settle, runAll, fake, item, runs, account, workspaceId } = await setup();
    await connect('github');
    await connect('slack');
    const id = await workflow(undoFlow());
    await action('wrong');
    await falseClaim('wrong');
    await settle(60);
    const [run] = await runs(id);
    expect(run.waiting).toMatchObject([{ kind: 'undo', state: 'waiting', actionId: 'wrong', label: 'Delete comment: Commented on a pull request · PR #42' }]);
    expect(await account.query(api.workflows.runs.pending, { workspaceId, actionId: 'wrong' })).toHaveLength(1);
    expect(fake.github.some(({ method }) => method === 'DELETE')).toBe(false);
    await runAll();
    expect(fake.github.filter(({ method }) => method === 'DELETE').map(({ path }) => path)).toEqual([`/repos/${repo}/issues/comments/1001`]);
    // It looked at #42 and at the comment before deleting, and the record says a workflow did it.
    expect(fake.github.filter(({ method }) => method === 'GET').map(({ path }) => path)).toEqual(expect.arrayContaining([`/repos/${repo}/pulls/42`, `/repos/${repo}/issues/comments/1001`]));
    expect((await item('wrong'))?.undone).toMatchObject({ at: expect.any(Number), by: 'workflow', runId: run.id });
    expect((await item('wrong'))?.undoLease).toBeUndefined();
    expect(String(fake.slack.at(-1)?.text)).toContain('What Reno did: Comment deleted: Commented on a pull request · PR #42');
    const detail = await account.query(api.workflows.runs.detail, { workspaceId, runId: run.id });
    expect(detail?.run.changes).toMatchObject([{ kind: 'undo', restore: { kind: 'copy', text: '#42 is merged and live.' } }]);
    expect(await account.query(api.workflows.runs.pending, { workspaceId })).toEqual([]);
  });

  it('leaves a comment in place when someone edited it since, or when GitHub can’t show where it was', async () => {
    const { workflow, connect, action, falseClaim, settle, runAll, fake, item, runs, account, workspaceId } = await setup();
    await connect('github');
    const id = await workflow(line([node('t', 'trigger.claim_false', { alsoWhenItBreaks: false }), node('u', 'act.undo', { optIn: true, cancelMinutes: 10 })]));
    const steps = async (actionId: string) => {
      const run = (await runs(id)).find((row) => row.actionId === actionId)!;
      return (await account.query(api.workflows.runs.detail, { workspaceId, runId: run.id }))!.steps.map(({ status, summary }) => [status, summary]);
    };
    await action('edited');
    await falseClaim('edited');
    await settle(60);
    // A teammate edits the comment during the cancel window: deleting it would delete their edit too.
    fake.state.commentEditedAt = '2026-11-18T12:05:00Z';
    await runAll();
    expect(fake.github.some(({ method }) => method === 'DELETE')).toBe(false);
    expect(await steps('edited')).toEqual([['skipped', 'Someone edited this comment after the agent posted it (12:05 UTC), so Reno left it in place.']]);
    expect((await item('edited'))?.undone).toBeUndefined();

    // Not found, in a repository the connection can't see any more: that's no proof it was deleted.
    fake.state.commentGone = true;
    fake.state.repoHidden = true;
    await action('hidden');
    await falseClaim('hidden', { share: 'share-hidden' });
    await runAll();
    expect(await steps('hidden')).toEqual([['failed', 'The GitHub connection can’t see acme/web anymore, so nothing was deleted. Reconnect GitHub.']]);
    expect((await item('hidden'))?.undone).toBeUndefined();
  });

  it('checks the claim at GitHub again when the window ends, and leaves one that holds now alone', async () => {
    const { workflow, connect, action, falseClaim, settle, runAll, fake, item, runs, account, workspaceId, t, user } = await setup();
    await connect('github');
    const id = await workflow(line([node('t', 'trigger.claim_false'), node('c', 'act.correction', { optIn: true, cancelMinutes: 2 })]));
    await action('merged');
    await falseClaim('merged');
    await settle(60);
    // #42 merges during the cancel window. Reno's own record still says it didn't match: only GitHub knows. Time moves
    // only to the end of the window, well before the claim engine's own later look an hour on.
    fake.state.pull = { state: 'closed', merged: true, merged_at: '2026-11-18T12:01:30Z', merged_by: { login: 'dev' } };
    await settle(120);
    expect(fake.github.filter(({ method }) => method === 'POST')).toEqual([]);
    const [run] = await runs(id);
    expect((await account.query(api.workflows.runs.detail, { workspaceId, runId: run.id }))!.steps.map(({ status, summary }) => [status, summary]))
      .toEqual([['skipped', 'It’s true now (#42 merged at 12:01 UTC). Reno left it alone.']]);
    // It resolved: out of Needs attention, with the "as said" result kept.
    expect(await item('merged')).toMatchObject({ claimState: 'false', claimResolved: { reason: 'true_now' } });
    expect((await item('merged'))?.claimAttention).toBeUndefined();
    const claim = await t.run((ctx) => ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', 'merged#0')).unique());
    expect(claim).toMatchObject({ state: 'false', resolved: { reason: 'true_now', since: Date.parse('2026-11-18T12:01:30Z') } });
    await runAll();
    expect(fake.github.filter(({ method }) => method === 'POST')).toEqual([]);
  });

  it('leaves the claim alone when it can’t check it again, and skips a claim that already resolved', async () => {
    const { workflow, connect, action, falseClaim, settle, runAll, fake, runs, account, workspaceId, t, user } = await setup();
    await connect('slack');
    const github = await connect('github');
    const id = await workflow(line([node('t', 'trigger.claim_false'), node('c', 'act.correction', { optIn: true, cancelMinutes: 5 })]));
    const steps = async (actionId: string) => {
      const run = (await runs(id)).find((row) => row.actionId === actionId)!;
      return (await account.query(api.workflows.runs.detail, { workspaceId, runId: run.id }))!.steps.map(({ status, summary }) => [status, summary]);
    };
    const sent = { app: 'slack', type: 'message', title: 'Sent a Slack message', destination: '#eng', tool: 'mcp__slack__send_message',
      refs: { channel: 'C0FIXTURE2', messageId: '1790000000.000100' }, content: '#42 is merged.' };
    await action('unchecked', sent);
    await falseClaim('unchecked');
    await settle(60);
    // GitHub is disconnected during the window: the correction goes in Slack, but the claim is about GitHub.
    await t.run((ctx) => ctx.db.delete('integrations', github));
    await runAll();
    expect(fake.slack).toEqual([]);
    expect(await steps('unchecked')).toEqual([['skipped', 'Reno couldn’t check the claim again, so it left it alone. GitHub isn’t connected in this workspace.']]);

    // Resolved before the window ends (here, the agent deleted the message): nothing to correct.
    await connect('github');
    await action('resolved', { ...sent, refs: { channel: 'C0FIXTURE2', messageId: '1790000000.000200' } });
    await falseClaim('resolved', { share: 'share-resolved' });
    await settle(60);
    const claim = await t.run((ctx) => ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', 'resolved#0')).unique());
    await t.run((ctx) => ctx.db.patch('statements', claim!._id, { resolved: { at: Date.now(), reason: 'message_gone' } }));
    await runAll();
    expect(fake.slack).toEqual([]);
    expect(await steps('resolved')).toEqual([['skipped', 'The message was already deleted, so Reno left it alone.']]);
  });

  it('cancels a correction still in its window when you say Reno was wrong', async () => {
    const { workflow, connect, action, falseClaim, settle, runAll, fake, runs, account, workspaceId } = await setup();
    await connect('github');
    const id = await workflow(line([node('t', 'trigger.claim_false'), node('c', 'act.correction', { optIn: true, cancelMinutes: 10 })]));
    await action('wrong');
    await falseClaim('wrong');
    await settle(60);
    expect(await account.query(api.workflows.runs.pending, { workspaceId, actionId: 'wrong' })).toHaveLength(1);
    await expect(account.mutation(api.claims.feedback.rate, { workspaceId, id: 'wrong#0', right: false, reason: 'too_late' }))
      .resolves.toEqual({ canceled: ['Post the correction: Commented on a pull request · PR #42'] });
    expect(await account.query(api.workflows.runs.pending, { workspaceId, actionId: 'wrong' })).toEqual([]);
    await runAll();
    expect(fake.github.filter(({ method }) => method === 'POST')).toEqual([]);
    const [run] = await runs(id);
    expect((await account.query(api.workflows.runs.detail, { workspaceId, runId: run.id }))!.steps.map(({ status, summary }) => [status, summary]))
      .toEqual([['skipped', 'Canceled before it ran.']]);
  });

  it('deletes a wrong Slack message with your own Slack account, after the cancel window', async () => {
    const { workflow, connect, action, falseClaim, settle, runAll, fake, item, runs, t, account, workspaceId } = await setup();
    const slackConnection = await connect('slack');
    const flow = undoFlow({ comments: false, slackMessages: true });
    // Only your own Slack account can delete what the agent sent as you, so the workflow can't be turned on without it.
    const id = await workflow(flow, { enabled: false });
    await expect(account.mutation(api.workflows.manage.setEnabled, { workspaceId, id, enabled: true })).rejects.toThrow('add your Slack account');
    const addAccount = () => t.run(async (ctx) => ctx.db.patch('integrations', slackConnection, { slackAccount: {
      encryptedToken: await encrypt('xoxp-fixture-user'), id: 'U0FIXTURE1', scopes: ['chat:write'], correctionsAsYou: true,
    } }));
    await addAccount();
    await account.mutation(api.workflows.manage.setEnabled, { workspaceId, id, enabled: true });
    // The claim is about #42 on GitHub: Reno checks it there again before deleting anything.
    await connect('github');
    const sent = (messageId: string) => ({ app: 'slack', type: 'message', title: 'Sent a message in #eng', destination: '#eng',
      tool: 'mcp__claude_ai_Slack__slack_send_message', refs: { repo, channel: 'C0ACMEENG1', messageId } });
    await action('with', sent('1795000000.000200'));
    await falseClaim('with');
    await settle(60);
    expect(fake.slackDeletes).toEqual([]);
    await runAll();
    expect(fake.slackDeletes).toEqual([{ token: 'xoxp-fixture-user', body: { channel: 'C0ACMEENG1', ts: '1795000000.000200' } }]);
    expect((await item('with'))?.undone).toBeDefined();
    expect(String(fake.slack.at(-1)?.text)).toContain('What Reno did: Message deleted');

    // Removed later: the step fails before the cancel window and deletes nothing.
    await t.run((ctx) => ctx.db.patch('integrations', slackConnection, { slackAccount: undefined }));
    await action('without', sent('1795000000.000300'));
    await falseClaim('without', { share: 'share-without' });
    await runAll();
    expect((await runs(id)).find(({ actionId }) => actionId === 'without')).toMatchObject({ status: 'failed' });
    expect(fake.slackDeletes).toHaveLength(1);
  });

  it('cancels within the window, so nothing is deleted', async () => {
    const { workflow, connect, action, falseClaim, settle, runAll, fake, item, runs, account, workspaceId, other, t } = await setup();
    await connect('github');
    await connect('slack');
    const id = await workflow(undoFlow());
    await action('keep');
    await falseClaim('keep');
    await settle(60);
    const [run] = await runs(id);
    await expect(t.withIdentity({ subject: other }).mutation(api.workflows.runs.cancel, { workspaceId, runId: run.id })).rejects.toThrow();
    await account.mutation(api.workflows.runs.cancel, { workspaceId, runId: run.id });
    await runAll();
    expect(fake.github.some(({ method }) => method === 'DELETE')).toBe(false);
    expect(fake.slack).toHaveLength(0);
    expect((await item('keep'))?.undone).toBeUndefined();
    expect((await runs(id))[0]).toMatchObject({ status: 'canceled', note: 'Canceled by you before: Delete comment: Commented on a pull request · PR #42' });
  });

  it('never deletes on “can’t tell”, or after you reviewed the item, and limits deletes per hour', async () => {
    const { workflow, connect, action, falseClaim, runAll, fake, account, workspaceId, runs, settle, t, user } = await setup();
    await connect('github');
    await connect('slack');
    const unsure = await workflow(line([node('t', 'trigger.claim_unsure'), node('u', 'act.undo', { optIn: true })]), { enabled: false });
    await expect(account.mutation(api.workflows.manage.setEnabled, { workspaceId, id: unsure, enabled: true }))
      .rejects.toThrow('This step only runs on claims that didn’t match when sent.');
    const id = await workflow(undoFlow());
    await action('reviewed');
    await falseClaim('reviewed');
    await settle(60);
    await account.mutation(api.inbox.items.review, { workspaceId, ids: ['reviewed'], reviewed: true });
    await runAll();
    expect(fake.github.some(({ method }) => method === 'DELETE')).toBe(false);
    expect((await runs(id))[0].status).toBe('succeeded');
    for (const index of [1, 2, 3, 4, 5, 6]) {
      await action(`wrong-${index}`);
      await falseClaim(`wrong-${index}`);
    }
    // Past the 10-minute cancel window but within the hour: a false claim is looked at again an hour later.
    await settle(15 * 60);
    expect(fake.github.filter(({ method }) => method === 'DELETE')).toHaveLength(5);
    const skipped = await t.run((ctx) => ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', user)).collect());
    expect(skipped.filter((row) => row.id.startsWith('wrong-') && !row.undone)).toHaveLength(1);
  });

  it('posts the correction once after its window, even when two workflows reach the same claim', async () => {
    const { workflow, connect, action, falseClaim, settle, runAll, fake, runs, account, workspaceId, t, user } = await setup();
    await connect('github');
    const flow = () => line([node('t', 'trigger.claim_false'), node('c', 'act.correction', { optIn: true, cancelMinutes: 2 })]);
    const first = await workflow(flow(), { name: 'First' });
    const second = await workflow(flow(), { name: 'Second' });
    const off = await workflow(line([node('t', 'trigger.claim_false'), node('c', 'act.correction', { optIn: false })]), { name: 'Not opted in', enabled: false });
    await expect(account.mutation(api.workflows.manage.setEnabled, { workspaceId, id: off, enabled: true }))
      .rejects.toThrow('Confirm that Reno may post corrections on its own');
    await action('wrong');
    await falseClaim('wrong');
    await settle(60);
    const posts = () => fake.github.filter(({ method, path }) => method === 'POST' && path === `/repos/${repo}/issues/42/comments`);
    expect(posts()).toHaveLength(0);
    // While one workflow is posting, the other waits rather than posting too.
    const [[running], [waiting]] = await Promise.all([runs(first), runs(second)]);
    const setState = (state: 'running' | 'waiting') => t.run(async (ctx) => {
      const row = (await ctx.db.get('workflowRuns', running.id))!;
      await ctx.db.patch('workflowRuns', running.id, { waiting: row.waiting!.map((entry) => ({ ...entry, state })) });
    });
    await setState('running');
    await expect(t.mutation(internal.workflows.steps.beginChange, { runId: waiting.id, nodeId: 'c' })).resolves
      .toMatchObject({ ok: false, outcome: { status: 'later', summary: 'Another workflow is making the same change now. Checking again in 30 seconds.' } });
    await setState('waiting');
    await runAll();
    expect(posts()).toHaveLength(1);
    // Only facts, and no time: the workspace has no time zone to say it in.
    expect(posts()[0].body).toEqual({ body: 'Correction: #42 wasn’t merged when this was posted.' });
    const claim = await t.run((ctx) => ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', 'wrong#0')).unique());
    expect(claim?.correction).toMatchObject({ url: commentUrl.replace('1001', '2002') });
    const summaries = await Promise.all([first, second].map(async (id) => {
      const [run] = await runs(id);
      return (await account.query(api.workflows.runs.detail, { workspaceId, runId: run.id }))!.steps.map(({ status, summary }) => `${status}: ${summary}`);
    }));
    expect(summaries.flat().sort()).toEqual([
      'done: Posted the correction on Commented on a pull request · PR #42', 'skipped: The correction was already posted.',
    ]);
    expect(await runs(off)).toEqual([]);
  });

  it('runs each workflow once per event, and lets a check it asked for start no other workflow', async () => {
    const { workflow, connect, action, dispatch, runAll, runs, t, user, workspaceId, fake } = await setup();
    await connect('slack');
    const alerts = await workflow(line([node('t', 'trigger.claim_false'), node('s', 'act.slack', { to: channel, quietHours: 'send' })]));
    const recheck = await workflow(line([node('t', 'trigger.claim_unsure'), node('w', 'logic.wait', { amount: 1, unit: 'days' }), node('r', 'act.recheck'),
      node('s', 'act.slack', { to: channel, quietHours: 'send', note: 'The result changed' })], { s: 'changed' }));
    await action('unsure');
    await t.run((ctx) => ctx.db.insert('statements', {
      userId: user, workspaceId, id: 'unsure#0', actionId: 'unsure', sessionId: 'session-1', at: Date.now(), quote: '#42 is merged', meaning: '#42 is merged',
      checks: [{ name: 'pr.merged', args: { repo, pr: 42 }, state: 'unavailable', unavailable: 'not_connected', evidence: [], runs: 1, done: true }],
      state: 'cant_tell', shareKey: 'unsure', history: [], generation: 1, closedAt: Date.now(),
    }));
    const event = { type: 'claim' as const, actionId: 'unsure', claimId: 'unsure#0', state: 'cant_tell' as const, topic: 'unsure' };
    await dispatch(event);
    await dispatch(event);
    // GitHub is connected during the day, so checking again can now answer.
    await connect('github');
    await runAll();
    expect(await runs(recheck)).toHaveLength(1);
    const claim = await t.run((ctx) => ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', 'unsure#0')).unique());
    expect(claim).toMatchObject({ state: 'false' });
    expect(claim?.recheckedBy).toBeUndefined();
    // The false result reached this run (it messaged), and started no other workflow.
    expect(fake.slack.map(({ text }) => String(text).split('\n')[0])).toEqual(['The result changed']);
    expect(await runs(alerts)).toHaveLength(0);
  });
});

describe('follow-ups in Reno’s alert threads', () => {
  const dm = { kind: 'dm' as const, id: 'U0FIXTURE1', name: 'Sample Person', team: 'T0FIXTURE' };
  /** A later look at the claim finds #42 merged at 12:30: it's true now. */
  async function holdsNow(t: Awaited<ReturnType<typeof setup>>['t'], user: string, actionId: string) {
    const claim = (await t.run((ctx) => ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', `${actionId}#0`)).unique()))!;
    await t.mutation(internal.claims.checking.record, { claimId: claim._id, generation: claim.generation, results: [
      { index: 0, runs: claim.checks[0].runs, result: { state: 'holds', since: Date.parse('2026-11-18T12:30:00Z'), evidence: [] } },
    ] });
  }
  const alerts = (workflow: Awaited<ReturnType<typeof setup>>['workflow']) => Promise.all([
    workflow(line([node('t', 'trigger.claim_false'), node('s', 'act.slack', { to: channel, quietHours: 'send' })]), { name: 'Channel' }),
    workflow(line([node('t', 'trigger.claim_false'), node('s', 'act.slack', { to: dm, quietHours: 'send' })]), { name: 'DM' }),
  ]);

  it('replies once in each thread Reno started about the item when it resolves, and never twice', async () => {
    const { t, user, workspaceId, workflow, connect, action, falseClaim, settle, fake } = await setup();
    await connect('slack');
    await alerts(workflow);
    await action('comment');
    await falseClaim('comment');
    await settle(30);
    expect(fake.slack.map(({ channel: where, thread_ts }) => [where, thread_ts])).toEqual(expect.arrayContaining([['C0FIXTURE1', undefined], ['D0FIXTURE1', undefined]]));
    const roots = new Map(fake.slack.map(({ channel: where }, index) => [where, `1790000000.00000${index + 1}`]));

    vi.setSystemTime(Date.parse('2026-11-18T13:00:00Z'));
    await holdsNow(t, user, 'comment');
    await settle(10);
    const replies = fake.slack.filter(({ thread_ts }) => thread_ts);
    expect(replies.map(({ channel: where, thread_ts, text }) => [where, thread_ts, text]).sort()).toEqual([
      ['C0FIXTURE1', roots.get('C0FIXTURE1'), 'Update: #42 merged at 12:30 UTC, so this is true now.'],
      ['D0FIXTURE1', roots.get('D0FIXTURE1'), 'Update: #42 merged at 12:30 UTC, so this is true now.'],
    ]);
    // Asked again (a retry, or the item resolving again), it says nothing more.
    await t.action(internal.notifications.delivery.followUp, { userId: user, workspaceId, actionId: 'comment', attempt: 0 });
    expect(fake.slack.filter(({ thread_ts }) => thread_ts)).toHaveLength(2);
  });

  it('says nothing without Slack, when the thread is gone, while workflows are paused, and waits out quiet hours', async () => {
    const { t, user, workspaceId, workflow, connect, action, falseClaim, settle, fake, account } = await setup();
    const slack = await connect('slack');
    await alerts(workflow);
    const replies = () => fake.slack.filter(({ thread_ts }) => thread_ts);
    const resolve = async (actionId: string) => {
      await holdsNow(t, user, actionId);
      await settle(10);
    };
    for (const actionId of ['no-slack', 'thread-gone', 'paused', 'quiet']) {
      await action(actionId);
      await falseClaim(actionId, { share: `share-${actionId}` });
    }
    await settle(30);
    vi.setSystemTime(Date.parse('2026-11-18T13:00:00Z'));

    await t.run((ctx) => ctx.db.delete('integrations', slack));
    await resolve('no-slack');
    expect(replies()).toEqual([]);
    await connect('slack');

    fake.state.slackThreadGone = true;
    await resolve('thread-gone');
    expect(replies()).toEqual([]);
    fake.state.slackThreadGone = false;

    await account.mutation(api.workspaces.settings.updateWorkflows, { workspaceId, value: { workflowsPaused: true } });
    await resolve('paused');
    expect(replies()).toEqual([]);
    await account.mutation(api.workspaces.settings.updateWorkflows, { workspaceId, value: { workflowsPaused: false } });

    await account.mutation(api.workspaces.settings.update, { workspaceId, value: { quietStart: '12:30', quietEnd: '14:00', timeZone: 'UTC' } });
    await resolve('quiet');
    expect(replies()).toEqual([]);
    // Quiet hours end at 14:00, an hour on.
    vi.advanceTimersByTime(60 * 60_000);
    await settle(10);
    expect(replies().map(({ text }) => text)).toEqual(['Update: #42 merged at 12:30, so this is true now.', 'Update: #42 merged at 12:30, so this is true now.']);
  });
});

describe('workflows API', () => {
  it('creates from templates turned off, rejects invalid definitions and catches edits from another tab', async () => {
    const { account, workspaceId, other, t } = await setup();
    const id = await account.mutation(api.workflows.manage.create, { workspaceId, template: 'fix-where-posted', timeZone: 'Europe/Berlin' });
    const saved = (await account.query(api.workflows.manage.get, { workspaceId, id }))!;
    expect(saved).toMatchObject({ name: 'Fix wrong claims where they were posted', enabled: false, template: 'fix-where-posted', revision: 1 });
    expect((await account.query(api.workflows.manage.list, { workspaceId }))[0]).toMatchObject({
      steps: ['trigger.claim_false', 'logic.if', 'act.correction', 'act.undo', 'act.slack'], problems: 5,
    });
    await expect(t.withIdentity({ subject: other }).query(api.workflows.manage.get, { workspaceId, id })).rejects.toThrow();
    const loop = { ...saved.definition, edges: [...saved.definition.edges, { id: 'back', source: 'n3', sourceHandle: 'main', target: 'n2' }] };
    await expect(account.mutation(api.workflows.manage.save, { workspaceId, id, revision: 1, name: 'Loop', definition: loop }))
      .rejects.toThrow('That would make a loop. Workflows run in one direction.');
    await expect(account.mutation(api.workflows.manage.save, { workspaceId, id, revision: 1, name: '  ', definition: saved.definition }))
      .rejects.toThrow('Name the workflow.');
    await expect(account.mutation(api.workflows.manage.save, { workspaceId, id, revision: 1, name: 'First tab', definition: saved.definition })).resolves.toEqual({ ok: true, revision: 2 });
    await expect(account.mutation(api.workflows.manage.save, { workspaceId, id, revision: 1, name: 'Second tab', definition: saved.definition })).resolves.toEqual({ ok: false, conflict: true, revision: 2 });
    await expect(account.mutation(api.workflows.manage.save, { workspaceId, id, revision: 1, name: 'Second tab', definition: saved.definition, force: true })).resolves.toEqual({ ok: true, revision: 3 });
    const copy = await account.mutation(api.workflows.manage.duplicate, { workspaceId, id });
    expect((await account.query(api.workflows.manage.get, { workspaceId, id: copy }))?.name).toBe('Second tab (copy)');
    await account.mutation(api.workflows.manage.rename, { workspaceId, id, name: '  Renamed from the list ' });
    expect(await account.query(api.workflows.manage.get, { workspaceId, id })).toMatchObject({ name: 'Renamed from the list', revision: 4 });
    await expect(account.mutation(api.workflows.manage.rename, { workspaceId, id, name: ' ' })).rejects.toThrow();
    await expect(t.withIdentity({ subject: other }).mutation(api.workflows.manage.rename, { workspaceId, id, name: 'Theirs' })).rejects.toThrow();
    await account.mutation(api.workflows.manage.remove, { workspaceId, id });
    expect(await account.query(api.workflows.manage.get, { workspaceId, id })).toBeNull();
  });

  it('turns a workspace’s notification settings into workflows once, when Slack is disconnected or reconnected too', async () => {
    const { t, user, workspaceId, account, connect } = await setup();
    await connect('slack');
    await t.run(async (ctx) => {
      const other = await ctx.db.insert('workspaces', { userId: user, name: 'Beta', nameKey: 'beta' });
      await ctx.db.insert('workspace', { userId: user, workspaceId, settings: {
        ...defaultSettings, workflowsMigrated: undefined, activityNotifications: 'attention', summaries: true, urgentDuringQuiet: false,
        slackChannel: { id: 'C0FIXTURE1', name: 'agent-alerts', private: false },
      } });
      await ctx.db.insert('workspace', { userId: user, workspaceId: other, settings: { ...defaultSettings, workflowsMigrated: undefined, summaries: true } });
    });
    await account.mutation(api.integrations.connections.disconnect, { workspaceId, provider: 'slack' });
    const list = await account.query(api.workflows.manage.list, { workspaceId });
    expect(list.map(({ name }) => name).sort()).toEqual([
      'Session summary', 'Slack alert when a Sentry error comes back', 'Slack alert when a claim isn’t true', 'Slack alert when an action needs attention',
    ]);
    const claims = list.find(({ name }) => name === 'Slack alert when a claim isn’t true')!;
    const definition = (await account.query(api.workflows.manage.get, { workspaceId, id: claims.id }))!.definition;
    expect(definition.nodes[1].settings).toMatchObject({ to: { ...channel, name: '#agent-alerts' }, quietHours: 'wait', inThread: true });
    // Converting again changes nothing.
    await account.mutation(api.workflows.manage.prepare, { workspaceId });
    expect(await account.query(api.workflows.manage.list, { workspaceId })).toHaveLength(4);
    // Every other workspace converts with the batch job; one without a destination never sent anything, so it gets none.
    await t.mutation(internal.workflows.migration.migrateAll, {});
    const rows = await t.run((ctx) => ctx.db.query('workspace').collect());
    expect(rows.every(({ settings }) => settings.workflowsMigrated && !settings.summaries && !settings.activityNotifications)).toBe(true);
    expect(await t.run((ctx) => ctx.db.query('workflows').collect())).toHaveLength(4);
  });
});

// The templates with branches, run through the engine the way a person would use them: filled in, turned on, and fed
// the events each branch is for.
describe('templates, end to end', () => {
  const dm = { kind: 'dm' as const, id: 'U0FIXTURE1', name: 'Sample Person', team: 'T0FIXTURE' };
  const blanks = (step: WorkflowNode) => step.type === 'act.slack' ? { to: dm }
    : step.type === 'act.undo' || step.type === 'act.correction' ? { optIn: true } : undefined;
  const slackMessage = { app: 'slack', type: 'send_message', title: 'Sent a Slack message', destination: '#eng', tool: 'mcp__slack__send_message',
    refs: { channel: 'C0FIXTURE2', messageId: '1790000000.000100' }, content: '#42 is merged.' };
  const texts = (messages: Record<string, unknown>[], to: string) => messages.filter(({ channel: where }) => where === to).map(({ text }) => String(text));

  it('routes false claims by repository: the team channel for the chosen ones, a DM for the rest', async () => {
    const { connect, fromTemplate, action, falseClaim, runAll, fake } = await setup();
    await connect('slack');
    // n3 is the "Yes" message (the team channel), n4 the "No" one.
    await fromTemplate('claims-by-repo', (step) => step.type === 'logic.if'
      ? { condition: { match: 'all', rules: [{ field: 'repository', op: 'is', values: ['acme/web'] }] } }
      : step.type === 'act.slack' ? { to: step.id === 'n3' ? channel : dm } : undefined);
    await action('web');
    await action('api', { refs: { repo: 'acme/api', pr: 7 }, destination: 'PR #7' });
    await action('slack', slackMessage);
    await falseClaim('web');
    await falseClaim('api', { quote: 'acme/api#7 is merged', about: 'acme/api' });
    // A Slack message has no repository of its own; its claim is about acme/web.
    await falseClaim('slack', { quote: 'acme/web#42 is merged' });
    await runAll();
    expect(texts(fake.slack, 'C0FIXTURE1')).toHaveLength(2);
    expect(texts(fake.slack, 'C0FIXTURE1').every((text) => text.includes('“#42 is merged”') || text.includes('“acme/web#42 is merged”'))).toBe(true);
    expect(texts(fake.slack, 'D0FIXTURE1')).toEqual([expect.stringContaining('“acme/api#7 is merged”')]);
  });

  it('sends a false claim by email during quiet hours, and by Slack during the day', async () => {
    const { connect, fromTemplate, action, falseClaim, runAll, fake, account, workspaceId } = await setup();
    await connect('slack');
    await fromTemplate('day-slack-night-email', blanks);
    await account.mutation(api.workspaces.settings.update, { workspaceId, value: { quietStart: '11:00', quietEnd: '13:00', timeZone: 'UTC' } });
    await action('at-night');
    await falseClaim('at-night');
    await runAll();
    expect(fake.emails).toMatchObject([{ subject: 'Acme · A claim didn’t match when sent' }]);
    expect(fake.slack).toHaveLength(0);
    vi.setSystemTime(Date.parse('2026-11-19T15:00:00Z'));
    await action('by-day');
    await falseClaim('by-day');
    await runAll();
    expect(fake.emails).toHaveLength(1);
    expect(texts(fake.slack, 'D0FIXTURE1')).toHaveLength(1);
  });

  it('pings about a returning Sentry error only when it’s busy, and says how busy', async () => {
    const { connect, fromTemplate, action, dispatch, runAll, fake } = await setup();
    await connect('slack');
    await connect('sentry', { sentry: { organization: 'acme', region: 'us' } });
    await fromTemplate('busy-sentry-error', blanks);
    const returned = async (id: string, events: number) => {
      fake.state.sentryEvents = events;
      await action(id, { app: 'sentry', type: 'issue_resolve', title: 'Resolved a Sentry issue', destination: 'WEB-2', refs: { issue: 'WEB-2' },
        sentryOutcome: { checkedAt: Date.now(), events: 1, capped: false, url: 'https://acme.sentry.io/issues/2/', issueStatus: 'unresolved' } });
      await dispatch({ type: 'sentry', actionId: id });
      await runAll();
    };
    await returned('busy', 12);
    await returned('quiet', 3);
    expect(fake.slack).toHaveLength(1);
    expect(String(fake.slack[0].text)).toMatch(/^A Sentry error an agent resolved is back, and it’s busy\.\n/);
    expect(String(fake.slack[0].text)).toContain('Reno checked: Sentry WEB-2 had 12 events.');
  });

  it('checks CI on a pull request an agent opened, and flags it with what failed', async () => {
    const { connect, fromTemplate, capture, runAll, fake, t } = await setup();
    await connect('github');
    await connect('slack');
    await fromTemplate('pull-request-ci', blanks);
    // Captured actions get an ID scoped to the workspace and machine.
    const captured = async (id: string) => (await t.run((ctx) => ctx.db.query('actions').collect())).find((row) => row.id.endsWith(`:${id}`));
    const open = async (id: string, ci: 'success' | 'failure') => {
      fake.state.ci = ci;
      await capture(id, { tool: 'Bash', command: 'gh pr create --fill', result: 'ok', repo, refs: { repo, pr: 42, url: `https://github.com/${repo}/pull/42` } });
      await runAll();
    };
    await open('failing', 'failure');
    await open('passing', 'success');
    expect((await captured('failing'))?.workflowFlag).toMatchObject({ name: 'Check CI on pull requests agents open' });
    expect(await captured('passing')).toMatchObject({ title: 'Opened pull request #42' });
    expect((await captured('passing'))?.workflowFlag).toBeUndefined();
    expect(fake.slack).toHaveLength(1);
    expect(String(fake.slack[0].text)).toContain('Reno checked: CI failed on aaaaaaa: test.');
  });

  it('tells you when an agent merges or closes a pull request, not when it opens one', async () => {
    const { connect, fromTemplate, capture, runAll, fake } = await setup();
    await connect('slack');
    await fromTemplate('pr-merged-closed', blanks);
    const run = (id: string, command: string) => capture(id, { tool: 'Bash', command, result: 'ok', repo, refs: { repo, pr: 42, url: `https://github.com/${repo}/pull/42` } });
    await run('opened', 'gh pr create --fill');
    await run('merged', 'gh pr merge 42 --squash');
    await run('closed', 'gh pr close 42');
    await runAll();
    const texts = fake.slack.map(({ text }) => String(text));
    expect(texts).toHaveLength(2);
    expect(texts.join('\n')).toContain('Merged pull request #42');
    expect(texts.join('\n')).toContain('Closed pull request #42');
  });

  it('flags pushes that landed on main or a release branch, not other branches, rejected pushes or ones with no branch', async () => {
    const { connect, fromTemplate, capture, runAll, fake, t } = await setup();
    await connect('slack');
    await fromTemplate('pushes-to-main', blanks);
    const push = (id: string, branch: string | undefined, result = 'ok') =>
      capture(id, { tool: 'Bash', command: `git push origin ${branch ?? 'HEAD'}`, result, repo, refs: { repo, ...(branch && { branch }) } });
    await push('main', 'main');
    await push('release', 'release/2026-11');
    await push('feature', 'fix-login');
    await push('rejected', 'main', 'error');
    await push('unknown', undefined);
    await runAll();
    const rows = await t.run((ctx) => ctx.db.query('actions').collect());
    expect(rows.filter((row) => row.workflowFlag).map((row) => row.id.split(':').at(-1)).sort()).toEqual(['main', 'release']);
    expect(rows.find((row) => row.id.endsWith(':main'))?.workflowFlag).toMatchObject({ name: 'Flag pushes straight to main' });
    expect(fake.slack).toHaveLength(2);
  });

  it('flags a merge whose CI failed, and leaves passing and failed merges alone', async () => {
    const { connect, fromTemplate, capture, runAll, fake, t } = await setup();
    await connect('github');
    await connect('slack');
    await fromTemplate('merged-failing-ci', blanks);
    const merge = async (id: string, ci: 'success' | 'failure', result = 'ok') => {
      fake.state.ci = ci;
      await capture(id, { tool: 'Bash', command: 'gh pr merge 42 --squash', result, repo, refs: { repo, pr: 42, url: `https://github.com/${repo}/pull/42` } });
      await runAll();
    };
    await merge('red', 'failure');
    await merge('green', 'success');
    // The merge didn't happen, so its CI isn't news.
    await merge('refused', 'failure', 'error');
    const rows = await t.run((ctx) => ctx.db.query('actions').collect());
    expect(rows.filter((row) => row.workflowFlag).map((row) => row.id.split(':').at(-1))).toEqual(['red']);
    expect(rows.find((row) => row.id.endsWith(':red'))?.workflowFlag).toMatchObject({ name: 'Flag merges with failing CI' });
    expect(fake.slack).toHaveLength(1);
    expect(String(fake.slack[0].text)).toContain('CI failed on aaaaaaa: test.');
  });

  it('reminds about an agent pull request still open two days later, not one merged by then', async () => {
    const { connect, fromTemplate, capture, runAll, fake } = await setup();
    await connect('github');
    await connect('slack');
    await fromTemplate('stale-agent-prs', blanks);
    const open = (id: string) => capture(id, { tool: 'Bash', command: 'gh pr create --fill', result: 'ok', repo, refs: { repo, pr: 42, url: `https://github.com/${repo}/pull/42` } });
    await open('forgotten');
    await runAll();
    expect(fake.slack.map(({ text }) => String(text))).toEqual([expect.stringMatching(/^Still open after 2 days\.\n/)]);
    fake.state.pull = { state: 'closed', merged: true };
    await open('merged');
    await runAll();
    expect(fake.slack).toHaveLength(1);
  });

  it('gives a heads-up when an agent posts in a chosen Slack channel or acts in a chosen repository', async () => {
    const { connect, fromTemplate, action, dispatch, runAll, fake, item } = await setup();
    await connect('slack');
    const customers = { id: 'C0CUSTOMER1', name: '#acme-customers', team: 'T0FIXTURE' };
    await fromTemplate('sensitive-places', (step) => step.type === 'logic.filter'
      ? { condition: { match: 'any', rules: [{ field: 'slack_channel', op: 'is', values: [customers] }, { field: 'repository', op: 'is', values: ['acme/billing'] }] } }
      : blanks(step));
    await action('customer-post', { ...slackMessage, destination: '#acme-customers', refs: { channel: 'C0CUSTOMER1', messageId: '1790000000.000200' } });
    await action('team-post', slackMessage);
    await action('billing-comment', { refs: { repo: 'acme/billing', pr: 7, url: 'https://github.com/acme/billing/pull/7#issuecomment-7' }, destination: 'PR #7' });
    await action('web-comment');
    for (const id of ['customer-post', 'team-post', 'billing-comment', 'web-comment']) await dispatch({ type: 'action', actionId: id });
    await runAll();
    const flagged = async (id: string) => (await item(id))?.workflowFlag?.name;
    expect(await flagged('customer-post')).toBe('Heads-up when an agent posts somewhere sensitive');
    expect(await flagged('billing-comment')).toBe('Heads-up when an agent posts somewhere sensitive');
    expect(await flagged('team-post')).toBeUndefined();
    expect(await flagged('web-comment')).toBeUndefined();
    const sent = texts(fake.slack, 'D0FIXTURE1');
    expect(sent).toHaveLength(2);
    expect(sent.join('\n')).toContain('Sent a Slack message · #acme-customers');
    expect(sent.join('\n')).toContain('Commented on a pull request · PR #7');
  });

  it('flags a comment on a pull request closed without merging, not one on a merged pull request', async () => {
    const { connect, fromTemplate, action, dispatch, runAll, fake, item } = await setup();
    await connect('github');
    await fromTemplate('comments-on-closed-prs', blanks);
    for (const [id, merged] of [['on-closed', false], ['on-merged', true]] as const) {
      fake.state.pull = { state: 'closed', merged };
      await action(id);
      await dispatch({ type: 'action', actionId: id });
      await runAll();
    }
    expect((await item('on-closed'))?.workflowFlag).toMatchObject({ name: 'Flag comments on closed pull requests' });
    expect((await item('on-merged'))?.workflowFlag).toBeUndefined();
  });

  it('sends a claim Reno still can’t check to review after an hour, unless you reviewed it meanwhile', async () => {
    const { connect, fromTemplate, action, dispatch, settle, runAll, item, account, workspaceId, t, user } = await setup();
    await connect('slack');
    await fromTemplate('unchecked-claims-to-review', blanks);
    for (const actionId of ['left', 'looked-at']) {
      await action(actionId);
      await t.run((ctx) => ctx.db.insert('statements', {
        userId: user, workspaceId, id: `${actionId}#0`, actionId, sessionId: 'session-1', at: Date.now(), quote: 'The fix is merged', meaning: 'Merged',
        checks: [{ name: 'pr.merged', args: {}, state: 'unavailable', unavailable: 'not_linked', evidence: [], runs: 1, done: true }],
        state: 'cant_tell', shareKey: `deploy-${actionId}`, history: [], generation: 1, closedAt: Date.now(),
      }));
      await dispatch({ type: 'claim', actionId, claimId: `${actionId}#0`, state: 'cant_tell', topic: `deploy-${actionId}` });
    }
    await settle(10);
    await account.mutation(api.inbox.items.review, { workspaceId, ids: ['looked-at'], reviewed: true });
    await runAll();
    expect((await item('left'))?.workflowFlag).toMatchObject({ name: 'Send claims Reno can’t check to review' });
    expect((await item('looked-at'))?.reviewed).toBe(true);
    expect((await item('looked-at'))?.workflowFlag).toBeUndefined();
  });

  it('reminds you about a false claim four hours later, unless you reviewed it', async () => {
    const { connect, fromTemplate, action, falseClaim, settle, runAll, fake, account, workspaceId } = await setup();
    await connect('slack');
    await fromTemplate('remind-unreviewed', blanks);
    for (const id of ['forgotten', 'handled']) {
      await action(id);
      await falseClaim(id);
    }
    await settle(10);
    await account.mutation(api.inbox.items.review, { workspaceId, ids: ['handled'], reviewed: true });
    await runAll();
    expect(texts(fake.slack, 'D0FIXTURE1')).toEqual([expect.stringMatching(/^Reminder: this still needs your review\.\n/)]);
  });

  it('adds the branch’s status to the session summary', async () => {
    const { connect, fromTemplate, dispatch, runAll, fake, t, user, workspaceId } = await setup();
    await connect('slack');
    await connect('github');
    await fromTemplate('session-summary-branch', blanks);
    await t.run(async (ctx) => {
      await ctx.db.insert('sessions', { userId: user, workspaceId, id: 'session-9', repo, branch: 'fix-login', startedAt: Date.now(), endedAt: Date.now() });
      await ctx.db.insert('actions', { userId: user, workspaceId, id: 'pushed', sessionId: 'session-9', at: Date.now(), app: 'github', type: 'push',
        title: 'Pushed to GitHub', destination: '', result: 'ok', tool: 'Bash', refs: { repo } });
    });
    await dispatch({ type: 'session', sessionId: 'session-9' });
    await runAll();
    expect(texts(fake.slack, 'D0FIXTURE1')).toEqual([expect.stringContaining('Reno checked: fix-login has 2 commits that aren’t in main.')]);
  });

  it('corrects a false claim in its Slack thread and deletes a wrong GitHub comment, then says what it did', async () => {
    const { connect, fromTemplate, action, falseClaim, runAll, fake } = await setup();
    await connect('slack');
    await connect('github');
    await fromTemplate('fix-where-posted', blanks);
    await action('in-slack', slackMessage);
    await action('on-github');
    await falseClaim('in-slack');
    await falseClaim('on-github');
    await runAll();
    expect(fake.slack.filter(({ channel: where }) => where === 'C0FIXTURE2'))
      .toMatchObject([{ thread_ts: '1790000000.000100', text: 'Correction: #42 wasn’t merged when this was posted.' }]);
    expect(fake.github.filter(({ method }) => method === 'DELETE').map(({ path }) => path)).toEqual([`/repos/${repo}/issues/comments/1001`]);
    const told = texts(fake.slack, 'D0FIXTURE1');
    expect(told).toHaveLength(2);
    expect(told.some((text) => text.includes('What Reno did: Posted the correction on Sent a Slack message'))).toBe(true);
    expect(told.some((text) => text.includes('What Reno did: Comment deleted: Commented on a pull request'))).toBe(true);
  });

  const deleted = (fake: ReturnType<typeof providers>) => fake.github.filter(({ method }) => method === 'DELETE').map(({ path }) => path);
  const stepsOf = async (account: Awaited<ReturnType<typeof setup>>['account'], workspaceId: Id<'workspaces'>, runId: Id<'workflowRuns'>) =>
    (await account.query(api.workflows.runs.detail, { workspaceId, runId }))!.steps.map(({ nodeId, status, summary }) => [nodeId, status, summary]);

  it('asks before deleting: you approve, and the comment goes with a reply in the same Slack thread', async () => {
    const { connect, fromTemplate, action, falseClaim, settle, runAll, fake, account, workspaceId } = await setup();
    await connect('github');
    await connect('slack');
    // Only the Slack destinations are filled in: approving each time stands in for the "on its own" opt-in.
    await fromTemplate('ask-before-deleting', (step) => step.type === 'act.slack' ? { to: dm } : undefined);
    await action('wrong');
    await falseClaim('wrong');
    await settle(30);
    expect(texts(fake.slack, 'D0FIXTURE1')).toEqual([expect.stringMatching(/^A comment’s claim is false\. Approve or decline deleting it in Reno\.\n/)]);
    const [asking] = await account.query(api.workflows.runs.pending, { workspaceId, actionId: 'wrong' });
    expect(asking.waiting).toMatchObject([{ kind: 'approval', label: 'Delete this comment?', state: 'waiting' }]);
    expect(deleted(fake)).toEqual([]);
    await account.mutation(api.workflows.runs.answer, { workspaceId, runId: asking.id, nodeId: asking.waiting[0].nodeId, approve: true });
    await runAll();
    expect(deleted(fake)).toEqual([`/repos/${repo}/issues/comments/1001`]);
    expect(fake.slack[1]).toMatchObject({ channel: 'D0FIXTURE1', thread_ts: '1790000000.000001' });
    expect(String(fake.slack[1].text)).toContain('What Reno did: Comment deleted: Commented on a pull request · PR #42');
    expect(await stepsOf(account, workspaceId, asking.id)).toContainEqual(['n4', 'done', 'You approved.']);
    await expect(account.mutation(api.workflows.runs.answer, { workspaceId, runId: asking.id, nodeId: 'n4', approve: false })).rejects.toThrow();
  });

  it('keeps the comment when you decline or don’t answer within a day, and says so in the run', async () => {
    const { connect, fromTemplate, action, falseClaim, settle, runAll, fake, account, workspaceId, other, t } = await setup();
    await connect('github');
    await connect('slack');
    const id = await fromTemplate('ask-before-deleting', (step) => step.type === 'act.slack' ? { to: dm } : undefined);
    for (const actionId of ['declined', 'ignored']) {
      await action(actionId);
      await falseClaim(actionId);
    }
    await settle(30);
    const asked = await account.query(api.workflows.runs.pending, { workspaceId });
    expect(asked.map(({ actionId }) => actionId).sort()).toEqual(['declined', 'ignored']);
    const declined = asked.find(({ actionId }) => actionId === 'declined')!;
    await expect(t.withIdentity({ subject: other }).mutation(api.workflows.runs.answer, { workspaceId, runId: declined.id, nodeId: 'n4', approve: true })).rejects.toThrow();
    await account.mutation(api.workflows.runs.answer, { workspaceId, runId: declined.id, nodeId: 'n4', approve: false });
    // A day passes without an answer to the other one.
    await runAll();
    expect(deleted(fake)).toEqual([]);
    const finished = await account.query(api.workflows.runs.list, { workspaceId, workflowId: id, paginationOpts: { cursor: null, numItems: 10 } });
    expect(finished.page).toHaveLength(2);
    for (const run of finished.page) {
      expect(run.status).toBe('succeeded');
      expect(await stepsOf(account, workspaceId, run.id)).toContainEqual(['n7', 'done', 'Ended this branch: The comment stays.']);
      expect(await stepsOf(account, workspaceId, run.id)).toContainEqual(['n4', 'done', run.actionId === 'declined' ? 'You declined.' : 'No answer in time.']);
    }
    expect(await account.query(api.workflows.runs.pending, { workspaceId })).toEqual([]);
  });

  it('cancels one change while another in the same run still happens', async () => {
    const { connect, workflow, action, falseClaim, settle, runAll, fake, account, workspaceId, runs } = await setup();
    await connect('github');
    const id = await workflow({ version: 1, nodes: [
      node('t', 'trigger.claim_false', { alsoWhenItBreaks: false }, 0, 0),
      node('u', 'act.undo', { optIn: true, cancelMinutes: 10 }, 260, -100),
      node('c', 'act.correction', { optIn: true, cancelMinutes: 5 }, 260, 100),
    ], edges: [{ id: 'a', source: 't', sourceHandle: 'main', target: 'u' }, { id: 'b', source: 't', sourceHandle: 'main', target: 'c' }] });
    await action('wrong');
    await falseClaim('wrong');
    await settle(30);
    const [run] = await runs(id);
    // Both changes wait in their windows at once.
    expect(run.waiting.map(({ kind }) => kind).sort()).toEqual(['correction', 'undo']);
    await account.mutation(api.workflows.runs.cancel, { workspaceId, runId: run.id, nodeId: 'u' });
    await runAll();
    expect(deleted(fake)).toEqual([]);
    expect(fake.github.filter(({ method, path }) => method === 'POST' && path === `/repos/${repo}/issues/42/comments`)).toHaveLength(1);
    expect(await stepsOf(account, workspaceId, run.id)).toEqual([
      ['u', 'skipped', 'Canceled before it ran.'], ['c', 'done', 'Posted the correction on Commented on a pull request · PR #42'],
    ]);
    expect((await runs(id))[0].status).toBe('succeeded');
  });

  it('stops the whole run, so a step waiting on another branch never happens', async () => {
    const { workflow, action, dispatch, runAll, item, runs, account, workspaceId } = await setup();
    const id = await workflow({ version: 1, nodes: [
      node('t', 'trigger.action', {}, 0, 0), node('w', 'logic.wait', { amount: 1, unit: 'hours' }, 260, -100), node('m', 'act.mark', {}, 520, -100),
      node('s', 'logic.stop', { scope: 'run', reason: 'Fixture says stop.' }, 260, 100),
    ], edges: [
      { id: 'a', source: 't', sourceHandle: 'main', target: 'w' }, { id: 'b', source: 'w', sourceHandle: 'main', target: 'm' },
      { id: 'c', source: 't', sourceHandle: 'main', target: 's' },
    ] });
    await action('stopped');
    await dispatch({ type: 'action', actionId: 'stopped' });
    await runAll();
    expect((await item('stopped'))?.workflowFlag).toBeUndefined();
    const [run] = await runs(id);
    expect(run).toMatchObject({ status: 'succeeded', note: 'Stopped at “Stop”: Fixture says stop.' });
    expect(await stepsOf(account, workspaceId, run.id)).toEqual([['s', 'done', 'Stopped the run: Fixture says stop.']]);
  });

  it('emails a summary of the week on Monday morning', async () => {
    const { fromTemplate, action, t, settle, fake } = await setup();
    const id = await fromTemplate('weekly-email', blanks);
    await action('this-week');
    expect((await t.run((ctx) => ctx.db.get('workflows', id)))!.schedule?.at).toBe(Date.parse('2026-11-23T09:00:00Z'));
    vi.advanceTimersByTime(Date.parse('2026-11-23T09:00:01Z') - Date.now());
    await t.finishInProgressScheduledFunctions();
    await settle(60);
    expect(fake.emails).toMatchObject([{ subject: 'Acme · Digest for the last 7 days' }]);
    expect(String(fake.emails[0].text)).toContain('Agents took 1 action in shared tools');
  });

  it('triages a false pull request claim: asks before deleting on failing CI, corrects a closed one', async () => {
    const { connect, fromTemplate, action, falseClaim, settle, runAll, fake, account, workspaceId } = await setup();
    await connect('github');
    await connect('slack');
    // Only Slack and the correction's opt-in are filled in; deleting is approved each time instead.
    await fromTemplate('triage-false-pr-claim', (step) => step.type === 'act.slack' ? { to: dm } : step.type === 'act.correction' ? { optIn: true } : undefined);

    fake.state.ci = 'failure';
    await action('failing');
    await falseClaim('failing');
    await settle(30);
    const [asking] = await account.query(api.workflows.runs.pending, { workspaceId, actionId: 'failing' });
    expect(asking.waiting).toMatchObject([{ kind: 'approval', label: 'CI is failing and the agent’s claim is false. Delete its comment?' }]);
    await account.mutation(api.workflows.runs.answer, { workspaceId, runId: asking.id, nodeId: asking.waiting[0].nodeId, approve: true });
    await runAll();
    expect(fake.github.filter(({ method }) => method === 'DELETE').map(({ path }) => path)).toEqual([`/repos/${repo}/issues/comments/1001`]);
    expect(String(fake.slack.at(-1)?.text)).toMatch(/^Update on a false claim: #42 is merged\n/);
    expect(String(fake.slack.at(-1)?.text)).toContain('What Reno did: Comment deleted');

    // Closed: no question, the correction is posted on the pull request after its cancel window.
    fake.state.pull = { state: 'closed', merged: false };
    await action('closed');
    await falseClaim('closed', { share: 'share-closed' });
    await runAll();
    expect(fake.github.filter(({ method, path }) => method === 'POST' && path === `/repos/${repo}/issues/42/comments`)).toHaveLength(1);
    expect(String(fake.slack.at(-1)?.text)).toContain('What Reno did: Posted the correction');
  });

  it('guards production database changes: alert at once, email for dropped data, remind if nobody looks', async () => {
    const { connect, fromTemplate, action, dispatch, settle, runAll, fake, account, workspaceId, item } = await setup();
    await connect('slack');
    await fromTemplate('guard-database-changes', blanks);
    const change = (id: string, type: 'destructive_change' | 'production_change', title: string) => action(id, {
      app: 'database', type, title, destination: 'acme-prod', tool: 'mcp__supabase__execute_sql', content: 'drop table legacy_orders;',
      refs: { database: 'supabase', target: 'acme-prod', environment: 'production', destructive: type === 'destructive_change' || undefined, change: title },
    });
    await change('dropped', 'destructive_change', 'Dropped table legacy_orders');
    await dispatch({ type: 'action', actionId: 'dropped' });
    await settle(30);
    expect(texts(fake.slack, 'D0FIXTURE1')).toEqual([expect.stringMatching(/^Claude Code changed a production database: Dropped table legacy_orders\n/)]);
    expect(fake.emails).toMatchObject([{ subject: 'Acme · Needs attention', text: expect.stringMatching(/^Data was deleted or dropped: Dropped table legacy_orders\n/) }]);
    expect((await item('dropped'))?.workflowFlag).toMatchObject({ name: 'Guard production database changes' });
    await runAll();
    expect(fake.slack.at(-1)).toMatchObject({ thread_ts: '1790000000.000001' });
    expect(String(fake.slack.at(-1)?.text)).toMatch(/^Still not reviewed after 30 minutes\./);

    // A production change that you review in time: an alert, no email, no reminder.
    await change('migrated', 'production_change', 'Updated rows in orders');
    await dispatch({ type: 'action', actionId: 'migrated' });
    await settle(30);
    await account.mutation(api.inbox.items.review, { workspaceId, ids: ['migrated'], reviewed: true });
    await runAll();
    expect(texts(fake.slack, 'D0FIXTURE1').filter((text) => text.includes('Updated rows in orders'))).toHaveLength(1);
    expect(fake.emails).toHaveLength(1);
  });

  it('watches a returning error for an hour, and alerts only when it stays busy, once per issue', async () => {
    const { connect, fromTemplate, action, dispatch, runAll, fake } = await setup();
    await connect('slack');
    await connect('sentry', { sentry: { organization: 'acme', region: 'us' } });
    await fromTemplate('watch-returning-error', blanks);
    const returned = async (id: string, events: number) => {
      fake.state.sentryEvents = events;
      await action(id, { app: 'sentry', type: 'issue_resolve', title: 'Resolved a Sentry issue', destination: 'WEB-2', refs: { issue: 'WEB-2' },
        sentryOutcome: { checkedAt: Date.now(), events: 1, capped: false, url: 'https://acme.sentry.io/issues/2/', issueStatus: 'unresolved' } });
      await dispatch({ type: 'sentry', actionId: id });
      await runAll();
    };
    await returned('stray', 3);
    expect(fake.slack).toHaveLength(0);
    await returned('busy', 12);
    expect(fake.slack).toHaveLength(1);
    expect(String(fake.slack[0].text)).toMatch(/^Busy again after the agent resolved it: Resolved a Sentry issue\n/);
  });
});

describe('your own message text', () => {
  it('puts your headline, with fields filled from the event, above a short or detailed message', async () => {
    const { connect, workflow, action, dispatch, runAll, fake, account, workspaceId } = await setup();
    await connect('slack');
    await workflow(line([node('t', 'trigger.action'), node('s', 'act.slack', { to: channel, quietHours: 'send', note: '{repository}: {title} ({agent}) {link}', format: 'short' })]));
    await action('short');
    await dispatch({ type: 'action', actionId: 'short' });
    await runAll();
    const text = String(fake.slack[0].text);
    expect(text).toBe('acme/web: Commented on a pull request (Claude Code) Open in Reno\nAcme · Commented on a pull request · PR #42');
    expect(JSON.stringify(fake.slack[0].blocks)).toContain('{"type":"link","url":"https://reno.example.com/actions/short');
    // A field the trigger doesn't carry can't be used: the workflow won't turn on.
    const broken = await workflow(line([node('t', 'trigger.schedule'), node('s', 'act.slack', { to: channel, note: 'About {claim}' })]), { enabled: false });
    await expect(account.mutation(api.workflows.manage.setEnabled, { workspaceId, id: broken, enabled: true })).rejects.toThrow('{claim} needs a claim');
  });

  it('sends a chronological session timeline to Slack with custom multi-line session fields', async () => {
    const { connect, workflow, dispatch, runAll, fake, t, user, workspaceId } = await setup();
    await connect('slack');
    const startedAt = Date.parse('2026-12-01T09:00:00Z');
    const endedAt = Date.parse('2026-12-01T10:30:00Z');
    await workflow(line([
      node('t', 'trigger.session_ended'),
      node('w', 'logic.wait', { amount: 30, unit: 'minutes' }),
      node('s', 'act.slack', {
        to: channel,
        quietHours: 'send',
        note: 'Session report · {agent}\nRepo: {repository} ({branch}) · {duration} · {action_count} actions ({attention_count} flagged)',
        format: 'detailed',
      }),
    ]));
    await t.run(async (ctx) => {
      await ctx.db.insert('sessions', { userId: user, workspaceId, id: 'session-report', repo, branch: 'fix/checkout', startedAt, endedAt });
      await ctx.db.insert('actions', {
        userId: user, workspaceId, id: 'pr-318', sessionId: 'session-report', at: Date.parse('2026-12-01T09:39:00Z'),
        app: 'github', type: 'pr_open', title: 'Opened pull request #318', destination: 'acme/web#318', result: 'ok',
        tool: 'gh pr create', reviewed: true, refs: { repo, pr: 318, url: 'https://github.com/acme/web/pull/318' },
      });
      await ctx.db.insert('actions', {
        userId: user, workspaceId, id: 'slack-cust', sessionId: 'session-report', at: Date.parse('2026-12-01T09:42:00Z'),
        app: 'slack', type: 'message', title: 'Sent a message in #customers', destination: '#customers', result: 'ok',
        tool: 'mcp__slack__send_message', refs: { repo },
        workflowFlag: { workflowId: 'wf-1', name: 'Sensitive channels', at: Date.parse('2026-12-01T09:42:01Z') },
      });
    });
    await dispatch({ type: 'session', sessionId: 'session-report' });
    await runAll();
    const sent = fake.slack.find(({ channel: where }) => where === channel.id);
    expect(sent).toBeDefined();
    const text = String(sent!.text);
    expect(text).toContain('Session report · Claude Code\nRepo: acme/web (fix/checkout) · 1h 30m · 2 actions (1 flagged)');
    expect(text).toContain('Acme · Session summary · Claude Code · acme/web (fix/checkout) · 1h 30m');
    expect(text).toContain('2 actions reached shared tools (GitHub: 1, Slack: 1) · 1 needs attention.');
    expect(text).toContain('Opened pull request #318 · acme/web#318 · Reviewed');
    expect(text).toContain('Sent a message in #customers · Needs attention (Sensitive channels)');
    expect(JSON.stringify(sent!.blocks)).toContain('https://github.com/acme/web/pull/318');
  });
});

describe('only once per…', () => {
  it('lets the first run through for each repository, sends repeats down “Again”, and opens again after the window', async () => {
    const { workflow, action, dispatch, runAll, item, runs, account, workspaceId } = await setup();
    const id = await workflow(line([node('t', 'trigger.action'), node('o', 'logic.once', { per: 'repository', amount: 1, unit: 'hours' }), node('m', 'act.mark')], { m: 'first' }));
    const fire = async (actionId: string, repoName = repo) => {
      await action(actionId, { refs: { repo: repoName, pr: 42, url: commentUrl } });
      await dispatch({ type: 'action', actionId });
      await runAll();
    };
    await fire('first');
    await fire('again');
    await fire('other', 'acme/api');
    expect((await item('first'))?.workflowFlag).toBeDefined();
    expect((await item('again'))?.workflowFlag).toBeUndefined();
    expect((await item('other'))?.workflowFlag).toBeDefined();
    const again = (await runs(id)).find(({ actionId }) => actionId === 'again')!;
    expect((await account.query(api.workflows.runs.detail, { workspaceId, runId: again.id }))!.steps[0])
      .toMatchObject({ status: 'done', ports: ['repeat'], summary: 'Already went ahead for acme/web in the last an hour, so this run took “Again”.'.replace('the last an hour', 'the last an hour') });
    vi.advanceTimersByTime(61 * 60_000);
    await fire('later');
    expect((await item('later'))?.workflowFlag).toBeDefined();
  });
});

describe('workflow settings', () => {
  it('pauses every workflow, turns Undo and corrections off, and fills templates with the default Slack destination', async () => {
    const { workflow, connect, action, dispatch, runAll, runs, account, workspaceId, falseClaim, fake, t } = await setup();
    await connect('slack');
    await connect('github');
    const marks = await workflow(line([node('t', 'trigger.action'), node('m', 'act.mark')]));
    await account.mutation(api.workspaces.settings.updateWorkflows, { workspaceId, value: { workflowsPaused: true } });
    await action('paused');
    await dispatch({ type: 'action', actionId: 'paused' });
    await runAll();
    expect(await runs(marks)).toEqual([]);
    await account.mutation(api.workspaces.settings.updateWorkflows, { workspaceId, value: { workflowsPaused: false, workflowChangesOff: true } });
    const undo = await workflow(line([node('t', 'trigger.claim_false', { alsoWhenItBreaks: false }), node('u', 'act.undo', { optIn: true, cancelMinutes: 2 })]));
    await action('wrong');
    await falseClaim('wrong');
    await runAll();
    expect(fake.github.some(({ method }) => method === 'DELETE')).toBe(false);
    const [run] = await runs(undo);
    expect((await account.query(api.workflows.runs.detail, { workspaceId, runId: run.id }))!.steps[0])
      .toMatchObject({ status: 'skipped', summary: 'Undo and corrections are turned off in Workflow settings, so Reno left it alone.' });
    await account.mutation(api.workspaces.settings.updateWorkflows, { workspaceId, value: { workflowSlack: channel } });
    const fromTemplate = await account.mutation(api.workflows.manage.create, { workspaceId, template: 'claim-false-dm' });
    const created = await t.run((ctx) => ctx.db.get('workflows', fromTemplate));
    expect(created!.definition.nodes[1].settings.to).toEqual(channel);
    await expect(account.mutation(api.workspaces.settings.updateWorkflows, { workspaceId, value: { workflowSlack: { kind: 'dm', id: 'not-an-id', name: 'x' } } }))
      .rejects.toThrow('Choose a Slack person or channel again.');
  });
});

describe('runs across workflows', () => {
  it('filters runs by workflow, status and time', async () => {
    const { workflow, action, dispatch, runAll, account, workspaceId } = await setup();
    const marks = await workflow(line([node('t', 'trigger.action'), node('m', 'act.mark')]), { name: 'Marks' });
    const emails = await workflow(line([node('t', 'trigger.action'), node('e', 'act.email')]), { name: 'Emails' });
    await action('one');
    await dispatch({ type: 'action', actionId: 'one' });
    await runAll();
    const middle = Date.now();
    vi.advanceTimersByTime(60_000);
    await action('two', { result: 'error', error: 'rejected' });
    await dispatch({ type: 'action', actionId: 'two' });
    await runAll();
    const search = async (args: { workflowId?: Id<'workflows'>; status?: 'succeeded' | 'failed'; after?: number; before?: number }) =>
      (await account.query(api.workflows.runs.search, { workspaceId, paginationOpts: { cursor: null, numItems: 20 }, ...args })).page
        .map(({ workflowName, actionId }) => `${workflowName}:${actionId}`).sort();
    expect(await search({})).toEqual(['Emails:one', 'Emails:two', 'Marks:one', 'Marks:two']);
    expect(await search({ workflowId: marks })).toEqual(['Marks:one', 'Marks:two']);
    expect(await search({ after: middle })).toEqual(['Emails:two', 'Marks:two']);
    expect(await search({ before: middle, workflowId: emails })).toEqual(['Emails:one']);
    expect(await search({ status: 'failed' })).toEqual([]);
  });
});

describe('testing a workflow', () => {
  it('runs the steps on a recent claim, shows the message it would send, and changes nothing', async () => {
    const { connect, action, falseClaim, account, workspaceId, fake, t, runs, workflow } = await setup();
    await connect('slack');
    const id = await workflow(line([node('t', 'trigger.claim_false'), node('s', 'act.slack', { to: channel, note: 'Check {claim}' })]), { enabled: false });
    await action('wrong');
    await falseClaim('wrong');
    const definition: WorkflowDefinition = { version: 1, nodes: [
      node('t', 'trigger.claim_false', {}, 0, 0),
      node('if', 'logic.if', { condition: { match: 'all', rules: [{ field: 'repository', op: 'is', values: [repo] }] } }, 260, 0),
      node('s', 'act.slack', { to: channel, note: 'Check {claim}', quietHours: 'send' }, 520, -100),
      node('m', 'act.mark', {}, 520, 100), node('u', 'act.undo', { optIn: true }, 780, -100),
    ], edges: [
      { id: 'a', source: 't', sourceHandle: 'main', target: 'if' }, { id: 'b', source: 'if', sourceHandle: 'true', target: 's' },
      { id: 'c', source: 'if', sourceHandle: 'false', target: 'm' }, { id: 'd', source: 's', sourceHandle: 'main', target: 'u' },
    ] };
    const candidates = await account.query(api.workflows.test.candidates, { workspaceId, trigger: definition.nodes[0] });
    expect(candidates[0]).toMatchObject({ title: '“#42 is merged”', detail: 'Didn’t match', matches: true });
    const result = await account.action(api.workflows.test.run, { workspaceId, workflowId: id, workflowName: 'Fixture', definition, event: candidates[0].event, answer: 'approved' });
    expect(result.steps.map(({ nodeId, status }) => [nodeId, status])).toEqual([['if', 'done'], ['s', 'done'], ['u', 'skipped']]);
    expect(result.steps[0].summary).toBe('It matches, so the run would take Yes.');
    expect(result.steps[1].preview).toMatch(/^Check #42 is merged\nAcme · A claim didn’t match when sent\nIn Commented on a pull request · PR #42\n“#42 is merged”/);
    expect(result.steps[2].summary).toBe('Would skip: Connect GitHub so Reno can do this.');
    // Nothing was sent, saved or changed.
    expect(fake.slack).toEqual([]);
    expect(await runs(id)).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query('workflowMarks').collect())).toEqual([]);
  });
});

describe('the AI builder', () => {
  const call = (toolName: string, input: object, id = toolName) => ({ type: 'tool-call' as const, toolCallId: id, toolName, input: JSON.stringify(input) });
  /**
   * The mock model ends every step with "stop". Gemini ends a step that calls tools with "tool-calls", and that is what
   * makes the agent keep each step in the conversation, so this reports it the same way.
   */
  const toolModel = (contentSteps: NonNullable<Parameters<typeof mockModel>[0]>['contentSteps']) => {
    const model = mockModel({ contentSteps });
    const doStream = model.doStream.bind(model);
    model.doStream = async (options) => {
      const result = await doStream(options);
      let calledTools = false;
      return { ...result, stream: result.stream.pipeThrough(new TransformStream({
        transform(part, controller) {
          if (part.type === 'tool-call') calledTools = true;
          controller.enqueue(part.type === 'finish' && calledTools ? { ...part, finishReason: { unified: 'tool-calls' as const, raw: 'STOP' } } : part);
        },
      })) };
    };
    return model;
  };

  it('builds a draft from a request, step by step, that you review and apply', async () => {
    vi.stubEnv('GOOGLE_GENERATIVE_AI_API_KEY', 'fixture-key');
    const { account, workspaceId, t } = await setup();
    // Real timers: the reply streams in throttled writes, which wait on real time.
    vi.useRealTimers();
    builderModel.override = toolModel([
      [call('describe_workflow', {})],
      [call('set_trigger', { type: 'trigger.claim_false', settings: '{"alsoWhenItBreaks":false}' })],
      [call('add_step', { type: 'act.undo', after: { step: 'n1' }, settings: '{"optIn":true}' }, 'undo')],
      [call('add_step', { type: 'logic.approval', after: { step: 'n1' }, settings: '{"question":"Delete it?"}' }, 'ask')],
      [call('remove_step', { step: 'n2' })],
      [call('add_step', { type: 'act.undo', after: { step: 'n3', output: 'approved' } }, 'undo2')],
      [call('rename_workflow', { name: 'Ask before deleting' })],
      [{ type: 'text', text: 'It asks you before deleting a comment with a false claim. Pick what happens when you decline.' }],
    ]);
    try {
      const id = await account.mutation(api.workflows.manage.create, { workspaceId });
      const empty = { version: 1 as const, nodes: [], edges: [] };
      await account.mutation(api.workflows.builder.send, { workspaceId, workflowId: id, prompt: 'Ask me before deleting wrong comments', base: empty });
      await expect(account.mutation(api.workflows.builder.send, { workspaceId, workflowId: id, prompt: 'And another', base: empty }))
        .rejects.toThrow('Reno is still building. Wait for it, or stop it first.');
      await t.finishAllScheduledFunctions(() => {});
      const state = await account.query(api.workflows.builder.state, { workspaceId, workflowId: id });
      expect(state.build).toMatchObject({ status: 'ready', name: 'Ask before deleting' });
      const draft = state.build!.draft!;
      expect(draft.nodes.map(({ id: step, type }) => [step, type])).toEqual([['n1', 'trigger.claim_false'], ['n3', 'logic.approval'], ['n4', 'act.undo']]);
      expect(draft.nodes[2].settings).toMatchObject({ optIn: false });
      expect(draft.edges.map(({ source, sourceHandle, target }) => `${source}.${sourceHandle}>${target}`)).toEqual(['n1.main>n3', 'n3.approved>n4']);
      // The conversation shows what it did, and its answer.
      const messages = await account.query(api.workflows.builder.messages, {
        threadId: state.build!.threadId, paginationOpts: { cursor: null, numItems: 20 }, streamArgs: undefined,
      });
      const text = messages.page.map((message) => message.text).join('\n');
      expect(text).toContain('Ask me before deleting wrong comments');
      expect(text).toContain('It asks you before deleting a comment with a false claim.');
      // Each tool's result is a line in the panel, so it has to stay plain text.
      const outputs = messages.page.flatMap((message) => message.parts).flatMap((part) => 'output' in part && typeof part.output === 'string' ? [part.output] : []);
      expect(outputs).toContain('Added n2 (act.undo) after n1 (trigger.claim_false). “On its own” stays as it was: only the person can switch it on. Put Ask me first before this step instead.');
      // A new chat waits until the draft is applied or discarded.
      await expect(account.mutation(api.workflows.builder.newChat, { workspaceId, workflowId: id })).rejects.toThrow('Apply or discard the draft first.');
      // Applying happens in the editor; then the next message starts from the workflow again.
      await account.mutation(api.workflows.builder.settle, { workspaceId, workflowId: id });
      expect((await account.query(api.workflows.builder.state, { workspaceId, workflowId: id })).build).toMatchObject({ status: 'idle' });
      // Someone else can't read the conversation.
      const { other } = { other: (await t.run((ctx) => ctx.db.query('users').collect()))[1]._id };
      await expect(t.withIdentity({ subject: other }).query(api.workflows.builder.messages, {
        threadId: state.build!.threadId, paginationOpts: { cursor: null, numItems: 5 }, streamArgs: undefined,
      })).rejects.toThrow('This conversation is unavailable.');
      // A new chat puts this one in the history, titled by its first message, where it can be opened again.
      await account.mutation(api.workflows.builder.newChat, { workspaceId, workflowId: id });
      expect((await account.query(api.workflows.builder.state, { workspaceId, workflowId: id })).build).toBeNull();
      const chats = await account.query(api.workflows.builder.history, { workspaceId, workflowId: id, paginationOpts: { cursor: null, numItems: 10 } });
      expect(chats.page).toEqual([expect.objectContaining({ title: 'Ask me before deleting wrong comments', open: false })]);
      await account.mutation(api.workflows.builder.openChat, { workspaceId, workflowId: id, chatId: chats.page[0].id });
      expect((await account.query(api.workflows.builder.state, { workspaceId, workflowId: id })).build).toMatchObject({ threadId: state.build!.threadId, status: 'idle' });
      // Deleting the workflow deletes its chats.
      await account.mutation(api.workflows.manage.remove, { workspaceId, id });
      expect(await t.run((ctx) => ctx.db.query('workflowBuilds').collect())).toEqual([]);
    } finally {
      builderModel.override = undefined;
    }
  });

  it('refuses edits from a stopped reply, says when AI isn’t set up, and reports a failed model clearly', async () => {
    const { account, workspaceId, t } = await setup();
    // Real timers: the reply streams in throttled writes, which wait on real time.
    vi.useRealTimers();
    const id = await account.mutation(api.workflows.manage.create, { workspaceId });
    const empty = { version: 1 as const, nodes: [], edges: [] };
    await expect(account.mutation(api.workflows.builder.send, { workspaceId, workflowId: id, prompt: 'Hi', base: empty }))
      .rejects.toThrow('Ask Reno can’t run: This Reno server has no AI key. Set RENO_AI_PROVIDER and RENO_AI_KEY on it');
    expect(await account.query(api.workflows.builder.state, { workspaceId, workflowId: id }))
      .toMatchObject({ available: false, problem: expect.stringContaining('RENO_AI_KEY') });
    vi.stubEnv('GOOGLE_GENERATIVE_AI_API_KEY', 'fixture-key');
    builderModel.override = mockModel({ fail: { probability: 1, error: '429 Resource exhausted' } });
    try {
      await account.mutation(api.workflows.builder.send, { workspaceId, workflowId: id, prompt: 'Ping me', base: empty });
      await t.finishAllScheduledFunctions(() => {});
      expect((await account.query(api.workflows.builder.state, { workspaceId, workflowId: id })).build)
        .toMatchObject({ status: 'failed', error: 'The AI service is busy or over its quota. Try again in a minute.' });
      // A tool call from an older generation changes nothing.
      const build = (await t.run((ctx) => ctx.db.query('workflowBuilds').collect()))[0];
      const refused = await t.mutation(internal.workflows.builder.edit, { threadId: build.threadId, generation: build.generation - 1, op: { op: 'set_trigger', type: 'trigger.action' } });
      expect(refused).toBe('Stopped: the person stopped you or sent a new message. Make no more changes.');
      // A reply stopped or replaced before it began spends no AI call.
      const calls = async () => (await t.run((ctx) => ctx.db.query('aiUsage').collect())).reduce((sum, row) => sum + row.calls, 0);
      const spent = await calls();
      expect(spent).toBe(1);
      await t.action(internal.workflows.builder.generate, { threadId: build.threadId, generation: build.generation - 1, userId: build.userId, promptMessageId: 'unused' });
      expect(await calls()).toBe(spent);
    } finally {
      builderModel.override = undefined;
    }
  });
});

describe('sticky notes', () => {
  it('keeps a workflow’s notes when it’s saved, and they change nothing about how it runs', async () => {
    const { workflow, action, dispatch, runAll, runs, account, workspaceId } = await setup();
    const note = { id: 'note-1', position: { x: 80, y: -120 }, size: { width: 320, height: 140 }, text: '**Why:** flag every comment for review.' };
    const id = await workflow({ ...line([node('t', 'trigger.action'), node('m', 'act.mark')]), notes: [note] });
    expect((await account.query(api.workflows.manage.get, { workspaceId, id }))?.definition.notes).toEqual([note]);
    await action('noted');
    await dispatch({ type: 'action', actionId: 'noted' });
    await runAll();
    expect((await runs(id)).map(({ status }) => status)).toEqual(['succeeded']);
  });
});

describe('outbound governance actions: webhook, comment, PR reviewers, draft PR', () => {
  it('sends a signed HMAC-SHA256 webhook payload with chronological session actions and redacted secrets', async () => {
    const { workflow, action, dispatch, runAll, runs, t, user, workspaceId, fake } = await setup();
    const secret = 'whsec_test_signing_secret_123';
    const startedAt = Date.parse('2026-11-18T11:30:00Z');
    const endedAt = Date.parse('2026-11-18T11:48:00Z');
    await t.run(async (ctx) => {
      const existing = await ctx.db.query('sessions').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', 'session-1')).unique();
      if (existing) await ctx.db.patch('sessions', existing._id, { repo, branch: 'feat/ENG-214-checkout', startedAt, endedAt });
      else await ctx.db.insert('sessions', { userId: user, workspaceId, id: 'session-1', repo, branch: 'feat/ENG-214-checkout', startedAt, endedAt });
    });
    await action('pr-open', {
      at: startedAt + 60_000, app: 'github', type: 'pr_open', title: 'Opened PR #42 with key sk_live_51AbCdEfGhIjKlMnOpQrStUvWxYz123456',
      destination: `${repo}#42`, refs: { repo, pr: 42, url: `https://github.com/${repo}/pull/42` },
    });

    const id = await workflow(line([
      node('t', 'trigger.session_ended'),
      node('w', 'act.webhook', {
        url: 'https://hooks.example.com/reno',
        signingSecret: secret,
        format: 'detailed',
        note: '{agent} finished on {repository} ({branch}) — {action_count} actions ({duration})',
      }),
    ]));
    await dispatch({ type: 'session', sessionId: 'session-1' });
    await runAll();

    expect((await runs(id)).map(({ status }) => status)).toEqual(['succeeded']);
    expect(fake.webhooks).toHaveLength(1);
    const [call] = fake.webhooks;
    expect(call.headers['x-reno-event']).toBe('session');
    expect(call.headers['x-reno-timestamp']).toMatch(/^\d+$/);
    // Verify HMAC-SHA256 signature matches `${timestamp}.${rawBody}`.
    const sigHeader = call.headers['x-reno-signature-256'];
    expect(sigHeader).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const expectedSig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${call.headers['x-reno-timestamp']}.${call.raw}`));
    const expectedHex = [...new Uint8Array(expectedSig)].map((b) => b.toString(16).padStart(2, '0')).join('');
    expect(sigHeader).toBe(`t=${call.headers['x-reno-timestamp']},v1=${expectedHex}`);
    // Verify payload fields and redaction.
    expect(call.body).toMatchObject({
      version: '2026-01',
      event: 'session',
      message: `Claude Code finished on ${repo} (feat/ENG-214-checkout) — 1 actions (18m)`,
      session: expect.objectContaining({ id: 'session-1', repo, branch: 'feat/ENG-214-checkout', duration: '18m', actionCount: 1 }),
    });
    expect(call.raw).not.toContain('sk_live_51AbCdEfGhIjKlMnOpQrStUvWxYz123456');
    expect(call.raw).toContain('[redacted]');
  });

  it('comments on both linked GitHub PR and linked Linear issue (extracted from branch) on session end', async () => {
    const { workflow, connect, action, dispatch, runAll, runs, t, user, workspaceId, fake } = await setup();
    await connect('github');
    await connect('linear');
    const startedAt = Date.parse('2026-11-18T11:30:00Z');
    const endedAt = Date.parse('2026-11-18T11:48:00Z');
    await t.run(async (ctx) => {
      const existing = await ctx.db.query('sessions').withIndex('by_user_id', (q) => q.eq('userId', user).eq('id', 'session-1')).unique();
      if (existing) await ctx.db.patch('sessions', existing._id, { repo, branch: 'feat/ENG-214-checkout', startedAt, endedAt });
      else await ctx.db.insert('sessions', { userId: user, workspaceId, id: 'session-1', repo, branch: 'feat/ENG-214-checkout', startedAt, endedAt });
    });
    await action('pr-open', {
      at: startedAt + 60_000, app: 'github', type: 'pr_open', title: 'Opened pull request #42',
      destination: `${repo}#42`, refs: { repo, pr: 42, url: `https://github.com/${repo}/pull/42` },
    });

    const id = await workflow(line([
      node('t', 'trigger.session_ended'),
      node('c', 'act.comment', {
        target: 'both',
        includeSummary: true,
        note: '### Session wrap-up\n{agent} finished on `{branch}` ({duration})',
      }),
    ]));
    await dispatch({ type: 'session', sessionId: 'session-1' });
    await runAll();

    expect((await runs(id)).map(({ status }) => status)).toEqual(['succeeded']);
    const ghComments = fake.github.filter((req) => req.method === 'POST' && req.path === `/repos/${repo}/issues/42/comments`);
    expect(ghComments).toHaveLength(1);
    expect(String(ghComments[0].body?.body)).toContain('### Session wrap-up');
    expect(String(ghComments[0].body?.body)).toContain('Claude Code finished on `feat/ENG-214-checkout` (18m)');
    expect(String(ghComments[0].body?.body)).toContain(`[Opened pull request #42 · ${repo}#42](https://github.com/${repo}/pull/42)`);

    expect(fake.linearComments).toHaveLength(1);
    expect(fake.linearComments[0].issueId).toBe('lin-uuid-ENG-214');
    expect(fake.linearComments[0].body).toContain('### Session wrap-up');
  });

  it('requests explicit reviewers and CODEOWNERS matches on a PR while skipping the PR author', async () => {
    const { workflow, connect, action, dispatch, runAll, runs, fake } = await setup();
    await connect('github');
    const id = await workflow(line([
      node('t', 'trigger.action', { apps: ['github'], categories: ['github_pr_open'] }),
      node('r', 'act.github_request_review', {
        reviewers: ['bob', 'agent-bot'],
        teamReviewers: ['platform'],
        useCodeowners: true,
      }),
    ]));
    await action('pr-open', {
      app: 'github', type: 'pr_open', title: 'Opened pull request #42',
      destination: `${repo}#42`, refs: { repo, pr: 42, url: `https://github.com/${repo}/pull/42` },
    });
    await dispatch({ type: 'action', actionId: 'pr-open' });
    await runAll();

    expect((await runs(id)).map(({ status }) => status)).toEqual(['succeeded']);
    const req = fake.github.find((call) => call.method === 'POST' && call.path === `/repos/${repo}/pulls/42/requested_reviewers`);
    expect(req?.body).toEqual({
      reviewers: ['bob', 'alice', 'dba-lead'],
      team_reviewers: ['platform', 'security'],
    });
  });

  it('converts an open PR to draft via GitHub GraphQL and posts an optional reason comment', async () => {
    const { workflow, connect, action, dispatch, runAll, runs, fake } = await setup();
    await connect('github');
    const id = await workflow(line([
      node('t', 'trigger.action', { apps: ['github'], categories: ['github_pr_open'] }),
      node('d', 'act.github_draft_pr', { note: 'Moved to draft by Reno for review on {repository}.' }),
    ]));
    await action('pr-open', {
      app: 'github', type: 'pr_open', title: 'Opened pull request #42',
      destination: `${repo}#42`, refs: { repo, pr: 42, url: `https://github.com/${repo}/pull/42` },
    });
    await dispatch({ type: 'action', actionId: 'pr-open' });
    await runAll();

    expect((await runs(id)).map(({ status }) => status)).toEqual(['succeeded']);
    const gql = fake.github.find((call) => call.method === 'POST' && call.path === '/graphql');
    expect(gql?.body?.variables).toEqual({ pullRequestId: 'PR_kwDO_42' });
    const comment = fake.github.find((call) => call.method === 'POST' && call.path === `/repos/${repo}/issues/42/comments`);
    expect(comment?.body?.body).toBe(`Moved to draft by Reno for review on ${repo}.`);
  });

  it('previews webhook, comment, request reviewers, and draft PR in a dry run without making write calls', async () => {
    const { account, connect, action, workspaceId, fake } = await setup();
    await connect('github');
    await connect('linear');
    await action('pr-open', {
      app: 'github', type: 'pr_open', title: 'Fix ENG-214 checkout flow',
      destination: `${repo}#42`, refs: { repo, pr: 42, branch: 'feat/ENG-214-checkout', url: `https://github.com/${repo}/pull/42` },
    });
    const definition = line([
      node('t', 'trigger.action'),
      node('w', 'act.webhook', { url: 'https://hooks.example.com/reno', signingSecret: 'whsec_123' }),
      node('c', 'act.comment', { target: 'both', note: 'Audit note' }),
      node('r', 'act.github_request_review', { reviewers: ['alice'], useCodeowners: true }),
      node('d', 'act.github_draft_pr', { note: 'Hold until reviewed' }),
    ]);
    const result = await account.action(api.workflows.test.run, {
      workspaceId, workflowName: 'PR governance dry run', definition,
      event: { type: 'action', actionId: 'pr-open' }, answer: 'approved',
    });
    expect(result.outcome).toBe('succeeded');
    expect(result.steps.map(({ nodeId, status, summary }) => [nodeId, status, summary])).toEqual([
      ['w', 'done', 'Would POST signed JSON payload to hooks.example.com:'],
      ['c', 'done', `Would comment on GitHub ${repo}#42 and Linear ENG-214:`],
      ['r', 'done', `Would request review on ${repo}#42 from @alice, CODEOWNERS matches.`],
      ['d', 'done', `Would convert ${repo}#42 to draft and post comment:`],
    ]);
    expect(fake.webhooks).toHaveLength(0);
    expect(fake.linearComments).toHaveLength(0);
    expect(fake.github).toHaveLength(0);
  });

  it('searches GitHub collaborators, live users, org teams, repositories, and organizations', async () => {
    const { account, connect, action, workspaceId } = await setup();
    await action('pr-open', {
      app: 'github', type: 'pr_open', title: 'Opened PR #42',
      destination: `${repo}#42`, refs: { repo, pr: 42, url: `https://github.com/${repo}/pull/42` },
    });

    // Even before connecting GitHub, repo and org pickers suggest recently captured workspace repos/owners.
    expect(await account.action(api.integrations.githubDirectory.search, {
      workspaceId, kind: 'repo', query: '',
    })).toEqual([{ value: repo, label: repo, detail: 'Recent' }]);
    expect(await account.action(api.integrations.githubDirectory.search, {
      workspaceId, kind: 'org', query: '',
    })).toEqual([{ value: 'acme', label: 'acme', detail: 'Recent' }]);

    await connect('github');

    // Leading "@" shows workspace collaborators first (excluding bots) and live GitHub search matches.
    const users = await account.action(api.integrations.githubDirectory.search, {
      workspaceId, kind: 'user', query: '@ali',
    });
    expect(users).toEqual([
      { value: 'alice', label: '@alice', detail: 'Alice Chen', avatarUrl: 'https://avatars.githubusercontent.com/u/1' },
      { value: 'alison-dev', label: '@alison-dev', detail: 'GitHub', avatarUrl: 'https://avatars.githubusercontent.com/u/3' },
    ]);

    // Team search combines user teams and org teams, deduplicated by org/slug.
    const teams = await account.action(api.integrations.githubDirectory.search, {
      workspaceId, kind: 'team', query: '@acme/sec',
    });
    expect(teams).toEqual([
      { value: 'security', label: 'acme/security', detail: 'Security Team' },
    ]);

    // Repo search merges recent repos, user repos, and live GitHub repository search.
    const repos = await account.action(api.integrations.githubDirectory.search, {
      workspaceId, kind: 'repo', query: 'api',
    });
    expect(repos).toEqual([
      { value: 'acme/api', label: 'acme/api', detail: 'Private' },
      { value: 'acme/billing-api', label: 'acme/billing-api', detail: 'Private' },
    ]);

    // Org search merges recent repo owners, GitHub orgs, and personal account.
    const orgs = await account.action(api.integrations.githubDirectory.search, {
      workspaceId, kind: 'org', query: 'acme',
    });
    expect(orgs).toEqual([
      { value: 'acme', label: 'acme', detail: 'Recent', avatarUrl: 'https://avatars.githubusercontent.com/u/10' },
      { value: 'acme-labs', label: 'acme-labs', detail: 'Organization', avatarUrl: 'https://avatars.githubusercontent.com/u/11' },
    ]);
  });
});


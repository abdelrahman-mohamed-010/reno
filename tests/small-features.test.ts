import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import schema from '../convex/schema';
import { api, internal } from '../convex/_generated/api';
import { encrypt } from '../convex/model/crypto';
import { defaultNodeSettings, type WorkflowDefinition } from '../packages/core/index';
import { githubPrTarget } from '../apps/web/src/features/inbox/lib/github-pr';
import { buildSnoozeOptions } from '../apps/web/src/features/inbox/hooks/use-snooze';
import { applyLinearChange, linearIssueKey, linearLabelChange } from '../apps/web/src/features/inbox/lib/linear-issue';
import { registerWorkflow } from './support/workflow-test';
import { loadModules } from './support/convex-modules';

const modules = import.meta.glob('../convex/**/*.ts');
beforeAll(() => loadModules(modules), 60_000);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function setupConvex() {
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  const t = convexTest(schema, modules);
  retrier.register(t);
  limiter.register(t);
  workpool.register(t, 'claimChecks');
  registerWorkflow(t);
  const userId = await t.run((ctx) => ctx.db.insert('users', { name: 'Sample Person', email: 'sample@example.com' }));
  const account = t.withIdentity({ subject: userId });
  const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Acme' });
  return { t, userId, account, workspaceId };
}

describe('quick snooze presets (#10)', () => {
  it('provides 1h, 3h, tomorrow, next week, and optional until-checks-finish presets', () => {
    const basic = buildSnoozeOptions({ earliestAt: Date.now() });
    expect(basic.map((o) => o.id)).toEqual(['1h', '3h', 'tomorrow', 'week']);
    expect(basic.every((o) => !o.disabled)).toBe(true);

    const checking = buildSnoozeOptions({ earliestAt: Date.now(), checking: true });
    expect(checking.map((o) => o.id)).toEqual(['1h', '3h', 'tomorrow', 'week', 'checks']);
    expect(checking.at(-1)?.untilChecks).toBe(true);
  });
});

describe('github PR target helper (#13)', () => {
  it('extracts repo and PR number from refs or GitHub PR URL', () => {
    expect(githubPrTarget({ app: 'github', refs: { repo: 'acme/api', pr: 88 } })).toEqual({ repo: 'acme/api', pr: 88 });
    expect(githubPrTarget({
      app: 'github', refs: { url: 'https://github.com/acme/api/pull/91#issuecomment-123' },
    })).toEqual({ repo: 'acme/api', pr: 91 });
    expect(githubPrTarget({ app: 'github', refs: { url: 'https://github.com/acme/api/issues/91' } })).toBeUndefined();
    expect(githubPrTarget({ app: 'slack', refs: { channel: 'C1' } })).toBeUndefined();
  });
});

describe('test webhook ping action (#2)', () => {
  it('sends a signed HMAC-SHA256 test ping and rejects private URLs', async () => {
    const { account, workspaceId } = await setupConvex();
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const headers: Record<string, string> = {};
      new Headers(init?.headers).forEach((value, key) => { headers[key.toLowerCase()] = value; });
      calls.push({ url: input, headers, body: String(init?.body ?? '') });
      return Response.json({ ok: true, id: 'evt_1' }, { status: 200 });
    }));

    const reply = await account.action(api.workflows.test.pingWebhook, {
      workspaceId,
      url: 'https://hooks.example.com/reno',
      signingSecret: 'whsec_test_123456',
      workflowName: 'Alert webhook',
    });
    expect(reply.ok).toBe(true);
    expect(reply.status).toBe(200);
    expect(reply.signed).toBe(true);
    // Only the status comes back, never what the endpoint answered.
    expect(reply).not.toHaveProperty('snippet');
    expect(JSON.stringify(reply)).not.toContain('evt_1');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.headers['x-reno-event']).toBe('test');
    expect(calls[0]!.headers['x-reno-signature-256']).toMatch(/^t=\d+,v1=[a-f0-9]{64}$/);
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ event: 'test', workspace: { name: 'Acme' }, workflow: { name: 'Alert webhook' } });

    await expect(account.action(api.workflows.test.pingWebhook, {
      workspaceId,
      url: 'http://127.0.0.1:8080/hook',
    })).rejects.toThrow();
  });
});

describe('7-day workflow run stats (#6)', () => {
  it('aggregates total and failed runs over the last 7 days per workflow', async () => {
    const { t, userId, account, workspaceId } = await setupConvex();
    const definition: WorkflowDefinition = {
      version: 1,
      nodes: [
        { id: 't1', type: 'trigger.action', position: { x: 0, y: 0 }, settings: defaultNodeSettings('trigger.action') },
        { id: 'a1', type: 'act.mark', position: { x: 240, y: 0 }, settings: defaultNodeSettings('act.mark') },
      ],
      edges: [{ id: 'e1', source: 't1', sourceHandle: 'main', target: 'a1' }],
    };
    const workflowId = await account.mutation(api.workflows.manage.create, { workspaceId });
    await account.mutation(api.workflows.manage.save, {
      workspaceId, id: workflowId, revision: 1, name: 'Flag failures', definition,
    });
    const now = Date.now();
    const day = 86_400_000;
    await t.run(async (ctx) => {
      const insert = (status: 'succeeded' | 'failed', at: number, key: string) => ctx.db.insert('workflowRuns', {
        userId, workspaceId, workflowId, workflowName: 'Flag failures',
        event: { type: 'action', actionId: key }, eventKey: key,
        subject: { title: key }, definition, status, at,
      });
      await insert('succeeded', now - day, 'r1');
      await insert('failed', now - 2 * day, 'r2');
      await insert('succeeded', now - 3 * day, 'r3');
      // Older than 7 days — excluded from recentRuns
      await insert('failed', now - 10 * day, 'r-old');
    });

    const list = await account.query(api.workflows.manage.list, { workspaceId, since: now - 7 * day });
    expect(list).toHaveLength(1);
    expect(list[0]!.recentRuns).toEqual({ total: 3, failed: 1 });
    // Without a time to count from (the Runs page), the query reads no runs.
    const plain = await account.query(api.workflows.manage.list, { workspaceId });
    expect(plain[0]!.recentRuns).toBeUndefined();
  });
});

describe('Pull request state and Reviewers on a pull request item (#13)', () => {
  /** A pull request in GitHub's shape; `state` changes as the test asks for or takes back reviews. */
  async function setupPull() {
    const setup = await setupConvex();
    const encryptedToken = await encrypt('ghp_fixture_token_1234567890');
    await setup.t.run(async (ctx) => {
      await ctx.db.insert('integrations', { userId: setup.userId, workspaceId: setup.workspaceId, provider: 'github', encryptedToken });
      await ctx.db.insert('actions', {
        userId: setup.userId, workspaceId: setup.workspaceId, id: 'pr-item-1', sessionId: 's1', at: Date.now(),
        app: 'github', type: 'pr_open', title: 'Opened PR #42', destination: 'acme/web#42',
        tool: 'github.open_pr', result: 'ok', refs: { repo: 'acme/web', pr: 42 },
      });
    });
    const pull = {
      title: 'Fix login redirect', html_url: 'https://github.com/acme/web/pull/42', state: 'open', merged: false, draft: false,
      node_id: 'PR_node_42', user: { login: 'agent-author' },
      requested_reviewers: [{ login: 'sam', avatar_url: 'https://avatars.example/sam' }] as { login: string; avatar_url?: string }[],
      requested_teams: [] as { slug: string }[],
    };
    const reviews = [
      { user: { login: 'alex' }, state: 'APPROVED' },
      { user: { login: 'alex' }, state: 'COMMENTED' },
      { user: { login: 'dana' }, state: 'CHANGES_REQUESTED' },
      { user: { login: 'agent-author' }, state: 'COMMENTED' },
    ];
    const requests: { method: string; path: string; body?: Record<string, unknown> }[] = [];
    let refuse: number | undefined;
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      const method = init?.method ?? (body ? 'POST' : 'GET');
      requests.push({ method, path: url.pathname, body });
      if (url.pathname === '/repos/acme/web/pulls/42') return Response.json(pull);
      if (url.pathname === '/repos/acme/web/pulls/42/reviews') return Response.json(reviews);
      if (url.pathname === '/repos/acme/web/assignees') {
        return Response.json([{ login: 'sam' }, { login: 'lee' }, { login: 'agent-author' }, { login: 'ci-bot', type: 'Bot' }]);
      }
      if (url.pathname === '/orgs/acme/teams') return Response.json([{ slug: 'web-team' }]);
      if (url.pathname === '/repos/acme/web/pulls/42/requested_reviewers') {
        if (refuse) return Response.json({ message: 'Reviews may only be requested from collaborators.' }, { status: refuse });
        const users = (body?.reviewers as string[] | undefined) ?? [];
        const teams = (body?.team_reviewers as string[] | undefined) ?? [];
        if (method === 'POST') {
          pull.requested_reviewers.push(...users.map((login) => ({ login })));
          pull.requested_teams.push(...teams.map((slug) => ({ slug })));
        } else {
          pull.requested_reviewers = pull.requested_reviewers.filter(({ login }) => !users.includes(login));
          pull.requested_teams = pull.requested_teams.filter(({ slug }) => !teams.includes(slug));
        }
        return Response.json(pull, { status: method === 'POST' ? 201 : 200 });
      }
      if (url.pathname === '/graphql') {
        pull.draft = true;
        return Response.json({ data: { convertPullRequestToDraft: { pullRequest: { isDraft: true } } } });
      }
      return Response.json({}, { status: 404 });
    }));
    return { ...setup, pull, requests, refuse: (status?: number) => { refuse = status; } };
  }

  it('reads who is asked and who reviewed, as GitHub shows them, and who else can be asked', async () => {
    const { account, workspaceId, requests } = await setupPull();
    const status = await account.action(api.inbox.pullRequest.status, { workspaceId, actionId: 'pr-item-1' });
    expect(status).toMatchObject({ repo: 'acme/web', number: 42, title: 'Fix login redirect', state: 'open', author: 'agent-author' });
    // A later comment doesn't replace an approval; the author's own comment isn't a review.
    expect(status.reviewers.map(({ name, asked, review }) => [name, asked, review])).toEqual([
      ['sam', true, undefined], ['alex', false, 'approved'], ['dana', false, 'changes'],
    ]);

    const list = await account.action(api.inbox.pullRequest.people, { workspaceId, actionId: 'pr-item-1' });
    // Bots can't review (the app leaves out the author, who it knows from the status).
    expect(list.people.map(({ name }) => name)).toEqual(['sam', 'lee', 'agent-author']);
    expect(list.teams).toEqual([{ name: 'web-team', label: '@acme/web-team' }]);
    // Fewer than a page: GitHub sent everyone, so the list needs no search.
    expect(list.complete).toBe(true);
    expect(requests.find(({ path }) => path === '/repos/acme/web/assignees')).toBeTruthy();
  });

  it('asks for a search when GitHub may have more people than it sent, or sent none', async () => {
    const { account, workspaceId } = await setupPull();
    const fetchMock = vi.mocked(fetch);
    const answer = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => new URL(String(input)).pathname === '/repos/acme/web/assignees'
      ? Response.json(Array.from({ length: 50 }, (_, index) => ({ login: `person-${index}` })))
      : answer(input, init));
    expect((await account.action(api.inbox.pullRequest.people, { workspaceId, actionId: 'pr-item-1' })).complete).toBe(false);
    fetchMock.mockImplementation(async (input, init) => new URL(String(input)).pathname === '/repos/acme/web/assignees'
      ? Response.json({ message: 'Resource not accessible by personal access token' }, { status: 403 })
      : answer(input, init));
    expect(await account.action(api.inbox.pullRequest.people, { workspaceId, actionId: 'pr-item-1' })).toMatchObject({ people: [], complete: false });
  });

  it('asks someone, asks a reviewer again, takes a request back, and shows GitHub’s answer each time', async () => {
    const { account, workspaceId, requests } = await setupPull();
    const asked = await account.action(api.inbox.pullRequest.ask, { workspaceId, actionId: 'pr-item-1', kind: 'user', name: '@lee' });
    expect(requests.at(-3)).toMatchObject({ method: 'POST', path: '/repos/acme/web/pulls/42/requested_reviewers', body: { reviewers: ['lee'] } });
    expect(asked.reviewers.find(({ name }) => name === 'lee')).toMatchObject({ asked: true });

    // Asked again: the request is open, and what they said last stays known.
    const again = await account.action(api.inbox.pullRequest.ask, { workspaceId, actionId: 'pr-item-1', kind: 'user', name: 'dana' });
    expect(again.reviewers.find(({ name }) => name === 'dana')).toMatchObject({ asked: true, review: 'changes' });

    const team = await account.action(api.inbox.pullRequest.ask, { workspaceId, actionId: 'pr-item-1', kind: 'team', name: 'acme/web-team' });
    expect(requests.at(-3)?.body).toEqual({ team_reviewers: ['web-team'] });
    expect(team.reviewers.find(({ kind }) => kind === 'team')?.label).toBe('@acme/web-team');

    const back = await account.action(api.inbox.pullRequest.withdraw, { workspaceId, actionId: 'pr-item-1', kind: 'user', name: 'sam' });
    expect(requests.at(-3)).toMatchObject({ method: 'DELETE', body: { reviewers: ['sam'] } });
    expect(back.reviewers.some(({ name }) => name === 'sam')).toBe(false);

    await expect(account.action(api.inbox.pullRequest.ask, { workspaceId, actionId: 'pr-item-1', kind: 'user', name: 'not a login' }))
      .rejects.toThrow(/GitHub username/);
  });

  it('says why when GitHub refuses, and moves an open pull request back to draft but not a merged one', async () => {
    const { account, workspaceId, pull, refuse } = await setupPull();
    refuse(422);
    await expect(account.action(api.inbox.pullRequest.ask, { workspaceId, actionId: 'pr-item-1', kind: 'user', name: 'outsider' }))
      .rejects.toThrow(/may only be requested from collaborators/);
    refuse(403);
    await expect(account.action(api.inbox.pullRequest.ask, { workspaceId, actionId: 'pr-item-1', kind: 'user', name: 'lee' }))
      .rejects.toThrow(/Pull requests: Read and write/);
    refuse();

    const draft = await account.action(api.inbox.pullRequest.toDraft, { workspaceId, actionId: 'pr-item-1' });
    expect(draft.state).toBe('draft');

    pull.merged = true;
    pull.state = 'closed';
    await expect(account.action(api.inbox.pullRequest.toDraft, { workspaceId, actionId: 'pr-item-1' })).rejects.toThrow(/is merged/);
    const status = await account.action(api.inbox.pullRequest.status, { workspaceId, actionId: 'pr-item-1' });
    expect(status.state).toBe('merged');
  });

  it('only works on the person’s own pull request items', async () => {
    const { t, account, workspaceId } = await setupPull();
    const other = await t.run((ctx) => ctx.db.insert('users', { name: 'Other Person' }));
    await expect(t.withIdentity({ subject: other }).action(api.inbox.pullRequest.status, { workspaceId, actionId: 'pr-item-1' })).rejects.toThrow();
    await expect(t.withIdentity({ subject: other }).action(api.inbox.pullRequest.people, { workspaceId, actionId: 'pr-item-1' })).rejects.toThrow();
    await expect(account.action(api.inbox.pullRequest.status, { workspaceId, actionId: 'missing' })).rejects.toThrow(/can’t find this item/);
  });
});

describe('a workspace’s own secret formats (#20)', () => {
  it('saves a prefix or exact text, and refuses regular expressions and short patterns', async () => {
    const { account, workspaceId } = await setupConvex();
    await expect(account.mutation(api.workspaces.settings.update, {
      workspaceId, value: { redactions: [{ pattern: '(a+)+', mode: 'regex' as never }] },
    })).rejects.toThrow();
    await expect(account.mutation(api.workspaces.settings.update, {
      workspaceId, value: { redactions: [{ pattern: 'abc', mode: 'prefix' }] },
    })).rejects.toThrow(/at least 4/);

    await account.mutation(api.workspaces.settings.update, {
      workspaceId, value: { redactions: [{ pattern: ' acme_live_ ', mode: 'prefix', label: ' Internal API key ' }] },
    });
    const snapshot = await account.query(api.workspaces.manage.snapshot, { workspaceId });
    expect(snapshot?.settings.redactions).toEqual([{ pattern: 'acme_live_', mode: 'prefix', label: 'Internal API key' }]);
  });
});

describe('a workspace’s own secret formats at capture (#20)', () => {
  it('hides them before the action is saved, so claims, the inbox and workflows never see them', async () => {
    const { t, userId, account, workspaceId } = await setupConvex();
    vi.stubGlobal('fetch', vi.fn(async (input: string) => { throw new Error(`Unexpected request ${input}`); }));
    const machineId = await t.run((ctx) => ctx.db.insert('machines', { userId, label: 'Laptop', tokenHash: 'test-hash', createdAt: Date.now() }));
    const folderId = await account.mutation(api.capture.folders.link, { workspaceId, machineId, path: '/work/acme' });
    const before = await t.mutation(internal.capture.folders.sync, { tokenHash: 'test-hash', checks: [] });
    const routes = await t.mutation(internal.capture.folders.sync, { tokenHash: 'test-hash', revision: before?.revision, checks: [{ id: folderId, status: 'linked' }] });
    await account.mutation(api.workspaces.settings.update, {
      workspaceId, value: { redactions: [{ pattern: 'acme_live_', mode: 'prefix' }, { pattern: 'internal.acme.corp', mode: 'exact' }] },
    });

    await t.mutation(internal.capture.ingest.ingest, {
      tokenHash: 'test-hash', folderLinkId: folderId, folderRevision: routes!.revision,
      capture: {
        id: 'note-1', sessionId: 'session-1', at: Date.now(), kind: 'tool', result: 'ok', tool: 'mcp__linear__save_comment',
        content: 'Deployed with acme_live_9xK2pQ8 to Internal.Acme.Corp, see ENG-12.',
        refs: { commentId: '0f5c1b2a-1111-4222-8333-444455556666', issue: 'ENG-12' },
      } as never,
    });
    const row = await t.run(async (ctx) => ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', `workspace:${workspaceId}:machine:${machineId}:note-1`)).unique());
    expect(row?.content).toBe('Deployed with [redacted] to [redacted], see ENG-12.');
  });
});

describe('Add to Needs attention by hand', () => {
  const listArgs = { apps: [], sessions: [], search: '', paginationOpts: { cursor: null, numItems: 20 } };

  it('puts a reviewed, snoozed item in Needs attention, says why, and Undo puts back how it was', async () => {
    const { t, userId, account, workspaceId } = await setupConvex();
    await t.run((ctx) => ctx.db.insert('actions', {
      userId, workspaceId, id: 'plain-1', sessionId: 's1', at: Date.now(), app: 'github', type: 'comment', title: 'Commented on a pull request',
      destination: 'acme/web#12', tool: 'github.comment', result: 'ok', refs: { repo: 'acme/web', pr: 12 }, reviewed: true,
      snoozed: { until: Date.now() + 60 * 60 * 1000 },
    }));
    const inAttention = async () => (await account.query(api.inbox.items.list, { workspaceId, attention: true, ...listArgs })).page.map(({ item }) => item.id);
    expect(await inAttention()).toEqual([]);

    await account.mutation(api.inbox.items.flag, { workspaceId, id: 'plain-1', flagged: true });
    expect(await inAttention()).toEqual(['plain-1']);
    const row = await t.run((ctx) => ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', 'plain-1')).unique());
    expect(row).toMatchObject({ reviewed: false, manualFlag: { at: expect.any(Number) } });
    expect(row?.snoozed).toBeUndefined();
    // The sidebar's count reads the same reasons.
    const overview = await account.query(api.workspaces.manage.snapshot, { workspaceId, overviewOnly: true });
    expect(overview?.activity?.attention).toBe(1);

    // Undo: the flag goes and the item is reviewed again, as it was.
    await account.mutation(api.inbox.items.flag, { workspaceId, id: 'plain-1', flagged: false, reviewed: true });
    expect(await inAttention()).toEqual([]);
    const after = await t.run((ctx) => ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', 'plain-1')).unique());
    expect(after?.manualFlag).toBeUndefined();
    expect(after?.reviewed).toBe(true);
  });

  it('is a reason like the others: last in line, gone once reviewed, and a workflow can’t clear it', async () => {
    const { flagReasons, flagLabel } = await import('../packages/core/index');
    const base = { app: 'github' as const, type: 'comment', title: 'Commented', destination: 'acme/web#12', result: 'ok' as const };
    expect(flagReasons({ ...base, manualFlag: { at: 1 } })).toEqual([{ by: 'you', label: 'added by you', message: 'You added it to Needs attention.' }]);
    expect(flagLabel(flagReasons({ ...base, manualFlag: { at: 1 } })[0]!)).toBe('Added by you');
    expect(flagReasons({ ...base, manualFlag: { at: 1 }, reviewed: true })).toEqual([]);
    expect(flagReasons({ ...base, result: 'error', manualFlag: { at: 1 } }).map(({ by }) => by)).toEqual(['reno', 'you']);
  });

  it('only flags the person’s own items', async () => {
    const { t, userId, account, workspaceId } = await setupConvex();
    await t.run((ctx) => ctx.db.insert('actions', {
      userId, workspaceId, id: 'plain-2', sessionId: 's1', at: Date.now(), app: 'slack', type: 'message', title: 'Sent a Slack message',
      destination: '#releases', tool: 'slack.post', result: 'ok', refs: { channel: 'C0123456789' },
    }));
    const other = await t.run((ctx) => ctx.db.insert('users', { name: 'Other Person' }));
    await expect(t.withIdentity({ subject: other }).mutation(api.inbox.items.flag, { workspaceId, id: 'plain-2', flagged: true })).rejects.toThrow();
    await expect(account.mutation(api.inbox.items.flag, { workspaceId, id: 'missing', flagged: true })).rejects.toThrow(/can’t find this item/);
  });
});

describe('The Linear issue an item created, as it is in Linear now, and changing it from the item', () => {
  const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const issue = {
    id: u(99), identifier: 'ENG-15', title: 'Checkout retry: count retried requests', url: 'https://linear.app/acme/issue/ENG-15',
    priority: 2,
    state: { id: u(1), name: 'In Progress', type: 'started', color: '#f2c94c' },
    labels: { nodes: [{ id: u(21), name: 'Backend', color: '#5e6ad2', parent: null }, { id: u(22), name: 'Bug', color: 'url(javascript:x)', parent: { name: 'Type' } }] },
    assignee: { id: u(11), name: 'sam', displayName: 'Sam Rivera', avatarUrl: null },
    team: { id: u(40), key: 'ENG', name: 'Engineering' }, project: { id: u(31), name: 'Checkout reliability', color: '#f2994a' },
  };
  const shown = {
    key: 'ENG-15', title: 'Checkout retry: count retried requests', url: 'https://linear.app/acme/issue/ENG-15',
    state: { id: u(1), name: 'In Progress', type: 'started', color: '#f2c94c' },
    priority: { level: 2, label: 'High' },
    labels: [{ id: u(21), name: 'Backend', color: '#5e6ad2' }, { id: u(22), name: 'Bug', group: 'Type' }],
    assignee: { id: u(11), name: 'Sam Rivera' },
    team: { id: u(40), key: 'ENG', name: 'Engineering' }, project: { id: u(31), name: 'Checkout reliability', color: '#f2994a' },
  };

  async function setupIssue(connected = true) {
    const setup = await setupConvex();
    const encryptedToken = await encrypt('lin_api_fixture_token_1234567890');
    await setup.t.run(async (ctx) => {
      if (connected) await ctx.db.insert('integrations', { userId: setup.userId, workspaceId: setup.workspaceId, provider: 'linear', encryptedToken });
      await ctx.db.insert('actions', {
        userId: setup.userId, workspaceId: setup.workspaceId, id: 'linear-item-1', sessionId: 's1', at: Date.now(),
        app: 'linear', type: 'issue_create', title: 'Created ENG-15', destination: 'ENG-15',
        tool: 'mcp__linear__save_issue', result: 'ok', refs: { issue: 'ENG-15' },
      });
      await ctx.db.insert('actions', {
        userId: setup.userId, workspaceId: setup.workspaceId, id: 'linear-comment-1', sessionId: 's1', at: Date.now(),
        app: 'linear', type: 'comment', title: 'Commented on an issue', destination: 'ENG-15',
        tool: 'mcp__linear__save_comment', result: 'ok', refs: { issue: 'ENG-15' },
      });
    });
    const asked: { id: string; auth: string | null; query: string; input?: unknown }[] = [];
    let answer: { status: number; body: unknown } = { status: 200, body: { data: { issue } } };
    vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
      expect(String(input)).toBe('https://api.linear.app/graphql');
      const body = JSON.parse(String(init?.body)) as { query: string; variables: { id: string; input?: unknown } };
      asked.push({ id: body.variables.id, auth: new Headers(init?.headers).get('authorization'), query: body.query, ...body.variables.input ? { input: body.variables.input } : {} });
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } });
    }));
    return { ...setup, asked, answer: (next: typeof answer) => { answer = next; } };
  }

  it('reads status, priority, labels and their groups, assignee, team and project, keeping only real colors', async () => {
    const { account, workspaceId, asked } = await setupIssue();
    const read = await account.action(api.inbox.linearIssue.read, { workspaceId, actionId: 'linear-item-1' });
    expect(read).toEqual(shown);
    expect(asked.map(({ id, auth }) => ({ id, auth }))).toEqual([{ id: 'ENG-15', auth: 'lin_api_fixture_token_1234567890' }]);
  });

  it('leaves out what Linear doesn’t set', async () => {
    const { account, workspaceId, answer } = await setupIssue();
    answer({ status: 200, body: { data: { issue: { ...issue, priority: 0, state: { id: u(1), name: 'Odd', type: 'unknown' }, labels: { nodes: [] }, assignee: null, project: null } } } });
    const read = await account.action(api.inbox.linearIssue.read, { workspaceId, actionId: 'linear-item-1' });
    expect(read).toEqual({ key: 'ENG-15', title: issue.title, url: issue.url, labels: [], team: issue.team });
  });

  it('says what went wrong: not connected, no access, not found, or not an issue it wrote', async () => {
    const offline = await setupIssue(false);
    await expect(offline.account.action(api.inbox.linearIssue.read, { workspaceId: offline.workspaceId, actionId: 'linear-item-1' }))
      .rejects.toThrow(/Connect Linear in Settings → Integrations/);
    expect(offline.asked).toEqual([]);

    const { account, workspaceId, answer, asked } = await setupIssue();
    const read = () => account.action(api.inbox.linearIssue.read, { workspaceId, actionId: 'linear-item-1' });
    answer({ status: 401, body: { errors: [{ message: 'Authentication required' }] } });
    await expect(read()).rejects.toThrow(/can’t read this issue/);
    answer({ status: 200, body: { data: { issue: null }, errors: [{ message: 'Entity not found' }] } });
    await expect(read()).rejects.toThrow(/Linear can’t find ENG-15/);
    // A different issue back is treated as not found, never shown as this one.
    answer({ status: 200, body: { data: { issue: { ...issue, identifier: 'ENG-16' } } } });
    await expect(read()).rejects.toThrow(/Linear can’t find ENG-15/);
    // A comment on an issue isn't the issue the agent wrote, so Linear isn't asked, to read it or to change it.
    const before = asked.length;
    await expect(account.action(api.inbox.linearIssue.read, { workspaceId, actionId: 'linear-comment-1' })).rejects.toThrow(/doesn’t name a Linear issue/);
    await expect(account.action(api.inbox.linearIssue.update, { workspaceId, actionId: 'linear-comment-1', change: { field: 'priority', level: 1 } }))
      .rejects.toThrow(/doesn’t name a Linear issue/);
    expect(asked.length).toBe(before);
  });

  it('only reads and changes the person’s own items', async () => {
    const { t, workspaceId, asked } = await setupIssue();
    const other = t.withIdentity({ subject: await t.run((ctx) => ctx.db.insert('users', { name: 'Other Person' })) });
    await expect(other.action(api.inbox.linearIssue.read, { workspaceId, actionId: 'linear-item-1' })).rejects.toThrow();
    await expect(other.action(api.inbox.linearIssue.options, { workspaceId, actionId: 'linear-item-1' })).rejects.toThrow();
    await expect(other.action(api.inbox.linearIssue.update, { workspaceId, actionId: 'linear-item-1', change: { field: 'priority', level: 1 } })).rejects.toThrow();
    expect(asked).toEqual([]);
  });

  it('lists what each property can be: statuses in Linear’s order, active people with the person first, labels without groups, projects still going', async () => {
    const { account, workspaceId, answer, asked } = await setupIssue();
    const label = (id: number, name: string, extra: object = {}) => ({ id: u(id), name, color: '#5e6ad2', isGroup: false, parent: null, ...extra });
    answer({ status: 200, body: { data: {
      viewer: { id: u(13) },
      issue: { identifier: 'ENG-15', team: {
        states: { nodes: [
          { id: u(5), name: 'Done', type: 'completed', color: '#5e6ad2', position: 5 }, { id: u(2), name: 'In Review', type: 'started', color: '#5e6ad2', position: 3 },
          { id: u(1), name: 'In Progress', type: 'started', color: '#f2c94c', position: 2 }, { id: u(3), name: 'Backlog', type: 'backlog', color: '#bec2c8', position: 0 },
          { id: u(4), name: 'Todo', type: 'unstarted', color: '#e2e2e2', position: 1 },
        ] },
        members: { nodes: [
          { id: u(11), name: 'sam', displayName: 'Sam Rivera', avatarUrl: null, active: true, app: false },
          { id: u(12), name: 'gone', displayName: 'Former Member', avatarUrl: null, active: false, app: false },
          { id: u(13), name: 'alex', displayName: 'Alex Kim', avatarUrl: 'https://example.com/a.png', active: true, app: false },
          { id: u(14), name: 'bot', displayName: 'Some App', avatarUrl: null, active: true, app: true },
        ] },
        labels: { nodes: [label(21, 'Backend'), label(30, 'Type', { isGroup: true }), label(22, 'Bug', { parent: { id: u(30), name: 'Type' } })] },
        projects: { nodes: [
          { id: u(31), name: 'Checkout reliability', color: '#f2994a', status: { type: 'started' } },
          { id: u(32), name: 'Old launch', color: '#4ea7fc', status: { type: 'completed' } },
          { id: u(33), name: 'Billing', color: 'nope', status: { type: 'planned' } },
        ] },
      } },
      issueLabels: { nodes: [label(21, 'Backend'), label(25, 'Accessibility', { color: '#26b5ce' })] },
    } } });
    const options = await account.action(api.inbox.linearIssue.options, { workspaceId, actionId: 'linear-item-1' });
    expect(options.states.map(({ name }) => name)).toEqual(['Backlog', 'Todo', 'In Progress', 'In Review', 'Done']);
    expect(options.people).toEqual([
      { id: u(13), name: 'Alex Kim', avatarUrl: 'https://example.com/a.png', me: true }, { id: u(11), name: 'Sam Rivera', me: false },
    ]);
    expect(options.labels).toEqual([
      { id: u(25), name: 'Accessibility', color: '#26b5ce' }, { id: u(21), name: 'Backend', color: '#5e6ad2' },
      { id: u(22), name: 'Bug', color: '#5e6ad2', group: 'Type', groupId: u(30) },
    ]);
    expect(options.projects).toEqual([{ id: u(33), name: 'Billing' }, { id: u(31), name: 'Checkout reliability', color: '#f2994a' }]);
    expect(asked.map(({ id }) => id)).toEqual(['ENG-15']);
  });

  it('changes one property at a time, as the person, on the issue the item names, and shows it as Linear has it after', async () => {
    const { account, workspaceId, answer, asked } = await setupIssue();
    const update = (change: object) => account.action(api.inbox.linearIssue.update, { workspaceId, actionId: 'linear-item-1', change: change as never });
    answer({ status: 200, body: { data: { issueUpdate: { success: true, issue: { ...issue, state: { id: u(5), name: 'Done', type: 'completed', color: '#5e6ad2' } } } } } });
    const after = await update({ field: 'state', id: u(5) });
    expect(after.state).toEqual({ id: u(5), name: 'Done', type: 'completed', color: '#5e6ad2' });
    await update({ field: 'priority', level: 0 });
    await update({ field: 'assignee', id: null });
    await update({ field: 'project', id: u(31) });
    await update({ field: 'labels', add: [u(23)], remove: [u(22)] });
    expect(asked.map(({ id, input }) => ({ id, input }))).toEqual([
      { id: 'ENG-15', input: { stateId: u(5) } },
      { id: 'ENG-15', input: { priority: 0 } },
      { id: 'ENG-15', input: { assigneeId: null } },
      { id: 'ENG-15', input: { projectId: u(31) } },
      { id: 'ENG-15', input: { addedLabelIds: [u(23)], removedLabelIds: [u(22)] } },
    ]);
    expect(asked.every(({ query }) => query.includes('issueUpdate(id: $id, input: $input)'))).toBe(true);
  });

  it('refuses a change Linear wouldn’t take, says why, and never sends a write twice', async () => {
    const { account, workspaceId, answer, asked } = await setupIssue();
    const update = (change: object) => account.action(api.inbox.linearIssue.update, { workspaceId, actionId: 'linear-item-1', change: change as never });
    // Not one of Linear's ids, or not a priority: refused before Linear is asked.
    await expect(update({ field: 'state', id: 'ENG-1' })).rejects.toThrow(/isn’t one of Linear’s choices/);
    await expect(update({ field: 'priority', level: 7 })).rejects.toThrow(/No priority, Urgent, High, Medium and Low/);
    await expect(update({ field: 'labels', add: [], remove: [] })).rejects.toThrow(/Choose the labels/);
    expect(asked).toEqual([]);

    answer({ status: 403, body: { errors: [{ message: 'Forbidden' }] } });
    await expect(update({ field: 'priority', level: 1 })).rejects.toThrow(/key can’t change issues/);
    answer({ status: 200, body: { data: null, errors: [{ message: 'Not allowed', extensions: { type: 'forbidden' } }] } });
    await expect(update({ field: 'priority', level: 1 })).rejects.toThrow(/key can’t change issues/);
    answer({ status: 200, body: { data: null, errors: [{ message: 'Argument Validation Error', extensions: { userPresentableMessage: 'Only one label from a group can be applied.' } }] } });
    await expect(update({ field: 'labels', add: [u(23)], remove: [] })).rejects.toThrow('Linear didn’t make the change. Linear says: Only one label from a group can be applied.');
    answer({ status: 200, body: { data: { issueUpdate: { success: false, issue: null } } } });
    await expect(update({ field: 'priority', level: 1 })).rejects.toThrow(/Linear didn’t make the change/);
    const before = asked.length;
    answer({ status: 503, body: { errors: [{ message: 'Unavailable' }] } });
    await expect(update({ field: 'priority', level: 1 })).rejects.toThrow(/Linear didn’t answer/);
    expect(asked.length).toBe(before + 1);
  });
});

describe('Changing a Linear issue from the item, before Linear answers', () => {
  const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const options = {
    states: [{ id: u(1), name: 'Todo', type: 'unstarted' as const }, { id: u(2), name: 'Done', type: 'completed' as const, color: '#5e6ad2' }],
    people: [{ id: u(11), name: 'Sam Rivera', me: true }],
    labels: [
      { id: u(21), name: 'Backend' }, { id: u(22), name: 'Bug', group: 'Type', groupId: u(30) }, { id: u(23), name: 'Feature', group: 'Type', groupId: u(30) },
    ],
    projects: [{ id: u(31), name: 'Checkout reliability' }],
  };
  const issue = {
    key: 'ENG-15', title: 'Checkout retry', url: 'https://linear.app/acme/issue/ENG-15',
    state: { id: u(1), name: 'Todo', type: 'unstarted' as const }, priority: { level: 2 as const, label: 'High' },
    labels: [{ id: u(21), name: 'Backend' }, { id: u(22), name: 'Bug', group: 'Type' }], assignee: { id: u(11), name: 'Sam Rivera' },
  };

  it('shows each change at once, and leaves the issue as it was for a choice it doesn’t know', () => {
    expect(applyLinearChange(issue, { field: 'state', id: u(2) }, options).state).toEqual(options.states[1]);
    expect(applyLinearChange(issue, { field: 'state', id: u(9) }, options)).toBe(issue);
    expect(applyLinearChange(issue, { field: 'priority', level: 0 }, options)).not.toHaveProperty('priority');
    expect(applyLinearChange(issue, { field: 'priority', level: 1 }, options).priority).toEqual({ level: 1, label: 'Urgent' });
    expect(applyLinearChange(issue, { field: 'assignee', id: null }, options)).not.toHaveProperty('assignee');
    expect(applyLinearChange(issue, { field: 'project', id: u(31) }, options).project).toEqual({ id: u(31), name: 'Checkout reliability' });
    expect(applyLinearChange(issue, { field: 'labels', add: [u(23)], remove: [u(22)] }, options).labels.map(({ name }) => name)).toEqual(['Backend', 'Feature']);
  });

  it('keeps one label per group, as Linear does, and unchecks a label that’s on', () => {
    expect(linearLabelChange(issue, options, u(23))).toEqual({ field: 'labels', add: [u(23)], remove: [u(22)] });
    expect(linearLabelChange(issue, options, u(22))).toEqual({ field: 'labels', add: [], remove: [u(22)] });
    expect(linearLabelChange({ ...issue, labels: [] }, options, u(21))).toEqual({ field: 'labels', add: [u(21)], remove: [] });
  });

  it('reads the issue only for an issue the agent created or updated that went through', () => {
    const item = { app: 'linear', type: 'issue_create', result: 'ok', refs: { issue: 'eng-15' } } as const;
    expect(linearIssueKey(item)).toBe('ENG-15');
    expect(linearIssueKey({ ...item, result: 'error' })).toBeUndefined();
    expect(linearIssueKey({ ...item, type: 'comment' })).toBeUndefined();
    expect(linearIssueKey({ ...item, refs: { issue: 'not a key' } })).toBeUndefined();
  });
});

// Claim checks: extract statements with AI, verify them with provider data. See docs/claims.md and docs/claims-v1.md.
import { ConvexError, v } from 'convex/values';
import { action, internalAction, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx, env } from './_generated/server';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import {
  applyResult, claimAlarm, claimCheckOffer, claimMode, claimNotes, claimSource, combine, correction, defaultSettings, firstRunAt, groundStatements,
  redact, shareSignature, slackDestination, worstClaimState, type ClaimCheck, type ClaimContext,
} from '../packages/core/index';
import { assertWorkspace, decrypt, requireUser, sha256 } from './lib';
import { claimCheck, workspaceId } from './validators';
import { AiError, aiConfigured, aiFailure, extractStatements } from './ai';
import { runCheck, type Connections } from './checks';
import { githubAccess } from './githubApp';

const scope = { userId: v.string(), workspaceId };
const monthlyCalls = () => Math.max(1, Number(env.RENO_AI_MONTHLY_CALLS) || 1_000);
const sessionActions = 50;

type Settings = Doc<'workspace'>['settings'];

async function workspaceSettings(ctx: QueryCtx | MutationCtx, userId: string, workspaceId?: Id<'workspaces'>): Promise<Settings> {
  const row = await ctx.db.query('workspace').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).unique();
  return row?.settings ?? defaultSettings;
}

/** Called from ingestion. Schedules extraction for messages the agent sent to people, when the workspace allows it. */
type ClaimJob = { userId: string; workspaceId?: Id<'workspaces'>; actionId: string; item: { app: string; type: string; result: 'ok' | 'error'; content?: string } };

/** Marks a message as being checked, so it never looks unchecked while Reno works. False when it won't be checked. */
export async function markChecking(ctx: MutationCtx, settings: Settings, job: ClaimJob) {
  if (!aiConfigured() || !claimSource(job.item) || claimMode(settings) === 'skip') return false;
  const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', job.userId).eq('id', job.actionId)).unique();
  if (item) await ctx.db.patch('actions', item._id, { claimNote: claimNotes.checking });
  return true;
}

export async function queueClaims(ctx: MutationCtx, settings: Settings, job: ClaimJob) {
  if (!await markChecking(ctx, settings, job)) return;
  await ctx.scheduler.runAfter(0, internal.claims.extract, { userId: job.userId, workspaceId: job.workspaceId, actionId: job.actionId, attempt: 0 });
}

/** Check a message again, for example after connecting an integration. Replaces its earlier results. */
export const recheck = mutation({
  args: { workspaceId, actionId: v.string() },
  handler: async (ctx, { workspaceId, actionId }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) throw new ConvexError('This action is unavailable.');
    if (!aiConfigured()) throw new ConvexError('Claim checks aren’t available on this Reno server.');
    if (!claimSource(item)) throw new ConvexError('Reno only checks messages the agent sends to people.');
    if (claimMode(await workspaceSettings(ctx, userId, workspaceId)) === 'skip') throw new ConvexError('Turn on claim checks in Capture rules first.');
    const previous = await ctx.db.query('statements').withIndex('by_user_action', (q) => q.eq('userId', userId).eq('actionId', actionId)).take(50);
    if (!claimCheckOffer(item, previous.flatMap((row) => row.checks))) throw new ConvexError('Checking again would give the same answer.');
    for (const row of previous) {
      if (row.job && !row.closedAt) await ctx.scheduler.cancel(row.job);
      await ctx.db.delete('statements', row._id);
    }
    await ctx.db.patch('actions', item._id, { claimState: undefined, claimCount: undefined, claimAttention: undefined, claimNote: claimNotes.checking });
    await ctx.scheduler.runAfter(0, internal.claims.extract, { userId, workspaceId, actionId, attempt: 0 });
  },
});

export const extractionInput = internalQuery({
  args: { ...scope, actionId: v.string() },
  handler: async (ctx, { userId, workspaceId, actionId }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId || !item.content) return null;
    const sessionId = item.sessionId;
    const [session, recent, settings] = await Promise.all([
      ctx.db.query('sessions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', sessionId)).unique(),
      ctx.db.query('actions').withIndex('by_user_workspace_session_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('sessionId', sessionId))
        .order('desc').take(sessionActions),
      workspaceSettings(ctx, userId, workspaceId),
    ]);
    const source = claimSource(item);
    if (!source || claimMode(settings) === 'skip') return null;
    if (await ctx.db.query('statements').withIndex('by_user_action', (q) => q.eq('userId', userId).eq('actionId', item.id)).first()) return null;
    const repo = session && session.workspaceId === workspaceId ? session.repo : undefined;
    const prs = new Map<string, { repo: string; pr: number }>();
    const issues = new Set<string>();
    const sentryIssues = new Set<string>();
    for (const row of recent) {
      const rowRepo = row.refs.repo ?? repo;
      if (row.refs.pr && rowRepo) prs.set(`${rowRepo.toLowerCase()}#${row.refs.pr}`, { repo: rowRepo, pr: row.refs.pr });
      if (row.app === 'sentry' && row.refs.issue) sentryIssues.add(row.refs.issue);
      else if (row.refs.issue && /^[A-Z][A-Z0-9]*-\d+$/i.test(row.refs.issue)) issues.add(row.refs.issue.toUpperCase());
      else if (row.refs.issue && rowRepo && /^#\d+$/.test(row.refs.issue)) issues.add(`${rowRepo}${row.refs.issue}`);
    }
    const text = item.content;
    const subjectRepo = item.refs.repo ?? repo;
    const subject = item.refs.pr && subjectRepo ? { repo: subjectRepo, pr: item.refs.pr } : undefined;
    if (subject) prs.set(`${subject.repo.toLowerCase()}#${subject.pr}`, subject);
    return {
      text, source: source.source, destination: item.destination, sessionId,
      context: { text, repo, prs: [...prs.values()], issues: [...issues], sentryIssues: [...sentryIssues], subject } satisfies ClaimContext,
      session: { repo, branch: session?.branch },
    };
  },
});

export const reserveAi = internalMutation({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    const month = new Date().toISOString().slice(0, 7);
    const row = await ctx.db.query('aiUsage').withIndex('by_user_month', (q) => q.eq('userId', userId).eq('month', month)).unique();
    if ((row?.calls ?? 0) >= monthlyCalls()) return false;
    if (row) await ctx.db.patch('aiUsage', row._id, { calls: row.calls + 1 });
    else await ctx.db.insert('aiUsage', { userId, month, calls: 1, inputTokens: 0, outputTokens: 0 });
    return true;
  },
});

export const recordAiUsage = internalMutation({
  args: { userId: v.string(), inputTokens: v.number(), outputTokens: v.number() },
  handler: async (ctx, { userId, inputTokens, outputTokens }) => {
    const month = new Date().toISOString().slice(0, 7);
    const row = await ctx.db.query('aiUsage').withIndex('by_user_month', (q) => q.eq('userId', userId).eq('month', month)).unique();
    if (row) await ctx.db.patch('aiUsage', row._id, { inputTokens: row.inputTokens + inputTokens, outputTokens: row.outputTokens + outputTokens });
  },
});

export const clearChecking = internalMutation({
  args: { ...scope, actionId: v.string() },
  handler: async (ctx, { userId, workspaceId, actionId }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (item && item.workspaceId === workspaceId && item.claimNote === claimNotes.checking) await ctx.db.patch('actions', item._id, { claimNote: undefined });
  },
});

export const noteAction = internalMutation({
  args: { ...scope, actionId: v.string(), note: v.optional(v.string()) },
  handler: async (ctx, { userId, workspaceId, actionId, note }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (item && item.workspaceId === workspaceId) await ctx.db.patch('actions', item._id, { claimNote: note });
  },
});

export const extract = internalAction({
  args: { ...scope, actionId: v.string(), attempt: v.number() },
  handler: async (ctx, args): Promise<void> => {
    const { userId, workspaceId, actionId, attempt } = args;
    const input = await ctx.runQuery(internal.claims.extractionInput, { userId, workspaceId, actionId });
    // Nothing to do (checks turned off meanwhile, or already checked): don't leave it saying “Checking…”.
    if (!input) { await ctx.runMutation(internal.claims.clearChecking, { userId, workspaceId, actionId }); return; }
    const note = (text?: string) => ctx.runMutation(internal.claims.noteAction, { userId, workspaceId, actionId, note: text });
    if (!await ctx.runMutation(internal.claims.reserveAi, { userId })) {
      await note('Claim checks are paused for this month.');
      return;
    }
    let raw: unknown;
    try {
      const result = await extractStatements({
        source: input.source, destination: input.destination, text: redact(input.text).slice(0, 5000),
        session: {
          repo: input.session.repo, branch: input.session.branch, issues: input.context.issues, sentryIssues: input.context.sentryIssues,
          postedOn: input.context.subject && `${input.context.subject.repo}#${input.context.subject.pr}`,
          pullRequests: input.context.prs.map(({ repo, pr }) => `${repo}#${pr}`),
        },
      });
      raw = result.statements;
      await ctx.runMutation(internal.claims.recordAiUsage, { userId, inputTokens: result.inputTokens, outputTokens: result.outputTokens });
    } catch (error) {
      if (!(error instanceof AiError)) console.error(`Claim extraction failed: ${error instanceof Error ? error.message : String(error)}`);
      const retryable = !(error instanceof AiError) || error.status === 429 || error.status >= 500;
      if (retryable && attempt < 2) {
        await ctx.scheduler.runAfter(60_000 * 2 ** attempt, internal.claims.extract, { ...args, attempt: attempt + 1 });
        return;
      }
      await note(aiFailure(error));
      return;
    }
    const statements = groundStatements(raw, input.context);
    const shared = await Promise.all(statements.map((statement) => sha256(`${input.sessionId}\n${shareSignature(statement.checks)}`)));
    await ctx.runMutation(internal.claims.save, {
      userId, workspaceId, actionId,
      statements: statements.map((statement, index) => ({ ...statement, shareKey: statement.checks.length ? shared[index] : `${shared[index]}:${index}` })),
    });
  },
});

/** Recalculates the claim summary on the action: the worst state and whether it needs attention. */
async function refreshAction(ctx: MutationCtx, item: Doc<'actions'>, settings: Settings) {
  const claims = await ctx.db.query('statements').withIndex('by_user_action', (q) => q.eq('userId', item.userId).eq('actionId', item.id)).take(50);
  const scoped = claims.filter((claim) => claim.workspaceId === item.workspaceId);
  const state = worstClaimState(scoped.map((claim) => claim.state));
  const ruleReview = scoped.length > 0 && claimMode(settings) === 'attention';
  const claimAttention = scoped.some((claim) => claimAlarm(claim.state)) || ruleReview;
  await ctx.db.patch('actions', item._id, { claimState: state, claimCount: scoped.length || undefined, claimAttention: claimAttention || undefined, claimNote: scoped.length ? undefined : claimNotes.none });
}

async function schedule(ctx: MutationCtx, claimId: Id<'statements'>, checks: { done: boolean; nextAt?: number }[], generation: number) {
  const next = checks.flatMap((check) => !check.done && check.nextAt ? [check.nextAt] : []);
  if (!next.length) return undefined;
  return ctx.scheduler.runAt(Math.min(...next), internal.claims.run, { claimId, generation });
}

export const save = internalMutation({
  args: {
    ...scope, actionId: v.string(),
    statements: v.array(v.object({ quote: v.string(), meaning: v.string(), checks: v.array(claimCheck), shareKey: v.string() })),
  },
  handler: async (ctx, { userId, workspaceId, actionId, statements }) => {
    const settings = await workspaceSettings(ctx, userId, workspaceId);
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) return;
    if (await ctx.db.query('statements').withIndex('by_user_action', (q) => q.eq('userId', userId).eq('actionId', item.id)).first()) return;
    const now = Date.now();
    for (const [index, statement] of statements.entries()) {
      const checks = statement.checks.map((check) => ({ ...check, nextAt: firstRunAt(check as ClaimCheck, item.at, now) }));
      const { state, verified } = combine(checks as ClaimCheck[]);
      const claimId = await ctx.db.insert('statements', {
        userId, workspaceId, id: `${item.id}#${index}`, actionId: item.id, sessionId: item.sessionId, at: item.at,
        quote: statement.quote, meaning: statement.meaning, checks, state, verified, shareKey: statement.shareKey,
        history: [{ at: now, state }], generation: 0,
      });
      const job = await schedule(ctx, claimId, checks, 0);
      if (job) await ctx.db.patch('statements', claimId, { job });
      else await ctx.db.patch('statements', claimId, { closedAt: now });
    }
    await refreshAction(ctx, item, settings);
  },
});

export const runContext = internalQuery({
  args: { claimId: v.id('statements') },
  handler: async (ctx, { claimId }) => {
    const claim = await ctx.db.get('statements', claimId);
    if (!claim) return null;
    const connection = (provider: 'github' | 'linear' | 'sentry') => ctx.db.query('integrations')
      .withIndex('by_user_workspace_provider', (q) => q.eq('userId', claim.userId).eq('workspaceId', claim.workspaceId).eq('provider', provider)).unique();
    const [github, linear, sentry, item] = await Promise.all([connection('github'), connection('linear'), connection('sentry'),
      ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', claim.userId).eq('id', claim.actionId)).unique()]);
    return { claim, slackPeople: item && item.workspaceId === claim.workspaceId ? item.slackNames?.people : undefined, github: github && { encryptedToken: github.encryptedToken, githubApp: github.githubApp }, linear: linear?.encryptedToken, sentry: sentry?.sentry && { connection: sentry.sentry, token: sentry.encryptedToken } };
  },
});

const checkResult = v.object({
  state: v.union(v.literal('pending'), v.literal('holds'), v.literal('fails'), v.literal('unavailable')),
  unavailable: claimCheck.fields.unavailable, note: v.optional(v.string()), evidence: claimCheck.fields.evidence, pinned: claimCheck.fields.pinned,
});

export const run = internalAction({
  args: { claimId: v.id('statements'), generation: v.number() },
  handler: async (ctx, { claimId, generation }): Promise<void> => {
    const data = await ctx.runQuery(internal.claims.runContext, { claimId });
    if (!data || data.claim.generation !== generation || data.claim.closedAt) return;
    const connections: Connections = { slackPeople: data.slackPeople };
    try {
      if (data.github) {
        // One read-only token per repository per run, however many checks need it.
        const github = data.github;
        const tokens = new Map<string, Promise<string>>();
        connections.github = (repo) => {
          const key = repo.toLowerCase();
          if (!tokens.has(key)) tokens.set(key, githubAccess(github, repo, 'read'));
          return tokens.get(key)!;
        };
      }
      if (data.linear) connections.linear = await decrypt(data.linear);
      if (data.sentry) connections.sentry = { connection: data.sentry.connection, token: await decrypt(data.sentry.token) };
    } catch { /* A credential that can't be read counts as not connected. */ }
    const now = Date.now();
    const due = data.claim.checks.flatMap((check, index) => !check.done && (check.nextAt ?? 0) <= now + 5_000 ? [{ check, index }] : []);
    const results = await Promise.all(due.map(async ({ check, index }) => ({
      index, runs: check.runs, result: await runCheck(check as ClaimCheck, connections, data.claim.at),
    })));
    await ctx.runMutation(internal.claims.record, { claimId, generation, results });
  },
});

export const record = internalMutation({
  args: { claimId: v.id('statements'), generation: v.number(), results: v.array(v.object({ index: v.number(), runs: v.number(), result: checkResult })) },
  handler: async (ctx, { claimId, generation, results }) => {
    const claim = await ctx.db.get('statements', claimId);
    // A job from an older generation lost the race to a newer one. Its results are ignored.
    if (!claim || claim.generation !== generation || claim.closedAt) return;
    const now = Date.now();
    const checks = [...claim.checks];
    for (const { index, runs, result } of results) {
      const current = checks[index];
      if (!current || current.runs !== runs || current.done) continue;
      const applied = applyResult(current as ClaimCheck, result, claim.at, now);
      checks[index] = { ...applied.check, nextAt: applied.nextAt };
    }
    const { state, verified } = combine(checks as ClaimCheck[], { state: claim.state, verified: claim.verified });
    const next = generation + 1;
    const job = await schedule(ctx, claimId, checks, next);
    const history = state === claim.state ? claim.history : [...claim.history, { at: now, state }].slice(-20);
    await ctx.db.patch('statements', claimId, { checks, state, verified, history, generation: next, job, closedAt: job ? undefined : now });

    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', claim.userId).eq('id', claim.actionId)).unique();
    if (!item || item.workspaceId !== claim.workspaceId) return;
    const settings = await workspaceSettings(ctx, claim.userId, claim.workspaceId);
    const raised = claimAlarm(state) && state !== claim.state;
    // A new problem needs a fresh look, even if the item was reviewed before.
    if (raised && item.reviewed) await ctx.db.patch('actions', item._id, { reviewed: false });
    await refreshAction(ctx, item, settings);
    const destination = slackDestination(settings);
    if (raised && destination && settings.activityNotifications && settings.activityNotifications !== 'off') {
      await ctx.scheduler.runAfter(0, internal.pipeline.deliverNotification, {
        notification: { kind: 'claim', userId: claim.userId, workspaceId: claim.workspaceId, id: claim.id, destination },
      });
    }
  },
});

export type ClaimView = {
  id: string; quote: string; meaning: string; state: Doc<'statements'>['state']; at: number; closed: boolean;
  checks: Pick<ClaimCheck, 'name' | 'args' | 'state' | 'unavailable' | 'note' | 'evidence' | 'done'>[];
  correction?: string; posted?: { at: number; url?: string };
};

export const forAction = query({
  args: { workspaceId, actionId: v.string() },
  handler: async (ctx, { workspaceId, actionId }): Promise<ClaimView[]> => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const claims = await ctx.db.query('statements').withIndex('by_user_action', (q) => q.eq('userId', userId).eq('actionId', actionId)).take(50);
    return claims.filter((claim) => claim.workspaceId === workspaceId).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))
      .map((claim) => ({
        id: claim.id, quote: claim.quote, meaning: claim.meaning, state: claim.state, at: claim.at, closed: Boolean(claim.closedAt),
        checks: claim.checks.map(({ name, args, state, unavailable, note, evidence, done }) => ({ name: name as ClaimCheck['name'], args, state, unavailable, note, evidence, done })),
        correction: claimAlarm(claim.state) ? correction(claim.checks as ClaimCheck[]) : undefined,
        posted: claim.correction,
      }));
  },
});

// ---------------------------------------------------------------------------------------------
// Post correction: one click, never automatic. The reply goes where the statement was made.

export const correctionContext = internalQuery({
  args: { ...scope, id: v.string() },
  handler: async (ctx, { userId, workspaceId, id }) => {
    const claim = await ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
    if (!claim || claim.workspaceId !== workspaceId) return null;
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', claim.actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) return null;
    const provider = item.app === 'slack' || item.app === 'github' || item.app === 'linear' ? item.app : undefined;
    const connection = provider ? await ctx.db.query('integrations')
      .withIndex('by_user_workspace_provider', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', provider)).unique() : null;
    return { claim, item, connection: connection && { encryptedToken: connection.encryptedToken, githubApp: connection.githubApp } };
  },
});

export const markCorrection = internalMutation({
  args: { ...scope, id: v.string(), url: v.optional(v.string()) },
  handler: async (ctx, { userId, workspaceId, id, url }) => {
    const claim = await ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
    if (claim && claim.workspaceId === workspaceId && !claim.correction) await ctx.db.patch('statements', claim._id, { correction: { at: Date.now(), url } });
  },
});

async function post(url: string, token: string, body: unknown, raw = false) {
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { Authorization: raw ? token : `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: response.ok ? await response.json() as Record<string, unknown> : null };
}

export const postCorrection = action({
  args: { workspaceId, id: v.string() },
  handler: async (ctx, { workspaceId, id }): Promise<{ url?: string }> => {
    const userId = await requireUser(ctx);
    const data = await ctx.runQuery(internal.claims.correctionContext, { userId, workspaceId, id });
    if (!data) throw new ConvexError('This claim is unavailable.');
    const { claim, item } = data;
    const text = claimAlarm(claim.state) ? correction(claim.checks as ClaimCheck[]) : undefined;
    if (!text) throw new ConvexError('There is no correction to post for this claim.');
    if (claim.correction) throw new ConvexError('The correction was already posted.');
    if (!data.connection) throw new ConvexError(`Connect ${item.app === 'github' ? 'GitHub' : item.app === 'linear' ? 'Linear' : 'Slack'} to post the correction.`);
    // GitHub: a write token for this one repository. Through the app, the correction is posted as the app, not as you.
    const token = item.app === 'github' ? await githubAccess(data.connection, item.refs.repo ?? '', 'write') : await decrypt(data.connection.encryptedToken);
    let url: string | undefined;
    try {
      if (item.app === 'slack') {
        const thread = item.refs.threadId ?? item.refs.messageId;
        if (!item.refs.channel || !thread) throw new ConvexError('Reno doesn’t know which Slack message to reply to. Copy the correction instead.');
        const sent = await post('https://slack.com/api/chat.postMessage', token, { channel: item.refs.channel, thread_ts: thread, text, unfurl_links: false });
        if (!sent.body?.ok) {
          throw new ConvexError(sent.body?.error === 'not_in_channel' || sent.body?.error === 'channel_not_found'
            ? 'Add the Reno app to that channel to post the correction.' : 'Slack didn’t accept the correction. Copy it instead.');
        }
      } else if (item.app === 'github') {
        const number = item.refs.pr ?? Number(item.refs.issue?.replace('#', ''));
        if (!item.refs.repo || !Number.isSafeInteger(number) || number <= 0) throw new ConvexError('Reno doesn’t know which pull request to comment on. Copy the correction instead.');
        const repo = item.refs.repo.split('/').map(encodeURIComponent).join('/');
        const sent = await post(`https://api.github.com/repos/${repo}/issues/${number}/comments`, token, { body: text });
        if (sent.status !== 201) throw new ConvexError('The GitHub connection can’t comment there. It needs permission to write issues and pull requests.');
        url = typeof sent.body?.html_url === 'string' ? sent.body.html_url : undefined;
      } else if (item.app === 'linear') {
        const raw = token.startsWith('lin_api_');
        if (!item.refs.issue) throw new ConvexError('Reno doesn’t know which Linear issue to comment on. Copy the correction instead.');
        const found = await post('https://api.linear.app/graphql', token, { query: 'query RenoIssueId($id: String!) { issue(id: $id) { id } }', variables: { id: item.refs.issue } }, raw);
        const issueId = (found.body?.data as { issue?: { id?: string } } | undefined)?.issue?.id;
        if (!issueId) throw new ConvexError('The Linear connection can’t find that issue.');
        const sent = await post('https://api.linear.app/graphql', token, {
          query: 'mutation RenoCorrection($issueId: String!, $body: String!) { commentCreate(input: { issueId: $issueId, body: $body }) { success comment { url } } }',
          variables: { issueId, body: text },
        }, raw);
        const created = (sent.body?.data as { commentCreate?: { success?: boolean; comment?: { url?: string } } } | undefined)?.commentCreate;
        if (!created?.success) throw new ConvexError('Linear didn’t accept the comment. The connection may not be allowed to comment.');
        url = created.comment?.url;
      } else {
        throw new ConvexError('Reno can’t post corrections there. Copy it instead.');
      }
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      throw new ConvexError('Reno couldn’t reach the service to post the correction. Try again.');
    }
    const safeUrl = url && /^https:\/\//.test(url) ? url.slice(0, 1000) : undefined;
    await ctx.runMutation(internal.claims.markCorrection, { userId, workspaceId, id, url: safeUrl });
    return { url: safeUrl };
  },
});

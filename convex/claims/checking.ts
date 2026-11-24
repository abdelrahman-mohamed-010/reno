// Checking claims: each statement's checks run against GitHub, Linear and Sentry, and run again until they settle.
import { v } from 'convex/values';
import { internalAction, internalMutation, internalQuery } from '../_generated/server';
import { internal } from '../_generated/api';
import { applyResult, claimAlarm, combine, type ClaimCheck } from '../../packages/core/index';
import { queueWorkflowEvent } from '../workflows/lib/events';
import { cancelSnooze } from '../model/snooze';
import { decrypt } from '../model/crypto';
import { loadSettings } from '../model/settings';
import { githubAccess } from '../integrations/providers/githubApp';
import { runCheck, type Connections } from './lib/checks';
import { refreshAction, schedule } from './lib/queue';
import { claimCheck } from '../validators';

const checkResult = v.object({
  state: v.union(v.literal('pending'), v.literal('holds'), v.literal('fails'), v.literal('unavailable')),
  unavailable: claimCheck.fields.unavailable, note: v.optional(v.string()), evidence: claimCheck.fields.evidence, pinned: claimCheck.fields.pinned,
});

export const runContext = internalQuery({
  args: { claimId: v.id('statements') },
  handler: async (ctx, { claimId }) => {
    const claim = await ctx.db.get('statements', claimId);
    if (!claim || claim.archivedAt) return null;
    const connection = (provider: 'github' | 'linear' | 'sentry') => ctx.db.query('integrations')
      .withIndex('by_user_workspace_provider', (q) => q.eq('userId', claim.userId).eq('workspaceId', claim.workspaceId).eq('provider', provider)).unique();
    const [github, linear, sentry, item] = await Promise.all([connection('github'), connection('linear'), connection('sentry'),
      ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', claim.userId).eq('id', claim.actionId)).unique()]);
    const posts = claim.checks.some((check) => check.name === 'reno.posted') ? (await ctx.db.query('actions')
      .withIndex('by_user_workspace_session_at', (q) => q.eq('userId', claim.userId).eq('workspaceId', claim.workspaceId).eq('sessionId', claim.sessionId))
      .order('desc').take(300)).flatMap((row) => row.result !== 'ok' || !['slack', 'linear', 'github'].includes(row.app) ? [] : [{
      app: row.app, title: row.title, at: row.at, url: row.refs.url,
      places: [row.destination, row.refs.issue, row.refs.channel, row.slackNames?.channel, row.refs.pr ? `#${row.refs.pr}` : undefined]
        .filter((place): place is string => Boolean(place)),
    }]) : undefined;
    return { claim, posts, slackPeople: item && item.workspaceId === claim.workspaceId ? item.slackNames?.people : undefined, github: github && { encryptedToken: github.encryptedToken, githubApp: github.githubApp }, linear: linear?.encryptedToken, sentry: sentry?.sentry && { connection: sentry.sentry, token: sentry.encryptedToken } };
  },
});

export const run = internalAction({
  args: { claimId: v.id('statements'), generation: v.number() },
  handler: async (ctx, { claimId, generation }): Promise<void> => {
    const data = await ctx.runQuery(internal.claims.checking.runContext, { claimId });
    if (!data || data.claim.generation !== generation || data.claim.closedAt) return;
    const connections: Connections = { slackPeople: data.slackPeople, posts: data.posts };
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
    await ctx.runMutation(internal.claims.checking.record, { claimId, generation, results });
  },
});

export const record = internalMutation({
  args: { claimId: v.id('statements'), generation: v.number(), results: v.array(v.object({ index: v.number(), runs: v.number(), result: checkResult })) },
  handler: async (ctx, { claimId, generation, results }) => {
    const claim = await ctx.db.get('statements', claimId);
    // A job from an older generation lost the race to a newer one. Its results are ignored.
    if (!claim || claim.archivedAt || claim.generation !== generation || claim.closedAt) return;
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
    // A check a workflow asked for reports back to that workflow only, once the statement settles.
    const fromWorkflow = claim.recheckedBy === 'workflow';
    const settled = state !== 'checking';
    await ctx.db.patch('statements', claimId, {
      checks, state, verified, history, generation: next, job, closedAt: job ? undefined : now,
      ...(fromWorkflow && settled && { recheckedBy: undefined }),
    });

    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', claim.userId).eq('id', claim.actionId)).unique();
    if (!item || item.workspaceId !== claim.workspaceId) return;
    const settings = await loadSettings(ctx, { userId: claim.userId, workspaceId: claim.workspaceId });
    const raised = claimAlarm(state) && state !== claim.state;
    // A new problem needs a fresh look, even if the item was reviewed or snoozed before.
    if (raised && (item.reviewed || item.snoozed)) {
      await cancelSnooze(ctx, item);
      await ctx.db.patch('actions', item._id, { reviewed: false, snoozed: undefined });
    }
    await refreshAction(ctx, item, settings);
    if (settled && state !== claim.state) {
      await queueWorkflowEvent(ctx, { userId: claim.userId, workspaceId: claim.workspaceId }, {
        type: 'claim', actionId: claim.actionId, claimId: claim.id, state, topic: claim.shareKey,
      }, { origin: fromWorkflow ? 'workflow' : 'agent' });
    }
  },
});

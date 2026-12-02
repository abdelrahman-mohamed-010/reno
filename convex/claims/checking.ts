// Checking claims: each statement's checks run against GitHub, Linear and Sentry, and run again until they settle.
import { v } from 'convex/values';
import { internalAction, internalMutation, internalQuery } from '../_generated/server';
import { internal } from '../_generated/api';
import { applyResult, claimAlarm, claimResolution, combine, type ClaimCheck, type ClaimResolution } from '../../packages/core/index';
import { queueWorkflowEvent } from '../workflows/lib/events';
import { cancelSnooze } from '../model/snooze';
import { loadSettings } from '../model/settings';
import { loadCheckAccess, openConnections, runCheck } from './lib/checks';
import { refreshAction, schedule } from './lib/queue';
import { checkResult } from '../validators';

export const runContext = internalQuery({
  args: { claimId: v.id('statements') },
  handler: async (ctx, { claimId }) => {
    const claim = await ctx.db.get('statements', claimId);
    if (!claim || claim.archivedAt) return null;
    return { claim, ...await loadCheckAccess(ctx, claim) };
  },
});

export const run = internalAction({
  args: { claimId: v.id('statements'), generation: v.number() },
  handler: async (ctx, { claimId, generation }): Promise<void> => {
    const data = await ctx.runQuery(internal.claims.checking.runContext, { claimId });
    if (!data || data.claim.generation !== generation || data.claim.closedAt) return;
    const connections = await openConnections(data);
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
    const found = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', claim.userId).eq('id', claim.actionId)).unique();
    const item = found && found.workspaceId === claim.workspaceId ? found : null;
    // "As said" stays; whether it is still a problem follows the later looks (true now, holding again). A claim in a
    // message that is already gone (the agent deleted it) needs no attention.
    const gone = item?.live?.state === 'deleted' ? item.live : undefined;
    const resolved: ClaimResolution | undefined = claimResolution({ state, checks: checks as ClaimCheck[], resolved: claim.resolved })
      ?? (claimAlarm(state) && gone ? { at: now, reason: 'message_gone', since: gone.at } : undefined);
    const next = generation + 1;
    const job = await schedule(ctx, claimId, checks, next);
    const history = state === claim.state ? claim.history : [...claim.history, { at: now, state }].slice(-20);
    // A check a workflow asked for reports back to that workflow only, once the statement settles.
    const fromWorkflow = claim.recheckedBy === 'workflow';
    const settled = state !== 'checking';
    await ctx.db.patch('statements', claimId, {
      checks, state, verified, history, generation: next, job, closedAt: job ? undefined : now, resolved,
      ...(fromWorkflow && settled && { recheckedBy: undefined }),
    });

    if (!item) return;
    const settings = await loadSettings(ctx, { userId: claim.userId, workspaceId: claim.workspaceId });
    // An alarm that is already resolved (its message is gone) isn't a new problem: nothing to look at or act on.
    const raised = claimAlarm(state) && state !== claim.state && !resolved;
    // A new problem needs a fresh look, even if the item was reviewed or snoozed before.
    if (raised && (item.reviewed || item.snoozed)) {
      await cancelSnooze(ctx, item);
      await ctx.db.patch('actions', item._id, { reviewed: false, snoozed: undefined });
    }
    await refreshAction(ctx, item, settings);
    if (settled && state !== claim.state && !(claimAlarm(state) && resolved)) {
      await queueWorkflowEvent(ctx, { userId: claim.userId, workspaceId: claim.workspaceId }, {
        type: 'claim', actionId: claim.actionId, claimId: claim.id, state, topic: claim.shareKey,
      }, { origin: fromWorkflow ? 'workflow' : 'agent' });
    }
  },
});

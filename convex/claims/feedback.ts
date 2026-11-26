// "Was Reno right?" on a claim that didn't match: the answers measure how often a "didn't match" is right. They are kept
// in `claimFeedback`, without the message, past the 14-day activity window.
import { ConvexError, v } from 'convex/values';
import { internalQuery, mutation, query } from '../_generated/server';
import { claimAlarm, claimResolution, type ClaimCheck, type ClaimResolution } from '../../packages/core/index';
import { assertWorkspace, requireUser } from '../model/auth';
import { loadSettings } from '../model/settings';
import { feedbackReason, workspaceId } from '../validators';
import { cancelClaimChanges } from '../workflows/lib/runs';
import { refreshAction } from './lib/queue';

/**
 * Rates Reno's verdict on one statement. "Wrong" takes the alarm out of Needs attention (resolved as `marked_wrong`);
 * changing the answer back to "right" brings it back, unless the claim resolved some other way. You can change your
 * answer while the statement exists.
 */
export const rate = mutation({
  args: { workspaceId, id: v.string(), right: v.boolean(), reason: v.optional(feedbackReason) },
  handler: async (ctx, { workspaceId, id, right, reason }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const claim = await ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
    if (!claim || claim.archivedAt || claim.workspaceId !== workspaceId) throw new ConvexError('This claim is unavailable.');
    if (!claimAlarm(claim.state)) throw new ConvexError('Only claims that didn’t match can be rated.');
    const now = Date.now();
    const failed = claim.checks.find((check) => check.state === 'fails');
    const raised = claim.history.find((entry) => claimAlarm(entry.state))?.at;
    const fields = {
      userId, workspaceId, actionId: claim.actionId, statementId: claim.id, shareKey: claim.shareKey,
      check: failed?.name ?? 'unknown', verdict: claim.state,
      // How long after the message Reno first looked: late looks are the usual cause of a wrong verdict.
      lagMs: Math.max(0, (failed?.firstLookAt ?? raised ?? claim.at) - claim.at),
      right, reason: right ? undefined : reason, at: now,
    };
    const previous = await ctx.db.query('claimFeedback').withIndex('by_user_statement', (q) => q.eq('userId', userId).eq('statementId', claim.id)).first();
    if (previous) await ctx.db.patch('claimFeedback', previous._id, fields);
    else await ctx.db.insert('claimFeedback', fields);

    const markedWrong = claim.resolved?.reason === 'marked_wrong';
    const resolved: ClaimResolution | undefined = right
      ? markedWrong ? claimResolution({ state: claim.state, checks: claim.checks as ClaimCheck[] }) : claim.resolved
      : markedWrong ? claim.resolved : { at: now, reason: 'marked_wrong' };
    if (resolved !== claim.resolved) await ctx.db.patch('statements', claim._id, { resolved });
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', claim.actionId)).unique();
    if (item && item.workspaceId === workspaceId) await refreshAction(ctx, item, await loadSettings(ctx, { userId, workspaceId }));
    // A wrong verdict is no reason to change anything: workflow corrections and Undos this claim started, still in their
    // cancel window, are canceled. Returns what was canceled, as the run history names it.
    return { canceled: right ? [] : await cancelClaimChanges(ctx, { userId, workspaceId }, claim) };
  },
});

/** Your answers on one item's claims, so its claims section can show them. */
export const forAction = query({
  args: { workspaceId, actionId: v.string() },
  handler: async (ctx, { workspaceId, actionId }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const rows = await ctx.db.query('claimFeedback').withIndex('by_user_action', (q) => q.eq('userId', userId).eq('actionId', actionId)).take(50);
    return rows.filter((row) => row.workspaceId === workspaceId)
      .map(({ statementId, right, reason, at }) => ({ statementId, right, reason, at }));
  },
});

/**
 * How often "didn't match" was right, by check and reason, for a person's workspace: read from the Convex dashboard.
 * Claims stay off by default until at least 95% of 20 or more answers say Reno was right.
 */
export const summary = internalQuery({
  args: { userId: v.string(), workspaceId },
  handler: async (ctx, { userId, workspaceId }) => {
    const rows = await ctx.db.query('claimFeedback').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId))
      .order('desc').take(1_000);
    const byCheck: Record<string, { right: number; wrong: number }> = {};
    const reasons: Record<string, number> = {};
    for (const row of rows) {
      const counts = byCheck[row.check] ??= { right: 0, wrong: 0 };
      if (row.right) counts.right += 1;
      else {
        counts.wrong += 1;
        reasons[row.reason ?? 'none'] = (reasons[row.reason ?? 'none'] ?? 0) + 1;
      }
    }
    const right = rows.filter((row) => row.right).length;
    return { answers: rows.length, right, share: rows.length ? right / rows.length : undefined, byCheck, reasons };
  },
});

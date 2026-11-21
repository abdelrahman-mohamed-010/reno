// Undo something the agent did, using the workspace's own connection. Always confirmed in the UI first.
// The work itself is in lib/undo.ts, shared with the workflow Undo step.
import { ConvexError, v } from 'convex/values';
import { action, internalMutation, internalQuery } from '../_generated/server';
import { internal } from '../_generated/api';
import { providerNames, undoPlan } from '../../packages/core/index';
import { requireUser } from '../model/auth';
import { workspaceId } from '../validators';
import { runUndo } from './lib/undo';

export const undoContext = internalQuery({
  args: { userId: v.string(), workspaceId, actionId: v.string() },
  handler: async (ctx, { userId, workspaceId, actionId }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) return null;
    const plan = undoPlan(item);
    const connection = plan?.ok ? await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', plan.provider)).unique() : null;
    return { item, connection: connection && {
      encryptedToken: connection.encryptedToken, githubApp: connection.githubApp,
      slackAccount: connection.slackAccount && { encryptedToken: connection.slackAccount.encryptedToken },
    } };
  },
});

export const markUndone = internalMutation({
  args: { userId: v.string(), workspaceId, actionId: v.string(), note: v.optional(v.string()) },
  handler: async (ctx, { userId, workspaceId, actionId, note }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    // Undoing something means you looked at it, so it leaves Needs attention.
    if (item && item.workspaceId === workspaceId && !item.undone) await ctx.db.patch('actions', item._id, { undone: { at: Date.now(), note }, reviewed: true });
  },
});

export const undo = action({
  args: { workspaceId, actionId: v.string() },
  handler: async (ctx, { workspaceId, actionId }): Promise<{ note?: string }> => {
    const userId = await requireUser(ctx);
    const data = await ctx.runQuery(internal.inbox.undo.undoContext, { userId, workspaceId, actionId });
    if (!data) throw new ConvexError('This action is unavailable.');
    const { item } = data;
    const plan = undoPlan(item);
    if (!plan) throw new ConvexError('There is nothing to undo for this action.');
    if (!plan.ok) throw new ConvexError(plan.reason);
    if (item.undone) throw new ConvexError('This was already undone.');
    if (item.commentEditLease && item.commentEditLease.until > Date.now()) throw new ConvexError('Wait for the comment edit to finish.');
    if (!data.connection) throw new ConvexError(`Connect ${providerNames[plan.provider]} in this workspace to undo it.`);
    const { note } = await runUndo(item, data.connection);
    await ctx.runMutation(internal.inbox.undo.markUndone, { userId, workspaceId, actionId, note });
    return { note };
  },
});

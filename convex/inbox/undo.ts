// Undo something the agent did, using the workspace's own connection. Always confirmed in the UI first: `check` looks at
// what Undo would change (for the confirm), and `undo` looks again before it changes anything. One Undo at a time per item.
// The work itself is in lib/undo.ts, shared with the workflow Undo step. What Undo sees of a comment or Slack message
// (still there, edited by someone, already deleted) and what it deletes is recorded on the item (lib/live.ts).
import { ConvexError, v } from 'convex/values';
import { action, internalMutation, internalQuery } from '../_generated/server';
import { internal } from '../_generated/api';
import { providerNames, undoPlan } from '../../packages/core/index';
import { requireUser } from '../model/auth';
import { randomToken } from '../model/crypto';
import { knownTimeZone } from '../model/preferences';
import { workspaceId } from '../validators';
import { EditedSince, lookBeforeUndo, messageKinds, runUndo, undoLeaseMs, type UndoLook } from './lib/undo';
import { recordLive } from './lib/live';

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
      slackAccount: connection.slackAccount && { encryptedToken: connection.slackAccount.encryptedToken }, sentry: connection.sentry,
    } };
  },
});

const scope = { userId: v.string(), workspaceId, actionId: v.string(), lease: v.string() };

/** Takes the item's Undo lease, so a second click or a workflow can't undo it at the same time. */
export const reserve = internalMutation({
  args: scope,
  handler: async (ctx, { userId, workspaceId, actionId, lease }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) throw new ConvexError('This action is unavailable.');
    if (item.undone) throw new ConvexError('This was already undone.');
    const now = Date.now();
    if (item.commentEditLease && item.commentEditLease.until > now) throw new ConvexError('Wait for the comment edit to finish.');
    if (item.undoLease && item.undoLease.until > now) throw new ConvexError('Reno is already undoing this. Wait a moment, then check the item.');
    await ctx.db.patch('actions', item._id, { undoLease: { id: lease, until: now + undoLeaseMs } });
    return item;
  },
});

/** Gives the lease back when Undo stopped without changing anything. */
export const release = internalMutation({
  args: scope,
  handler: async (ctx, { userId, workspaceId, actionId, lease }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (item && item.workspaceId === workspaceId && item.undoLease?.id === lease) await ctx.db.patch('actions', item._id, { undoLease: undefined });
  },
});

/**
 * Records the Undo. `deleted`: the message is gone, deleted by Reno now, or already deleted by `someone` when Undo found
 * it gone (then, as when Reno sees it gone on its own, its claims that didn't match need no attention any more).
 */
export const markUndone = internalMutation({
  args: { ...scope, note: v.optional(v.string()), deleted: v.optional(v.union(v.literal('reno'), v.literal('someone'))) },
  handler: async (ctx, { userId, workspaceId, actionId, lease, note, deleted }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) return;
    // Undoing something means you looked at it, so it leaves Needs attention. Who did it is kept for the record.
    const now = Date.now();
    await ctx.db.patch('actions', item._id, {
      ...(!item.undone && { undone: { at: now, note, by: 'you' as const }, reviewed: true }),
      ...(item.undoLease?.id === lease && { undoLease: undefined }),
    });
    if (deleted) await recordLive(ctx, item, { state: 'deleted' }, now, { by: deleted });
  },
});

/**
 * What Undo would find now, for the confirm: `ready`, `gone` (already deleted or closed), `no_access` (the connection
 * can't see it any more), `edited` (someone edited it since, at `editedAt`) or `unknown` (with why). Changes nothing.
 */
export const check = action({
  args: { workspaceId, actionId: v.string(), timeZone: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, actionId, timeZone }): Promise<UndoLook> => {
    const userId = await requireUser(ctx);
    const data = await ctx.runQuery(internal.inbox.undo.undoContext, { userId, workspaceId, actionId });
    if (!data) throw new ConvexError('This action is unavailable.');
    const { item } = data;
    const plan = undoPlan(item, { timeZone: knownTimeZone(timeZone) });
    if (!plan) throw new ConvexError('There is nothing to undo for this action.');
    // Undone already: its message, if it had one, is recorded as deleted by Reno too.
    if (item.undone) return { state: 'gone', note: 'This was already undone.' };
    if (!plan.ok) throw new ConvexError(plan.reason);
    if (!data.connection) throw new ConvexError(`Connect ${providerNames[plan.provider]} in this workspace to undo it.`);
    const { look, message } = await lookBeforeUndo(item, data.connection, { timeZone: knownTimeZone(timeZone) });
    // The item shows what Undo just saw: still there, edited by someone, or already deleted.
    if (message) await ctx.runMutation(internal.inbox.comments.saveLive, { userId, workspaceId, actionId, look: message, checkedAt: Date.now() });
    return look;
  },
});

/**
 * Undoes the action after looking again. `editedAt`: the edit time the confirm showed (from `check`), when someone
 * edited the comment since the agent posted it; without it, or after a newer edit, Undo refuses and says so.
 */
export const undo = action({
  args: { workspaceId, actionId: v.string(), editedAt: v.optional(v.number()), timeZone: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, actionId, editedAt, timeZone }): Promise<{ note?: string }> => {
    const userId = await requireUser(ctx);
    const data = await ctx.runQuery(internal.inbox.undo.undoContext, { userId, workspaceId, actionId });
    if (!data) throw new ConvexError('This action is unavailable.');
    const plan = undoPlan(data.item, { timeZone: knownTimeZone(timeZone) });
    if (!plan) throw new ConvexError('There is nothing to undo for this action.');
    if (data.item.undone) throw new ConvexError('This was already undone.');
    if (!plan.ok) throw new ConvexError(plan.reason);
    if (!data.connection) throw new ConvexError(`Connect ${providerNames[plan.provider]} in this workspace to undo it.`);
    const lease = randomToken('undo_');
    const args = { userId, workspaceId, actionId, lease };
    // Read fresh under the lease: another Undo may have finished meanwhile.
    const item = await ctx.runMutation(internal.inbox.undo.reserve, args);
    try {
      const { note, kind } = await runUndo(item, data.connection, { editedAt, time: { timeZone: knownTimeZone(timeZone) } });
      // A message Undo deleted, or found already deleted (that's when it returns a note).
      const deleted = messageKinds.has(kind) ? note ? 'someone' as const : 'reno' as const : undefined;
      await ctx.runMutation(internal.inbox.undo.markUndone, { ...args, note, deleted });
      return { note };
    } catch (error) {
      // Someone edited it since: the item says so too.
      if (error instanceof EditedSince) {
        await ctx.runMutation(internal.inbox.comments.saveLive, {
          userId, workspaceId, actionId, look: { state: 'edited', editedAt: error.editedAt, text: error.text }, checkedAt: Date.now(),
        });
      }
      throw error;
    } finally {
      await ctx.runMutation(internal.inbox.undo.release, args);
    }
  },
});

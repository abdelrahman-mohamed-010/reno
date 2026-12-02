// Undo something the agent did, using the workspace's own connection. Always confirmed in the UI first: `check` looks at
// what Undo would change (for the confirm), and `undo` looks again before it changes anything. One Undo at a time per item.
// The work itself is in lib/undo.ts, shared with the workflow Undo step. What Undo sees of a comment or Slack message
// (still there, edited by someone, already deleted) and what it deletes is recorded on the item (lib/live.ts).
import { ConvexError, v } from 'convex/values';
import { action, internalMutation, internalQuery, type ActionCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { providerNames, repeatWindow, undoPlan } from '../../packages/core/index';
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
    return undoOne(ctx, { userId, workspaceId, actionId, editedAt, timeZone });
  },
});

/** One Undo, looked at again under the item's lease. Shared by Undo and by deleting a loop's extra copies. */
async function undoOne(ctx: ActionCtx, { userId, workspaceId, actionId, editedAt, timeZone }: {
  userId: string; workspaceId?: Id<'workspaces'>; actionId: string; editedAt?: number; timeZone?: string;
}): Promise<{ note?: string }> {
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
}

/** At most this many copies are deleted in one go; a longer loop is finished with another press. */
const copiesPerRun = 50;

/**
 * The extra copies of a loop (packages/core/repeats.ts), oldest first: the later copies that name this item as their
 * first, still there as far as Reno knows. Null when the item isn't the first copy of a loop.
 */
export const repeatCopies = internalQuery({
  args: { userId: v.string(), workspaceId, actionId: v.string() },
  handler: async (ctx, { userId, workspaceId, actionId }) => {
    const first = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!first || first.workspaceId !== workspaceId || !first.repeats) return null;
    // Each copy came at most repeatWindow after the one before it, so none is later than the last one plus that.
    const rows = await ctx.db.query('actions').withIndex('by_user_workspace_session_at', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('sessionId', first.sessionId).gt('at', first.at).lte('at', first.repeats!.lastAt + repeatWindow))
      .take(1000);
    return rows.filter((row) => row.repeatOf?.actionId === first.id && !row.undone && row.live?.state !== 'deleted').map((row) => row.id);
  },
});

/** The loop's extra copies are gone: the first copy leaves Needs attention, with when, for the record. */
export const clearRepeats = internalMutation({
  args: { userId: v.string(), workspaceId, actionId: v.string() },
  handler: async (ctx, { userId, workspaceId, actionId }) => {
    const first = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!first || first.workspaceId !== workspaceId || !first.repeats) return;
    await ctx.db.patch('actions', first._id, { repeats: { ...first.repeats, clearedAt: Date.now() }, reviewed: true });
  },
});

/**
 * Deletes a loop's extra copies, keeping the first. Each is an Undo of its own: looked at again first, and left alone when
 * someone edited it since. Says how many were deleted, and why any were left.
 */
export const undoRepeats = action({
  args: { workspaceId, actionId: v.string(), timeZone: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, actionId, timeZone }): Promise<{ deleted: number; left: number; reason?: string }> => {
    const userId = await requireUser(ctx);
    const copies = await ctx.runQuery(internal.inbox.undo.repeatCopies, { userId, workspaceId, actionId });
    if (!copies) throw new ConvexError('This isn’t the first of several copies.');
    let deleted = 0;
    let reason: string | undefined;
    for (const copy of copies.slice(0, copiesPerRun)) {
      try {
        await undoOne(ctx, { userId, workspaceId, actionId: copy, timeZone });
        deleted += 1;
      } catch (error) {
        reason ??= error instanceof ConvexError && typeof error.data === 'string' ? error.data : 'Reno couldn’t delete it.';
      }
    }
    const left = copies.length - deleted;
    if (!left) await ctx.runMutation(internal.inbox.undo.clearRepeats, { userId, workspaceId, actionId });
    return { deleted, left, reason };
  },
});

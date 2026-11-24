// Snooze: an item leaves Needs attention until a time, or until its claim checks finish, then comes back.
import { ConvexError, v } from 'convex/values';
import { internalMutation, mutation, type MutationCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import { activityRetention, claimNotes } from '../../packages/core/index';
import { assertWorkspace, requireUser } from '../model/auth';
import { cancelSnooze } from '../model/snooze';
import { workspaceId } from '../validators';

const hour = 60 * 60 * 1000;
/** The latest an "until its checks finish" snooze waits. */
export const checksLimit = 24 * hour;
/** The last time an item can come back: Reno deletes activity after a week, in a sweep every half hour. */
const keptUntil = (row: Doc<'actions'>) => row.at + activityRetention - hour;

async function items(ctx: MutationCtx, userId: string, workspace: Doc<'actions'>['workspaceId'], ids: string[]) {
  if (ids.length > 200) throw new ConvexError('Snooze up to 200 items at a time.');
  const rows = await Promise.all([...new Set(ids)].map((id) => ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique()));
  return rows.filter((row): row is Doc<'actions'> => Boolean(row && row.workspaceId === workspace));
}

export const snooze = mutation({
  args: { workspaceId, ids: v.array(v.string()), until: v.optional(v.number()), untilChecks: v.optional(v.boolean()) },
  handler: async (ctx, { workspaceId, ids, until: asked, untilChecks }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const now = Date.now();
    if (!untilChecks && (!asked || asked <= now)) throw new ConvexError('Choose a time in the future.');
    for (const row of await items(ctx, userId, workspaceId, ids)) {
      if (untilChecks && row.claimNote !== claimNotes.checking && row.claimState !== 'checking') {
        throw new ConvexError('Nothing is being checked on this item now. Choose a time instead.');
      }
      const until = untilChecks ? Math.min(asked ?? now + checksLimit, now + checksLimit, keptUntil(row)) : asked!;
      if (until > keptUntil(row) || until <= now) throw new ConvexError('Reno deletes activity after 7 days, before this item would come back. Choose an earlier time.');
      await cancelSnooze(ctx, row);
      const job = await ctx.scheduler.runAt(until, internal.inbox.snooze.wake, { userId, id: row.id });
      await ctx.db.patch('actions', row._id, { snoozed: { until, untilChecks: untilChecks || undefined, job } });
    }
  },
});

export const unsnooze = mutation({
  args: { workspaceId, ids: v.array(v.string()) },
  handler: async (ctx, { workspaceId, ids }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    for (const row of await items(ctx, userId, workspaceId, ids)) {
      if (!row.snoozed) continue;
      await cancelSnooze(ctx, row);
      await ctx.db.patch('actions', row._id, { snoozed: undefined });
    }
  },
});

/** The snooze's time came: the item is back in Needs attention. */
export const wake = internalMutation({
  args: { userId: v.string(), id: v.string() },
  handler: async (ctx, { userId, id }) => {
    const row = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
    if (row?.snoozed) await ctx.db.patch('actions', row._id, { snoozed: undefined });
  },
});

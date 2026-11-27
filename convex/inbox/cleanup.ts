// "Delete reviewed" and "Delete all" in the list's menu: deleting what an inbox list shows, for good, as the retention
// cleanup would later (system/maintenance.ts). Only what the list matches, with the list's own rule (lib/listing.ts); only
// what was there when the person confirmed; never an item being undone or edited right now. Each action goes with what
// is only about it: its claims, their pending checks, and its snooze. Its capture stays until retention, so a collector
// sending it again doesn't bring it back. What Reno sent about it, and workflow runs, keep their history.
import { v } from 'convex/values';
import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from '../_generated/server';
import { assertWorkspace, requireUser } from '../model/auth';
import { cancelSnooze } from '../model/snooze';
import { listFilters, listFiltersObject, listQuery, matchesSearch, type ListFilters } from './lib/listing';
import { busy } from './lib/undo';

/** How far the count reads, as one page of the list does: past this, the confirm says "at least". */
const countReach = 500;
/** Actions deleted per pass; a large list is finished by scheduled continuations. */
const batchSize = 100;

const scope = { ...listFilters, reviewedOnly: v.boolean() };

/**
 * What to delete: the list's filters, narrowed to reviewed items for "Delete reviewed". Undefined when that leaves
 * nothing, such as reviewed items in a list of unreviewed ones.
 */
function narrowed(filters: ListFilters, reviewedOnly: boolean): ListFilters | undefined {
  if (!reviewedOnly) return filters;
  if (filters.review === 'unreviewed' || filters.attention) return;
  return { ...filters, review: 'reviewed' };
}

/** The rows the list would show: the search reads each session's branch, as the list does. */
async function shown(ctx: QueryCtx | MutationCtx, userId: string, filters: ListFilters, rows: Doc<'actions'>[]) {
  if (!filters.search.trim()) return rows;
  const ids = [...new Set(rows.map(({ sessionId }) => sessionId))];
  const sessions = await Promise.all(ids.map((id) => ctx.db.query('sessions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique()));
  const branches = new Map(sessions.flatMap((session) => session ? [[session.id, session.branch]] : []));
  return rows.filter((row) => matchesSearch(filters.search, row, branches.get(row.sessionId)));
}

/** Deletes one action and what is only about it: its claims and their pending checks, and its snooze. */
async function removeAction(ctx: MutationCtx, row: Doc<'actions'>) {
  await cancelSnooze(ctx, row);
  const statements = await ctx.db.query('statements').withIndex('by_user_action_archive', (q) => q.eq('userId', row.userId).eq('actionId', row.id)).take(200);
  for (const statement of statements) {
    const job = statement.job && !statement.closedAt ? await ctx.db.system.get('_scheduled_functions', statement.job) : null;
    if (job?.state.kind === 'pending') await ctx.scheduler.cancel(job._id);
    await ctx.db.delete('statements', statement._id);
  }
  await ctx.db.delete('actions', row._id);
}

/**
 * How many actions a delete would remove from the list, for its confirm: `count`, how many of those aren't reviewed yet,
 * and `more` when there are more than Reno counted.
 */
export const count = query({
  args: scope,
  handler: async (ctx, { reviewedOnly, ...filters }): Promise<{ count: number; unreviewed: number; more: boolean }> => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, filters.workspaceId);
    const target = narrowed(filters, reviewedOnly);
    if (!target) return { count: 0, unreviewed: 0, more: false };
    const { page, isDone } = await listQuery(ctx.db, userId, target).paginate({ cursor: null, numItems: countReach, maximumRowsRead: countReach });
    const rows = await shown(ctx, userId, target, page);
    return { count: rows.length, unreviewed: rows.filter(({ reviewed }) => !reviewed).length, more: !isDone };
  },
});

/** Deletes what the list shows (or its reviewed items), for good. Always confirmed in the UI first, with the count. */
export const remove = mutation({
  args: scope,
  handler: async (ctx, { reviewedOnly, ...filters }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, filters.workspaceId);
    const target = narrowed(filters, reviewedOnly);
    if (!target) return;
    // Only what was there now: an action captured while the delete runs stays.
    await ctx.scheduler.runAfter(0, internal.inbox.cleanup.batch, { userId, filters: target, cutoff: Date.now(), cursor: null });
  },
});

export const batch = internalMutation({
  args: { userId: v.string(), filters: listFiltersObject, cutoff: v.number(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { userId, filters, cutoff, cursor }) => {
    const { page, isDone, continueCursor } = await listQuery(ctx.db, userId, filters)
      .paginate({ cursor, numItems: batchSize, maximumRowsRead: batchSize * 4 });
    const now = Date.now();
    for (const row of await shown(ctx, userId, filters, page)) {
      if (row._creationTime > cutoff || busy(row, now)) continue;
      await removeAction(ctx, row);
    }
    if (!isDone) await ctx.scheduler.runAfter(0, internal.inbox.cleanup.batch, { userId, filters, cutoff, cursor: continueCursor });
  },
});

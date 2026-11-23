// The inbox: captured actions, filtered and paginated, one item in detail, and marking items reviewed.
import { v } from 'convex/values';
import { paginationOptsValidator } from 'convex/server';
import { query, mutation, internalQuery } from '../_generated/server';
import type { Action, Session } from '../../packages/core/index';
import { assertWorkspace, requireUser } from '../model/auth';
import { toAction, loadItemDetail } from '../model/actions';
import { sessionsWithDevices } from '../model/sessions';
import { contains } from '../model/search';
import { action, workspaceId } from '../validators';

export const list = query({
  args: { workspaceId, attention: v.boolean(), apps: v.array(action.fields.app), sessions: v.array(v.string()), search: v.string(),
    review: v.optional(v.union(v.literal('unreviewed'), v.literal('reviewed'))),
    result: v.optional(action.fields.result), agent: v.optional(v.union(v.literal('claude'), v.literal('cursor'))),
    claims: v.optional(v.union(v.literal('false'), v.literal('partly'), v.literal('cant_tell'), v.literal('true'), v.literal('any'))),
    note: v.optional(v.literal('with')), after: v.optional(v.number()), before: v.optional(v.number()),
    paginationOpts: paginationOptsValidator },
  handler: async (ctx, { workspaceId, attention, apps, sessions, search, review, result: actionResult, agent, claims, note, after, before, paginationOpts }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const table = ctx.db.query('actions');
    // Every index ends with the action's time, so a date range narrows the index itself instead of filtering rows.
    const start = after ?? 0;
    const end = before ?? Number.MAX_SAFE_INTEGER;
    const scoped = sessions.length === 1
      ? table.withIndex('by_user_workspace_session_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('sessionId', sessions[0]).gte('at', start).lt('at', end))
      : apps.length === 1 ? table.withIndex('by_user_workspace_app_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('app', apps[0]).gte('at', start).lt('at', end))
        : table.withIndex('by_user_workspace_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).gte('at', start).lt('at', end));
    // The index narrows the range; the remaining filters apply page by page, which Convex allows on paginated queries.
    // eslint-disable-next-line @convex-dev/no-filter-in-query
    const result = await scoped.order('desc').filter((q) => q.and(
      apps.length ? q.or(...apps.map((app) => q.eq(q.field('app'), app))) : true,
      sessions.length > 1 ? q.or(...sessions.map((id) => q.eq(q.field('sessionId'), id))) : true,
      review === 'reviewed' ? q.eq(q.field('reviewed'), true)
        : review === 'unreviewed' ? q.neq(q.field('reviewed'), true) : true,
      actionResult ? q.eq(q.field('result'), actionResult) : true,
      agent ? q.eq(q.field('agent'), agent === 'cursor' ? 'cursor' : undefined) : true,
      // "Not true" includes claims that stopped holding later, as in the claim chips.
      claims === 'any' ? q.neq(q.field('claimState'), undefined)
        : claims === 'false' ? q.or(q.eq(q.field('claimState'), 'false'), q.eq(q.field('claimState'), 'broke_later'))
          : claims ? q.eq(q.field('claimState'), claims) : true,
      note === 'with' ? q.neq(q.field('note'), undefined) : true,
      attention ? q.and(q.neq(q.field('reviewed'), true),
        q.or(q.eq(q.field('result'), 'error'), q.gt(q.field('sentryOutcome.events'), 0), q.eq(q.field('reviewRequested'), true), q.eq(q.field('claimAttention'), true),
          q.neq(q.field('workflowFlag'), undefined))) : true,
    )).paginate({ ...paginationOpts, numItems: Math.min(paginationOpts.numItems, 100), maximumRowsRead: 512 });
    const sessionIds = new Set(result.page.map(({ sessionId }) => sessionId));
    const rows = await Promise.all([...sessionIds].map((id) => ctx.db.query('sessions')
      .withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique()));
    const metadata = new Map((await sessionsWithDevices(ctx, rows, { userId, workspaceId })).map((session) => [session.id, session]));
    const term = search.trim().toLowerCase();
    // Keep the cursor even when a substring search returns no matches on this page.
    const page = result.page.flatMap((row) => {
      const session = metadata.get(row.sessionId);
      return !term || contains(term, [row.title, row.destination, row.content, row.tool, row.error, session?.branch, row.note?.text])
        ? [{ item: toAction(row), session }] : [];
    });
    return { ...result, page };
  },
});

export const item = query({
  args: { id: v.string(), kind: v.optional(v.union(v.literal('claim'), v.literal('action'))), workspaceId },
  handler: async (ctx, { id, kind, workspaceId }): Promise<{ item: Action; session?: Session } | null> => {
    const userId = await requireUser(ctx);
    if (kind === 'claim') { await assertWorkspace(ctx, userId, workspaceId); return null; }
    return loadItemDetail(ctx, userId, workspaceId, id);
  },
});

/** Actions loaded on each side of an item in its session's timeline; the rest is a link to the whole session. */
export const timelineReach = 40;

/**
 * What the same agent run did around an item, in order: up to `timelineReach` actions before and after it, without
 * their text. Null when the item isn't in this workspace.
 */
export const sessionTimeline = query({
  args: { id: v.string(), workspaceId },
  handler: async (ctx, { id, workspaceId }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
    if (!item || item.workspaceId !== workspaceId) return null;
    const [before, after] = await Promise.all([
      ctx.db.query('actions').withIndex('by_user_workspace_session_at', (q) =>
        q.eq('userId', userId).eq('workspaceId', workspaceId).eq('sessionId', item.sessionId).lt('at', item.at)).order('desc').take(timelineReach + 1),
      ctx.db.query('actions').withIndex('by_user_workspace_session_at', (q) =>
        q.eq('userId', userId).eq('workspaceId', workspaceId).eq('sessionId', item.sessionId).gte('at', item.at)).take(timelineReach + 2),
    ]);
    const later = after.filter((row) => row.id !== item.id);
    const brief = (row: typeof item): Action => ({ ...toAction(row), content: undefined, error: undefined, commentEdit: undefined });
    return {
      actions: [...before.slice(0, timelineReach).reverse(), item, ...later.slice(0, timelineReach)].map(brief),
      moreBefore: before.length > timelineReach,
      moreAfter: later.length > timelineReach,
    };
  },
});

/** The same item for server code that already knows the signed-in user. */
export const itemForUser = internalQuery({
  args: { userId: v.string(), id: v.string(), workspaceId },
  handler: (ctx, { userId, id, workspaceId }): Promise<{ item: Action; session?: Session } | null> => loadItemDetail(ctx, userId, workspaceId, id),
});

export const review = mutation({
  args: { ids: v.array(v.string()), reviewed: v.boolean(), workspaceId },
  handler: async (ctx, { ids, reviewed, workspaceId }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    for (const id of new Set(ids.slice(0, 200))) {
      const action = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
      if (action && action.workspaceId === workspaceId) await ctx.db.patch('actions', action._id, { reviewed });
    }
  },
});

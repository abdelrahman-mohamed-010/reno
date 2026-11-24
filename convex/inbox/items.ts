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
    note: v.optional(v.literal('with')), snooze: v.optional(v.literal('only')), after: v.optional(v.number()), before: v.optional(v.number()),
    paginationOpts: paginationOptsValidator },
  handler: async (ctx, { workspaceId, attention, apps, sessions, search, review, result: actionResult, agent, claims, note, snooze, after, before, paginationOpts }) => {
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
      snooze === 'only' ? q.neq(q.field('snoozed'), undefined) : true,
      // Snoozed items are out of Needs attention until they wake.
      attention ? q.and(q.neq(q.field('reviewed'), true), q.eq(q.field('snoozed'), undefined),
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

/** How far back the command menu searches as you type; older actions are one Enter away, in the inbox's search. */
export const quickSearchReach = 500;

/** A few words around where `term` appears in `text`, for a result's second line. */
function snippet(text: string, term: string) {
  const flat = text.replace(/\s+/g, ' ').trim();
  const at = flat.toLowerCase().indexOf(term);
  if (at < 0) return flat.slice(0, 90);
  const start = Math.max(0, at - 30);
  return `${start ? '…' : ''}${flat.slice(start, start + 90)}${start + 90 < flat.length ? '…' : ''}`;
}

/**
 * The command menu's live search: recent actions and sessions whose text has the term, titles that start with it
 * first, then newest first. Short terms return nothing, so a single letter doesn't scan.
 */
export const quickSearch = query({
  args: { workspaceId, term: v.string() },
  handler: async (ctx, { workspaceId, term: raw }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const term = raw.trim().toLowerCase().slice(0, 120);
    if (term.length < 2) return { actions: [], sessions: [], more: false };
    const [rows, sessions] = await Promise.all([
      ctx.db.query('actions').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).order('desc').take(quickSearchReach),
      ctx.db.query('sessions').withIndex('by_user_workspace_start', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).order('desc').take(100),
    ]);
    const branches = new Map(sessions.map(({ id, branch }) => [id, branch]));
    const rank = (title: string) => title.startsWith(term) ? 0 : title.includes(term) ? 1 : 2;
    const found = rows
      .filter((row) => contains(term, [row.title, row.destination, row.content, row.tool, row.error, branches.get(row.sessionId), row.note?.text]))
      .map((row, order) => ({ row, order, rank: rank(row.title.toLowerCase()) }))
      .sort((a, b) => a.rank - b.rank || a.order - b.order);
    return {
      actions: found.slice(0, 6).map(({ row }) => {
        const text = [row.content, row.error, row.note?.text].find((value) => value?.toLowerCase().includes(term));
        return { ...toAction(row), content: undefined, error: undefined, commentEdit: undefined, snippet: text && snippet(text, term) };
      }),
      more: found.length > 6,
      sessions: sessions.filter(({ branch, repo, folder }) => contains(term, [branch, repo, folder])).slice(0, 4)
        .map(({ id, branch, repo, folder, startedAt }) => ({ id, branch, repo, folder, startedAt })),
    };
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

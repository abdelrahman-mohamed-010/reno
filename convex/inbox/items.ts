// The inbox: captured actions, filtered and paginated, one item in detail, and marking items reviewed.
import { ConvexError, v } from 'convex/values';
import { paginationOptsValidator } from 'convex/server';
import { query, mutation, internalQuery } from '../_generated/server';
import type { Action, Session } from '../../packages/core/index';
import { assertWorkspace, requireUser } from '../model/auth';
import { toAction, toBrief, toStep, loadItemDetail } from '../model/actions';
import { sessionsWithDevices } from '../model/sessions';
import { contains } from '../model/search';
import { cancelSnooze } from '../model/snooze';
import { workspaceId } from '../validators';
import { listFilters, listQuery, matchesSearch } from './lib/listing';

export const list = query({
  args: { ...listFilters, paginationOpts: paginationOptsValidator },
  handler: async (ctx, { paginationOpts, ...filters }) => {
    const userId = await requireUser(ctx);
    const { workspaceId } = filters;
    await assertWorkspace(ctx, userId, workspaceId);
    const result = await listQuery(ctx.db, userId, filters).paginate({ ...paginationOpts, numItems: Math.min(paginationOpts.numItems, 100), maximumRowsRead: 512 });
    const sessionIds = new Set(result.page.map(({ sessionId }) => sessionId));
    const rows = await Promise.all([...sessionIds].map((id) => ctx.db.query('sessions')
      .withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique()));
    const metadata = new Map((await sessionsWithDevices(ctx, rows, { userId, workspaceId })).map((session) => [session.id, session]));
    // Keep the cursor even when a substring search returns no matches on this page.
    const page = result.page.flatMap((row) => {
      const session = metadata.get(row.sessionId);
      return matchesSearch(filters.search, row, session?.branch) ? [{ item: toAction(row), session }] : [];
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
        return { ...toBrief(row), snippet: text && snippet(text, term) };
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
    return {
      actions: [...before.slice(0, timelineReach).reverse(), item, ...later.slice(0, timelineReach)].map(toStep),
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

/**
 * The person's own flag. On: the item goes to Needs attention now (not reviewed, and awake if it was snoozed) until they
 * review it or take the flag off. Off: only the flag goes; `reviewed` puts back how it was, for Undo. A snooze that the
 * flag woke stays woken.
 */
export const flag = mutation({
  args: { workspaceId, id: v.string(), flagged: v.boolean(), reviewed: v.optional(v.boolean()) },
  handler: async (ctx, { workspaceId, id, flagged, reviewed }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const row = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
    if (!row || row.workspaceId !== workspaceId) throw new ConvexError('Reno can’t find this item anymore.');
    if (!flagged) {
      await ctx.db.patch('actions', row._id, { manualFlag: undefined, ...reviewed === undefined ? {} : { reviewed } });
      return;
    }
    if (row.snoozed) await cancelSnooze(ctx, row);
    await ctx.db.patch('actions', row._id, { manualFlag: { at: Date.now() }, reviewed: false, snoozed: undefined });
  },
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

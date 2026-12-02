// What an inbox list shows: one rule for the list itself and for deleting what it shows (inbox/cleanup.ts), so a delete
// never reaches an item the person couldn't see in the list.
import { v, type Infer } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import type { DatabaseReader } from '../../_generated/server';
import { contains } from '../../model/search';
import { action, markedAgent, workspaceId } from '../../validators';

/** The list's filters, as the inbox sends them. */
export const listFilters = {
  workspaceId, attention: v.boolean(), apps: v.array(action.fields.app), sessions: v.array(v.string()), search: v.string(),
  review: v.optional(v.union(v.literal('unreviewed'), v.literal('reviewed'))),
  result: v.optional(action.fields.result), agent: v.optional(v.union(v.literal('claude'), markedAgent)),
  claims: v.optional(v.union(v.literal('false'), v.literal('partly'), v.literal('cant_tell'), v.literal('true'), v.literal('any'))),
  note: v.optional(v.literal('with')), snooze: v.optional(v.literal('only')), after: v.optional(v.number()), before: v.optional(v.number()),
};
export const listFiltersObject = v.object(listFilters);
export type ListFilters = Infer<typeof listFiltersObject>;

/**
 * The list's actions, newest first. The index narrows the range; the remaining filters apply page by page, which Convex
 * allows on paginated queries. The search applies after, with `matchesSearch`, since it reads the session's branch too.
 */
export function listQuery(db: DatabaseReader, userId: string, filters: ListFilters) {
  const { workspaceId, attention, apps, sessions, review, result: actionResult, agent, claims, note, snooze, after, before } = filters;
  const table = db.query('actions');
  // Every index ends with the action's time, so a date range narrows the index itself instead of filtering rows.
  const start = after ?? 0;
  const end = before ?? Number.MAX_SAFE_INTEGER;
  const scoped = sessions.length === 1
    ? table.withIndex('by_user_workspace_session_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('sessionId', sessions[0]).gte('at', start).lt('at', end))
    : apps.length === 1 ? table.withIndex('by_user_workspace_app_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('app', apps[0]).gte('at', start).lt('at', end))
      : table.withIndex('by_user_workspace_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).gte('at', start).lt('at', end));
  // eslint-disable-next-line @convex-dev/no-filter-in-query
  return scoped.order('desc').filter((q) => q.and(
    apps.length ? q.or(...apps.map((app) => q.eq(q.field('app'), app))) : true,
    sessions.length > 1 ? q.or(...sessions.map((id) => q.eq(q.field('sessionId'), id))) : true,
    review === 'reviewed' ? q.eq(q.field('reviewed'), true)
      : review === 'unreviewed' ? q.neq(q.field('reviewed'), true) : true,
    actionResult ? q.eq(q.field('result'), actionResult) : true,
    // Claude Code is the agent an action without one names.
    agent ? q.eq(q.field('agent'), agent === 'claude' ? undefined : agent) : true,
    // "Not true" includes claims that stopped holding later, as in the claim chips.
    claims === 'any' ? q.neq(q.field('claimState'), undefined)
      : claims === 'false' ? q.or(q.eq(q.field('claimState'), 'false'), q.eq(q.field('claimState'), 'broke_later'))
        : claims ? q.eq(q.field('claimState'), claims) : true,
    note === 'with' ? q.neq(q.field('note'), undefined) : true,
    snooze === 'only' ? q.neq(q.field('snoozed'), undefined) : true,
    // Snoozed items are out of Needs attention until they wake, unless asked for.
    // A failed write counts only while it stands: not one Reno can't tell about, nor one the agent redid (write-checks.ts).
    // As flagReasons in packages/core/notifications.ts: a key people may have seen (postedSecret), a loop of copies (repeatStands).
    attention ? q.and(q.neq(q.field('reviewed'), true), snooze === 'only' ? true : q.eq(q.field('snoozed'), undefined),
      q.or(q.and(q.eq(q.field('result'), 'error'), q.neq(q.field('resultUnsure'), true), q.eq(q.field('redoneBy'), undefined)),
        q.and(q.neq(q.field('secretTypes'), undefined), q.or(q.neq(q.field('result'), 'error'), q.eq(q.field('resultUnsure'), true))),
        q.and(q.neq(q.field('repeats'), undefined), q.eq(q.field('repeats.clearedAt'), undefined)),
        q.gt(q.field('sentryOutcome.events'), 0), q.eq(q.field('reviewRequested'), true), q.eq(q.field('claimAttention'), true),
        q.neq(q.field('workflowFlag'), undefined), q.neq(q.field('manualFlag'), undefined))) : true,
  ));
}

/** The search, as the list applies it: a substring of what the row shows, its session's branch or its note. */
export function matchesSearch(search: string, row: Doc<'actions'>, branch?: string) {
  const term = search.trim().toLowerCase();
  return !term || contains(term, [row.title, row.destination, row.content, row.tool, row.error, branch, row.note?.text]);
}

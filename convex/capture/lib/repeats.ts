// The agent posting the same message again in one place (packages/core/repeats.ts): each new copy is linked to the first,
// and the first carries the count, so Needs attention shows the loop once instead of once per copy.
import type { Doc, Id } from '../../_generated/dataModel';
import type { MutationCtx } from '../../_generated/server';
import { repeatCounts, repeatPlace, repeatText, repeatWindow, type Action } from '../../../packages/core/index';

/** At most this many earlier actions of the session are read to find a copy: enough for any real loop window. */
const scanLimit = 200;

/**
 * Links a message the agent just posted to an earlier identical one: same session, same place, same words, the last copy
 * at most `repeatWindow` before it. The first copy goes back to Needs attention once the copies count as a loop (two of a
 * long message, three of a short one), because each copy notified people again.
 */
export async function recordRepeat(ctx: MutationCtx, scope: Pick<Doc<'actions'>, 'userId' | 'workspaceId'>, action: Action, rowId: Id<'actions'>) {
  if (action.result !== 'ok') return;
  const place = repeatPlace(action);
  const text = repeatText(action.content);
  if (!place || !text) return;
  const { userId, workspaceId } = scope;
  const earlier = await ctx.db.query('actions').withIndex('by_user_workspace_session_at', (q) =>
    q.eq('userId', userId).eq('workspaceId', workspaceId).eq('sessionId', action.sessionId).gte('at', action.at - repeatWindow).lte('at', action.at))
    .order('desc').take(scanLimit);
  // The latest earlier copy: either the first one, or a copy that already names the first.
  const latest = earlier.find((row) => row.id !== action.id && row.result === 'ok' && repeatPlace(row) === place && repeatText(row.content) === text);
  if (!latest) return;
  const first = latest.repeatOf
    ? await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', latest.repeatOf!.actionId)).unique()
    : latest;
  if (!first || first.workspaceId !== workspaceId) return;
  const count = (latest.repeatOf?.n ?? 1) + 1;
  await ctx.db.patch('actions', rowId, { repeatOf: { actionId: first.id, n: count } });
  if (!repeatCounts(text, count)) return;
  // A new copy is news: the first is back in Needs attention, even if you looked at it before this copy came.
  await ctx.db.patch('actions', first._id, { repeats: { count, lastAt: Math.max(action.at, first.repeats?.lastAt ?? 0) }, reviewed: false });
}

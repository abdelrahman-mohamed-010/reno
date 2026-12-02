// Captured actions as the app sees them.
import type { QueryCtx } from '../_generated/server';
import type { Doc, Id } from '../_generated/dataModel';
import type { Action, Session } from '../../packages/core/index';
import { assertWorkspace } from './auth';
import { sessionsWithDevices } from './sessions';

export function toAction({ _id, _creationTime, userId: _user, workspaceId: _workspace, commentEditLease: _editLease, undoLease: _undoLease, liveWatch: _liveWatch, snoozed, ...row }: Doc<'actions'>): Action {
  return { ...row, ...snoozed && { snoozed: { until: snoozed.until, untilChecks: snoozed.untilChecks } } };
}

/** An action without its long text, for lists that show titles only, such as the command menu. */
export function toBrief(row: Doc<'actions'>): Action {
  const { content: _content, error: _error, commentEdit: _edit, note: _note, agentEdit: _agentEdit, ...brief } = toAction(row);
  return brief;
}

/** A session timeline step: a brief with the start of its text, for the card that previews it. */
export function toStep(row: Doc<'actions'>): Action {
  return { ...toBrief(row), content: row.content?.slice(0, 600), error: row.error?.slice(0, 300) };
}

/** One action with its session, as the inbox shows it. Null when it isn't in this workspace. */
export async function loadItemDetail(ctx: QueryCtx, userId: string, workspaceId: Id<'workspaces'> | undefined, id: string): Promise<{ item: Action; session?: Session } | null> {
  await assertWorkspace(ctx, userId, workspaceId);
  const action = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
  if (!action || action.workspaceId !== workspaceId) return null;
  const session = await ctx.db.query('sessions')
    .withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', action.sessionId)).unique();
  const [metadata] = await sessionsWithDevices(ctx, [session], { userId, workspaceId });
  return { item: toAction(action), session: metadata };
}

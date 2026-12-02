// A failed write the agent did again, and it worked: the earlier failure needs nothing from you any more. It stays in
// the record as it was, with a link to the write that redid it (packages/core/write-checks.ts). Called by capture for
// every write that succeeded.
import type { MutationCtx } from '../../_generated/server';
import type { Id } from '../../_generated/dataModel';
import { sameWrite, type Action } from '../../../packages/core/index';

/** Marks the session's earlier failed writes that this one did again. */
export async function recordRedone(ctx: MutationCtx, scope: { userId: string; workspaceId?: Id<'workspaces'> }, done: Action) {
  if (done.result !== 'ok') return;
  const earlier = await ctx.db.query('actions').withIndex('by_user_session', (q) => q.eq('userId', scope.userId).eq('sessionId', done.sessionId))
    .order('desc').take(200);
  for (const row of earlier) {
    if (row.id === done.id || row.workspaceId !== scope.workspaceId || row.redoneBy || !sameWrite(row, done)) continue;
    await ctx.db.patch('actions', row._id, { redoneBy: { actionId: done.id, at: done.at } });
  }
}

// Checking one statement again, for the workflow "Check again" step. Only checks that couldn't run (not connected,
// no access, the provider was down, timed out) run again; what held keeps its result, and nothing is read by the AI
// again. A failure is still confirmed by a second run before it counts, so this can't raise a false alarm.
import type { MutationCtx } from '../../_generated/server';
import type { Doc } from '../../_generated/dataModel';
import { combine, type ClaimCheck, type Unavailable } from '../../../packages/core/index';
import { loadSettings } from '../../model/settings';
import { refreshAction, schedule } from './queue';

const changeable = new Set<Unavailable>(['not_connected', 'no_access', 'provider_error', 'timeout', 'limit']);

/** Whether checking this statement again could change its result. */
export const canRecheck = (claim: Pick<Doc<'statements'>, 'state' | 'checks' | 'archivedAt'>) =>
  !claim.archivedAt && (claim.state === 'cant_tell' || claim.state === 'partly') &&
  claim.checks.some((check) => check.state === 'unavailable' && check.unavailable !== undefined && changeable.has(check.unavailable));

/** Starts checking a statement again. False when it would give the same answer. */
export async function recheckStatement(ctx: MutationCtx, claim: Doc<'statements'>) {
  if (!canRecheck(claim)) return false;
  const now = Date.now();
  const checks = claim.checks.map((check) => {
    if (check.state !== 'unavailable' || !check.unavailable || !changeable.has(check.unavailable)) return check;
    // Runs start from zero so a failure gets its confirming run.
    return { name: check.name, args: check.args, evidence: check.evidence, pinned: check.pinned, state: 'pending' as const, runs: 0, strike: false, done: false, nextAt: now };
  });
  if (claim.job && !claim.closedAt) await ctx.scheduler.cancel(claim.job);
  const generation = claim.generation + 1;
  const { state, verified } = combine(checks as ClaimCheck[], { state: 'checking', verified: claim.verified });
  const job = await schedule(ctx, claim._id, checks, generation);
  await ctx.db.patch('statements', claim._id, {
    checks, state, verified, generation, job, closedAt: undefined, recheckedBy: 'workflow',
    history: [...claim.history, { at: now, state }].slice(-20),
  });
  const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', claim.userId).eq('id', claim.actionId)).unique();
  if (item && item.workspaceId === claim.workspaceId) await refreshAction(ctx, item, await loadSettings(ctx, { userId: claim.userId, workspaceId: claim.workspaceId }));
  return true;
}

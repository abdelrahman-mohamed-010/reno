import type { MutationCtx } from '../_generated/server';
import type { Doc } from '../_generated/dataModel';

/** Stops a snoozed item's wake-up job, if it hasn't run. */
export async function cancelSnooze(ctx: MutationCtx, row: Doc<'actions'>) {
  const job = row.snoozed?.job && await ctx.db.system.get('_scheduled_functions', row.snoozed.job);
  if (job?.state.kind === 'pending') await ctx.scheduler.cancel(job._id);
}

/** For an item snoozed until its claim checks finish: the change that wakes it, once they have. */
export async function wakeAfterChecks(ctx: MutationCtx, row: Doc<'actions'>) {
  if (!row.snoozed?.untilChecks) return {};
  await cancelSnooze(ctx, row);
  return { snoozed: undefined };
}

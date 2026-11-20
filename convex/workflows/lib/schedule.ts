// Schedule triggers: each turned-on scheduled workflow keeps one job for its next run. Saving, turning it off or
// deleting it replaces or cancels the job.
import { internal } from '../../_generated/api';
import type { MutationCtx } from '../../_generated/server';
import type { Doc } from '../../_generated/dataModel';
import { nextScheduledRun, parseDefinition, triggerNode } from '../../../packages/core/index';

export async function syncSchedule(ctx: MutationCtx, workflow: Doc<'workflows'>, after = Date.now()) {
  // Only a job that hasn't started is canceled: the job running now is the one scheduling the next.
  const job = workflow.schedule && await ctx.db.system.get('_scheduled_functions', workflow.schedule.job);
  if (job?.state.kind === 'pending') await ctx.scheduler.cancel(job._id);
  const parsed = parseDefinition(workflow.definition);
  const trigger = parsed.ok ? triggerNode(parsed.definition) : undefined;
  if (!workflow.enabled || trigger?.type !== 'trigger.schedule') {
    if (workflow.schedule) await ctx.db.patch('workflows', workflow._id, { schedule: undefined });
    return;
  }
  const at = nextScheduledRun(trigger.settings, after);
  const next = await ctx.scheduler.runAt(at, internal.workflows.dispatch.fireSchedule, { workflowId: workflow._id, at });
  await ctx.db.patch('workflows', workflow._id, { schedule: { at, job: next } });
}

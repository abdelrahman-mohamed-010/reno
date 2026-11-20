// Telling workflows that something happened. Capture, claims and Sentry checks call queueWorkflowEvent from their own
// mutations. The runs start in a separate transaction (workflows/dispatch.ts), so a workflow can never slow down or
// break capture, and only when the workspace has a workflow for that event.
import { internal } from '../../_generated/api';
import type { MutationCtx } from '../../_generated/server';
import type { WorkflowEvent } from '../../../packages/core/index';
import { eventTriggers } from './dispatch';
import { ensureMigrated } from './migration';
import type { Scope } from './subject';

export type EventOrigin = 'agent' | 'workflow';

/**
 * Queues an event for the workspace's workflows. Events caused by a workflow itself (`origin: 'workflow'`) start no
 * workflows: actions a workflow takes never trigger workflows, so there are no loops.
 */
export async function queueWorkflowEvent(ctx: MutationCtx, scope: Scope, event: WorkflowEvent, options: { origin?: EventOrigin; delay?: number } = {}) {
  await ensureMigrated(ctx, scope);
  if (options.origin === 'workflow') return;
  for (const trigger of eventTriggers[event.type]) {
    const found = await ctx.db.query('workflows').withIndex('by_user_workspace_trigger', (q) =>
      q.eq('userId', scope.userId).eq('workspaceId', scope.workspaceId).eq('enabled', true).eq('trigger', trigger)).first();
    if (!found) continue;
    await ctx.scheduler.runAfter(options.delay ?? 0, internal.workflows.dispatch.dispatch, { ...scope, event });
    return;
  }
}

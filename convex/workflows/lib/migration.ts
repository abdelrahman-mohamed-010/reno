// Switching a workspace from notification settings to workflows, in one transaction: the workflows are created and
// the old settings cleared together, so nobody gets an alert twice or misses one. Runs before the workspace's first
// event after the upgrade (lib/events.ts) and when the Workflows page opens.
import type { MutationCtx } from '../../_generated/server';
import type { Doc } from '../../_generated/dataModel';
import { notificationWorkflows, parseDefinition, withoutLegacyNotifications } from '../../../packages/core/index';
import { workspaceRow } from '../../model/settings';
import type { Scope } from './subject';
import { insertWorkflow } from './workflow';

/** Converts one settings document. Returns how many workflows it created. */
export async function migrateRow(ctx: MutationCtx, row: Doc<'workspace'>) {
  if (row.settings.workflowsMigrated) return 0;
  const scope = { userId: row.userId, workspaceId: row.workspaceId };
  const slack = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
    q.eq('userId', scope.userId).eq('workspaceId', scope.workspaceId).eq('provider', 'slack')).unique();
  let created = 0;
  for (const workflow of notificationWorkflows(row.settings, slack?.team)) {
    const parsed = parseDefinition(workflow.definition);
    if (!parsed.ok) continue;
    await insertWorkflow(ctx, scope, { name: workflow.name, definition: parsed.definition, enabled: true, template: workflow.template });
    created += 1;
  }
  await ctx.db.patch('workspace', row._id, { settings: withoutLegacyNotifications(row.settings) });
  return created;
}

/** Converts the workspace's notification settings if they haven't been yet. */
export async function ensureMigrated(ctx: MutationCtx, scope: Scope) {
  const row = await workspaceRow(ctx, scope);
  if (row && !row.settings.workflowsMigrated) await migrateRow(ctx, row);
}

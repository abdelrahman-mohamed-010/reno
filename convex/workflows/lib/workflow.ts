// Saved workflows: creating one, and what Reno needs to know to say whether it can be turned on.
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import type { Doc } from '../../_generated/dataModel';
import { integrationProviders, triggerNode, type ReadinessContext, type WorkflowDefinition } from '../../../packages/core/index';
import { emailAuthConfigured } from '../../model/features';
import type { Scope } from './subject';

/** The trigger node's type, stored beside the definition so events find their workflows through an index. */
export const triggerType = (definition: WorkflowDefinition) => triggerNode(definition)?.type ?? '';

export async function insertWorkflow(ctx: MutationCtx, { userId, workspaceId }: Scope, workflow: {
  name: string; definition: WorkflowDefinition; enabled: boolean; template?: string;
}) {
  const now = Date.now();
  return ctx.db.insert('workflows', {
    userId, workspaceId, name: workflow.name, enabled: workflow.enabled, trigger: triggerType(workflow.definition),
    definition: workflow.definition, revision: 1, template: workflow.template, createdAt: now, updatedAt: now,
  });
}

/** What the workspace has connected, for readiness checks. */
export async function readinessContext(ctx: QueryCtx, { userId, workspaceId }: Scope): Promise<ReadinessContext> {
  const rows = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).take(integrationProviders.length);
  return {
    connected: new Set(rows.map((row) => row.provider)), email: emailAuthConfigured() || rows.some((row) => row.provider === 'email'),
    slackTeam: rows.find((row) => row.provider === 'slack')?.team,
    slackAccount: rows.some((row) => row.provider === 'slack' && row.slackAccount && !row.slackAccount.error),
  };
}

export const ownWorkflow = (workflow: Doc<'workflows'> | null, { userId, workspaceId }: Scope) =>
  workflow && workflow.userId === userId && workflow.workspaceId === workspaceId ? workflow : null;

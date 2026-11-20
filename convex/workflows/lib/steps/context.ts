// What a step runs with: its run, its node from the definition the run started with, and the event's subject.
import type { QueryCtx } from '../../../_generated/server';
import type { Doc, Id } from '../../../_generated/dataModel';
import { workflowNode, type NodeType, type WorkflowNode, type WorkflowNodeOf } from '../../../../packages/core/index';
import { eventSubject, type Scope, type Subject } from '../subject';

export type RunContext<N extends WorkflowNode = WorkflowNode> = {
  run: Doc<'workflowRuns'>; node: N; scope: Scope;
  /** Null when the event's subject is gone: removed by retention, or an edited message's old claim. */
  subject: Subject | null;
};

export async function runContext(ctx: QueryCtx, runId: Id<'workflowRuns'>, nodeId: string): Promise<RunContext | null> {
  const run = await ctx.db.get('workflowRuns', runId);
  const parsed = workflowNode.safeParse(run?.definition.nodes.find((node) => node.id === nodeId));
  if (!run || !parsed.success) return null;
  const scope = { userId: run.userId, workspaceId: run.workspaceId };
  return { run, node: parsed.data, scope, subject: await eventSubject(ctx, scope, run.event) };
}

/** The context of a step of one of these types. */
export type ContextOf<T extends NodeType> = RunContext<WorkflowNodeOf<T>>;

/** A node of one of these types, typed. */
export function isNodeOf<T extends NodeType>(context: RunContext, ...types: T[]): context is ContextOf<T> {
  return (types as NodeType[]).includes(context.node.type);
}

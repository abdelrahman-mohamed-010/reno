// The only module that touches @convex-dev/workflow (v0.5). One generic workflow runs every saved definition: it
// reads the copy stored on the run, then runs its steps through lib/runner.ts. Keeping the component here keeps an
// upgrade small. The component gives durable steps, sleeps that survive restarts and deploys, cancel and step history.
import { WorkflowManager, cleanup, listSteps, vResultValidator, vWorkflowId, type WorkflowId } from '@convex-dev/workflow';
import { v } from 'convex/values';
import { components, internal } from '../_generated/api';
import { internalMutation, type MutationCtx, type QueryCtx } from '../_generated/server';
import type { Id } from '../_generated/dataModel';
import { answerName, executeRun, runsAs, stepName, type Answer, type RunSummary, type StepReply } from './lib/runner';
import { finishRun } from './lib/runs';

// Steps from every run share these slots, so a burst of events can't crowd out the rest of Reno.
const manager = new WorkflowManager(components.workflow, { workpoolOptions: { maxParallelism: 10 } });

/** Your answer to an "Ask me first", or "expired" at its deadline. */
const answer = v.object({ answer: v.union(v.literal('approved'), v.literal('declined'), v.literal('expired')), at: v.number() });

export const run = manager.define({ args: { runId: v.id('workflowRuns') } }).handler(async (step, { runId }): Promise<RunSummary> => {
  const plan = await step.runQuery(internal.workflows.steps.plan, { runId }, { name: 'plan' });
  if (!plan) return { status: 'succeeded', ran: 0, failed: 0 };
  return executeRun(plan.definition, {
    execute: (node, attempt): Promise<StepReply> => runsAs(node) === 'mutation'
      ? step.runMutation(internal.workflows.steps.mutate, { runId, nodeId: node.id, attempt }, { name: stepName(node.id, attempt) })
      // Steps that call providers are never retried by the engine: a write that timed out may have landed.
      : step.runAction(internal.workflows.steps.act, { runId, nodeId: node.id, attempt }, { name: stepName(node.id, attempt), retry: false }),
    sleep: (ms, name) => step.sleep(ms, { name }),
    awaitAnswer: (node) => step.awaitEvent({ name: answerName(node.id), validator: answer }),
  });
});

/** Gives a waiting "Ask me first" its answer. Sent once per question: the caller removes it from the run first. */
export function sendAnswer(ctx: MutationCtx, engineId: string, nodeId: string, value: Answer) {
  return manager.sendEvent(ctx, { workflowId: engineId as WorkflowId, name: answerName(nodeId), validator: answer, value });
}

/** Called once when a run ends: it succeeded, failed or was canceled. */
export const complete = internalMutation({
  args: { workflowId: vWorkflowId, result: vResultValidator, context: v.object({ runId: v.id('workflowRuns') }) },
  handler: async (ctx, { result, context }) => {
    const summary = result.kind === 'success' ? result.returnValue as RunSummary | null : null;
    await finishRun(ctx, context.runId, result.kind === 'canceled' ? { status: 'canceled' }
      : result.kind === 'failed' ? { status: 'failed', note: 'The run stopped unexpectedly.' }
        : { status: summary?.status ?? 'succeeded' });
  },
});

/** Starts the engine for a run, in the background so the event that started it isn't slowed down. */
export function startEngine(ctx: MutationCtx, runId: Id<'workflowRuns'>) {
  return manager.start(ctx, internal.workflows.engine.run, { runId }, {
    onComplete: internal.workflows.engine.complete, context: { runId }, startAsync: true,
  });
}

/** Stops a run where it is. A provider call already in flight finishes; the steps check the run before writing. */
export const cancelEngine = (ctx: MutationCtx, engineId: string) => manager.cancel(ctx, engineId as WorkflowId);

/** Removes a finished run's state from the component. */
export const cleanupEngine = (ctx: MutationCtx, engineId: string) => cleanup(ctx, components.workflow, engineId as WorkflowId);

/** A run's step history: what ran, when, and each step's result. */
export async function engineSteps(ctx: QueryCtx, engineId: string) {
  const page = await listSteps(ctx, components.workflow, engineId as WorkflowId, { order: 'asc', paginationOpts: { numItems: 200, cursor: null } });
  return page.page;
}

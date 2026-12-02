// Keeping a run's record: what it waits on you for, and how it ended. Starting one is in dispatch.ts.
import type { MutationCtx } from '../../_generated/server';
import type { Doc, Id } from '../../_generated/dataModel';

type RunStatus = Doc<'workflowRuns'>['status'];
export type Waiting = NonNullable<Doc<'workflowRuns'>['waiting']>[number];

/**
 * Changes what the run waits on you for (changes in their cancel window, questions), reading the run fresh. Keeps
 * `pendingAction` in step, so the item's card and the Workflows page find the run.
 */
export async function updateWaiting(ctx: MutationCtx, runId: Id<'workflowRuns'>, change: (list: Waiting[]) => Waiting[]) {
  const run = await ctx.db.get('workflowRuns', runId);
  if (!run) return;
  const list = change(run.waiting ?? []);
  await ctx.db.patch('workflowRuns', runId, list.length
    ? { waiting: list, pendingAction: list.find((entry) => entry.actionId)?.actionId ?? '' }
    : { waiting: undefined, pendingAction: undefined });
}

/** Adds what a step waits on, replacing an earlier entry for the same step. */
export const addWaiting = (ctx: MutationCtx, runId: Id<'workflowRuns'>, entry: Waiting) =>
  updateWaiting(ctx, runId, (list) => [...list.filter((other) => other.nodeId !== entry.nodeId), entry]);

export const removeWaiting = (ctx: MutationCtx, runId: Id<'workflowRuns'>, nodeId: string) =>
  updateWaiting(ctx, runId, (list) => list.filter((entry) => entry.nodeId !== nodeId));

export const waitingFor = (run: Pick<Doc<'workflowRuns'>, 'waiting'>, nodeId: string) => run.waiting?.find((entry) => entry.nodeId === nodeId);

/**
 * Cancels the changes (an Undo, a correction) that runs started by one claim are waiting to make, while still in their
 * cancel window. One already running isn't stopped; its own check finds the claim resolved. Returns what was canceled,
 * in the words of the run history.
 */
export async function cancelClaimChanges(ctx: MutationCtx, scope: { userId: string; workspaceId?: Id<'workspaces'> }, claim: { id: string; actionId: string }) {
  const runs = await ctx.db.query('workflowRuns').withIndex('by_user_workspace_pending', (q) =>
    q.eq('userId', scope.userId).eq('workspaceId', scope.workspaceId).eq('pendingAction', claim.actionId)).take(50);
  const canceled: string[] = [];
  for (const run of runs) {
    if (run.status !== 'running' || run.event.type !== 'claim' || run.event.claimId !== claim.id) continue;
    for (const entry of run.waiting ?? []) {
      if ((entry.kind === 'undo' || entry.kind === 'correction') && entry.state === 'waiting' && entry.actionId === claim.actionId) {
        await removeWaiting(ctx, run._id, entry.nodeId);
        canceled.push(entry.label);
      }
    }
  }
  return canceled;
}

/** Records how a run ended, and clears what it was still waiting on. */
export async function finishRun(ctx: MutationCtx, runId: Id<'workflowRuns'>, { status, note }: { status: RunStatus; note?: string }) {
  const run = await ctx.db.get('workflowRuns', runId);
  if (!run || run.finishedAt) return;
  const finishedAt = Date.now();
  // A cancel already recorded its own status; the engine's completion only confirms it.
  const final = run.status === 'canceled' ? 'canceled' : status;
  await ctx.db.patch('workflowRuns', runId, { status: final, finishedAt, note: run.note ?? note, waiting: undefined, pendingAction: undefined });
  const workflow = await ctx.db.get('workflows', run.workflowId);
  if (workflow && (!workflow.lastRun || workflow.lastRun.at <= run.at)) {
    await ctx.db.patch('workflows', workflow._id, { lastRun: { at: run.at, status: final } });
  }
}

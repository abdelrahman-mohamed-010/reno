// Run history: a workflow's runs, one run step by step, recent runs, what runs wait on you for (changes in their
// cancel window, "Ask me first" questions), canceling and answering them, and reversing a change where the provider allows.
import { ConvexError, v } from 'convex/values';
import { paginationOptsValidator } from 'convex/server';
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { parseDefinition } from '../../packages/core/index';
import { assertWorkspace, requireUser } from '../model/auth';
import { reopenPullRequest } from '../inbox/lib/undo';
import { runStatus, workspaceId } from '../validators';
import { cancelEngine, engineSteps, sendAnswer } from './engine';
import { runHistory, type StepView } from './lib/history';
import { removeWaiting, waitingFor, type Waiting } from './lib/runs';
import { ownWorkflow } from './lib/workflow';

export type RunRow = {
  id: Id<'workflowRuns'>; workflowId: Id<'workflows'>; workflowName: string; status: Doc<'workflowRuns'>['status'];
  title: string; at: number; finishedAt?: number; note?: string; actionId?: string;
  /** What the run waits on you for. */
  waiting: Waiting[]; changes: number;
};

const row = (run: Doc<'workflowRuns'>): RunRow => ({
  id: run._id, workflowId: run.workflowId, workflowName: run.workflowName, status: run.status, title: run.subject.title,
  at: run.at, finishedAt: run.finishedAt, note: run.note, actionId: run.subject.actionId, waiting: run.waiting ?? [], changes: run.changes?.length ?? 0,
});

export const list = query({
  args: { workspaceId, workflowId: v.id('workflows'), paginationOpts: paginationOptsValidator },
  handler: async (ctx, { workspaceId, workflowId, paginationOpts }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    if (!ownWorkflow(await ctx.db.get('workflows', workflowId), { userId, workspaceId })) throw new ConvexError('This workflow is unavailable.');
    const result = await ctx.db.query('workflowRuns').withIndex('by_workflow_at', (q) => q.eq('workflowId', workflowId)).order('desc')
      .paginate({ ...paginationOpts, numItems: Math.min(paginationOpts.numItems, 50) });
    return { ...result, page: result.page.map(row) };
  },
});

/**
 * Runs in the workspace, newest first: all workflows or one, by status, and between `after` and `before` (ms). The
 * Runs page and each workflow's Runs tab read this.
 */
export const search = query({
  args: {
    workspaceId, workflowId: v.optional(v.id('workflows')), status: v.optional(runStatus),
    after: v.optional(v.number()), before: v.optional(v.number()), paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, { workspaceId, workflowId, status, after, before, paginationOpts }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const [from, to] = [after ?? 0, before ?? Number.MAX_SAFE_INTEGER];
    if (workflowId && !ownWorkflow(await ctx.db.get('workflows', workflowId), { userId, workspaceId })) throw new ConvexError('This workflow is unavailable.');
    const runs = workflowId
      ? ctx.db.query('workflowRuns').withIndex('by_workflow_at', (q) => q.eq('workflowId', workflowId).gte('at', from).lt('at', to))
      : ctx.db.query('workflowRuns').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).gte('at', from).lt('at', to));
    // Status narrows a page of runs already bounded by workspace or workflow and time; there are few statuses, so a
    // filter reads at most a page more than an index would.
    // eslint-disable-next-line @convex-dev/no-filter-in-query
    const result = await (status ? runs.filter((q) => q.eq(q.field('status'), status)) : runs).order('desc')
      .paginate({ ...paginationOpts, numItems: Math.min(paginationOpts.numItems, 50) });
    return { ...result, page: result.page.map(row) };
  },
});

export const recent = query({
  args: { workspaceId },
  handler: async (ctx, { workspaceId }): Promise<RunRow[]> => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const runs = await ctx.db.query('workflowRuns').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).order('desc').take(8);
    return runs.map(row);
  },
});

export type RunDetail = {
  run: Omit<RunRow, 'changes'> & { changes: NonNullable<Doc<'workflowRuns'>['changes']> };
  definition: Doc<'workflowRuns'>['definition'];
  steps: StepView[];
};

export const detail = query({
  args: { workspaceId, runId: v.id('workflowRuns') },
  handler: async (ctx, { workspaceId, runId }): Promise<RunDetail | null> => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const run = await ctx.db.get('workflowRuns', runId);
    if (!run || run.userId !== userId || run.workspaceId !== workspaceId) return null;
    const definition = parseDefinition(run.definition);
    const steps = run.engineId && definition.ok ? runHistory(definition.definition, await engineSteps(ctx, run.engineId), { ended: Boolean(run.finishedAt) }) : [];
    return { run: { ...row(run), changes: run.changes ?? [] }, definition: run.definition, steps };
  },
});

/** Runs waiting on you: changes you can still cancel, and questions to answer. For one item, or all of them. */
export const pending = query({
  args: { workspaceId, actionId: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, actionId }): Promise<RunRow[]> => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const runs = await ctx.db.query('workflowRuns').withIndex('by_user_workspace_pending', (q) => {
      const scoped = q.eq('userId', userId).eq('workspaceId', workspaceId);
      // '' marks runs waiting on you without an item, such as a digest.
      return actionId ? scoped.eq('pendingAction', actionId) : scoped.gte('pendingAction', '');
    }).take(20);
    return runs.filter((run) => run.status === 'running' && run.waiting?.length).map(row);
  },
});

async function runningRun(ctx: MutationCtx, userId: string, workspaceId: Id<'workspaces'> | undefined, runId: Id<'workflowRuns'>) {
  const run = await ctx.db.get('workflowRuns', runId);
  if (!run || run.userId !== userId || run.workspaceId !== workspaceId) throw new ConvexError('This run is unavailable.');
  if (run.status !== 'running') throw new ConvexError('This run already finished, so there’s nothing left to do here.');
  return run;
}

/**
 * Cancels one change waiting in its cancel window (`nodeId`): that step skips, and the rest of the run goes on. Without
 * `nodeId`, stops the whole run.
 */
export const cancel = mutation({
  args: { workspaceId, runId: v.id('workflowRuns'), nodeId: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, runId, nodeId }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const run = await runningRun(ctx, userId, workspaceId, runId);
    const busy = 'Reno already started this change, so it can’t be canceled. The run history shows what happened.';
    if (nodeId) {
      const change = waitingFor(run, nodeId);
      if (!change || change.kind === 'approval') throw new ConvexError('This change already happened or was canceled.');
      if (change.state === 'running') throw new ConvexError(busy);
      await removeWaiting(ctx, runId, nodeId);
      return;
    }
    if (run.waiting?.some((entry) => entry.state === 'running')) throw new ConvexError(busy);
    if (run.engineId) await cancelEngine(ctx, run.engineId);
    const first = run.waiting?.[0];
    await ctx.db.patch('workflowRuns', runId, {
      status: 'canceled', note: first ? `Canceled by you before: ${first.label}` : 'Canceled by you.', waiting: undefined, pendingAction: undefined,
    });
  },
});

/** Answers an "Ask me first": the run continues on Approved or Declined. */
export const answer = mutation({
  args: { workspaceId, runId: v.id('workflowRuns'), nodeId: v.string(), approve: v.boolean() },
  handler: async (ctx, { workspaceId, runId, nodeId, approve }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const run = await runningRun(ctx, userId, workspaceId, runId);
    const question = waitingFor(run, nodeId);
    if (question?.kind !== 'approval' || !run.engineId) throw new ConvexError('This question was already answered or ran out of time.');
    await removeWaiting(ctx, runId, nodeId);
    await sendAnswer(ctx, run.engineId, nodeId, { answer: approve ? 'approved' : 'declined', at: Date.now() });
  },
});

// ---------------------------------------------------------------------------------------------
// Reversing a change a workflow made

export const restoreContext = internalQuery({
  args: { userId: v.string(), workspaceId, runId: v.id('workflowRuns'), index: v.number() },
  handler: async (ctx, { userId, workspaceId, runId, index }) => {
    const run = await ctx.db.get('workflowRuns', runId);
    if (!run || run.userId !== userId || run.workspaceId !== workspaceId) return null;
    const change = run.changes?.[index];
    const github = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', 'github')).unique();
    return change ? { change, github: github && { encryptedToken: github.encryptedToken, githubApp: github.githubApp } } : null;
  },
});

export const markRestored = internalMutation({
  args: { runId: v.id('workflowRuns'), index: v.number() },
  handler: async (ctx, { runId, index }) => {
    const run = await ctx.db.get('workflowRuns', runId);
    const change = run?.changes?.[index];
    if (!run || change?.restore?.kind !== 'reopen_pr') return;
    const changes = [...run.changes!];
    changes[index] = { ...change, restore: { ...change.restore, done: Date.now() } };
    await ctx.db.patch('workflowRuns', runId, { changes });
  },
});

/** Reopens a pull request a workflow closed. Deleted comments can't be restored; the run history offers their text. */
export const reopen = action({
  args: { workspaceId, runId: v.id('workflowRuns'), index: v.number() },
  handler: async (ctx, { workspaceId, runId, index }): Promise<{ note?: string }> => {
    const userId = await requireUser(ctx);
    const data = await ctx.runQuery(internal.workflows.runs.restoreContext, { userId, workspaceId, runId, index });
    const restore = data?.change.restore;
    if (!data || restore?.kind !== 'reopen_pr') throw new ConvexError('There’s nothing to reopen for this change.');
    if (restore.done) throw new ConvexError('It was already reopened.');
    if (!data.github) throw new ConvexError('Connect GitHub in this workspace to reopen it.');
    const result = await reopenPullRequest(data.github, restore.repo, restore.pr);
    await ctx.runMutation(internal.workflows.runs.markRestored, { runId, index });
    return result;
  },
});

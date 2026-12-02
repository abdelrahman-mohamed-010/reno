// The functions the engine runs as steps (engine.ts): one for steps that change only Reno's data, one for steps that
// call a provider, and the reads and writes those use. Each step's logic is in lib/steps/.
import { v } from 'convex/values';
import { internalAction, internalMutation, internalQuery } from '../_generated/server';
import { internal } from '../_generated/api';
import { nodeSpecs, parseDefinition, type WorkflowDefinition } from '../../packages/core/index';
import { engineSteps, sendAnswer } from './engine';
import { runHistory } from './lib/history';
import { done, failed, skipped, type StepOutcome, type StepReply } from './lib/runner';
import { isNodeOf, runContext, type RunContext } from './lib/steps/context';
import { runDatabaseStep } from './lib/steps/database';
import { loadDeliveryData, loadEvidenceData, loadOutwardData } from './lib/steps/data';
import { askApproval, once, stop } from './lib/steps/flow';
import { removeWaiting, waitingFor } from './lib/runs';
import { runDeliveryStep, type DeliveryData } from './lib/steps/delivery';
import { runEvidenceStep, type EvidenceData } from './lib/steps/evidence';
import {
  runCommentStep, runGithubDraftPrStep, runGithubRequestReviewStep, runWebhookStep, type OutwardData,
} from './lib/steps/outward';
import { beginChange as begin, changeLook as look, finishChange as finish, prepareChange as prepare, runChangeStep, type ChangeResult } from './lib/steps/changes';
import { recheckResult as readRecheck, runRecheckStep, startRecheck as start } from './lib/steps/recheck';

const step = { runId: v.id('workflowRuns'), nodeId: v.string() };
const missing = skipped('This step is no longer part of the run.');
const canceled = skipped('Canceled before it ran.');

/** The definition the run started with. Null when the run shouldn't go on. */
export const plan = internalQuery({
  args: { runId: v.id('workflowRuns') },
  handler: async (ctx, { runId }): Promise<{ definition: WorkflowDefinition } | null> => {
    const run = await ctx.db.get('workflowRuns', runId);
    if (!run || run.status !== 'running') return null;
    const parsed = parseDefinition(run.definition);
    return parsed.ok ? { definition: parsed.definition } : null;
  },
});

export const context = internalQuery({
  args: step,
  handler: (ctx, { runId, nodeId }): Promise<RunContext | null> => runContext(ctx, runId, nodeId),
});

/** If, Filter and Mark. */
export const mutate = internalMutation({
  args: { ...step, attempt: v.number() },
  handler: async (ctx, { runId, nodeId }): Promise<StepReply> => {
    const found = await runContext(ctx, runId, nodeId);
    if (!found) return missing;
    if (found.run.status === 'canceled') return canceled;
    if (isNodeOf(found, 'logic.approval')) return askApproval(ctx, found);
    if (isNodeOf(found, 'logic.stop')) return stop(ctx, found);
    if (isNodeOf(found, 'logic.once')) return once(ctx, found);
    return runDatabaseStep(ctx, found);
  },
});

/** An "Ask me first" reached its deadline: if you haven't answered, the run takes "No answer". */
export const expireApproval = internalMutation({
  args: step,
  handler: async (ctx, { runId, nodeId }) => {
    const run = await ctx.db.get('workflowRuns', runId);
    const question = run && waitingFor(run, nodeId);
    if (!run?.engineId || run.status !== 'running' || question?.kind !== 'approval') return;
    await removeWaiting(ctx, runId, nodeId);
    await sendAnswer(ctx, run.engineId, nodeId, { answer: 'expired', at: Date.now() });
  },
});

/** Slack, email, webhooks, GitHub/Linear governance, evidence, Undo, corrections and checking again. */
export const act = internalAction({
  args: { ...step, attempt: v.number() },
  handler: async (ctx, { runId, nodeId, attempt }): Promise<StepReply> => {
    const found: RunContext | null = await ctx.runQuery(internal.workflows.steps.context, { runId, nodeId });
    if (!found) return missing;
    if (found.run.status === 'canceled') return canceled;
    try {
      if (isNodeOf(found, 'act.slack', 'act.email')) return await runDeliveryStep(ctx, found);
      if (isNodeOf(found, 'act.webhook')) return await runWebhookStep(ctx, found);
      if (isNodeOf(found, 'act.comment')) return await runCommentStep(ctx, found);
      if (isNodeOf(found, 'act.github_request_review')) return await runGithubRequestReviewStep(ctx, found);
      if (isNodeOf(found, 'act.github_draft_pr')) return await runGithubDraftPrStep(ctx, found);
      if (isNodeOf(found, 'ev.ci', 'ev.pull_request', 'ev.branch', 'ev.sentry')) return await runEvidenceStep(ctx, found, attempt);
      if (isNodeOf(found, 'act.undo', 'act.correction')) return await runChangeStep(ctx, found, attempt);
      if (isNodeOf(found, 'act.recheck')) return await runRecheckStep(ctx, found, attempt);
    } catch (error) {
      console.error(`Workflow step ${found.node.type} failed: ${error instanceof Error ? error.message : String(error)}`);
      return failed('This step stopped unexpectedly. Reno skipped the steps after it.');
    }
    return failed('This step can’t run here.');
  },
});

// ---------------------------------------------------------------------------------------------
// Reads and writes the provider steps use

async function runFindings(ctx: Parameters<typeof engineSteps>[0], run: { definition: unknown; engineId?: string }) {
  const parsed = parseDefinition(run.definition);
  return run.engineId && parsed.ok
    ? runHistory(parsed.definition, await engineSteps(ctx, run.engineId)).filter(({ nodeId, status }) => {
      const node = parsed.definition.nodes.find((candidate) => candidate.id === nodeId);
      return status === 'done' && node && (nodeSpecs[node.type].category === 'evidence' || node.type === 'act.recheck');
    }).map(({ summary }) => summary)
    : [];
}

export const deliveryData = internalQuery({
  args: { runId: v.id('workflowRuns') },
  handler: async (ctx, { runId }): Promise<DeliveryData> => {
    const run = await ctx.db.get('workflowRuns', runId);
    if (!run) throw new Error('Run not found');
    return { ...await loadDeliveryData(ctx, run), findings: await runFindings(ctx, run) };
  },
});

export const outwardData = internalQuery({
  args: { runId: v.id('workflowRuns') },
  handler: async (ctx, { runId }): Promise<OutwardData> => {
    const run = await ctx.db.get('workflowRuns', runId);
    if (!run) throw new Error('Run not found');
    return { ...await loadOutwardData(ctx, run), findings: await runFindings(ctx, run) };
  },
});

export const evidenceData = internalQuery({
  args: { runId: v.id('workflowRuns') },
  handler: async (ctx, { runId }): Promise<EvidenceData> => {
    const run = await ctx.db.get('workflowRuns', runId);
    if (!run) throw new Error('Run not found');
    return loadEvidenceData(ctx, run);
  },
});

async function changeContext(ctx: Parameters<typeof runContext>[0], runId: Parameters<typeof runContext>[1], nodeId: string) {
  const found = await runContext(ctx, runId, nodeId);
  return found && isNodeOf(found, 'act.undo', 'act.correction') ? found : null;
}

export const prepareChange = internalMutation({
  args: step,
  handler: async (ctx, { runId, nodeId }): Promise<StepReply> => {
    const found = await changeContext(ctx, runId, nodeId);
    return found ? prepare(ctx, found) : missing;
  },
});

/** What the look again at the end of a change's cancel window needs: the claim and its connections. */
export const changeLook = internalQuery({
  args: step,
  handler: async (ctx, { runId, nodeId }) => {
    const found = await changeContext(ctx, runId, nodeId);
    return found ? look(ctx, found) : null;
  },
});

export const beginChange = internalMutation({
  args: step,
  handler: async (ctx, { runId, nodeId }) => {
    const found = await changeContext(ctx, runId, nodeId);
    return found ? begin(ctx, found) : { ok: false as const, outcome: missing };
  },
});

const undoKind = v.union(
  v.literal('github_comment'), v.literal('github_review_comment'), v.literal('github_pr'), v.literal('github_review_request'),
  v.literal('github_pr_reopen'), v.literal('github_issue_reopen'), v.literal('linear_comment'), v.literal('linear_issue'), v.literal('slack_message'),
  v.literal('sentry_unresolve'),
);
export const finishChange = internalMutation({
  args: {
    ...step,
    result: v.union(
      v.object({ ok: v.literal(true), note: v.optional(v.string()), url: v.optional(v.string()), kind: v.optional(undoKind) }),
      v.object({ ok: v.literal(false), message: v.string(), skip: v.optional(v.boolean()) }),
    ),
  },
  handler: async (ctx, { runId, nodeId, result }): Promise<StepOutcome> => {
    const found = await changeContext(ctx, runId, nodeId);
    return found ? finish(ctx, found, result satisfies ChangeResult) : done('Done.');
  },
});

export const startRecheck = internalMutation({
  args: step,
  handler: async (ctx, { runId, nodeId }): Promise<StepReply> => {
    const found = await runContext(ctx, runId, nodeId);
    return found && isNodeOf(found, 'act.recheck') ? start(ctx, found) : missing;
  },
});

export const recheckResult = internalQuery({
  args: { ...step, attempt: v.number() },
  handler: async (ctx, { runId, nodeId, attempt }): Promise<StepReply> => {
    const found = await runContext(ctx, runId, nodeId);
    return found && isNodeOf(found, 'act.recheck') ? readRecheck(ctx, found, attempt) : missing;
  },
});

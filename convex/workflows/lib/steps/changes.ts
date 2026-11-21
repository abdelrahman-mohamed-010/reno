// Steps that change things outside Reno on their own: Undo (delete a comment, close a pull request, trash an issue)
// and posting the correction. The safety rules, in order:
// - only on a claim Reno confirmed is false, never on "can't tell", and only after the person opted in, or approved
//   this change through an "Ask me first" before it;
// - a cancel window first, with a Cancel button in the run history and on the item;
// - everything is checked again when the window ends (the claim, the item, whether you reviewed it meanwhile);
// - a few per hour per workspace;
// - each change is listed in the run history with a way to reverse it where the provider allows.
import { ConvexError } from 'convex/values';
import type { ActionCtx, MutationCtx, QueryCtx } from '../../../_generated/server';
import { internal } from '../../../_generated/api';
import type { Doc } from '../../../_generated/dataModel';
import { approvedFirst, correction, undoPlan, type ClaimCheck, type Graph, type UndoKind } from '../../../../packages/core/index';
import { correctionProvider, postCorrectionText } from '../../../claims/lib/correction';
import { noSlackAccount, runUndo, type UndoConnection } from '../../../inbox/lib/undo';
import { changeLimit, limits, workspaceKey } from '../limits';
import { loadSettings } from '../../../model/settings';
import { addWaiting, removeWaiting, waitingFor } from '../runs';
import { actionTitle } from '../subject';
import { done, failed, later, skipped, type StepOutcome, type StepReply } from '../runner';
import type { ContextOf } from './context';

type ChangeNode = 'act.undo' | 'act.correction';
type Ready = { item: Doc<'actions'>; claim: Doc<'statements'>; connection: UndoConnection; text?: string };

const undoAllowed = (kind: UndoKind, settings: ContextOf<'act.undo'>['node']['settings']) =>
  kind === 'github_pr' ? settings.pullRequests : kind === 'linear_issue' ? settings.issues : kind === 'slack_message' ? settings.slackMessages : settings.comments;
const what: Record<UndoKind, string> = {
  github_comment: 'delete comments', github_review_comment: 'delete comments', linear_comment: 'delete comments',
  github_pr: 'close pull requests', linear_issue: 'trash Linear issues', slack_message: 'delete Slack messages',
};

/** Everything a change needs, checked fresh: the reason not to make it, or what to make it with. Only reads, so a test run uses it too. */
export async function readyToChange(ctx: QueryCtx, context: ContextOf<ChangeNode>): Promise<{ ok: false; outcome: StepOutcome } | { ok: true; ready: Ready; label: string }> {
  const { run, node, scope, subject } = context;
  const stop = (summary: string) => ({ ok: false as const, outcome: skipped(summary) });
  // Reached only through an "Ask me first" you approved: you confirmed this change yourself.
  const approved = approvedFirst(run.definition as Graph, node.id);
  if (run.status === 'canceled') return stop('Canceled before it ran.');
  if ((await loadSettings(ctx, scope)).workflowChangesOff) return stop('Undo and corrections are turned off in Workflow settings, so Reno left it alone.');
  if (!node.settings.optIn && !approved) return stop('Not opted in, so Reno left it alone.');
  if (run.event.type !== 'claim') return stop('This step only runs on claims Reno confirmed are false.');
  const item = subject?.item && await ctx.db.get('actions', subject.item._id);
  const claim = subject?.claim && await ctx.db.get('statements', subject.claim._id);
  if (!item || !claim || claim.archivedAt) return stop('The claim is no longer current (the message changed or was removed), so Reno left it alone.');
  // Undo is for what was wrong when the agent posted it. A claim that held and broke later was true then.
  if (node.type === 'act.undo' && claim.state === 'broke_later') return stop('The claim was true when the agent posted it and stopped holding later, so Reno left it in place.');
  const confirmed = node.type === 'act.undo' ? claim.state === 'false' : claim.state === 'false' || claim.state === 'broke_later';
  if (!confirmed) return stop('The claim isn’t confirmed false any more, so Reno left it alone.');
  if (item.undone) return stop('It was already undone.');
  // A false claim puts the item back in review. If you marked it reviewed since, you've decided; Reno leaves it,
  // unless you approved this change itself.
  if (item.reviewed && !approved) return stop('You reviewed it, so Reno left it alone.');
  const title = actionTitle(item);
  let provider: 'github' | 'linear' | 'slack';
  let text: string | undefined;
  let label: string;
  if (node.type === 'act.undo') {
    const plan = undoPlan(item);
    if (!plan) return stop('There is nothing to undo for this action.');
    if (!plan.ok) return stop(plan.reason);
    if (!undoAllowed(plan.kind, (node as ContextOf<'act.undo'>['node']).settings)) return stop(`This step isn’t allowed to ${what[plan.kind]}.`);
    provider = plan.provider;
    label = `${plan.label}: ${title}`;
  } else {
    text = correction(claim.checks as ClaimCheck[]);
    if (!text) return stop('There’s no correction to post for this claim.');
    if (claim.correction) return stop('The correction was already posted.');
    const found = correctionProvider(item);
    if (!found) return stop('Reno can’t post corrections there.');
    provider = found;
    label = `Post the correction: ${title}`;
  }
  const connection = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
    q.eq('userId', scope.userId).eq('workspaceId', scope.workspaceId).eq('provider', provider)).unique();
  if (!connection) return { ok: false, outcome: failed(`Connect ${provider === 'github' ? 'GitHub' : provider === 'linear' ? 'Linear' : 'Slack'} so Reno can do this.`) };
  // Found before the cancel window, not after it: deleting a Slack message needs your own Slack account.
  if (node.type === 'act.undo' && provider === 'slack' && !connection.slackAccount) return { ok: false, outcome: failed(noSlackAccount) };
  const slackAccount = connection.slackAccount && { encryptedToken: connection.slackAccount.encryptedToken, correctionsAsYou: connection.slackAccount.correctionsAsYou };
  return { ok: true, ready: { item, claim, text, connection: { encryptedToken: connection.encryptedToken, githubApp: connection.githubApp, slackAccount } }, label };
}

/** First attempt: check, then start the cancel window. */
export async function prepareChange(ctx: MutationCtx, context: ContextOf<ChangeNode>): Promise<StepReply> {
  const check = await readyToChange(ctx, context);
  if (!check.ok) return check.outcome;
  const minutes = context.node.settings.cancelMinutes;
  const until = Date.now() + minutes * 60_000;
  await addWaiting(ctx, context.run._id, {
    nodeId: context.node.id, kind: context.node.type === 'act.undo' ? 'undo' : 'correction', label: check.label, until, actionId: check.ready.item.id, state: 'waiting',
  });
  return later(until - Date.now(), `Waiting ${minutes} minute${minutes === 1 ? '' : 's'} so you can cancel: ${check.label}`);
}

/** After the window: check everything again, take a slot from the hourly limit, and claim the change. */
export async function beginChange(ctx: MutationCtx, context: ContextOf<ChangeNode>): Promise<{ ok: false; outcome: StepReply } | { ok: true; ready: Ready }> {
  const pending = waitingFor(context.run, context.node.id);
  const clear = () => removeWaiting(ctx, context.run._id, context.node.id);
  // Canceling the change takes it off the run's list.
  if (context.run.status === 'canceled' || !pending || pending.state !== 'waiting') return { ok: false, outcome: skipped('Canceled before it ran.') };
  const check = await readyToChange(ctx, context);
  if (!check.ok) { await clear(); return check; }
  // Two workflows can reach the same item together. Only one makes a change at a time; this one checks again after
  // the other finishes, and then finds it done (or tries itself if the other failed).
  const others = await ctx.db.query('workflowRuns').withIndex('by_user_workspace_pending', (q) =>
    q.eq('userId', context.scope.userId).eq('workspaceId', context.scope.workspaceId).eq('pendingAction', pending.actionId ?? '')).take(50);
  if (others.some((other) => other._id !== context.run._id && other.status === 'running'
    && other.waiting?.some((entry) => entry.state === 'running' && entry.kind === pending.kind && entry.actionId === pending.actionId))) {
    return { ok: false, outcome: later(30_000, 'Another workflow is making the same change now. Checking again in 30 seconds.') };
  }
  const allowed = await limits.limit(ctx, 'workflowChanges', { key: workspaceKey(context.scope.userId, context.scope.workspaceId) });
  if (!allowed.ok) {
    await clear();
    return { ok: false, outcome: skipped(`Reno already made ${changeLimit} changes on its own in the last hour, so it skipped this one. You can still do it from the item.`) };
  }
  await addWaiting(ctx, context.run._id, { ...pending, state: 'running' });
  return { ok: true, ready: check.ready };
}

export type ChangeResult = { ok: true; note?: string; url?: string; kind?: UndoKind } | { ok: false; message: string };

/** Records what happened, on the item, the claim and the run. */
export async function finishChange(ctx: MutationCtx, context: ContextOf<ChangeNode>, result: ChangeResult): Promise<StepOutcome> {
  const { run, node, subject } = context;
  await removeWaiting(ctx, run._id, node.id);
  if (!result.ok) return failed(result.message);
  const item = subject?.item && await ctx.db.get('actions', subject.item._id);
  if (!item) return done('Done.');
  const now = Date.now();
  const title = actionTitle(item);
  let label: string;
  let restore: NonNullable<Doc<'workflowRuns'>['changes']>[number]['restore'];
  if (node.type === 'act.undo') {
    const plan = undoPlan(item);
    label = `${plan?.ok ? plan.done : 'Undone'}: ${title}${result.note ? ` (${result.note})` : ''}`;
    if (!item.undone) await ctx.db.patch('actions', item._id, { undone: { at: now, note: result.note }, reviewed: true });
    restore = result.kind === 'github_pr' && item.refs.repo && item.refs.pr ? { kind: 'reopen_pr', repo: item.refs.repo, pr: item.refs.pr }
      : result.kind === 'linear_issue' && item.refs.issue ? { kind: 'linear_trash', issue: item.refs.issue.toUpperCase() }
        : item.content ? { kind: 'copy', text: item.content.slice(0, 5000) } : undefined;
  } else {
    label = `Posted the correction on ${title}`;
    const claim = subject?.claim && await ctx.db.get('statements', subject.claim._id);
    if (claim && !claim.correction) await ctx.db.patch('statements', claim._id, { correction: { at: now, url: result.url } });
  }
  const current = await ctx.db.get('workflowRuns', run._id);
  await ctx.db.patch('workflowRuns', run._id, {
    changes: [...current?.changes ?? [], { nodeId: node.id, kind: node.type === 'act.undo' ? 'undo' : 'correction', label, at: now, actionId: item.id, url: result.url, restore }],
  });
  return done(label);
}

/** The step: prepare on the first attempt, act on the next. */
export async function runChangeStep(ctx: ActionCtx, context: ContextOf<ChangeNode>, attempt: number): Promise<StepReply> {
  const args = { runId: context.run._id, nodeId: context.node.id };
  if (attempt === 0) return ctx.runMutation(internal.workflows.steps.prepareChange, args);
  const begun = await ctx.runMutation(internal.workflows.steps.beginChange, args);
  if (!begun.ok) return begun.outcome;
  const { item, text, connection } = begun.ready;
  let result: ChangeResult;
  try {
    if (context.node.type === 'act.undo') {
      const undone = await runUndo(item, connection);
      result = { ok: true, note: undone.note, kind: undone.kind };
    } else {
      result = { ok: true, url: (await postCorrectionText(item, text ?? '', connection)).url };
    }
  } catch (error) {
    result = { ok: false, message: error instanceof ConvexError && typeof error.data === 'string' ? error.data : 'Reno couldn’t reach the service. Nothing was changed.' };
  }
  return ctx.runMutation(internal.workflows.steps.finishChange, { ...args, result });
}

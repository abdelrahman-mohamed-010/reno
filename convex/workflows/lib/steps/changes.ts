// Steps that change things outside Reno on their own: Undo (delete a comment, close a pull request, trash an issue)
// and posting the correction. The safety rules, in order:
// - only on a claim Reno confirmed is false, never on "can't tell", and only after the person opted in, or approved
//   this change through an "Ask me first" before it;
// - never on a claim that resolved (true now, its message deleted, marked wrong);
// - a cancel window first, with a Cancel button in the run history and on the item;
// - everything is checked again when the window ends (the claim, the item, whether you reviewed it meanwhile), and the
//   claim is checked again at the provider: one that holds now is left alone, and so is one Reno can't check;
// - Undo looks at the comment first: gone only when the connection still sees where it was, and left in place when
//   someone edited it since; one Undo at a time per item; a correction looks at the message first too, and isn't
//   posted when it was deleted, or edited so it no longer says the claim (both resolve the claim);
// - a few per hour per workspace;
// - each change is listed in the run history with a way to reverse it where the provider allows.
import { ConvexError } from 'convex/values';
import type { ActionCtx, MutationCtx, QueryCtx } from '../../../_generated/server';
import { internal } from '../../../_generated/api';
import type { Doc } from '../../../_generated/dataModel';
import {
  approvedFirst, claimResolution, clockTime, providerNames, resolvedText, restoringKinds, undoPlan,
  type ClaimCheck, type Graph, type ReaderTime, type ResolvedReason, type UndoKind,
} from '../../../../packages/core/index';
import { loadCheckAccess, type CheckAccess } from '../../../claims/lib/checks';
import { correctionFor, correctionProvider, lookBeforeActing, postCorrectionText } from '../../../claims/lib/correction';
import { busy, EditedSince, messageKinds, noSlackAccount, runUndo, undoLeaseMs, type UndoConnection } from '../../../inbox/lib/undo';
import { lookLive, recordLive } from '../../../inbox/lib/live';
import { changeLimit, limits, workspaceKey } from '../limits';
import { readerTime } from '../../../model/preferences';
import { loadSettings } from '../../../model/settings';
import { addWaiting, removeWaiting, waitingFor } from '../runs';
import { actionTitle } from '../subject';
import { done, failed, later, skipped, type StepOutcome, type StepReply } from '../runner';
import type { ContextOf } from './context';

type ChangeNode = 'act.undo' | 'act.correction';
type Ready = {
  item: Doc<'actions'>; claim: Doc<'statements'>; connection: UndoConnection; text?: string;
  /** What the claim's checks reach the providers with, for the look right before acting, and how the person reads times. */
  access: CheckAccess; time: ReaderTime;
};

// Removing a review request, reopening and unresolving are only for a person in the inbox: no workflow step has a
// setting for them, and they follow actions without claims, which a workflow's Undo never reaches.
const undoAllowed = (kind: UndoKind, settings: ContextOf<'act.undo'>['node']['settings']) =>
  kind === 'github_review_request' || restoringKinds.has(kind) ? false
    : kind === 'github_pr' ? settings.pullRequests : kind === 'linear_issue' ? settings.issues : kind === 'slack_message' ? settings.slackMessages : settings.comments;
const what: Record<UndoKind, string> = {
  github_comment: 'delete comments', github_review_comment: 'delete comments', linear_comment: 'delete comments',
  github_pr: 'close pull requests', github_review_request: 'remove review requests', linear_issue: 'trash Linear issues', slack_message: 'delete Slack messages',
  github_pr_reopen: 'reopen pull requests', github_issue_reopen: 'reopen issues', sentry_unresolve: 'mark Sentry issues unresolved',
};
/** Why a claim that resolved is left alone. */
const leftAlone: Record<ResolvedReason, string> = {
  true_now: 'The claim is true now, so Reno left it alone.',
  holding_again: 'The claim holds again, so Reno left it alone.',
  fixed_in_edit: 'The claim was edited out of the message, so Reno left it alone.',
  message_gone: 'The message was already deleted, so Reno left it alone.',
  marked_wrong: 'You marked Reno’s result wrong, so Reno left it alone.',
};
/** The lease a workflow's Undo holds on the item, so a click in the inbox can't undo it at the same time. */
const undoLease = (context: ContextOf<ChangeNode>) => `workflow:${context.run._id}:${context.node.id}`;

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
  // A claim that resolved needs nothing: true now, its message deleted, or you said Reno was wrong.
  const resolved = claimResolution({ state: claim.state, checks: claim.checks as ClaimCheck[], resolved: claim.resolved });
  if (resolved) return stop(leftAlone[resolved.reason]);
  if (item.undone) return stop('It was already undone.');
  // A false claim puts the item back in review. If you marked it reviewed since, you've decided; Reno leaves it,
  // unless you approved this change itself.
  if (item.reviewed && !approved) return stop('You reviewed it, so Reno left it alone.');
  const title = actionTitle(item);
  const time = await readerTime(ctx, scope);
  let provider: 'github' | 'linear' | 'slack' | 'sentry';
  let text: string | undefined;
  let label: string;
  if (node.type === 'act.undo') {
    const plan = undoPlan(item, time);
    if (!plan) return stop('There is nothing to undo for this action.');
    if (!plan.ok) return stop(plan.reason);
    if (!undoAllowed(plan.kind, (node as ContextOf<'act.undo'>['node']).settings)) return stop(`This step isn’t allowed to ${what[plan.kind]}.`);
    provider = plan.provider;
    label = `${plan.label}: ${title}`;
  } else {
    if (claim.correction) return stop('The correction was already posted.');
    text = correctionFor(claim, time);
    if (!text) return stop('There’s no correction to post for this claim.');
    const found = correctionProvider(item);
    if (!found) return stop('Reno can’t post corrections there.');
    provider = found;
    label = `Post the correction: ${title}`;
  }
  const connection = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
    q.eq('userId', scope.userId).eq('workspaceId', scope.workspaceId).eq('provider', provider)).unique();
  if (!connection) return { ok: false, outcome: failed(`Connect ${providerNames[provider]} so Reno can do this.`) };
  // Found before the cancel window, not after it: deleting a Slack message needs your own Slack account.
  if (node.type === 'act.undo' && provider === 'slack' && !connection.slackAccount) return { ok: false, outcome: failed(noSlackAccount) };
  const slackAccount = connection.slackAccount && { encryptedToken: connection.slackAccount.encryptedToken, correctionsAsYou: connection.slackAccount.correctionsAsYou };
  return {
    ok: true, label,
    ready: { item, claim, text, connection: { encryptedToken: connection.encryptedToken, githubApp: connection.githubApp, slackAccount }, access: await loadCheckAccess(ctx, claim), time },
  };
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

/**
 * After the window, before the provider is asked anything: what the look again needs, while the change still waits and
 * would go ahead on Reno's own data. Null otherwise; `beginChange` then says why.
 */
export async function changeLook(ctx: QueryCtx, context: ContextOf<ChangeNode>) {
  const pending = waitingFor(context.run, context.node.id);
  if (context.run.status === 'canceled' || pending?.state !== 'waiting') return null;
  const check = await readyToChange(ctx, context);
  return check.ok ? { claim: check.ready.claim, access: check.ready.access, time: check.ready.time } : null;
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
  // One Undo at a time: you may be undoing or editing it from the inbox right now.
  const now = Date.now();
  if (context.node.type === 'act.undo' && busy(check.ready.item, now)) {
    return { ok: false, outcome: later(30_000, 'The item is being undone or edited right now. Checking again in 30 seconds.') };
  }
  const allowed = await limits.limit(ctx, 'workflowChanges', { key: workspaceKey(context.scope.userId, context.scope.workspaceId) });
  if (!allowed.ok) {
    await clear();
    return { ok: false, outcome: skipped(`Reno already made ${changeLimit} changes on its own in the last hour, so it skipped this one. You can still do it from the item.`) };
  }
  if (context.node.type === 'act.undo') await ctx.db.patch('actions', check.ready.item._id, { undoLease: { id: undoLease(context), until: now + undoLeaseMs } });
  await addWaiting(ctx, context.run._id, { ...pending, state: 'running' });
  return { ok: true, ready: check.ready };
}

/** What a change did, or why it didn't happen: `skip` when Reno left it alone on purpose, a failure otherwise. */
export type ChangeResult = { ok: true; note?: string; url?: string; kind?: UndoKind } | { ok: false; message: string; skip?: boolean };

/** Records what happened, on the item, the claim and the run. */
export async function finishChange(ctx: MutationCtx, context: ContextOf<ChangeNode>, result: ChangeResult): Promise<StepOutcome> {
  const { run, node, subject } = context;
  await removeWaiting(ctx, run._id, node.id);
  const item = subject?.item && await ctx.db.get('actions', subject.item._id);
  if (item && node.type === 'act.undo' && item.undoLease?.id === undoLease(context)) await ctx.db.patch('actions', item._id, { undoLease: undefined });
  if (!result.ok) return result.skip ? skipped(result.message) : failed(result.message);
  if (!item) return done('Done.');
  const now = Date.now();
  const title = actionTitle(item);
  let label: string;
  let restore: NonNullable<Doc<'workflowRuns'>['changes']>[number]['restore'];
  if (node.type === 'act.undo') {
    const plan = undoPlan(item);
    label = `${plan?.ok ? plan.done : 'Undone'}: ${title}${result.note ? ` (${result.note})` : ''}`;
    if (!item.undone) await ctx.db.patch('actions', item._id, { undone: { at: now, note: result.note, by: 'workflow', runId: run._id }, reviewed: true });
    // The message is gone: deleted now, or already (Undo returns a note then). The item records it (inbox/lib/live.ts).
    if (result.kind && messageKinds.has(result.kind)) await recordLive(ctx, item, { state: 'deleted' }, now, { by: result.note ? 'someone' : 'reno' });
    const issue = plan?.ok ? plan.issue : undefined;
    restore = result.kind === 'github_pr' && item.refs.repo && item.refs.pr ? { kind: 'reopen_pr', repo: item.refs.repo, pr: item.refs.pr }
      : result.kind === 'linear_issue' && issue ? { kind: 'linear_trash', issue }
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

/** The step: prepare on the first attempt, then look again at the provider, and act. */
export async function runChangeStep(ctx: ActionCtx, context: ContextOf<ChangeNode>, attempt: number): Promise<StepReply> {
  const args = { runId: context.run._id, nodeId: context.node.id };
  if (attempt === 0) return ctx.runMutation(internal.workflows.steps.prepareChange, args);
  const finish = (result: ChangeResult) => ctx.runMutation(internal.workflows.steps.finishChange, { ...args, result });
  // The look again: what didn't match may hold now (#42 merged meanwhile), or Reno may not be able to tell. Either way it
  // changes nothing; a claim that holds now resolves, so it leaves Needs attention too.
  let text: string | undefined;
  const look = await ctx.runQuery(internal.workflows.steps.changeLook, args);
  if (look) {
    const found = await lookBeforeActing(look.claim, look.access);
    if (found.look.state === 'holds') {
      const now = await ctx.runMutation(internal.claims.review.resolveNow, { ...context.scope, id: look.claim.id, results: found.results });
      return finish({ ok: false, skip: true, message: `${now ? resolvedText(now, look.time) : 'It’s true now.'} Reno left it alone.` });
    }
    if (found.look.state === 'unknown') return finish({ ok: false, skip: true, message: `Reno couldn’t check the claim again, so it left it alone. ${found.look.note}` });
    text = correctionFor(look.claim, look.time, found.look.checks);
    // A correction looks at the message too: one deleted, or edited so it no longer says the claim, resolves the claim,
    // and the check below then leaves it alone. One Reno can't see is corrected as the claim check says.
    if (context.node.type === 'act.correction') await lookLive(ctx, context.scope, look.claim.actionId);
  }
  const begun = await ctx.runMutation(internal.workflows.steps.beginChange, args);
  if (!begun.ok) return begun.outcome;
  const { item, connection, time } = begun.ready;
  let result: ChangeResult;
  try {
    if (context.node.type === 'act.undo') {
      const undone = await runUndo(item, connection, { time });
      result = { ok: true, note: undone.note, kind: undone.kind };
    } else {
      result = { ok: true, url: (await postCorrectionText(item, text ?? begun.ready.text ?? '', connection)).url };
    }
  } catch (error) {
    // Someone edited the comment since the agent posted it: deleting it would remove their edit too.
    result = error instanceof EditedSince
      ? { ok: false, skip: true, message: `Someone edited this comment after the agent posted it (${clockTime(error.editedAt, time)}), so Reno left it in place.` }
      : { ok: false, message: error instanceof ConvexError && typeof error.data === 'string' ? error.data : 'Reno couldn’t reach the service. Nothing was changed.' };
    // The item shows that edit too.
    if (error instanceof EditedSince) {
      await ctx.runMutation(internal.inbox.comments.saveLive, {
        ...context.scope, actionId: item.id, look: { state: 'edited', editedAt: error.editedAt, text: error.text }, checkedAt: Date.now(),
      });
    }
  }
  return finish(result);
}

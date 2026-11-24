// Claims on a captured message: queueing them for the AI to read, keeping the action's claim summary current, and
// scheduling the next check. Used by the claim stages and by ingestion (capture/ingest.ts, inbox/comments.ts).
import { v } from 'convex/values';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import { checkable, claimAlarm, claimMode, claimNotes, claimSource, claimsSettled, worstClaimState, type Settings } from '../../../packages/core/index';
import { aiSetup } from '../../model/ai';
import { workspaceId } from '../../validators';
import { wakeAfterChecks } from '../../model/snooze';

/** A message to check: the action and the bits of it that decide whether it has claims. */
type ClaimJob = { userId: string; workspaceId?: Id<'workspaces'>; actionId: string; item: { app: string; type: string; result: 'ok' | 'error'; content?: string; agentEdit?: { revision?: string } } };

/** Marks a message as being checked, so it never looks unchecked while Reno works. False when it won't be checked. */
export async function markChecking(ctx: MutationCtx, settings: Settings, job: ClaimJob) {
  if (!aiSetup('claims').ok || !claimSource(job.item) || claimMode(settings) === 'skip') return false;
  const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', job.userId).eq('id', job.actionId)).unique();
  if (item) await ctx.db.patch('actions', item._id, { claimNote: claimNotes.checking, claimRetry: undefined });
  return true;
}

export async function queueClaims(ctx: MutationCtx, settings: Settings, job: ClaimJob) {
  if (!await markChecking(ctx, settings, job)) return false;
  await ctx.scheduler.runAfter(0, internal.claims.reading.extract, {
    userId: job.userId, workspaceId: job.workspaceId, actionId: job.actionId, attempt: 0, revision: job.item.agentEdit?.revision,
  });
  return true;
}

export function currentClaims(ctx: QueryCtx | MutationCtx, userId: string, actionId: string) {
  return ctx.db.query('statements').withIndex('by_user_action_archive', (q) =>
    q.eq('userId', userId).eq('actionId', actionId).eq('archivedAt', undefined));
}

/** Keep the old text's evidence while stopping its jobs and hiding its checks from the current review. */
export async function archiveClaims(ctx: MutationCtx, item: Doc<'actions'>) {
  const claims = await currentClaims(ctx, item.userId, item.id).take(50);
  for (const claim of claims) {
    if (claim.job && !claim.closedAt) await ctx.scheduler.cancel(claim.job);
    await ctx.db.patch('statements', claim._id, { archivedAt: Date.now() });
  }
}

/** Recalculates the claim summary on the action: the worst state and whether it needs attention. */
export async function refreshAction(ctx: MutationCtx, item: Doc<'actions'>, settings: Settings) {
  const claims = await currentClaims(ctx, item.userId, item.id).take(50);
  const scoped = claims.filter((claim) => claim.workspaceId === item.workspaceId && checkable(claim));
  const state = worstClaimState(scoped.map((claim) => claim.state));
  const ruleReview = scoped.length > 0 && claimMode(settings) === 'attention';
  const claimAttention = scoped.some((claim) => claimAlarm(claim.state)) || ruleReview;
  // Snoozed until its checks finish: back once every claim has a result, or one already doesn't hold.
  const settled = claimsSettled(scoped.map((claim) => claim.state));
  await ctx.db.patch('actions', item._id, {
    claimState: state, claimCount: scoped.length || undefined, claimAttention: claimAttention || undefined, claimNote: scoped.length ? undefined : claimNotes.none, claimRetry: undefined,
    ...settled ? await wakeAfterChecks(ctx, item) : {},
  });
}

export async function schedule(ctx: MutationCtx, claimId: Id<'statements'>, checks: { done: boolean; nextAt?: number }[], generation: number) {
  const next = checks.flatMap((check) => !check.done && check.nextAt ? [check.nextAt] : []);
  if (!next.length) return undefined;
  return ctx.scheduler.runAt(Math.min(...next), internal.claims.checking.run, { claimId, generation });
}

/** Arguments every internal claim function takes: whose claim, in which workspace. */
export const scope = { userId: v.string(), workspaceId };

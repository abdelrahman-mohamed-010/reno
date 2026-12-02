// Claims on a captured message: queueing them for the AI to read, keeping the action's claim summary current, and
// scheduling the next check. Used by the claim stages and by ingestion (capture/ingest.ts, inbox/comments.ts).
import { v } from 'convex/values';
import type { MutationCtx, QueryCtx } from '../../_generated/server';
import { internal } from '../../_generated/api';
import type { Doc, Id } from '../../_generated/dataModel';
import {
  checkable, claimAlarm, claimMode, claimNotes, claimResolution, claimSource, claimsSettled, normalizeText, worstClaimState,
  type ClaimCheck, type ClaimResolution, type Settings,
} from '../../../packages/core/index';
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

/**
 * Keep the old text's evidence while stopping its jobs and hiding its checks from the current review. `edit`: the agent
 * changed the text then, to `content`. A claim in the old text that didn't match, still needed attention, and isn't in
 * the new text was fixed in that edit. If the new text says something like it again, its own statement raises its own alarm.
 */
export async function archiveClaims(ctx: MutationCtx, item: Doc<'actions'>, edit?: { at: number; content: string }) {
  const claims = await currentClaims(ctx, item.userId, item.id).take(50);
  const now = Date.now();
  const text = edit && normalizeText(edit.content);
  for (const claim of claims) {
    if (claim.job && !claim.closedAt) await ctx.scheduler.cancel(claim.job);
    const fixed = text !== undefined && claimAlarm(claim.state) && !text.includes(normalizeText(claim.quote))
      && !claimResolution({ state: claim.state, checks: claim.checks as ClaimCheck[], resolved: claim.resolved });
    await ctx.db.patch('statements', claim._id, { archivedAt: now, ...(fixed && { resolved: { at: now, reason: 'fixed_in_edit' as const, since: edit!.at } }) });
  }
}

/**
 * Recalculates the claim summary on the action: the worst "as said" state, and whether it needs attention now. An alarm
 * that resolved (true now, holding again, marked wrong) no longer needs attention; when every alarm has,
 * `claimResolved` says when and why. Resolving never touches `reviewed`.
 */
export async function refreshAction(ctx: MutationCtx, item: Doc<'actions'>, settings: Settings) {
  const claims = await currentClaims(ctx, item.userId, item.id).take(50);
  const scoped = claims.filter((claim) => claim.workspaceId === item.workspaceId && checkable(claim));
  const state = worstClaimState(scoped.map((claim) => claim.state));
  const ruleReview = scoped.length > 0 && claimMode(settings) === 'attention';
  const alarms = scoped.filter((claim) => claimAlarm(claim.state)).map((claim) => claimResolution(claim));
  const open = alarms.some((resolution) => !resolution);
  const claimAttention = open || ruleReview;
  const last = open ? undefined : alarms.reduce<ClaimResolution | undefined>((found, resolution) => !found || resolution!.at > found.at ? resolution : found, undefined);
  // Snoozed until its checks finish: back once every claim has a result, or one already doesn't hold.
  const settled = claimsSettled(scoped.map((claim) => claim.state));
  await ctx.db.patch('actions', item._id, {
    claimState: state, claimCount: scoped.length || undefined, claimAttention: claimAttention || undefined, claimNote: scoped.length ? undefined : claimNotes.none, claimRetry: undefined,
    claimResolved: last && { at: last.at, reason: last.reason },
    ...settled ? await wakeAfterChecks(ctx, item) : {},
  });
  // Resolved just now: Reno replies once in each Slack thread it started about the item (notifications/delivery.ts).
  if (last && !item.claimResolved) {
    await ctx.scheduler.runAfter(0, internal.notifications.delivery.followUp, { userId: item.userId, workspaceId: item.workspaceId, actionId: item.id, attempt: 0 });
  }
}

export async function schedule(ctx: MutationCtx, claimId: Id<'statements'>, checks: { done: boolean; nextAt?: number }[], generation: number) {
  const next = checks.flatMap((check) => !check.done && check.nextAt ? [check.nextAt] : []);
  if (!next.length) return undefined;
  return ctx.scheduler.runAt(Math.min(...next), internal.claims.checking.run, { claimId, generation });
}

/** Arguments every internal claim function takes: whose claim, in which workspace. */
export const scope = { userId: v.string(), workspaceId };

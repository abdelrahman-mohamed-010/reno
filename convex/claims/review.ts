// What people see and do with claims: the results for an item, checking again, and posting a correction.
import { ConvexError, v } from 'convex/values';
import { action, internalMutation, internalQuery, mutation, query } from '../_generated/server';
import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import {
  claimAlarm, claimCheckOffer, claimMode, claimNotes, claimResolution, claimSource, clockTime, heldAgain, resolvedText,
  type ClaimCheck, type ClaimResolution, type ResolvedReason,
} from '../../packages/core/index';
import { assertWorkspace, requireUser } from '../model/auth';
import { readerTime } from '../model/preferences';
import { loadSettings } from '../model/settings';
import { aiSetup } from '../model/ai';
import { loadCheckAccess } from './lib/checks';
import { correctionFor, correctionProvider, lookBeforeActing, postCorrectionText, postsAs } from './lib/correction';
import { lookLive } from '../inbox/lib/live';
import { checkResult, workspaceId } from '../validators';
import { currentClaims, refreshAction, schedule, scope } from './lib/queue';

/** Check a message again, for example after connecting an integration. Replaces its earlier results. */
export const recheck = mutation({
  args: { workspaceId, actionId: v.string() },
  handler: async (ctx, { workspaceId, actionId }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) throw new ConvexError('This action is unavailable.');
    const setup = aiSetup('claims');
    if (!setup.ok) throw new ConvexError(`Claim checks aren’t available: ${setup.problem}`);
    if (!claimSource(item)) throw new ConvexError('Reno only checks messages the agent sends to people.');
    if (claimMode(await loadSettings(ctx, { userId, workspaceId })) === 'skip') throw new ConvexError('Turn on claim checks in Settings → Capture and claims first.');
    const previous = await currentClaims(ctx, userId, actionId).take(50);
    if (!claimCheckOffer(item, previous.flatMap((row) => row.checks))) throw new ConvexError('Checking again would give the same answer.');
    for (const row of previous) {
      if (row.job && !row.closedAt) await ctx.scheduler.cancel(row.job);
      await ctx.db.delete('statements', row._id);
    }
    await ctx.db.patch('actions', item._id, {
      claimState: undefined, claimCount: undefined, claimAttention: undefined, claimResolved: undefined, claimNote: claimNotes.checking, claimRetry: undefined,
    });
    await ctx.scheduler.runAfter(0, internal.claims.reading.extract, { userId, workspaceId, actionId, attempt: 0, revision: item.agentEdit?.revision });
  },
});

export type ClaimView = {
  id: string; quote: string; meaning: string; state: Doc<'statements'>['state']; at: number; closed: boolean;
  checks: Pick<ClaimCheck, 'name' | 'args' | 'state' | 'unavailable' | 'note' | 'evidence' | 'done' | 'weak' | 'later'>[];
  /** The correction's text, for a claim that didn't match and still needs attention. Never for a resolved one. */
  correction?: string; posted?: { at: number; url?: string };
  /**
   * No longer needs attention, and why: true now, holding again, its message deleted, marked wrong. `since`: from when.
   * `by: 'someone'`: the message was edited or deleted outside Reno (for a delete, `since` is when Reno saw it gone).
   */
  resolved?: { reason: ResolvedReason; at: number; since?: number; by?: 'someone' };
  /** Whether Reno offers to post the correction: there is one, and it wasn't posted yet. */
  offered: boolean;
  /** Whose name the correction would go out under, when it's offered and the item's integration is connected. */
  postAs?: 'you' | 'app';
};

const checkView = ({ name, args, state, unavailable, note, evidence, done, weak, later }: Doc<'statements'>['checks'][number]) =>
  ({ name: name as ClaimCheck['name'], args, state, unavailable, note, evidence, done, weak, later });

/**
 * The item's claims and their results. `timeZone`: the browser's, so the correction names when the message was posted in
 * the reader's time (else the workspace's time zone; else the time is left out).
 */
export const forAction = query({
  args: { workspaceId, actionId: v.string(), timeZone: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, actionId, timeZone }): Promise<ClaimView[]> => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const [claims, item, time] = await Promise.all([
      currentClaims(ctx, userId, actionId).take(50),
      ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique(),
      readerTime(ctx, { userId, workspaceId }, timeZone),
    ]);
    const provider = item && item.workspaceId === workspaceId ? correctionProvider(item) : undefined;
    const connection = provider ? await ctx.db.query('integrations')
      .withIndex('by_user_workspace_provider', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', provider)).unique() : null;
    return claims.filter((claim) => claim.workspaceId === workspaceId).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))
      .map((claim) => {
        const text = correctionFor(claim, time);
        const offered = Boolean(text) && !claim.correction;
        const resolved = claimAlarm(claim.state) ? claimResolution({ state: claim.state, checks: claim.checks as ClaimCheck[], resolved: claim.resolved }) : undefined;
        return {
          id: claim.id, quote: claim.quote, meaning: claim.meaning, state: claim.state, at: claim.at, closed: Boolean(claim.closedAt),
          checks: claim.checks.map(checkView), correction: text, posted: claim.correction,
          resolved: resolved && { reason: resolved.reason, at: resolved.at, since: resolved.since, by: resolved.by }, offered,
          postAs: offered && item && connection ? postsAs(item, connection) : undefined,
        };
      });
  },
});

export type EarlierClaim = {
  id: string; quote: string; meaning: string; state: Doc<'statements'>['state']; at: number;
  /** When the agent's edit replaced this version, and the resolution (`fixed_in_edit`, `since`: the edit's time). */
  archivedAt: number; resolved: { reason: ResolvedReason; at: number; since?: number };
  checks: ClaimView['checks'];
};

/**
 * Claims from earlier versions of a message the agent edited, that didn't match and were fixed in an edit: for "An
 * earlier version said “#24 is merged” (didn't match when sent). The agent edited it at 3:20 PM."
 */
export const earlier = query({
  args: { workspaceId, actionId: v.string() },
  handler: async (ctx, { workspaceId, actionId }): Promise<EarlierClaim[]> => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const rows = await ctx.db.query('statements').withIndex('by_user_action_archive', (q) =>
      q.eq('userId', userId).eq('actionId', actionId).gt('archivedAt', 0)).take(50);
    return rows.flatMap((row) => row.workspaceId === workspaceId && row.archivedAt && row.resolved?.reason === 'fixed_in_edit' ? [{
      id: row.id, quote: row.quote, meaning: row.meaning, state: row.state, at: row.at, archivedAt: row.archivedAt,
      resolved: { reason: row.resolved.reason, at: row.resolved.at, since: row.resolved.since }, checks: row.checks.map(checkView),
    }] : []).sort((a, b) => a.archivedAt - b.archivedAt || a.id.localeCompare(b.id, undefined, { numeric: true }));
  },
});

// ---------------------------------------------------------------------------------------------
// Post correction: one click here, or a workflow step the person opted into. The reply goes where the statement was
// made (claims/lib/correction.ts). Right before posting, Reno checks again: a claim that holds now isn't corrected.

export const correctionContext = internalQuery({
  args: { ...scope, id: v.string(), timeZone: v.optional(v.string()) },
  handler: async (ctx, { userId, workspaceId, id, timeZone }) => {
    const claim = await ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
    if (!claim || claim.archivedAt || claim.workspaceId !== workspaceId) return null;
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', claim.actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) return null;
    const provider = correctionProvider(item);
    const connection = provider ? await ctx.db.query('integrations')
      .withIndex('by_user_workspace_provider', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', provider)).unique() : null;
    return {
      claim, item, access: await loadCheckAccess(ctx, claim), time: await readerTime(ctx, { userId, workspaceId }, timeZone),
      connection: connection && {
        encryptedToken: connection.encryptedToken, githubApp: connection.githubApp,
        slackAccount: connection.slackAccount && { encryptedToken: connection.slackAccount.encryptedToken, correctionsAsYou: connection.slackAccount.correctionsAsYou },
      },
    };
  },
});

export const markCorrection = internalMutation({
  args: { ...scope, id: v.string(), url: v.optional(v.string()) },
  handler: async (ctx, { userId, workspaceId, id, url }) => {
    const claim = await ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
    if (claim && claim.workspaceId === workspaceId && !claim.correction) await ctx.db.patch('statements', claim._id, { correction: { at: Date.now(), url } });
  },
});

/**
 * A look right before acting found what didn't match holds now. Records it as a later look would (`later.heldAt`,
 * `since`), so the statement resolves (true now, or holding again) and the item leaves Needs attention. Returns the
 * checks and the resolution, for saying so; null when the statement is gone.
 */
export const resolveNow = internalMutation({
  args: { ...scope, id: v.string(), results: v.array(v.object({ index: v.number(), result: checkResult })) },
  handler: async (ctx, { userId, workspaceId, id, results }): Promise<{ checks: ClaimCheck[]; resolved: ClaimResolution } | null> => {
    const claim = await ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
    if (!claim || claim.archivedAt || claim.workspaceId !== workspaceId || !claimAlarm(claim.state)) return null;
    const now = Date.now();
    const checks = claim.checks.map((check, index) => {
      const result = results.find((entry) => entry.index === index)?.result;
      return check.state === 'fails' && result?.state === 'holds' ? { ...heldAgain(check as ClaimCheck, result, now), nextAt: undefined } : check;
    });
    const resolved = claimResolution({ state: claim.state, checks: checks as ClaimCheck[], resolved: claim.resolved });
    // The later looks have nothing left to do for checks that hold now; any others keep their schedule.
    if (claim.job && !claim.closedAt) await ctx.scheduler.cancel(claim.job);
    const generation = claim.generation + 1;
    const job = await schedule(ctx, claim._id, checks, generation);
    await ctx.db.patch('statements', claim._id, { checks, resolved, generation, job, closedAt: job ? undefined : now });
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', claim.actionId)).unique();
    if (item && item.workspaceId === workspaceId) await refreshAction(ctx, item, await loadSettings(ctx, { userId, workspaceId }));
    // Another check still running keeps the statement open; what didn't match holds now all the same.
    const held = checks.filter((check) => check.state === 'fails').map((check) => check.later?.since ?? check.later?.heldAt ?? now);
    return {
      checks: checks as ClaimCheck[],
      resolved: resolved ?? { at: now, since: held.length ? Math.max(...held) : now, reason: claim.state === 'false' ? 'true_now' : 'holding_again' },
    };
  },
});

export const postCorrection = action({
  args: { workspaceId, id: v.string(), timeZone: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, id, timeZone }): Promise<{ url?: string }> => {
    const userId = await requireUser(ctx);
    const data = await ctx.runQuery(internal.claims.review.correctionContext, { userId, workspaceId, id, timeZone });
    if (!data) throw new ConvexError('This claim is unavailable.');
    const { claim, item, time } = data;
    if (!claimAlarm(claim.state)) throw new ConvexError('There is no correction to post for this claim.');
    if (claim.correction) throw new ConvexError('The correction was already posted.');
    const checks = claim.checks as ClaimCheck[];
    const resolved = claimResolution({ state: claim.state, checks, resolved: claim.resolved });
    if (resolved) throw new ConvexError(`${resolvedText({ checks, resolved }, time)} Nothing to correct.`);
    if (!correctionFor(claim, time)) throw new ConvexError('There is no correction to post for this claim.');
    if (!data.connection) throw new ConvexError(`Connect ${item.app === 'github' ? 'GitHub' : item.app === 'linear' ? 'Linear' : 'Slack'} to post the correction.`);
    // Look at the message first: one deleted, or edited so it no longer says this, needs no correction (the claim
    // resolves). One Reno can't see is still corrected, as the claim check below says.
    const live = await lookLive(ctx, { userId, workspaceId }, item.id);
    if (live?.live?.state === 'deleted') {
      const when = clockTime(live.live.at, time);
      throw new ConvexError(`The message was already deleted (${live.live.by === 'someone' ? `seen at ${when}` : when}). Nothing to correct.`);
    }
    if (live?.resolved.includes(claim.id)) {
      throw new ConvexError(`The message was edited at ${clockTime(live.live?.at ?? Date.now(), time)} and no longer says this. Nothing to correct.`);
    }
    // Right before posting, check again: never correct something that holds now, or that Reno can't see.
    const { look, results } = await lookBeforeActing(claim, data.access);
    if (look.state === 'holds') {
      const now = await ctx.runMutation(internal.claims.review.resolveNow, { userId, workspaceId, id, results });
      throw new ConvexError(`${now ? resolvedText(now, time) : 'It’s true now.'} Nothing to correct.`);
    }
    if (look.state === 'unknown') throw new ConvexError(`Reno couldn’t check this claim again just now, so it didn’t post the correction. ${look.note}`);
    const text = correctionFor(claim, time, look.checks);
    if (!text) throw new ConvexError('There is no correction to post for this claim.');
    const { url } = await postCorrectionText(item, text, data.connection);
    await ctx.runMutation(internal.claims.review.markCorrection, { userId, workspaceId, id, url });
    return { url };
  },
});

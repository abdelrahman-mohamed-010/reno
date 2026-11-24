// What people see and do with claims: the results for an item, checking again, and posting a correction.
import { ConvexError, v } from 'convex/values';
import { action, internalMutation, internalQuery, mutation, query } from '../_generated/server';
import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import { claimAlarm, claimCheckOffer, claimMode, claimNotes, claimSource, correction, type ClaimCheck } from '../../packages/core/index';
import { assertWorkspace, requireUser } from '../model/auth';
import { loadSettings } from '../model/settings';
import { aiSetup } from '../model/ai';
import { correctionProvider, postCorrectionText } from './lib/correction';
import { workspaceId } from '../validators';
import { currentClaims, scope } from './lib/queue';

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
    if (claimMode(await loadSettings(ctx, { userId, workspaceId })) === 'skip') throw new ConvexError('Turn on claim checks in Capture rules first.');
    const previous = await currentClaims(ctx, userId, actionId).take(50);
    if (!claimCheckOffer(item, previous.flatMap((row) => row.checks))) throw new ConvexError('Checking again would give the same answer.');
    for (const row of previous) {
      if (row.job && !row.closedAt) await ctx.scheduler.cancel(row.job);
      await ctx.db.delete('statements', row._id);
    }
    await ctx.db.patch('actions', item._id, { claimState: undefined, claimCount: undefined, claimAttention: undefined, claimNote: claimNotes.checking, claimRetry: undefined });
    await ctx.scheduler.runAfter(0, internal.claims.reading.extract, { userId, workspaceId, actionId, attempt: 0, revision: item.agentEdit?.revision });
  },
});

export type ClaimView = {
  id: string; quote: string; meaning: string; state: Doc<'statements'>['state']; at: number; closed: boolean;
  checks: Pick<ClaimCheck, 'name' | 'args' | 'state' | 'unavailable' | 'note' | 'evidence' | 'done' | 'weak' | 'later'>[];
  correction?: string; posted?: { at: number; url?: string };
};

export const forAction = query({
  args: { workspaceId, actionId: v.string() },
  handler: async (ctx, { workspaceId, actionId }): Promise<ClaimView[]> => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const claims = await currentClaims(ctx, userId, actionId).take(50);
    return claims.filter((claim) => claim.workspaceId === workspaceId).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))
      .map((claim) => ({
        id: claim.id, quote: claim.quote, meaning: claim.meaning, state: claim.state, at: claim.at, closed: Boolean(claim.closedAt),
        checks: claim.checks.map(({ name, args, state, unavailable, note, evidence, done, weak, later }) => ({ name: name as ClaimCheck['name'], args, state, unavailable, note, evidence, done, weak, later })),
        correction: claimAlarm(claim.state) ? correction(claim.checks as ClaimCheck[]) : undefined,
        posted: claim.correction,
      }));
  },
});

// ---------------------------------------------------------------------------------------------
// Post correction: one click here, or a workflow step the person opted into. The reply goes where the statement was
// made (claims/lib/correction.ts).

export const correctionContext = internalQuery({
  args: { ...scope, id: v.string() },
  handler: async (ctx, { userId, workspaceId, id }) => {
    const claim = await ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
    if (!claim || claim.archivedAt || claim.workspaceId !== workspaceId) return null;
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', claim.actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) return null;
    const provider = correctionProvider(item);
    const connection = provider ? await ctx.db.query('integrations')
      .withIndex('by_user_workspace_provider', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', provider)).unique() : null;
    return { claim, item, connection: connection && {
      encryptedToken: connection.encryptedToken, githubApp: connection.githubApp,
      slackAccount: connection.slackAccount && { encryptedToken: connection.slackAccount.encryptedToken, correctionsAsYou: connection.slackAccount.correctionsAsYou },
    } };
  },
});

export const markCorrection = internalMutation({
  args: { ...scope, id: v.string(), url: v.optional(v.string()) },
  handler: async (ctx, { userId, workspaceId, id, url }) => {
    const claim = await ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
    if (claim && claim.workspaceId === workspaceId && !claim.correction) await ctx.db.patch('statements', claim._id, { correction: { at: Date.now(), url } });
  },
});

export const postCorrection = action({
  args: { workspaceId, id: v.string() },
  handler: async (ctx, { workspaceId, id }): Promise<{ url?: string }> => {
    const userId = await requireUser(ctx);
    const data = await ctx.runQuery(internal.claims.review.correctionContext, { userId, workspaceId, id });
    if (!data) throw new ConvexError('This claim is unavailable.');
    const { claim, item } = data;
    const text = claimAlarm(claim.state) ? correction(claim.checks as ClaimCheck[]) : undefined;
    if (!text) throw new ConvexError('There is no correction to post for this claim.');
    if (claim.correction) throw new ConvexError('The correction was already posted.');
    if (!data.connection) throw new ConvexError(`Connect ${item.app === 'github' ? 'GitHub' : item.app === 'linear' ? 'Linear' : 'Slack'} to post the correction.`);
    const { url } = await postCorrectionText(item, text, data.connection);
    await ctx.runMutation(internal.claims.review.markCorrection, { userId, workspaceId, id, url });
    return { url };
  },
});

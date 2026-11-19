// What people see and do with claims: the results for an item, checking again, and posting a correction.
import { ConvexError, v } from 'convex/values';
import { action, internalMutation, internalQuery, mutation, query } from '../_generated/server';
import { internal } from '../_generated/api';
import type { Doc } from '../_generated/dataModel';
import { claimAlarm, claimCheckOffer, claimMode, claimNotes, claimSource, correction, type ClaimCheck } from '../../packages/core/index';
import { assertWorkspace, requireUser } from '../model/auth';
import { decrypt } from '../model/crypto';
import { loadSettings } from '../model/settings';
import { githubAccess } from '../integrations/providers/githubApp';
import { github as githubApi, repoPath } from '../integrations/providers/github';
import { linear as linearApi } from '../integrations/providers/linear';
import { slackJson } from '../integrations/providers/slack';
import { aiConfigured } from './lib/reader';
import { workspaceId } from '../validators';
import { scope } from './lib/queue';

/** Check a message again, for example after connecting an integration. Replaces its earlier results. */
export const recheck = mutation({
  args: { workspaceId, actionId: v.string() },
  handler: async (ctx, { workspaceId, actionId }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) throw new ConvexError('This action is unavailable.');
    if (!aiConfigured()) throw new ConvexError('Claim checks aren’t available on this Reno server.');
    if (!claimSource(item)) throw new ConvexError('Reno only checks messages the agent sends to people.');
    if (claimMode(await loadSettings(ctx, { userId, workspaceId })) === 'skip') throw new ConvexError('Turn on claim checks in Capture rules first.');
    const previous = await ctx.db.query('statements').withIndex('by_user_action', (q) => q.eq('userId', userId).eq('actionId', actionId)).take(50);
    if (!claimCheckOffer(item, previous.flatMap((row) => row.checks))) throw new ConvexError('Checking again would give the same answer.');
    for (const row of previous) {
      if (row.job && !row.closedAt) await ctx.scheduler.cancel(row.job);
      await ctx.db.delete('statements', row._id);
    }
    await ctx.db.patch('actions', item._id, { claimState: undefined, claimCount: undefined, claimAttention: undefined, claimNote: claimNotes.checking });
    await ctx.scheduler.runAfter(0, internal.claims.reading.extract, { userId, workspaceId, actionId, attempt: 0 });
  },
});

export type ClaimView = {
  id: string; quote: string; meaning: string; state: Doc<'statements'>['state']; at: number; closed: boolean;
  checks: Pick<ClaimCheck, 'name' | 'args' | 'state' | 'unavailable' | 'note' | 'evidence' | 'done'>[];
  correction?: string; posted?: { at: number; url?: string };
};

export const forAction = query({
  args: { workspaceId, actionId: v.string() },
  handler: async (ctx, { workspaceId, actionId }): Promise<ClaimView[]> => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const claims = await ctx.db.query('statements').withIndex('by_user_action', (q) => q.eq('userId', userId).eq('actionId', actionId)).take(50);
    return claims.filter((claim) => claim.workspaceId === workspaceId).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))
      .map((claim) => ({
        id: claim.id, quote: claim.quote, meaning: claim.meaning, state: claim.state, at: claim.at, closed: Boolean(claim.closedAt),
        checks: claim.checks.map(({ name, args, state, unavailable, note, evidence, done }) => ({ name: name as ClaimCheck['name'], args, state, unavailable, note, evidence, done })),
        correction: claimAlarm(claim.state) ? correction(claim.checks as ClaimCheck[]) : undefined,
        posted: claim.correction,
      }));
  },
});

// ---------------------------------------------------------------------------------------------
// Post correction: one click, never automatic. The reply goes where the statement was made.

export const correctionContext = internalQuery({
  args: { ...scope, id: v.string() },
  handler: async (ctx, { userId, workspaceId, id }) => {
    const claim = await ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
    if (!claim || claim.workspaceId !== workspaceId) return null;
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', claim.actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) return null;
    const provider = item.app === 'slack' || item.app === 'github' || item.app === 'linear' ? item.app : undefined;
    const connection = provider ? await ctx.db.query('integrations')
      .withIndex('by_user_workspace_provider', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', provider)).unique() : null;
    return { claim, item, connection: connection && { encryptedToken: connection.encryptedToken, githubApp: connection.githubApp } };
  },
});

export const markCorrection = internalMutation({
  args: { ...scope, id: v.string(), url: v.optional(v.string()) },
  handler: async (ctx, { userId, workspaceId, id, url }) => {
    const claim = await ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
    if (claim && claim.workspaceId === workspaceId && !claim.correction) await ctx.db.patch('statements', claim._id, { correction: { at: Date.now(), url } });
  },
});

/** A posted correction's reply: its status, and the JSON body when it succeeded. Never retried: it may have posted. */
async function sent(request: Promise<Response>) {
  const response = await request;
  return { status: response.status, body: response.ok ? await response.json() as Record<string, unknown> : null };
}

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
    // GitHub: a write token for this one repository. Through the app, the correction is posted as the app, not as you.
    const token = item.app === 'github' ? await githubAccess(data.connection, item.refs.repo ?? '', 'write') : await decrypt(data.connection.encryptedToken);
    let url: string | undefined;
    try {
      if (item.app === 'slack') {
        const thread = item.refs.threadId ?? item.refs.messageId;
        if (!item.refs.channel || !thread) throw new ConvexError('Reno doesn’t know which Slack message to reply to. Copy the correction instead.');
        const reply = await sent(slackJson('chat.postMessage', token, { channel: item.refs.channel, thread_ts: thread, text, unfurl_links: false }));
        if (!reply.body?.ok) {
          throw new ConvexError(reply.body?.error === 'not_in_channel' || reply.body?.error === 'channel_not_found'
            ? 'Add the Reno app to that channel to post the correction.' : 'Slack didn’t accept the correction. Copy it instead.');
        }
      } else if (item.app === 'github') {
        const number = item.refs.pr ?? Number(item.refs.issue?.replace('#', ''));
        if (!item.refs.repo || !Number.isSafeInteger(number) || number <= 0) throw new ConvexError('Reno doesn’t know which pull request to comment on. Copy the correction instead.');
        const reply = await sent(githubApi(`repos/${repoPath(item.refs.repo)}/issues/${number}/comments`, { token, json: { body: text } }));
        if (reply.status !== 201) throw new ConvexError('The GitHub connection can’t comment there. It needs permission to write issues and pull requests.');
        url = typeof reply.body?.html_url === 'string' ? reply.body.html_url : undefined;
      } else if (item.app === 'linear') {
        if (!item.refs.issue) throw new ConvexError('Reno doesn’t know which Linear issue to comment on. Copy the correction instead.');
        const found = await sent(linearApi(token, 'query RenoIssueId($id: String!) { issue(id: $id) { id } }', { id: item.refs.issue }));
        const issueId = (found.body?.data as { issue?: { id?: string } } | undefined)?.issue?.id;
        if (!issueId) throw new ConvexError('The Linear connection can’t find that issue.');
        const reply = await sent(linearApi(token,
          'mutation RenoCorrection($issueId: String!, $body: String!) { commentCreate(input: { issueId: $issueId, body: $body }) { success comment { url } } }',
          { issueId, body: text }));
        const created = (reply.body?.data as { commentCreate?: { success?: boolean; comment?: { url?: string } } } | undefined)?.commentCreate;
        if (!created?.success) throw new ConvexError('Linear didn’t accept the comment. The connection may not be allowed to comment.');
        url = created.comment?.url;
      } else {
        throw new ConvexError('Reno can’t post corrections there. Copy it instead.');
      }
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      throw new ConvexError('Reno couldn’t reach the service to post the correction. Try again.');
    }
    const safeUrl = url && /^https:\/\//.test(url) ? url.slice(0, 1000) : undefined;
    await ctx.runMutation(internal.claims.review.markCorrection, { userId, workspaceId, id, url: safeUrl });
    return { url: safeUrl };
  },
});

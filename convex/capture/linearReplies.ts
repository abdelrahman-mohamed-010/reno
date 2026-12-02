// A Linear reply names only the comment it answers (`parentId`). When Reno didn't record that comment, Linear says
// which issue it's on, so the reply is placed on its issue. Without an answer the place stays empty: never the
// folder's repository (packages/core classify).
import { v } from 'convex/values';
import { z } from 'zod';
import { internalAction, internalMutation, internalQuery } from '../_generated/server';
import { internal } from '../_generated/api';
import { decrypt } from '../model/crypto';
import { linear } from '../integrations/providers/linear';
import { readJson, readRetry } from '../integrations/providers/http';
import { workspaceId } from '../validators';

const target = { userId: v.string(), workspaceId, actionId: v.string() };
/** Linear's issue key, such as ENG-14. */
const issueKey = /^[A-Z][A-Z0-9]*-\d+$/i;
const commentIssue = z.object({ data: z.object({ comment: z.object({ issue: z.object({ identifier: z.string() }).nullable().optional() }).nullable() }) });
const query = 'query RenoCommentIssue($id: String!) { comment(id: $id) { issue { identifier } } }';

/** A Linear reply with no issue yet, and the Linear connection to ask with. */
export const placeTarget = internalQuery({
  args: target,
  handler: async (ctx, { userId, workspaceId, actionId }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId || item.app !== 'linear' || !item.refs.parentId || item.refs.issue) return null;
    const connection = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', 'linear')).unique();
    return connection ? { parentId: item.refs.parentId, token: connection.encryptedToken } : null;
  },
});

/** One read: the issue the parent comment is on. A comment on a project update or a document has none. */
export const place = internalAction({
  args: target,
  handler: async (ctx, args): Promise<void> => {
    const found = await ctx.runQuery(internal.capture.linearReplies.placeTarget, args);
    if (!found) return;
    let answer: unknown;
    try {
      answer = await readJson(linear(await decrypt(found.token), query, { id: found.parentId }, readRetry));
    } catch { return; } // No access, or Linear didn't answer: the place stays empty.
    const parsed = commentIssue.safeParse(answer);
    const issue = parsed.success ? parsed.data.data.comment?.issue?.identifier : undefined;
    if (issue && issueKey.test(issue)) await ctx.runMutation(internal.capture.linearReplies.savePlace, { ...args, issue: issue.toUpperCase() });
  },
});

export const savePlace = internalMutation({
  args: { ...target, issue: v.string() },
  handler: async (ctx, { userId, workspaceId, actionId, issue }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId || item.app !== 'linear' || item.refs.issue) return;
    await ctx.db.patch('actions', item._id, { refs: { ...item.refs, issue }, ...!item.destination && { destination: issue } });
  },
});

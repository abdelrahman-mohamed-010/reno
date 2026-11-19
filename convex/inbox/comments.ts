// Comments the agent posted: loading their text from GitHub or Linear, and filling in a missing link or pull request after capture.
import { ConvexError, v } from 'convex/values';
import { z } from 'zod';
import { internalMutation, internalQuery, action, internalAction } from '../_generated/server';
import { internal } from '../_generated/api';
import { commentOperation, providerNames, redact, type CommentSource } from '../../packages/core/index';
import { githubCommentLocation, linearCommentId, linearCommentLocation, linearReviewComment, linearReviewTitle } from '../../packages/core/comments';
import { requireUser } from '../model/auth';
import { decrypt } from '../model/crypto';
import { loadSettings } from '../model/settings';
import { githubAccess } from '../integrations/providers/githubApp';
import { ProviderReadError, readJson, readRetry } from '../integrations/providers/http';
import { github as githubApi } from '../integrations/providers/github';
import { linear as linearApi } from '../integrations/providers/linear';
import { locatable, needsText, followUp, fetchGithubCommentText, findGithubComment, findReviewPullRequest } from './lib/githubComments';
import { queueClaims } from '../claims/lib/queue';
import { workspaceId } from '../validators';

const githubComment = z.object({ body: z.string(), html_url: z.string(), user: z.object({ login: z.string() }).nullish() });

const linearComment = z.object({ data: z.object({ comment: z.object({
  id: z.string(), body: z.string(), url: z.string(), user: z.object({ name: z.string() }).nullish(),
  issue: z.object({ id: z.string(), identifier: z.string() }).nullish(),
}) }) });

const boundedText = (value?: string) => value === undefined ? undefined : redact(value).slice(0, 100);

export const load = action({
  args: { id: v.string(), workspaceId },
  handler: async (ctx, { id, workspaceId }): Promise<CommentSource> => {
    const userId = await requireUser(ctx);
    const detail = await ctx.runQuery(internal.inbox.items.itemForUser, { userId, id, workspaceId });
    const item = detail?.item;
    const operation = item && commentOperation(item);
    if (!item || item.result !== 'ok' || operation !== 'post' && operation !== 'edit' ||
        item.app !== 'github' && item.app !== 'linear') throw new ConvexError('A posted comment is required.');
    if (linearReviewComment(item)) throw new ConvexError('Linear doesn’t let apps read review comments. The captured text is what was posted.');

    const githubTarget = item.app === 'github' ? githubCommentLocation(item.refs.url) : undefined;
    const linearTarget = item.app === 'linear' ? linearCommentLocation(item.refs.url) : undefined;
    const linearId = linearCommentId(item.refs.commentId) ?? linearCommentId(linearTarget?.id);
    const linearHash = linearTarget?.id;
    // No link was captured: find the comment on GitHub by author, time and pull request, and keep it on the action.
    if (item.app === 'github' && !githubTarget?.id && locatable(item)) {
      const connection = await ctx.runQuery(internal.integrations.connections.get, { userId, workspaceId, provider: 'github' });
      if (!connection) throw new ConvexError('Connect GitHub in this workspace to find the comment.');
      const found = await findGithubComment(await githubAccess(connection, locatable(item)!.repo, 'read'), item);
      if (found === 'ambiguous') throw new ConvexError('More than one comment from your account was posted there at that time, so Reno won’t guess which one.');
      if (found === 'none') throw new ConvexError('Reno couldn’t find a comment from your account on GitHub from that time. It may have been deleted.');
      await ctx.runMutation(internal.inbox.comments.saveFollowUp, { userId, workspaceId, actionId: item.id, ...found });
      return { body: found.body ?? '', url: found.url, author: found.author };
    }
    if (item.app === 'github' ? !githubTarget?.id : !linearId && !linearHash) throw new ConvexError('Reno needs an exact comment reference.');

    const connection = await ctx.runQuery(internal.integrations.connections.get, { userId, workspaceId, provider: item.app });
    if (!connection) throw new ConvexError(`Connect ${providerNames[item.app]} in this workspace to load the comment.`);
    try {
      const token = githubTarget?.id ? await githubAccess(connection, githubTarget.repo, 'read') : await decrypt(connection.encryptedToken);
      if (githubTarget?.id) {
        const route = githubTarget.kind === 'review' ? 'pulls' : 'issues';
        const row = githubComment.parse(await readJson(githubApi(`repos/${githubTarget.repo}/${route}/comments/${githubTarget.id}`, { token, retry: readRetry })));
        const location = githubCommentLocation(row.html_url);
        if (location?.id !== githubTarget.id || location.kind !== githubTarget.kind || location.number !== githubTarget.number ||
            location.repo.toLowerCase() !== githubTarget.repo.toLowerCase()) throw new Error('Comment reference changed');
        const body = redact(row.body).slice(0, 5000);
        // Keep what was loaded, so the text, its claims and Undo stay without loading again.
        if (!item.content && location.id) {
          await ctx.runMutation(internal.inbox.comments.saveFollowUp, { userId, workspaceId, actionId: item.id, url: location.url, commentId: location.id, body, author: boundedText(row.user?.login) ?? '' });
        }
        return { body, url: location.url, author: boundedText(row.user?.login) };
      }
      const statement = `query RenoComment($id: String, $hash: String) {
        comment(id: $id, hash: $hash) { id body url user { name } issue { id identifier } }
      }`;
      const { data: { comment: row } } = linearComment.parse(await readJson(linearApi(token, statement, linearId ? { id: linearId } : { hash: linearHash ?? '' }, readRetry)));
      const location = linearCommentLocation(row.url);
      const expectedIssue = linearTarget?.issue ?? item.refs.issue?.toUpperCase();
      if ((linearId && row.id.toLowerCase() !== linearId.toLowerCase()) ||
          (!linearId && (!location?.id || location.id.toLowerCase() !== linearHash?.toLowerCase())) ||
          (expectedIssue && ![row.issue?.identifier.toUpperCase(), row.issue?.id.toUpperCase()].includes(expectedIssue))) {
        throw new Error('Comment reference changed');
      }
      const body = redact(row.body).slice(0, 5000);
      const author = boundedText(row.user?.name);
      const url = location?.id ? location.url : undefined;
      if (!item.content && body && url) {
        await ctx.runMutation(internal.inbox.comments.saveFollowUp, { userId, workspaceId, actionId: item.id, url, commentId: row.id, body, author: author ?? '' });
      }
      return { body, url, author, destination: boundedText(row.issue?.identifier) };
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      if (error instanceof ProviderReadError && (error.status === 401 || error.status === 403 || error.status === 404)) {
        throw new ConvexError(`The connected ${providerNames[item.app]} account couldn’t open this comment.`);
      }
      throw new ConvexError(`Reno couldn’t load this comment from ${providerNames[item.app]}.`);
    }
  },
});

export const followUpTarget = internalQuery({
  args: { userId: v.string(), workspaceId, actionId: v.string() },
  handler: async (ctx, { userId, workspaceId, actionId }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId || !followUp(item)) return null;
    const connection = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', 'github')).unique();
    return connection ? { item, connection: { encryptedToken: connection.encryptedToken, githubApp: connection.githubApp } } : null;
  },
});

export const saveFollowUp = internalMutation({
  args: { userId: v.string(), workspaceId, actionId: v.string(), url: v.string(), commentId: v.string(), body: v.optional(v.string()), author: v.string() },
  handler: async (ctx, { userId, workspaceId, actionId, url, commentId, body, author }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) return;
    const operation = commentOperation(item);
    // The provider action verified the returned Linear ID, issue and URL before saving it.
    const linear = item.app === 'linear' && item.result === 'ok' && !item.content &&
      (operation === 'post' || operation === 'edit') && Boolean(linearCommentId(commentId));
    if (!followUp(item) && !linear) return;
    const content = !item.content && body ? body : undefined;
    await ctx.db.patch('actions', item._id, { refs: { ...item.refs, url, commentId, ...(author && { author }) }, ...(content && { content }) });
    // The text arrived late, so check its claims now, exactly as if it had come with the action.
    if (content) {
      await queueClaims(ctx, await loadSettings(ctx, { userId, workspaceId }), { userId, workspaceId, actionId, item: { ...item, content } });
    }
  },
});

/** Runs after capture when GitHub is connected. Quiet on purpose: if it can't be sure, nothing changes. */
export const locateGithubComment = internalAction({
  args: { userId: v.string(), workspaceId, actionId: v.string() },
  handler: async (ctx, args): Promise<void> => {
    const data = await ctx.runQuery(internal.inbox.comments.followUpTarget, args);
    if (!data) return;
    try {
      const known = needsText(data.item);
      const repo = known?.repo ?? locatable(data.item)!.repo;
      const token = await githubAccess(data.connection, repo, 'read');
      const found = known ? await fetchGithubCommentText(token, known) : await findGithubComment(token, data.item);
      if (typeof found === 'object') await ctx.runMutation(internal.inbox.comments.saveFollowUp, { ...args, ...found });
    } catch { /* Left as captured. "Find on GitHub" on the item can try again. */ }
  },
});

export const reviewTarget = internalQuery({
  args: { userId: v.string(), workspaceId, actionId: v.string() },
  handler: async (ctx, { userId, workspaceId, actionId }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId || !item.refs.review || item.refs.pr) return null;
    const session = await ctx.db.query('sessions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', item.sessionId)).unique();
    const repo = item.refs.repo ?? (session && session.workspaceId === workspaceId ? session.repo : undefined);
    const connection = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', 'github')).unique();
    return repo && connection ? { review: item.refs.review, repo, connection: { encryptedToken: connection.encryptedToken, githubApp: connection.githubApp } } : null;
  },
});

export const saveReview = internalMutation({
  args: { userId: v.string(), workspaceId, actionId: v.string(), repo: v.optional(v.string()), pr: v.optional(v.number()) },
  handler: async (ctx, { userId, workspaceId, actionId, repo, pr }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) return;
    const linked = repo && pr && !item.refs.pr ? { ...item, refs: { ...item.refs, repo, pr }, title: linearReviewTitle(item, pr) } : item;
    if (linked !== item) {
      await ctx.db.patch('actions', item._id, { refs: linked.refs, title: linked.title });
      // Checked before the pull request was known: those results can change now, so they're replaced.
      for (const row of await ctx.db.query('statements').withIndex('by_user_action', (q) => q.eq('userId', userId).eq('actionId', item.id)).take(50)) {
        if (row.job && !row.closedAt) await ctx.scheduler.cancel(row.job);
        await ctx.db.delete('statements', row._id);
      }
      await ctx.db.patch('actions', item._id, { claimState: undefined, claimCount: undefined, claimAttention: undefined });
    }
    // Claims waited for the pull request. They run now either way; without it they say what couldn't be linked.
    await queueClaims(ctx, await loadSettings(ctx, { userId, workspaceId }), { userId, workspaceId, actionId, item: linked });
  },
});

/** Runs after capture for a comment on a Linear review, before its claims are checked. */
export const linkLinearReview = internalAction({
  args: { userId: v.string(), workspaceId, actionId: v.string(), attempt: v.number() },
  handler: async (ctx, { attempt, ...args }): Promise<void> => {
    const data = await ctx.runQuery(internal.inbox.comments.reviewTarget, args);
    let found: Awaited<ReturnType<typeof findReviewPullRequest>> = 'none';
    try {
      if (data) {
        const connection = data.connection;
        found = await findReviewPullRequest((repo) => githubAccess(connection, repo, 'read'), data.repo, data.review);
      }
    } catch { /* GitHub didn't answer. Try once more, then check the claims without the link. */ }
    // GitHub's search index can lag a pull request opened moments ago.
    if (data && found === 'none' && attempt === 0) {
      await ctx.scheduler.runAfter(60_000, internal.inbox.comments.linkLinearReview, { ...args, attempt: 1 });
      return;
    }
    await ctx.runMutation(internal.inbox.comments.saveReview, { ...args, ...(typeof found === 'object' ? found : {}) });
  },
});

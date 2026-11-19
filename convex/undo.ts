// Undo something the agent did, using the workspace's own connection. Always confirmed in the UI first.
import { ConvexError, v } from 'convex/values';
import { action, internalMutation, internalQuery } from './_generated/server';
import { internal } from './_generated/api';
import { undoPlan } from '../packages/core/index';
import { githubCommentLocation, linearCommentId, linearCommentLocation } from '../packages/core/comments';
import { decrypt, requireUser } from './lib';
import { githubAccess } from './githubApp';
import { workspaceId } from './validators';

export const undoContext = internalQuery({
  args: { userId: v.string(), workspaceId, actionId: v.string() },
  handler: async (ctx, { userId, workspaceId, actionId }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) return null;
    const plan = undoPlan(item);
    const connection = plan?.ok ? await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', plan.provider)).unique() : null;
    return { item, connection: connection && { encryptedToken: connection.encryptedToken, githubApp: connection.githubApp } };
  },
});

export const markUndone = internalMutation({
  args: { userId: v.string(), workspaceId, actionId: v.string(), note: v.optional(v.string()) },
  handler: async (ctx, { userId, workspaceId, actionId, note }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    // Undoing something means you looked at it, so it leaves Needs attention.
    if (item && item.workspaceId === workspaceId && !item.undone) await ctx.db.patch('actions', item._id, { undone: { at: Date.now(), note }, reviewed: true });
  },
});

type Reply = { status: number; body: Record<string, unknown> | null };
async function request(url: string, token: string, method: string, body?: unknown, raw = false): Promise<Reply> {
  const response = await fetch(url, {
    method, redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: {
      Authorization: raw ? token : `Bearer ${token}`, Accept: 'application/json', 'X-GitHub-Api-Version': '2022-11-28',
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = response.status === 204 ? '' : await response.text();
  let parsed: Record<string, unknown> | null = null;
  try { parsed = text ? JSON.parse(text) as Record<string, unknown> : null; } catch { /* Non-JSON error page. */ }
  return { status: response.status, body: parsed };
}

const repoPath = (repo: string) => repo.split('/').map(encodeURIComponent).join('/');
const noGithubAccess = 'The GitHub connection isn’t allowed to do this. Reconnect GitHub with a token that can write issues and pull requests.';
const noLinearAccess = 'The Linear connection isn’t allowed to do this. Reconnect Linear with a key that can edit issues and comments.';

async function linear(token: string, query: string, variables: Record<string, string>) {
  const reply = await request('https://api.linear.app/graphql', token, 'POST', { query, variables }, token.startsWith('lin_api_'));
  if (reply.status === 401 || reply.status === 403) throw new ConvexError(noLinearAccess);
  if (reply.status >= 400 && reply.status !== 400) throw new ConvexError('Linear didn’t respond. Try again.');
  const errors = Array.isArray(reply.body?.errors) ? reply.body.errors as { message?: string; extensions?: { type?: string } }[] : [];
  if (errors.some((error) => /forbidden|permission|not authorized|access/i.test(`${error.message} ${error.extensions?.type}`))) throw new ConvexError(noLinearAccess);
  return { data: (reply.body?.data ?? {}) as Record<string, Record<string, unknown> | null>, failed: errors.length > 0 };
}

export const undo = action({
  args: { workspaceId, actionId: v.string() },
  handler: async (ctx, { workspaceId, actionId }): Promise<{ note?: string }> => {
    const userId = await requireUser(ctx);
    const data = await ctx.runQuery(internal.undo.undoContext, { userId, workspaceId, actionId });
    if (!data) throw new ConvexError('This action is unavailable.');
    const { item } = data;
    const plan = undoPlan(item);
    if (!plan) throw new ConvexError('There is nothing to undo for this action.');
    if (!plan.ok) throw new ConvexError(plan.reason);
    if (item.undone) throw new ConvexError('This was already undone.');
    if (!data.connection) throw new ConvexError(`Connect ${plan.provider === 'github' ? 'GitHub' : 'Linear'} in this workspace to undo it.`);
    // GitHub: a write token for just the repository involved.
    const repo = plan.kind === 'github_pr' ? item.refs.repo ?? '' : githubCommentLocation(item.refs.url)?.repo ?? '';
    let token: string;
    try { token = plan.provider === 'github' ? await githubAccess(data.connection, repo, 'write') : await decrypt(data.connection.encryptedToken); }
    catch (error) {
      if (error instanceof ConvexError) throw error;
      throw new ConvexError('Reconnect the integration to undo this.');
    }
    let note: string | undefined;

    try {
      switch (plan.kind) {
        case 'github_comment':
        case 'github_review_comment': {
          const location = githubCommentLocation(item.refs.url)!;
          const route = plan.kind === 'github_review_comment' ? 'pulls' : 'issues';
          const reply = await request(`https://api.github.com/repos/${repoPath(location.repo)}/${route}/comments/${location.id}`, token, 'DELETE');
          if (reply.status === 404) note = 'It was already deleted.';
          else if (reply.status === 401 || reply.status === 403) throw new ConvexError(noGithubAccess);
          else if (reply.status !== 204) throw new ConvexError('GitHub didn’t delete the comment. Try again.');
          break;
        }
        case 'github_pr': {
          const path = `https://api.github.com/repos/${repoPath(item.refs.repo!)}/pulls/${item.refs.pr}`;
          const current = await request(path, token, 'GET');
          if (current.status === 401 || current.status === 403 || current.status === 404) throw new ConvexError(noGithubAccess);
          if (current.status !== 200) throw new ConvexError('GitHub didn’t respond. Try again.');
          // A merged pull request can't be undone by closing it.
          if (current.body?.merged === true) throw new ConvexError(`#${item.refs.pr} is already merged, so closing it wouldn’t undo anything. Revert it on GitHub.`);
          if (current.body?.state === 'closed') { note = 'It was already closed.'; break; }
          const closed = await request(path, token, 'PATCH', { state: 'closed' });
          if (closed.status === 401 || closed.status === 403) throw new ConvexError(noGithubAccess);
          if (closed.status !== 200) throw new ConvexError('GitHub didn’t close the pull request. Try again.');
          break;
        }
        case 'linear_comment': {
          let id = linearCommentId(item.refs.commentId);
          if (!id) {
            const hash = linearCommentLocation(item.refs.url)?.id ?? '';
            const found = await linear(token, 'query RenoComment($hash: String) { comment(hash: $hash) { id } }', { hash });
            id = typeof found.data.comment?.id === 'string' ? found.data.comment.id : undefined;
            if (!id) { note = 'It was already deleted.'; break; }
          }
          const deleted = await linear(token, 'mutation RenoUndoComment($id: String!) { commentDelete(id: $id) { success } }', { id });
          if (deleted.data.commentDelete?.success !== true) {
            // Only call it "already deleted" when Linear confirms the comment is gone.
            const check = await linear(token, 'query RenoCommentExists($id: String!) { comment(id: $id) { id } }', { id });
            if (deleted.failed && check.failed && !check.data.comment) { note = 'It was already deleted.'; break; }
            throw new ConvexError('Linear didn’t delete the comment. Try again.');
          }
          break;
        }
        case 'linear_issue': {
          const key = item.refs.issue!.toUpperCase();
          const found = await linear(token, 'query RenoIssue($id: String!) { issue(id: $id) { id identifier trashed } }', { id: key });
          const issue = found.data.issue;
          // Only delete the exact issue the agent created.
          if (!issue || typeof issue.id !== 'string' || String(issue.identifier).toUpperCase() !== key) { note = 'It was already deleted.'; break; }
          if (issue.trashed === true) { note = 'It was already in Linear’s trash.'; break; }
          const deleted = await linear(token, 'mutation RenoUndoIssue($id: String!) { issueDelete(id: $id) { success } }', { id: issue.id });
          if (deleted.data.issueDelete?.success !== true) throw new ConvexError('Linear didn’t delete the issue. Try again.');
          break;
        }
      }
    } catch (error) {
      if (error instanceof ConvexError) throw error;
      throw new ConvexError('Reno couldn’t reach the service. Nothing was changed. Try again.');
    }
    await ctx.runMutation(internal.undo.markUndone, { userId, workspaceId, actionId, note });
    return { note };
  },
});

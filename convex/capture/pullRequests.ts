// Agents often pass --body-file, which the collector never reads, so the pull request text is read from GitHub.
import { v } from 'convex/values';
import { internalAction, internalMutation, internalQuery } from '../_generated/server';
import { internal } from '../_generated/api';
import { contentLimit } from '../../packages/core/capture-schema';
import { github, repoPath } from '../integrations/providers/github';
import { githubAccess } from '../integrations/providers/githubApp';
import { readRetry } from '../integrations/providers/http';
import { queueClaims } from '../claims/lib/queue';
import { loadSettings } from '../model/settings';
import { workspaceId } from '../validators';

const target = { userId: v.string(), workspaceId, actionId: v.string() };
const pullRequestTypes = new Set(['pr_open', 'pr_edit', 'create_pull_request', 'update_pull_request']);

type PullRequestItem = { app: string; type: string; result: string; content?: string; refs: { repo?: string; pr?: number } };

/** A pull request whose description wasn't captured. A new one often has only its title: `--title "…" --body-file body.md`. */
export function pullRequestTextMissing(item: PullRequestItem) {
  if (item.app !== 'github' || item.result !== 'ok' || !pullRequestTypes.has(item.type) || !item.refs.repo || !item.refs.pr) return false;
  return !item.content || (/^(?:pr_open|create_pull_request)$/.test(item.type) && !item.content.includes('\n\n'));
}

export const textTarget = internalQuery({
  args: target,
  handler: async (ctx, { userId, workspaceId, actionId }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    const repo = item?.refs.repo;
    const pr = item?.refs.pr;
    if (!item || item.workspaceId !== workspaceId || !pullRequestTextMissing(item) || !repo || !pr || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
    const connection = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', 'github')).unique();
    return connection ? { repo, pr, connection: { encryptedToken: connection.encryptedToken, githubApp: connection.githubApp } } : null;
  },
});

export const readText = internalAction({
  args: { ...target, attempt: v.number() },
  handler: async (ctx, { attempt, ...args }): Promise<void> => {
    const found = await ctx.runQuery(internal.capture.pullRequests.textTarget, args);
    if (!found) return;
    let reply: Response | undefined;
    try {
      const token = await githubAccess(found.connection, found.repo, 'read');
      reply = await github(`repos/${repoPath(found.repo)}/pulls/${found.pr}`, { token, retry: readRetry });
    } catch { /* No access to this repository, or GitHub didn't answer: retried below. */ }
    if (reply?.ok) {
      const pull = await reply.json() as { title?: unknown; body?: unknown };
      const text = [pull.title, pull.body].filter((part): part is string => typeof part === 'string' && part.trim().length > 0).join('\n\n');
      if (text) await ctx.runMutation(internal.capture.pullRequests.saveText, { ...args, text: text.slice(0, contentLimit) });
      return;
    }
    // GitHub can lag a moment behind the agent's write.
    if (attempt < 3 && (!reply || reply.status === 404 || reply.status >= 500)) {
      await ctx.scheduler.runAfter(30_000 * 2 ** attempt, internal.capture.pullRequests.readText, { ...args, attempt: attempt + 1 });
    } else await ctx.runMutation(internal.capture.pullRequests.checkCaptured, args);
  },
});

/** GitHub didn't give the description: the claims in what was captured (the title) are still checked. */
export const checkCaptured = internalMutation({
  args: target,
  handler: async (ctx, { userId, workspaceId, actionId }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId || !item.content) return;
    await queueClaims(ctx, await loadSettings(ctx, { userId, workspaceId }), { userId, workspaceId, actionId, item });
  },
});

export const saveText = internalMutation({
  args: { ...target, text: v.string() },
  handler: async (ctx, { userId, workspaceId, actionId, text }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId || !pullRequestTextMissing(item)) return;
    await ctx.db.patch('actions', item._id, { content: text });
    await queueClaims(ctx, await loadSettings(ctx, { userId, workspaceId }), { userId, workspaceId, actionId, item: { ...item, content: text } });
  },
});

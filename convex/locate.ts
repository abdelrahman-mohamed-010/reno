// Finds the GitHub comment an action posted when the collector didn't capture its link
// (an older collector, or output the agent didn't print). Strict on purpose: the same repo and pull request
// or issue, the connected account as author, created within minutes of the capture, the same text when it was
// captured, and exactly one match. Anything else changes nothing.
import { z } from 'zod';
import { ConvexError, v } from 'convex/values';
import { internalAction, internalMutation, internalQuery } from './_generated/server';
import { internal } from './_generated/api';
import { commentOperation, defaultSettings, redact } from '../packages/core/index';
import { githubCommentLocation, linearCommentId } from '../packages/core/comments';
import { githubAccess } from './githubApp';
import { workspaceId } from './validators';
import { queueClaims } from './claims';

const window = 3 * 60_000;
const comment = z.object({
  id: z.number(), body: z.string().nullish(), html_url: z.string(), created_at: z.string(), user: z.object({ login: z.string() }).nullish(),
});

export type Located = { url: string; commentId: string; body?: string; author: string };

async function github(path: string, token: string) {
  const response = await fetch(`https://api.github.com/${path}`, {
    redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'X-GitHub-Api-Version': '2022-11-28' },
  });
  if (response.status === 401 || response.status === 403 || response.status === 404) throw new ConvexError('The connected GitHub account can’t see this pull request.');
  if (!response.ok) throw new ConvexError('GitHub didn’t respond. Try again.');
  return response.json() as Promise<unknown>;
}

/** What Reno knows about a GitHub comment action that has no exact link. */
export function locatable(item: { app: string; type: string; result: string; refs: { url?: string; repo?: string; pr?: number; issue?: string } }) {
  if (item.app !== 'github' || item.result !== 'ok' || commentOperation({ app: 'github', type: item.type }) !== 'post') return undefined;
  if (githubCommentLocation(item.refs.url)?.id) return undefined;
  const number = item.refs.pr ?? Number(/^#(\d+)$/.exec(item.refs.issue ?? '')?.[1]);
  if (!item.refs.repo || !/^[\w.-]+\/[\w.-]+$/.test(item.refs.repo) || !Number.isSafeInteger(number) || number <= 0) return undefined;
  return { repo: item.refs.repo, number };
}

/** A posted GitHub comment whose exact link was captured but not its text (the agent used --body-file, for example). */
export function needsText(item: { app: string; type: string; result: string; content?: string; refs: { url?: string } }) {
  if (item.app !== 'github' || item.result !== 'ok' || item.content || commentOperation({ app: 'github', type: item.type }) !== 'post') return undefined;
  const location = githubCommentLocation(item.refs.url);
  return location?.id ? location : undefined;
}

/** Any follow-up GitHub can fill in after capture: the comment's link, its text, or both. */
export const followUp = (item: Parameters<typeof locatable>[0] & { content?: string }) => Boolean(locatable(item) || needsText(item));

/** The text of a GitHub comment Reno has the exact link for, as GitHub shows it now. */
export async function fetchGithubCommentText(token: string, location: NonNullable<ReturnType<typeof needsText>>): Promise<Located | 'none'> {
  const route = location.kind === 'review' ? 'pulls' : 'issues';
  const repo = location.repo.split('/').map(encodeURIComponent).join('/');
  const row = comment.parse(await github(`repos/${repo}/${route}/comments/${location.id}`, token));
  const found = githubCommentLocation(row.html_url);
  // The answer must be the same comment in the same place, or nothing is stored.
  if (!found?.id || found.id !== location.id || found.repo.toLowerCase() !== location.repo.toLowerCase() || found.number !== location.number) return 'none';
  return { url: found.url, commentId: found.id, body: redact(row.body ?? '').slice(0, 5000), author: (row.user?.login ?? '').slice(0, 100) };
}

export async function findGithubComment(token: string, item: { at: number; content?: string; refs: { url?: string; repo?: string; pr?: number; issue?: string }; app: string; type: string; result: string }):
  Promise<Located | 'none' | 'ambiguous'> {
  const target = locatable(item);
  if (!target) return 'none';
  const me = z.object({ login: z.string() }).parse(await github('user', token)).login.toLowerCase();
  const since = new Date(item.at - window).toISOString();
  const rows = z.array(comment).parse(await github(
    `repos/${target.repo.split('/').map(encodeURIComponent).join('/')}/issues/${target.number}/comments?since=${encodeURIComponent(since)}&per_page=100`, token));
  const captured = item.content?.trim();
  const matches = rows.filter((row) => {
    if (row.user?.login.toLowerCase() !== me) return false;
    if (Math.abs(Date.parse(row.created_at) - item.at) > window) return false;
    // When the text was captured, it must match too. Captured text is redacted, so compare redacted.
    return !captured || redact(row.body ?? '').trim() === captured;
  });
  if (matches.length !== 1) return matches.length ? 'ambiguous' : 'none';
  const location = githubCommentLocation(matches[0].html_url);
  if (!location?.id || location.number !== target.number || location.repo.toLowerCase() !== target.repo.toLowerCase()) return 'none';
  return { url: location.url, commentId: location.id, body: redact(matches[0].body ?? '').slice(0, 5000), author: matches[0].user!.login.slice(0, 100) };
}

export const target = internalQuery({
  args: { userId: v.string(), workspaceId, actionId: v.string() },
  handler: async (ctx, { userId, workspaceId, actionId }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId || !followUp(item)) return null;
    const connection = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', 'github')).unique();
    return connection ? { item, connection: { encryptedToken: connection.encryptedToken, githubApp: connection.githubApp } } : null;
  },
});

export const save = internalMutation({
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
    await ctx.db.patch(item._id, { refs: { ...item.refs, url, commentId, ...(author && { author }) }, ...(content && { content }) });
    // The text arrived late, so check its claims now, exactly as if it had come with the action.
    if (content) {
      const config = await ctx.db.query('workspace').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).unique();
      await queueClaims(ctx, config?.settings ?? defaultSettings, { userId, workspaceId, actionId, item: { ...item, content } });
    }
  },
});

/** Runs after capture when GitHub is connected. Quiet on purpose: if it can't be sure, nothing changes. */
export const locateGithubComment = internalAction({
  args: { userId: v.string(), workspaceId, actionId: v.string() },
  handler: async (ctx, args): Promise<void> => {
    const data = await ctx.runQuery(internal.locate.target, args);
    if (!data) return;
    try {
      const known = needsText(data.item);
      const repo = known?.repo ?? locatable(data.item)!.repo;
      const token = await githubAccess(data.connection, repo, 'read');
      const found = known ? await fetchGithubCommentText(token, known) : await findGithubComment(token, data.item);
      if (typeof found === 'object') await ctx.runMutation(internal.locate.save, { ...args, ...found });
    } catch { /* Left as captured. "Find on GitHub" on the item can try again. */ }
  },
});

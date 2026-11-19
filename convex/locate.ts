// Finds the GitHub comment an action posted when the collector didn't capture its link
// (an older collector, or output the agent didn't print). Strict on purpose: the same repo and pull request
// or issue, the connected account as author, created within minutes of the capture, the same text when it was
// captured, and exactly one match. Anything else changes nothing.
import { z } from 'zod';
import { ConvexError, v } from 'convex/values';
import { internalAction, internalMutation, internalQuery } from './_generated/server';
import { internal } from './_generated/api';
import { commentOperation, defaultSettings, linearReviewLocation, redact } from '../packages/core/index';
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
    await ctx.db.patch('actions', item._id, { refs: { ...item.refs, url, commentId, ...(author && { author }) }, ...(content && { content }) });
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

// ---------------------------------------------------------------------------------------------
// Linear code reviews. Linear mirrors a GitHub pull request on a review page and posts a link-back comment on the
// pull request that contains the review's link. Reno finds that comment, so a claim made in a Linear review is
// checked against the right pull request. Nothing is linked unless exactly one pull request carries the link.

const searchHit = z.object({ number: z.number(), repository_url: z.string(), pull_request: z.unknown().optional() });
const issueComment = z.object({ body: z.string().nullish(), user: z.object({ login: z.string(), type: z.string().optional() }).nullish() });

export async function findReviewPullRequest(token: (repo: string) => Promise<string>, searchRepo: string, reviewUrl: string):
  Promise<{ repo: string; pr: number } | 'none' | 'ambiguous'> {
  const review = linearReviewLocation(reviewUrl);
  if (!review || !/^[\w.-]+\/[\w.-]+$/.test(searchRepo)) return 'none';
  const found = z.object({ items: z.array(searchHit) }).parse(await github(
    `search/issues?q=${encodeURIComponent(`${review.slugId} type:pr`)}&per_page=5`, await token(searchRepo)));
  const proven: { repo: string; pr: number }[] = [];
  for (const hit of found.items) {
    const repo = /\/repos\/([\w.-]+\/[\w.-]+)$/.exec(hit.repository_url)?.[1];
    if (!repo || !hit.pull_request) continue;
    const comments = z.array(issueComment).parse(await github(
      `repos/${repo.split('/').map(encodeURIComponent).join('/')}/issues/${hit.number}/comments?per_page=100`, await token(repo)));
    // Linear's own link-back comment, posted by its bot, with this exact review link.
    if (comments.some((row) => row.user?.type === 'Bot' && (row.body ?? '').includes(review.url))) proven.push({ repo, pr: hit.number });
  }
  if (proven.length !== 1) return proven.length ? 'ambiguous' : 'none';
  return proven[0];
}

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
    const linked = repo && pr && !item.refs.pr ? { ...item, refs: { ...item.refs, repo, pr }, title: `Commented on PR #${pr} in Linear` } : item;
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
    const config = await ctx.db.query('workspace').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).unique();
    await queueClaims(ctx, config?.settings ?? defaultSettings, { userId, workspaceId, actionId, item: linked });
  },
});

/** Runs after capture for a comment on a Linear review, before its claims are checked. */
export const linkLinearReview = internalAction({
  args: { userId: v.string(), workspaceId, actionId: v.string(), attempt: v.number() },
  handler: async (ctx, { attempt, ...args }): Promise<void> => {
    const data = await ctx.runQuery(internal.locate.reviewTarget, args);
    let found: Awaited<ReturnType<typeof findReviewPullRequest>> = 'none';
    try {
      if (data) {
        const connection = data.connection;
        found = await findReviewPullRequest((repo) => githubAccess(connection, repo, 'read'), data.repo, data.review);
      }
    } catch { /* GitHub didn't answer. Try once more, then check the claims without the link. */ }
    // GitHub's search index can lag a pull request opened moments ago.
    if (data && found === 'none' && attempt === 0) {
      await ctx.scheduler.runAfter(60_000, internal.locate.linkLinearReview, { ...args, attempt: 1 });
      return;
    }
    await ctx.runMutation(internal.locate.saveReview, { ...args, ...(typeof found === 'object' ? found : {}) });
  },
});

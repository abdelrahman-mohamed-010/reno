// Finding the GitHub comment or pull request behind a captured action. Strict on purpose: when Reno can’t be sure, it changes nothing.
import { ConvexError } from 'convex/values';
import { z } from 'zod';
import { commentOperation, redact, linearReviewLocation } from '../../../packages/core/index';
import { githubCommentLocation } from '../../../packages/core/comments';
import { github as githubApi, repoPath } from '../../integrations/providers/github';

const window = 3 * 60_000;

const comment = z.object({
  id: z.number(), body: z.string().nullish(), html_url: z.string(), created_at: z.string(), user: z.object({ login: z.string() }).nullish(),
});

export type Located = { url: string; commentId: string; body?: string; author: string };

async function github(path: string, token: string) {
  const response = await githubApi(path, { token });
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
  const repo = repoPath(location.repo);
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
    `repos/${repoPath(target.repo)}/issues/${target.number}/comments?since=${encodeURIComponent(since)}&per_page=100`, token));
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
      `repos/${repoPath(repo)}/issues/${hit.number}/comments?per_page=100`, await token(repo)));
    // Linear's own link-back comment, posted by its bot, with this exact review link.
    if (comments.some((row) => row.user?.type === 'Bot' && (row.body ?? '').includes(review.url))) proven.push({ repo, pr: hit.number });
  }
  if (proven.length !== 1) return proven.length ? 'ambiguous' : 'none';
  return proven[0];
}

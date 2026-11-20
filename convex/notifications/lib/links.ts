import { z } from 'zod';
import type { ActionCtx } from '../../_generated/server';
import { internal } from '../../_generated/api';
import type { Id } from '../../_generated/dataModel';
import { commentOperation, redact, sentryIssueLocation, type Action } from '../../../packages/core/index';
import { githubCommentLocation, linearCommentId, linearCommentLocation, linearReviewLocation } from '../../../packages/core/comments';
import { decrypt } from '../../model/crypto';
import { repoPath } from '../../integrations/providers/github';
import { readJson } from '../../integrations/providers/http';
import { linear } from '../../integrations/providers/linear';
import { readSlackMessageUrl, slackMessageUrl } from '../../integrations/providers/slack';

function githubUrl(item: Action) {
  const { refs, type } = item;
  const operation = commentOperation(item);
  const location = githubCommentLocation(refs.url);
  const issue = /^#?([1-9]\d{0,15})$/.exec(refs.issue ?? '')?.[1];
  const push = ['push', 'force_push', 'branch_delete'].includes(type);
  if (!push && location && (refs.pr ? location.parent === 'pull' && location.number === refs.pr
    : issue ? location.parent === 'issues' && location.number === Number(issue) : true)) {
    return operation === 'delete' ? location.parentUrl : location.url;
  }
  const repo = refs.repo;
  if (!repo || !/^[\w-]+\/[\w.-]+$/.test(repo) || /\/\.{1,2}$/.test(repo)) return;
  const base = `https://github.com/${repoPath(repo)}`;
  if (push) return refs.commit && /^[a-f\d]{7,40}$/i.test(refs.commit) ? `${base}/commit/${refs.commit}` : base;
  if (refs.pr && Number.isSafeInteger(refs.pr) && refs.pr > 0) return `${base}/pull/${refs.pr}`;
  if (issue && (operation || type.includes('issue'))) return `${base}/issues/${issue}`;
}

function vercelUrl(value?: string) {
  if (!value || value.length > 1000) return;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !/^(?:(?:www\.)?vercel\.com|[a-z0-9-]+\.vercel\.app)$/.test(url.hostname)) return;
    url.search = '';
    url.hash = '';
    return url.href;
  } catch { /* No usable deployment URL was captured. */ }
}

type Scope = { userId: string; workspaceId?: Id<'workspaces'> };
const linearIssueResponse = z.object({ data: z.object({
  issue: z.object({ id: z.string(), identifier: z.string(), url: z.string() }).nullable(),
}) });

async function linearUrl(ctx: ActionCtx, scope: Scope, item: Action) {
  const review = linearReviewLocation(item.refs.review);
  if (review) return review.url;
  const issue = item.refs.issue;
  const key = issue && /^[a-z][a-z\d_-]*-\d+$/i.test(issue) ? issue.toUpperCase() : undefined;
  const location = linearCommentLocation(item.refs.url);
  if (location && (!key || location.issue === key)) {
    return commentOperation(item) === 'delete' ? location.parentUrl : location.url;
  }
  const id = key ?? linearCommentId(issue);
  if (!id) return;
  const connection = await ctx.runQuery(internal.integrations.connections.get, { ...scope, provider: 'linear' });
  if (!connection) return;
  const token = await decrypt(connection.encryptedToken);
  const data = await readJson(linear(token, 'query RenoNotificationIssue($id: String!) { issue(id: $id) { id identifier url } }', { id }));
  const parsed = linearIssueResponse.safeParse(data);
  const found = parsed.success ? parsed.data.data.issue : undefined;
  const target = linearCommentLocation(found?.url);
  if (target && (key ? target.issue === key && found?.identifier === key : found?.id === id)) return target.parentUrl;
}

/** Finds a provider link from the action's references. A missing link falls back to the Reno action. */
export async function notificationSource(ctx: ActionCtx, scope: Scope, item: Action, slackToken?: string) {
  const { refs } = item;
  let url;
  switch (item.app) {
    case 'github': url = githubUrl(item); break;
    case 'linear': url = await linearUrl(ctx, scope, item).catch(() => undefined); break;
    case 'slack':
      if (item.result === 'ok') {
        const channel = refs.channel ?? item.destination;
        url = slackMessageUrl(refs.url, channel, refs.messageId, refs.threadId) ?? (slackToken ? await readSlackMessageUrl(slackToken, channel, refs.messageId) : undefined);
      }
      break;
    case 'sentry': url = (sentryIssueLocation(item.sentryOutcome?.url) ?? sentryIssueLocation(refs.url))?.url; break;
    case 'vercel': url = vercelUrl(refs.url); break;
  }
  return url && redact(url) === url ? url : undefined;
}

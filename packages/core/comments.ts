import type { Action, ActionData } from './index';
import type { Refs } from './capture-schema';
import { slackMessageTarget } from './slack';

export type CommentSource = { body: string; url?: string; author?: string; destination?: string };

export const linearReviewSubmission = (item: { app: string; type: string }) =>
  item.app === 'linear' && item.type === 'submit_diff_review';

export function commentOperation({ app, type }: Pick<ActionData, 'app' | 'type'>) {
  if (linearReviewSubmission({ app, type })) return 'post';
  if (app !== 'github' && app !== 'linear' || !/(?:^|_)comments?(?:_|$)/.test(type)) return;
  if (/^(?:add|remove)_reaction_/.test(type)) return;
  if (/(?:^|_)(?:delete|remove)(?:_|$)/.test(type)) return 'delete';
  if (/(?:^|_)pending_review(?:_|$)/.test(type)) return 'draft';
  if (/(?:^|_)(?:edit|update)(?:_|$)/.test(type)) return 'edit';
  return 'post';
}

function webUrl(value?: string) {
  if (!value || value.length > 1000) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port) {
      url.search = '';
      return url;
    }
  } catch { /* The tool may return text without a link. */ }
}

export function githubCommentLocation(value?: string) {
  const url = webUrl(value);
  if (!url || url.hostname !== 'github.com') return;
  const path = /^\/([\w.-]+)\/([\w.-]+)\/(pull|issues)\/([1-9]\d*)\/?$/.exec(url.pathname);
  if (!path || !Number.isSafeInteger(Number(path[4]))) return;
  const fragment = /^#(issuecomment-|discussion_r)([1-9]\d{0,19})$/.exec(url.hash);
  if (!fragment || fragment[1] === 'discussion_r' && path[3] !== 'pull') url.hash = '';
  return {
    url: url.href, parentUrl: `${url.origin}${url.pathname}`, repo: `${path[1]}/${path[2]}`,
    parent: path[3] as 'pull' | 'issues', number: Number(path[4]),
    id: url.hash ? fragment?.[2] : undefined,
    kind: fragment?.[1] === 'discussion_r' ? 'review' as const : 'issue' as const,
  };
}

export const linearCommentId = (value?: string) => value && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value) ? value : undefined;

export function linearCommentLocation(value?: string) {
  const url = webUrl(value);
  if (!url || url.hostname !== 'linear.app') return;
  const path = /^\/(?:[a-z\d_-]+\/)?issue\/([a-z\d][a-z\d_-]*-\d+)(?:\/[^/]+)?\/?$/i.exec(url.pathname);
  if (!path) return;
  const id = /^#comment-([a-z\d][a-z\d_-]{3,39})$/i.exec(url.hash)?.[1];
  if (!id) url.hash = '';
  return { url: url.href, parentUrl: `${url.origin}${url.pathname}`, issue: path[1].toUpperCase(), id };
}

/** A Linear issue key, such as ENG-12. */
export const linearIssueKey = /^[A-Z][A-Z0-9]*-\d+$/i;

/**
 * The issue key in a Linear issue link (linear.app/<workspace>/issue/ENG-12/<title>), upper-cased. Linear's reply to
 * a new issue often carries the key only there.
 */
export function linearIssueKeyFromUrl(value?: string) {
  const issue = linearCommentLocation(value)?.issue;
  return issue && linearIssueKey.test(issue) ? issue : undefined;
}

/**
 * A Linear code review page, linear.app/<workspace>/review/<title-slug>-<12 hex>. Linear mirrors a GitHub pull
 * request there, so a comment on it is a comment on that pull request.
 */
export function linearReviewLocation(value?: string) {
  const url = webUrl(value);
  if (!url || url.hostname !== 'linear.app') return;
  const path = /^\/([a-z\d_-]+)\/review\/((?:[a-z\d-]*-)?([a-f\d]{12}))\/?$/i.exec(url.pathname);
  if (!path) return;
  return { url: `${url.origin}/${path[1]}/review/${path[2]}`, workspace: path[1], slugId: path[3].toLowerCase() };
}

/** Linear review comments are pull request comments, not issue comments. */
export const linearReviewComment = (item: { app: string; type: string; refs: { review?: string } }) =>
  item.app === 'linear' && (Boolean(item.refs.review) || /diff/i.test(item.type));

export function linearReviewTitle(item: { app: string; type: string }, pr?: number) {
  if (linearReviewSubmission(item)) return pr ? `Submitted a review on PR #${pr} in Linear` : 'Submitted a Linear code review';
  return pr ? `Commented on PR #${pr} in Linear` : 'Commented on a Linear review';
}

export function commentLocation({ app, refs }: { app: ActionData['app']; refs: Refs }) {
  const location = app === 'github' ? githubCommentLocation(refs.url) : app === 'linear' ? linearCommentLocation(refs.url) : undefined;
  const id = location?.id ?? (app === 'linear' ? linearCommentId(refs.commentId) : undefined);
  return { url: location?.url, parentUrl: location?.parentUrl, direct: Boolean(location?.id), id };
}

/** An exact provider reference, never a parent issue or pull request by itself. */
export function commentTarget({ app, refs }: { app: ActionData['app']; refs: Refs }) {
  if (app === 'github') {
    const location = githubCommentLocation(refs.url);
    if (location?.id) return { app, ...location, id: location.id } as const;
  }
  if (app === 'linear') {
    const location = linearCommentLocation(refs.url);
    const id = linearCommentId(refs.commentId) ?? linearCommentId(location?.id);
    const hash = location?.id;
    if (id || hash) return { app, id, hash, issue: location?.issue ?? refs.issue?.toUpperCase() } as const;
  }
}

/**
 * A comment, or a Slack message the agent sent, that Reno can edit in place: the exact one, never a guess. Not one that
 * is known to be deleted.
 */
export function editableComment(item: Pick<Action, 'app' | 'type' | 'result' | 'refs' | 'undone' | 'live'>) {
  if (item.live?.state === 'deleted') return undefined;
  if (item.app === 'slack') {
    const target = item.type === 'message' && item.result === 'ok' && !item.undone ? slackMessageTarget(item.refs) : undefined;
    return target && { app: 'slack' as const, ...target };
  }
  const operation = commentOperation(item);
  if (item.result === 'ok' && !item.undone && (operation === 'post' || operation === 'edit') && !linearReviewComment(item)) {
    return commentTarget(item);
  }
}

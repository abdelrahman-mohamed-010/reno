// Undo: reverse something the agent did, with the workspace's own connection. One click, always confirmed.
import type { Action } from './index';
import { commentOperation, githubCommentLocation, linearCommentId, linearCommentLocation, linearReviewComment } from './comments';
import { slackMessageTarget } from './slack';

export type UndoKind = 'github_comment' | 'github_review_comment' | 'github_pr' | 'linear_comment' | 'linear_issue' | 'slack_message';
export type UndoPlan =
  | { ok: true; kind: UndoKind; provider: 'github' | 'linear' | 'slack'; label: string; confirm: string; done: string }
  | { ok: false; reason: string };

const issueKey = /^[A-Z][A-Z0-9]*-\d+$/i;

/** What Undo would do for this action, or why it can't. Undefined when there is nothing to undo. */
export function undoPlan(item: Pick<Action, 'app' | 'type' | 'result' | 'refs' | 'destination'>): UndoPlan | undefined {
  if (item.result !== 'ok') return undefined;
  const operation = commentOperation(item);

  if (item.app === 'github' && operation === 'post') {
    const location = githubCommentLocation(item.refs.url);
    if (!location?.id) return { ok: false, reason: 'Reno didn’t capture the comment’s link, so it can’t be sure which comment to delete. Delete it on GitHub.' };
    const where = `${location.parent === 'pull' ? 'pull request' : 'issue'} #${location.number}`;
    return {
      ok: true, provider: 'github', kind: location.kind === 'review' ? 'github_review_comment' : 'github_comment',
      label: 'Delete comment', done: 'Comment deleted',
      confirm: `Delete the agent’s comment on ${where} in ${location.repo}? People who were notified may already have read it.`,
    };
  }
  if (item.app === 'github' && /^(?:pr_open|create_pull_request)$/.test(item.type)) {
    if (!item.refs.pr || !item.refs.repo) return { ok: false, reason: 'Reno didn’t capture which pull request was opened. Close it on GitHub.' };
    return {
      ok: true, provider: 'github', kind: 'github_pr', label: 'Close pull request', done: 'Pull request closed',
      confirm: `Close #${item.refs.pr} in ${item.refs.repo}? The branch and commits stay, and you can reopen it on GitHub.`,
    };
  }
  if (linearReviewComment(item) && operation === 'post') {
    // Linear's API has no way to delete a review comment, and its comment API would target the wrong kind.
    return { ok: false, reason: 'Linear doesn’t let apps delete review comments. Delete it on the review in Linear or on the pull request in GitHub.' };
  }
  if (item.app === 'linear' && operation === 'post') {
    const id = linearCommentId(item.refs.commentId) ?? linearCommentLocation(item.refs.url)?.id;
    if (!id) return { ok: false, reason: 'Reno didn’t capture the comment’s ID, so it can’t be sure which comment to delete. Delete it in Linear.' };
    return {
      ok: true, provider: 'linear', kind: 'linear_comment', label: 'Delete comment', done: 'Comment deleted',
      confirm: `Delete the agent’s comment${item.refs.issue ? ` on ${item.refs.issue}` : ''} in Linear? People who were notified may already have read it.`,
    };
  }
  if (item.app === 'linear' && item.type === 'issue_create') {
    if (!item.refs.issue || !issueKey.test(item.refs.issue)) return { ok: false, reason: 'Reno didn’t capture the new issue’s ID. Delete it in Linear.' };
    return {
      ok: true, provider: 'linear', kind: 'linear_issue', label: 'Delete issue', done: 'Moved to Linear’s trash',
      confirm: `Move ${item.refs.issue.toUpperCase()} to Linear’s trash? You can restore it from the trash in Linear.`,
    };
  }
  // The agent sent it as you, so deleting it needs your own Slack account (a user token), not Reno's bot.
  if (item.app === 'slack' && item.type === 'message') {
    if (!slackMessageTarget(item.refs)) return { ok: false, reason: 'Reno didn’t capture which Slack message this is, so it can’t be sure what to delete. Delete it in Slack.' };
    const where = item.destination && !/^[CDG][A-Z0-9]+$/.test(item.destination) ? ` in ${item.destination}` : '';
    return {
      ok: true, provider: 'slack', kind: 'slack_message', label: 'Delete message', done: 'Message deleted',
      confirm: `Delete the agent’s message${where}? Slack doesn’t keep deleted messages, and people may already have read it.`,
    };
  }
  if (item.app === 'github' && /^(?:push|force_push|pr_merge|branch_delete)$/.test(item.type)) {
    return { ok: false, reason: 'Pushes, merges and branch deletes can’t be safely undone with one click. Revert them in Git or on GitHub.' };
  }
  return undefined;
}

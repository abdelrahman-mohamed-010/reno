// Undo: reverse something the agent did, with the workspace's own connection. One click, always confirmed.
import type { Action, LiveState } from './index';
import { clockTime, type ReaderTime } from './claims';
import { commentOperation, githubCommentLocation, linearCommentId, linearCommentLocation, linearIssueKey, linearIssueKeyFromUrl, linearReviewComment } from './comments';
import { slackMessageTarget } from './slack';

export type UndoKind = 'github_comment' | 'github_review_comment' | 'github_pr' | 'github_review_request' | 'linear_comment' | 'linear_issue' | 'slack_message';

/** "@sam", "@sam and @acme/web-team", "@sam, @lee and @kim". */
export function reviewerNames(reviewers: string[]) {
  const names = reviewers.map((name) => `@${name}`);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '';
}
export type UndoPlan =
  | {
    ok: true; kind: UndoKind; provider: 'github' | 'linear' | 'slack'; label: string; confirm: string; done: string;
    /** For a Linear issue: its key, such as ENG-12. */
    issue?: string;
  }
  | { ok: false; reason: string };

/**
 * Why Undo can't run on a message that is already gone: "The agent already deleted this at 3:02 PM." Deleted outside
 * Reno, Reno knows only when it saw it gone: "Already deleted (seen at 3:10 PM)."
 */
function alreadyDeleted(live: LiveState, time?: ReaderTime) {
  if (live.by === 'someone') return `Already deleted (seen at ${clockTime(live.at, time)}).`;
  const who = live.by === 'agent' ? 'The agent already deleted this' : live.by === 'reno' ? 'Reno already deleted this' : 'This was already deleted';
  return `${who} at ${clockTime(live.at, time)}.`;
}

/**
 * What Undo would do for this action, or why it can't. Undefined when there is nothing to undo. `time` is how the reader
 * sees times, for reasons that name one.
 */
export function undoPlan(item: Pick<Action, 'app' | 'type' | 'result' | 'refs' | 'destination' | 'live'>, time?: ReaderTime): UndoPlan | undefined {
  const plan = planFor(item);
  // Gone already, by the agent's own delete for example: nothing is left to undo.
  if (plan?.ok && item.live?.state === 'deleted') return { ok: false, reason: alreadyDeleted(item.live, time) };
  return plan;
}

function planFor(item: Pick<Action, 'app' | 'type' | 'result' | 'refs' | 'destination'>): UndoPlan | undefined {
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
  // A review request: removing it takes the pull request off their list. GitHub already notified them; that stays.
  if (item.app === 'github' && item.type === 'review_request') {
    const reviewers = item.refs.reviewers ?? [];
    if (!item.refs.repo || !item.refs.pr || !reviewers.length) {
      return { ok: false, reason: 'Reno didn’t capture who was asked to review, so it can’t be sure which request to remove. Remove it on GitHub.' };
    }
    return {
      ok: true, provider: 'github', kind: 'github_review_request', label: 'Remove review request', done: 'Review request removed',
      confirm: `Remove the review request for ${reviewerNames(reviewers)} on #${item.refs.pr} in ${item.refs.repo}? GitHub already notified them, and that can’t be taken back.`,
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
    // Older collectors didn't read the key from Linear's reply, which often has it only in the issue's link.
    const issue = item.refs.issue && linearIssueKey.test(item.refs.issue) ? item.refs.issue.toUpperCase() : linearIssueKeyFromUrl(item.refs.url);
    if (!issue) return { ok: false, reason: 'Reno didn’t capture the new issue’s ID. Delete it in Linear.' };
    return {
      ok: true, provider: 'linear', kind: 'linear_issue', label: 'Delete issue', done: 'Moved to Linear’s trash', issue,
      confirm: `Move ${issue} to Linear’s trash? You can restore it from the trash in Linear.`,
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

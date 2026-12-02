// Undo: reverse something the agent did, with the workspace's own connection. One click, always confirmed.
import type { Action, LiveState } from './index';
import { clockTime, type ReaderTime } from './claims';
import { commentOperation, githubCommentLocation, linearCommentId, linearCommentLocation, linearIssueKey, linearIssueKeyFromUrl, linearReviewComment } from './comments';
import { sentryIssueId, sentryIssueLocation } from './sentry';
import { slackMessageTarget } from './slack';

export type UndoKind =
  | 'github_comment' | 'github_review_comment' | 'github_pr' | 'github_review_request' | 'github_pr_reopen' | 'github_issue_reopen'
  | 'linear_comment' | 'linear_issue' | 'slack_message' | 'sentry_unresolve';

/** Undo kinds that put something back (reopen, unresolve) instead of removing it: their buttons aren't red. */
export const restoringKinds = new Set<UndoKind>(['github_pr_reopen', 'github_issue_reopen', 'sentry_unresolve']);

/** Undo kinds that delete a message the agent sent (a comment, a Slack message): the message, and what it said, is gone. */
export const messageUndoKinds: ReadonlySet<UndoKind> = new Set<UndoKind>(['github_comment', 'github_review_comment', 'linear_comment', 'slack_message']);

/**
 * The pull request or issue the agent closed: its repository and number, from the tool's own input or the link GitHub
 * gave. Undefined when Reno can't be sure which one, such as a link to a different repository than the one it named.
 */
export function closedOnGithub(item: Pick<Action, 'type' | 'refs'>): { repo: string; number: number; pull: boolean } | undefined {
  const pull = /^(?:pr_close|close_pull_request|close_pr)$/.test(item.type);
  if (!pull && !/^(?:issue_close|close_issue)$/.test(item.type)) return;
  const link = githubCommentLocation(item.refs.url);
  const linked = link && !link.id && link.parent === (pull ? 'pull' : 'issues') ? link : undefined;
  const said = pull ? item.refs.pr : Number(/^#?([1-9]\d{0,9})$/.exec(item.refs.issue ?? '')?.[1]);
  const number = said || linked?.number;
  const repo = item.refs.repo ?? linked?.repo;
  if (!repo || !number || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return;
  // Two answers that disagree: Reno won't pick one.
  if (linked && (linked.repo.toLowerCase() !== repo.toLowerCase() || linked.number !== number)) return;
  return { repo, number, pull };
}

/** "@sam", "@sam and @acme/web-team", "@sam, @lee and @kim". */
export function reviewerNames(reviewers: string[]) {
  const names = reviewers.map((name) => `@${name}`);
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '';
}
export type UndoPlan =
  | {
    ok: true; kind: UndoKind; provider: 'github' | 'linear' | 'slack' | 'sentry'; label: string; confirm: string; done: string;
    /** For a Linear issue: its key, such as ENG-12. For a Sentry issue: its short ID (WEB-2) or numeric ID. */
    issue?: string;
    /** What Undo checks is still true before it acts: "there" (a comment, a message) unless it's "closed" or "resolved". */
    still?: 'closed' | 'resolved';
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
  // A pull request or issue the agent closed: reopen it. People watching it get GitHub's notification.
  if (item.app === 'github' && /^(?:pr_close|close_pull_request|close_pr|issue_close|close_issue)$/.test(item.type)) {
    const closed = closedOnGithub(item);
    const pull = /pr|pull/.test(item.type);
    if (!closed) return { ok: false, reason: `Reno didn’t capture which ${pull ? 'pull request' : 'issue'} was closed, so it can’t be sure what to reopen. Reopen it on GitHub.` };
    const what = closed.pull ? 'pull request' : 'issue';
    return {
      ok: true, provider: 'github', kind: closed.pull ? 'github_pr_reopen' : 'github_issue_reopen', still: 'closed',
      label: `Reopen ${what}`, done: closed.pull ? 'Pull request reopened' : 'Issue reopened',
      confirm: `Reopen #${closed.number} in ${closed.repo}? GitHub notifies the people watching it.`,
    };
  }
  // A Sentry issue the agent resolved: mark it unresolved again.
  if (item.app === 'sentry' && item.type === 'issue_resolve') {
    const issue = sentryIssueId(item.refs.issue) ?? sentryIssueLocation(item.refs.url)?.id;
    if (!issue) return { ok: false, reason: 'Reno didn’t capture which Sentry issue was resolved, so it can’t be sure what to change. Mark it unresolved in Sentry.' };
    const name = /^\d+$/.test(issue) ? `issue ${issue}` : issue;
    return {
      ok: true, provider: 'sentry', kind: 'sentry_unresolve', issue, still: 'resolved', label: 'Mark unresolved', done: 'Marked unresolved in Sentry',
      confirm: `Mark ${name} unresolved in Sentry? It goes back to your unresolved issues.`,
    };
  }
  if (item.app === 'github' && /^(?:push|force_push|pr_merge|branch_delete)$/.test(item.type)) {
    return { ok: false, reason: 'Pushes, merges and branch deletes can’t be safely undone with one click. Revert them in Git or on GitHub.' };
  }
  return undefined;
}

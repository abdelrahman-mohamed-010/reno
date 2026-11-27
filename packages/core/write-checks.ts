// When a write's call failed, whether the failure still stands. Reno says "failed" only when it's sure:
// - Can't tell (`resultUnsure`): the call failed, but the write wasn't its last command ("gh pr edit …; gh pr view …").
//   The failure may belong to a later command, so Reno doesn't call the write failed (the collector decides, shell.ts).
// - Done again (`redoneBy`): the agent did the same write again in the same session, and it worked.
// - Seen on GitHub (`githubConfirmed`): for a review request Reno can't tell about, GitHub shows everyone it named
//   asked to review now. The item then counts as done (convex/capture/reviewRequests.ts).
import type { Action } from './index';

/** The call failed and nothing makes up for it: a failed write for Needs attention, chips and workflows. */
export const failureStands = (item: Pick<Action, 'result' | 'resultUnsure' | 'redoneBy'>) =>
  item.result === 'error' && !item.resultUnsure && !item.redoneBy;

/** How long workflows wait before hearing of a failed write: time for the agent to redo it, and for Reno to look. */
export const failureGrace = 60_000;

/** "Requested a review from sam, lee on #24": the title of a review request that went through. */
export function reviewRequestTitle(refs: Pick<Action['refs'], 'pr' | 'reviewers'>) {
  const who = refs.reviewers?.length ? ` from ${refs.reviewers.join(', ')}` : '';
  return `Requested a review${who}${refs.pr ? ` on #${refs.pr}` : ''}`;
}

/** Text as people read it: line endings and spacing at the ends don't count. Both must have some. */
const sameText = (a?: string, b?: string) => Boolean(a?.trim() && b?.trim()) && a!.replace(/\r\n/g, '\n').trim() === b!.replace(/\r\n/g, '\n').trim();

/** Where a write went: a pull request, issue or branch; a Slack conversation; a Linear issue. Undefined when unknown. */
function place(item: Pick<Action, 'app' | 'refs' | 'destination'>) {
  const { repo, pr, issue, branch, channel } = item.refs;
  if (item.app === 'github') return repo && (pr ?? issue ?? branch) ? [repo.toLowerCase(), pr ?? issue?.replace(/^#/, ''), branch].join(':') : undefined;
  if (item.app === 'slack') return channel || item.destination || undefined;
  if (item.app === 'linear') return issue?.toUpperCase() || item.destination || undefined;
  return item.destination || undefined;
}

// Writes whose place says all they did: pushing the same branch, merging or closing the same pull request.
const samePlaceIsSameWrite = new Set(['push', 'force_push', 'pr_merge', 'merge_pull_request', 'pr_close', 'issue_close', 'pr_ready', 'ci_rerun']);

type Write = Pick<Action, 'app' | 'type' | 'refs' | 'destination' | 'content' | 'at' | 'sessionId' | 'result'>;

/**
 * The agent did a failed write again and this time it worked: the same kind of write to the same place, later in the
 * same session. A review request must ask at least the same people; a push, merge or close is the same by its place;
 * anything else (a message, a comment, an edit) must have the same text, which Reno has for both.
 */
export function sameWrite(failed: Write, done: Write) {
  if (failed.result !== 'error' || done.result !== 'ok' || failed.sessionId !== done.sessionId || done.at < failed.at) return false;
  if (failed.app !== done.app || failed.type !== done.type) return false;
  const where = place(failed);
  if (!where || where !== place(done)) return false;
  if (failed.type === 'review_request') {
    const asked = new Set((done.refs.reviewers ?? []).map((name) => name.toLowerCase()));
    const wanted = failed.refs.reviewers ?? [];
    return wanted.length > 0 && wanted.every((name) => asked.has(name.toLowerCase()));
  }
  if (samePlaceIsSameWrite.has(failed.type)) return true;
  return sameText(failed.content, done.content);
}

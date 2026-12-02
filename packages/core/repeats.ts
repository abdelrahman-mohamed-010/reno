// An agent stuck in a loop posts the same message again and again in one place, each copy notifying people as you.
// Reno links the copies to the first (convex/capture/lib/repeats.ts) and can delete the extra ones in one go. Only
// exact repeats count: the same words in the same conversation, from the same session, minutes apart.
import { commentOperation } from './comments';
import type { Action } from './index';

/** How far apart two copies can be and still count as the same loop. */
export const repeatWindow = 30 * 60_000;
/**
 * A short message ("Done", "LGTM", "Deployed ✅") can honestly be said twice in one place: it counts from its third
 * copy. A longer one counts from its second.
 */
export const shortRepeat = 20;

/**
 * Where a new message went, as one key: a Slack conversation (and thread), a GitHub pull request or issue, a Linear
 * issue. Undefined for anything else: edits, deletes, pull requests, and review comments, which can rightly say the
 * same thing on different lines.
 */
export function repeatPlace(item: Pick<Action, 'app' | 'type' | 'refs'>) {
  if (item.app === 'slack') {
    return item.type === 'message' && item.refs.channel ? `slack:${item.refs.channel}:${item.refs.threadId ?? ''}` : undefined;
  }
  if ((item.app !== 'github' && item.app !== 'linear') || commentOperation(item) !== 'post' || /review_comment$/.test(item.type)) return undefined;
  if (item.app === 'linear') return item.refs.issue ? `linear:${item.refs.issue.toUpperCase()}` : undefined;
  const number = item.refs.pr ?? Number(item.refs.issue?.match(/^#?(\d+)$/)?.[1]);
  const repo = item.refs.repo?.toLowerCase();
  return repo && number ? `github:${repo}:${number}` : undefined;
}

/** A message's words for comparing copies: spacing and capitals don't matter. Undefined when it has none. */
export function repeatText(content?: string) {
  const text = content?.replace(/\s+/g, ' ').trim().toLowerCase();
  return text || undefined;
}

/** Whether this many copies of these words count as a loop. */
export const repeatCounts = (text: string, count: number) => count >= (text.length < shortRepeat ? 3 : 2);

/** What one copy is called: "comment", "message". */
export const repeatNoun = (item: Pick<Action, 'app'>) => item.app === 'slack' ? 'message' : 'comment';

/** "twice", "3 times". */
export const timesText = (count: number) => count === 2 ? 'twice' : `${count} times`;

/** The first copy's loop still needs a look: copies were posted and Reno hasn't deleted the extras. */
export const repeatStands = (item: Pick<Action, 'repeats'>) => Boolean(item.repeats && !item.repeats.clearedAt);

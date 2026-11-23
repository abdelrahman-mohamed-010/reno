// The session timeline's rules: which actions are about the same thing as the item, and how long pauses read.
import { textReferences, type Action } from '@reno/core';

/** A pause this long between two actions is written on the rail. */
export const timelinePause = 30 * 60_000;

/** "40 min later", "3 h later", "2 days later". */
export function pauseLabel(ms: number) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min later`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h later`;
  return `${Math.round(hours / 24)} days later`;
}

export type Subjects = { pulls: { repo?: string; pr: number }[]; issues: Set<string>; channel?: string };

/**
 * What an item is about: its own pull request, issue and Slack conversation, and the ones its text names. A message
 * saying "#142 is merged" is about pull request #142 of the session, even though it was posted in Slack.
 */
export function subjectsOf(item: Action): Subjects {
  const named = item.content ? textReferences(item.content) : undefined;
  // A bare "#142" is the session's pull request; "acme/api#142" names its repository, so it isn't bare.
  const bare = (named?.numbers ?? []).filter((pr) => !named?.prs.some((named) => named.pr === pr));
  const pulls = [...(item.refs.pr ? [{ repo: item.refs.repo, pr: item.refs.pr }] : []), ...(named?.prs ?? []), ...bare.map((pr) => ({ pr }))];
  const issues = new Set([item.refs.issue, ...(named?.issues ?? [])].flatMap((issue) => issue ? [issue.toUpperCase()] : []));
  return { pulls, issues, channel: item.refs.channel };
}

/** Whether another action is about the same pull request, issue or Slack conversation as the item. */
export function relatedTo(item: Action, other: Action, subjects = subjectsOf(item)) {
  if (other.id === item.id) return false;
  const pr = other.refs.pr !== undefined && subjects.pulls.some(({ repo, pr }) =>
    pr === other.refs.pr && (!repo || !other.refs.repo || repo.toLowerCase() === other.refs.repo.toLowerCase()));
  const issue = Boolean(other.refs.issue && subjects.issues.has(other.refs.issue.toUpperCase()));
  const channel = Boolean(subjects.channel && other.refs.channel === subjects.channel);
  return pr || issue || channel;
}

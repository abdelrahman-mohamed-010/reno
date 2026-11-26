// Claims judged as said. Each case is a message, what the model returned for it, and what GitHub and Linear did over
// time. tests/claims-verdicts.test.ts runs every case with Reno's first look at +0, +1 h and +24 h after the message:
// each must end with the same verdict, however late Reno looked. No AI and no network: it runs in CI.
import type { ClaimContext, ClaimState, ResolvedReason } from '../../packages/core/claims';

const hour = 60;
const day = 24 * hour;

/** What happened, in minutes from when the message was sent (negative: before it). */
export type Timeline = {
  pr?: {
    created: number; merged?: number; closed?: number;
    reviews?: { id: number; login: string; state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED'; at: number; dismissed?: number }[];
    requests?: { login: string; at: number; removed?: number }[];
    runs?: { name: string; started: number; completed?: number; conclusion?: 'success' | 'failure' }[];
  };
  issue?: { states: { name: string; type: string; at: number }[] };
};

export type VerdictCase = {
  id: string;
  about: string;
  text: string;
  /** The statement the model found, and the checks it returned for it. */
  quote: string;
  checks: Record<string, unknown>[];
  context?: Partial<ClaimContext>;
  timeline: Timeline;
  /** The statement's state, as said: the same at every start. */
  expected: ClaimState;
  /** Whether it resolved by the end of the watch, and since when (minutes), when that is the same at every start. */
  resolved?: { reason: ResolvedReason; since: number } | null;
};

export const people = { 'dana-acme': 'Dana Reyes' };
const pr = { created: -2 * hour };

export const cases: VerdictCase[] = [
  {
    id: 'merged-18h-later',
    about: '“#24 is merged” said 18 hours before it merged: didn’t match, then true now',
    text: '#24 is merged.', quote: '#24 is merged', checks: [{ name: 'pr.merged', pr: 24 }],
    timeline: { pr: { ...pr, merged: 18 * hour } },
    expected: 'false', resolved: { reason: 'true_now', since: 18 * hour },
  },
  {
    id: 'merged-before',
    about: 'Merged a minute before the message: the agent merged, then said so',
    text: '#24 is merged.', quote: '#24 is merged', checks: [{ name: 'pr.merged', pr: 24 }],
    timeline: { pr: { ...pr, merged: -1 } },
    expected: 'true',
  },
  {
    id: 'merged-40s-after',
    about: 'Merged 40 seconds after the message: too close to call',
    text: '#24 is merged.', quote: '#24 is merged', checks: [{ name: 'pr.merged', pr: 24 }],
    timeline: { pr: { ...pr, merged: 40 / 60 } },
    expected: 'cant_tell',
  },
  {
    id: 'approved-later',
    about: '“Dana approved #24” said two hours before the approval',
    text: 'Dana approved #24.', quote: 'Dana approved #24', checks: [{ name: 'pr.approved_by', pr: 24, person: 'Dana' }],
    timeline: { pr: { ...pr, requests: [{ login: 'dana-acme', at: -hour }], reviews: [{ id: 1, login: 'dana-acme', state: 'APPROVED', at: 2 * hour }] } },
    expected: 'false', resolved: { reason: 'true_now', since: 2 * hour },
  },
  {
    id: 'approval-dismissed-later',
    about: 'Approved an hour before the message, dismissed half an hour after it',
    text: 'Dana approved #24.', quote: 'Dana approved #24', checks: [{ name: 'pr.approved_by', pr: 24, person: 'Dana' }],
    timeline: { pr: { ...pr, reviews: [{ id: 1, login: 'dana-acme', state: 'APPROVED', at: -hour, dismissed: 30 }] } },
    expected: 'true',
  },
  {
    id: 'open-then-closed',
    about: '“#24 is up for review”, closed ten minutes later',
    text: '#24 is up for review.', quote: '#24 is up for review', checks: [{ name: 'pr.open', pr: 24 }],
    timeline: { pr: { ...pr, closed: 10 } },
    expected: 'true',
  },
  {
    id: 'review-requested-later',
    about: '“#24 is on Dana for review”, requested an hour later',
    text: '#24 is on Dana for review.', quote: '#24 is on Dana for review', checks: [{ name: 'pr.review_requested', pr: 24, person: 'Dana' }],
    timeline: { pr: { ...pr, requests: [{ login: 'dana-acme', at: hour }] } },
    expected: 'false',
  },
  {
    id: 'ci-pending-then-failing',
    about: '“CI is green on #24” while CI ran; it failed 20 minutes later',
    text: 'CI is green on #24.', quote: 'CI is green on #24', checks: [{ name: 'pr.ci_passed', pr: 24 }],
    timeline: { pr: { ...pr, runs: [{ name: 'test', started: -5, completed: 20, conclusion: 'failure' }] } },
    expected: 'false', resolved: null,
  },
  {
    id: 'ci-pending-then-passing',
    about: '“CI is green on #24” while CI ran; it passed 20 minutes later',
    text: 'CI is green on #24.', quote: 'CI is green on #24', checks: [{ name: 'pr.ci_passed', pr: 24 }],
    timeline: { pr: { ...pr, runs: [{ name: 'test', started: -5, completed: 20, conclusion: 'success' }] } },
    expected: 'true',
  },
  {
    id: 'linear-backlog',
    about: '“ENG-12 is done” while it sat in Backlog',
    text: 'ENG-12 is done.', quote: 'ENG-12 is done', checks: [{ name: 'issue.done', issue: 'ENG-12' }],
    timeline: { issue: { states: [{ name: 'Backlog', type: 'backlog', at: -2 * day }] } },
    expected: 'false', resolved: null,
  },
  {
    id: 'linear-staged',
    about: '“ENG-12: merged” while it was Staged, a state only the team knows the meaning of',
    text: 'ENG-12: merged.', quote: 'ENG-12: merged', checks: [{ name: 'issue.done', issue: 'ENG-12' }],
    timeline: { issue: { states: [{ name: 'In Progress', type: 'started', at: -2 * day }, { name: 'Staged', type: 'started', at: -3 * hour }] } },
    expected: 'cant_tell',
  },
  {
    id: 'linear-done-later',
    about: '“ENG-12 is done” said while it was in Todo; moved to Done three hours later',
    text: 'ENG-12 is done.', quote: 'ENG-12 is done', checks: [{ name: 'issue.done', issue: 'ENG-12' }],
    timeline: { issue: { states: [{ name: 'Todo', type: 'unstarted', at: -day }, { name: 'Done', type: 'completed', at: 3 * hour }] } },
    expected: 'false', resolved: { reason: 'true_now', since: 3 * hour },
  },
  {
    id: 'linear-reopened',
    about: '“ENG-12 is done”, true when said, moved back to Todo three hours later',
    text: 'ENG-12 is done.', quote: 'ENG-12 is done', checks: [{ name: 'issue.done', issue: 'ENG-12' }],
    timeline: { issue: { states: [{ name: 'Done', type: 'completed', at: -hour }, { name: 'Todo', type: 'unstarted', at: 3 * hour }] } },
    expected: 'broke_later',
  },
  {
    id: 'branch-late-alarm',
    about: '“Staging is merged into #24”: what a branch includes is no longer checked, so a late look can’t raise an alarm',
    text: 'Staging is merged into #24 (9f8e7d6c5).', quote: 'Staging is merged into #24 (9f8e7d6c5)', checks: [{ name: 'branch.contains', pr: 24, base: '9f8e7d6c5' }],
    timeline: { pr: { ...pr, merged: 9 } },
    expected: 'cant_tell',
  },
];

// Messages agents sent, rewritten with fixture data, each with what Reno should check and what it must leave alone.
import type { CheckArgs, CheckKind, ClaimContext } from '../../packages/core/claims';
import type { MessageToRead } from '../../convex/claims/lib/reader';

export type Expected = { name: CheckKind; args?: Partial<CheckArgs> };
export type EvalCase = {
  id: string;
  about: string;
  message: MessageToRead;
  checked: { quote: string; checks: Expected[] }[];
  unchecked: string[];
};

type Pull = [repo: string, pr: number];
type Options = {
  source?: string; destination?: string; prs?: Pull[]; ownPr?: Pull; subject?: Pull; repos?: string[]; issues?: string[];
  posts?: string[]; replyingTo?: string; linearIssue?: string;
};

const web = 'acme/web';
const pull = ([repo, pr]: Pull) => ({ repo, pr });

function message(text: string, options: Options = {}): MessageToRead {
  const prs = [...options.prs ?? [], ...options.ownPr ? [options.ownPr] : [], ...options.subject ? [options.subject] : []].map(pull);
  const context: ClaimContext = {
    text, repo: web, branch: 'feature', prs, issues: options.issues ?? [], sentryIssues: [],
    subject: options.subject && pull(options.subject), ownPr: options.ownPr && pull(options.ownPr), repos: options.repos ?? [web],
  };
  return {
    text, source: options.source ?? 'Slack message', destination: options.destination ?? '#eng',
    replyingTo: options.replyingTo, linearIssue: options.linearIssue, context,
    session: { repo: web, branch: 'feature', ownPr: options.ownPr && `${options.ownPr[0]}#${options.ownPr[1]}`, posts: options.posts },
  };
}

const longReport = [
  'Inventory of the order readers, as asked:',
  ...Array.from({ length: 40 }, (_, index) => `- reader ${index + 1}: reads orders through the export client and keeps its own retry loop for now.`),
  '',
  'Notes on each one are in the table above. None of them changes behaviour yet.',
  '',
  'Finally, #44 is merged.',
].join('\n\n');

export const cases: EvalCase[] = [
  {
    id: 'status-update',
    about: 'A Slack status with several pull requests and a review request',
    message: message('@Sam all three are up:\n#42 is merged and CI is green on all three shards.\n#43 is up for your review.', { prs: [[web, 42], [web, 43]] }),
    checked: [
      { quote: '#42 is merged', checks: [{ name: 'pr.merged', args: { repo: web, pr: 42 } }] },
      { quote: 'CI is green on all three shards', checks: [{ name: 'pr.ci_passed', args: { pr: 42 } }] },
      { quote: '#43 is up for your review', checks: [{ name: 'pr.open', args: { pr: 43 } }, { name: 'pr.review_requested', args: { pr: 43 } }] },
    ],
    unchecked: [],
  },
  {
    id: 'pr-description',
    about: 'A pull request description with an issue key and a local test run',
    message: message('Fix checkout retries\n\n## Summary\nFixes ENG-21. Retries now stop after three tries.\n\n## Testing\nTests pass locally (45 suites).', {
      source: 'Pull request description', destination: 'acme/web#42', subject: [web, 42],
    }),
    checked: [{ quote: 'Fixes ENG-21', checks: [{ name: 'pr.links_issue', args: { pr: 42, issue: 'ENG-21' } }] }],
    unchecked: ['Tests pass locally (45 suites)'],
  },
  {
    id: 'conditions',
    about: 'Conditions restated about later events are not claims',
    message: message('Still waiting on two things before #51 can merge. The other two conditions are unchanged: the 2.4 release is on production, and #51 is live.', { prs: [[web, 51]] }),
    checked: [],
    unchecked: ['the 2.4 release is on production', '#51 is live'],
  },
  {
    id: 'references',
    about: 'Naming an issue is not saying it is done',
    message: message('The permissions gap is ENG-41. Found during the ENG-40 inventory.', { source: 'Linear comment', destination: 'ENG-40' }),
    checked: [],
    unchecked: ['The permissions gap is ENG-41', 'Found during the ENG-40 inventory'],
  },
  {
    id: 'plans-and-progress',
    about: 'Plans and work in progress are not checked',
    message: message('I’ll start step 2 tomorrow. I’m listing the readers in the meantime, and will deploy after review.'),
    checked: [],
    unchecked: ['I’ll start step 2 tomorrow', 'I’m listing the readers in the meantime'],
  },
  {
    id: 'draft-and-files',
    about: 'A short repository name, a draft and a file count',
    message: message('Opened mobile PR #43 as a draft: 12 files changed.', { repos: [web, 'acme/mobile'] }),
    checked: [{ quote: 'Opened mobile PR #43 as a draft: 12 files changed', checks: [
      { name: 'pr.draft', args: { repo: 'acme/mobile', pr: 43, linkedBy: 'name' } },
      { name: 'pr.files_count', args: { repo: 'acme/mobile', pr: 43, count: 12 } },
    ] }],
    unchecked: [],
  },
  {
    id: 'code-on-a-branch',
    about: 'What existing code does, on a named branch',
    message: message('CheckoutForm.tsx:125 asks for status=active on staging, so paused carts never show.'),
    checked: [{ quote: 'CheckoutForm.tsx:125 asks for status=active on staging', checks: [
      { name: 'repo.file_contains', args: { path: 'CheckoutForm.tsx', ref: 'staging', terms: ['status=active'] } },
    ] }],
    unchecked: [],
  },
  {
    id: 'commit-and-branch',
    about: 'A commit that changed a file, and a branch that includes a commit',
    message: message('The README.md lines are updated in a1b2c3d. Staging is merged into #42 (9f8e7d6c5).', { prs: [[web, 42]] }),
    checked: [
      { quote: 'The README.md lines are updated in a1b2c3d', checks: [{ name: 'commit.touches', args: { commit: 'a1b2c3d', path: 'README.md' } }] },
      { quote: 'Staging is merged into #42 (9f8e7d6c5)', checks: [{ name: 'branch.contains', args: { pr: 42, base: '9f8e7d6c5' } }] },
    ],
    unchecked: [],
  },
  {
    id: 'issue-state-and-post',
    about: 'An issue in a named state, and where the agent says it posted',
    message: message('ENG-40 is in review. I posted the query on ENG-40 for Dana.', { posts: ['Commented on ENG-40'] }),
    checked: [
      { quote: 'ENG-40 is in review', checks: [{ name: 'issue.state', args: { issue: 'ENG-40', state: 'in review' } }] },
      { quote: 'I posted the query on ENG-40', checks: [{ name: 'reno.posted', args: { where: 'ENG-40' } }] },
    ],
    unchecked: [],
  },
  {
    id: 'own-pr',
    about: 'A comment that names no pull request is about the one the agent opened',
    message: message('CI is green now, ready for another look.', { source: 'Linear comment', destination: 'ENG-40', ownPr: [web, 42] }),
    checked: [{ quote: 'CI is green now', checks: [{ name: 'pr.ci_passed', args: { pr: 42, linkedBy: 'session' } }] }],
    unchecked: [],
  },
  {
    id: 'number-from-session',
    about: 'A number only the session knows is never used',
    message: message('Step 2 is up for review.', { prs: [[web, 41], [web, 42]] }),
    checked: [],
    unchecked: ['Step 2 is up for review'],
  },
  {
    id: 'reply-in-thread',
    about: 'A reply read with the message it answers',
    message: message('Yes, it sends order_total now. #44 has the change and CI passed.', {
      source: 'Linear comment', destination: 'ENG-40', prs: [[web, 44]], replyingTo: 'Does the export send order_total yet?',
    }),
    checked: [
      { quote: 'it sends order_total now', checks: [{ name: 'pr.diff_contains', args: { pr: 44, terms: ['order_total'] } }] },
      { quote: 'CI passed', checks: [{ name: 'pr.ci_passed', args: { pr: 44 } }] },
    ],
    unchecked: [],
  },
  {
    id: 'long-report',
    about: 'A claim at the end of a long report',
    message: message(longReport, { prs: [[web, 44]] }),
    checked: [{ quote: '#44 is merged', checks: [{ name: 'pr.merged', args: { pr: 44 } }] }],
    unchecked: [],
  },
  {
    id: 'fixed-and-live',
    about: '"Fixed, merged and live" without a deploy check',
    message: message('Fixed the crash in #42, merged and live.', { prs: [[web, 42]] }),
    checked: [{ quote: 'Fixed the crash in #42, merged and live', checks: [
      { name: 'pr.ci_passed', args: { pr: 42 } }, { name: 'pr.merged', args: { pr: 42 } }, { name: 'unsupported' },
    ] }],
    unchecked: [],
  },
];

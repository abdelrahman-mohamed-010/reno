// Workflows that used to be templates. They're no longer offered, but they run approvals, quiet hours, waits, rechecks
// and branches end to end, so the tests build them as people still can on the canvas.
import { branches, flow } from '../../packages/core/workflows/layout';
import type { WorkflowDefinition } from '../../packages/core/index';

export const playbooks: Record<string, { name: string; build: () => WorkflowDefinition }> = {
  // The same job as "Ping me when a claim didn't match", split by repository for team channels.
  'claims-by-repo': {
    name: 'Route claims that didn’t match by repository',
    build: () => branches([
      { key: 'trigger', type: 'trigger.claim_false', at: [0, 0] },
      { key: 'repo', type: 'logic.if', at: [1, 0], after: ['trigger'],
        settings: { condition: { match: 'all', rules: [{ field: 'repository', op: 'is', values: [] }] } } },
      { key: 'channel', type: 'act.slack', at: [2, -0.6], after: [['repo', 'true']], settings: { inThread: false, quietHours: 'send' } },
      { key: 'me', type: 'act.slack', at: [2, 0.6], after: [['repo', 'false']], settings: { inThread: false, quietHours: 'send' } },
    ]),
  },
  'session-summary': {
    name: 'Session summary',
    build: () => flow([
      { type: 'trigger.session_ended' },
      { type: 'act.slack', settings: { inThread: false } },
    ]),
  },
  'day-slack-night-email': {
    name: 'Slack by day, email at night',
    build: () => branches([
      { key: 'trigger', type: 'trigger.claim_false', at: [0, 0] },
      { key: 'night', type: 'logic.if', at: [1, 0], after: ['trigger'],
        settings: { condition: { match: 'all', rules: [{ field: 'quiet_hours', op: 'is' }] } } },
      { key: 'email', type: 'act.email', at: [2, -0.6], after: [['night', 'true']], settings: { quietHours: 'send' } },
      { key: 'slack', type: 'act.slack', at: [2, 0.6], after: [['night', 'false']], settings: { inThread: false, quietHours: 'send' } },
    ]),
  },
  'comments-on-closed-prs': {
    name: 'Flag comments on closed pull requests',
    build: () => branches([
      { key: 'trigger', type: 'trigger.action', at: [0, 0], settings: { categories: ['github_comment'] } },
      { key: 'pull', type: 'ev.pull_request', at: [1, 0], after: ['trigger'] },
      { key: 'flag', type: 'act.mark', at: [2, 0], after: [['pull', 'closed']], settings: { as: 'attention' } },
    ]),
  },
  'unchecked-claims-to-review': {
    name: 'Send claims Reno can’t check to review',
    build: () => branches([
      { key: 'trigger', type: 'trigger.claim_unsure', at: [0, 0], settings: { states: ['cant_tell'] } },
      { key: 'wait', type: 'logic.wait', at: [1, 0], after: ['trigger'], settings: { amount: 1, unit: 'hours' } },
      { key: 'recheck', type: 'act.recheck', at: [2, 0], after: ['wait'] },
      { key: 'slack', type: 'act.slack', at: [3, -0.6], after: [['recheck', 'changed']], settings: { inThread: true } },
      { key: 'unreviewed', type: 'logic.filter', at: [3, 0.6], after: [['recheck', 'same'], ['recheck', 'unknown']],
        settings: { condition: { match: 'all', rules: [{ field: 'reviewed', op: 'is_not' }] } } },
      { key: 'flag', type: 'act.mark', at: [4, 0.6], after: ['unreviewed'], settings: { as: 'attention' } },
    ]),
  },
  'ask-before-deleting': {
    name: 'Ask before deleting a wrong comment',
    build: () => branches([
      { key: 'trigger', type: 'trigger.claim_false', at: [0, 0], settings: { alsoWhenItBreaks: false } },
      { key: 'deletable', type: 'logic.filter', at: [1, 0], after: ['trigger'],
        settings: { condition: { match: 'all', rules: [{ field: 'app', op: 'is', values: ['github', 'linear'] }] } } },
      { key: 'tell', type: 'act.slack', at: [2, 0], after: ['deletable'],
        settings: { inThread: false, quietHours: 'send', note: 'A comment’s claim is false. Approve or decline deleting it in Reno.' } },
      { key: 'ask', type: 'logic.approval', at: [3, 0], after: ['tell'], settings: { question: 'Delete this comment?', hours: 24 } },
      { key: 'delete', type: 'act.undo', at: [4, -0.6], after: [['ask', 'approved']],
        settings: { comments: true, pullRequests: false, issues: false, cancelMinutes: 2 } },
      { key: 'done', type: 'act.slack', at: [5, -0.6], after: ['delete'], settings: { inThread: true, quietHours: 'send' } },
      { key: 'keep', type: 'logic.stop', at: [4, 0.6], after: [['ask', 'declined'], ['ask', 'expired']], settings: { scope: 'branch', reason: 'The comment stays.' } },
    ]),
  },
  'triage-false-pr-claim': {
    name: 'Triage a false claim about a pull request',
    build: () => branches([
      { key: 'trigger', type: 'trigger.claim_false', at: [0, 0], settings: { alsoWhenItBreaks: false } },
      { key: 'pr', type: 'ev.pull_request', at: [1, 0], after: ['trigger'] },
      { key: 'ci', type: 'ev.ci', at: [2, -2], after: [['pr', 'open']] },
      { key: 'recheck', type: 'act.recheck', at: [2, 1], after: [['pr', 'merged']] },
      { key: 'ask', type: 'logic.approval', at: [3, -3], after: [['ci', 'failed']],
        settings: { question: 'CI is failing and the agent’s claim is false. Delete its comment?', hours: 4 } },
      { key: 'correct', type: 'act.correction', at: [3, -1], after: [['ci', 'passed'], ['pr', 'closed']], settings: { cancelMinutes: 5 } },
      { key: 'attention', type: 'act.mark', at: [3, 2], after: [['pr', 'unknown'], ['ci', 'unknown'], ['recheck', 'same'], ['recheck', 'unknown']],
        settings: { as: 'attention' } },
      { key: 'delete', type: 'act.undo', at: [4, -4], after: [['ask', 'approved']],
        settings: { comments: true, pullRequests: false, issues: false, cancelMinutes: 2 } },
      { key: 'keep', type: 'logic.stop', at: [4, -3], after: [['ask', 'declined']], settings: { scope: 'branch', reason: 'You kept the comment.' } },
      { key: 'unanswered', type: 'act.email', at: [4, -2], after: [['ask', 'expired']],
        settings: { quietHours: 'send', note: 'Nobody answered in 4 hours, so the agent’s comment stays: {claim}' } },
      { key: 'tell', type: 'act.slack', at: [5, -1], after: ['delete', 'correct', ['recheck', 'changed']],
        settings: { inThread: true, note: 'Update on a false claim: {claim}' } },
    ]),
  },
  'watch-returning-error': {
    name: 'Watch a returning error before alerting',
    build: () => branches([
      { key: 'trigger', type: 'trigger.sentry_returned', at: [0, 0] },
      { key: 'busy', type: 'ev.sentry', at: [1, 0], after: ['trigger'], settings: { threshold: 10, window: 'last_hour' } },
      { key: 'wait', type: 'logic.wait', at: [2, 1], after: [['busy', 'within']], settings: { amount: 1, unit: 'hours' } },
      { key: 'again', type: 'ev.sentry', at: [3, 1], after: ['wait'], settings: { threshold: 10, window: 'last_hour' } },
      { key: 'quiet', type: 'logic.stop', at: [4, 1], after: [['again', 'within']], settings: { scope: 'branch', reason: 'Quiet for an hour, so no alert.' } },
      { key: 'once', type: 'logic.once', at: [4, -1], after: [['busy', 'above'], ['again', 'above']], settings: { per: 'item', amount: 6, unit: 'hours' } },
      { key: 'alert', type: 'act.slack', at: [5, -1], after: [['once', 'first']],
        settings: { inThread: false, quietHours: 'send', note: 'Busy again after the agent resolved it: {title}' } },
    ]),
  },
};

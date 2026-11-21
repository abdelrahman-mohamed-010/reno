// Ready-made workflows. Each sets the safe options, so the easy path keeps "no false alarms". Blanks the person fills
// in (such as where a Slack message goes) show as problems on the step until they do. Every template is checked in
// packages/core/workflows.test.ts, and the ones with branches run end to end in tests/workflows.test.ts.
import { defaultNodeSettings, type NodeSettings, type NodeType } from './nodes';
import type { WorkflowDefinition, WorkflowNode } from './schema';

export const templateGroups = ['Alerts', 'Checks', 'Follow-ups', 'Auto-fix', 'Digests', 'Advanced'] as const;
export type TemplateGroup = typeof templateGroups[number];
export type WorkflowTemplate = {
  id: string; name: string; description: string; group: TemplateGroup;
  build(options: { timeZone: string }): WorkflowDefinition;
};

type Step = { [T in NodeType]: { type: T; settings?: Partial<NodeSettings<T>>; from?: string; port?: string } }[NodeType];

/** Lays steps out left to right. `from` and `port` connect a step to an earlier one (default: the previous step). */
function flow(steps: Step[]): WorkflowDefinition {
  const nodes = steps.map((step, index) => ({
    id: `n${index + 1}`, type: step.type, position: { x: 80 + index * 260, y: 200 },
    settings: { ...defaultNodeSettings(step.type), ...step.settings },
  })) as WorkflowNode[];
  const edges = steps.slice(1).map((step, index) => {
    const source = step.from ?? `n${index + 1}`;
    return { id: `e${index + 1}`, source, sourceHandle: step.port ?? 'main', target: `n${index + 2}` };
  });
  return { version: 1, nodes, edges };
}

type Placed = { [T in NodeType]: {
  key: string; type: T; settings?: Partial<NodeSettings<T>>;
  /** Column and row on the canvas. Rows above the trigger's are negative. */
  at: [number, number];
  /** The steps this one follows: a key for a step's only output, or [key, output]. Several make the branches meet. */
  after?: (string | [string, string])[];
} }[NodeType];

/** A workflow with branches, laid out on a grid. */
function branches(steps: Placed[]): WorkflowDefinition {
  const ids = new Map(steps.map((step, index) => [step.key, `n${index + 1}`]));
  const id = (key: string) => {
    const found = ids.get(key);
    if (!found) throw new Error(`Template step ${key} doesn’t exist`);
    return found;
  };
  const nodes = steps.map((step) => ({
    id: id(step.key), type: step.type, position: { x: 80 + step.at[0] * 260, y: 200 + step.at[1] * 170 },
    settings: { ...defaultNodeSettings(step.type), ...step.settings },
  })) as WorkflowNode[];
  const edges = steps.flatMap((step) => (step.after ?? []).map((from) => {
    const [key, port] = typeof from === 'string' ? [from, 'main'] : from;
    return { source: id(key), sourceHandle: port, target: id(step.key) };
  })).map((edge, index) => ({ id: `e${index + 1}`, ...edge }));
  return { version: 1, nodes, edges };
}

const templates: WorkflowTemplate[] = [
  // Alerts
  {
    id: 'claim-false-dm', group: 'Alerts', name: 'Ping me when a claim is false',
    description: 'A Slack message with the evidence and the suggested correction, as soon as Reno confirms a claim is false.',
    build: () => flow([
      { type: 'trigger.claim_false' },
      { type: 'act.slack', settings: { inThread: false, quietHours: 'send' } },
    ]),
  },
  {
    id: 'claim-thread', group: 'Alerts', name: 'Alert in the item’s thread',
    description: 'When a claim fails, reply under Reno’s earlier Slack alert about that item, so everything about it stays together.',
    build: () => flow([
      { type: 'trigger.claim_false' },
      { type: 'act.slack', settings: { inThread: true, quietHours: 'send' } },
    ]),
  },
  {
    id: 'claims-by-repo', group: 'Alerts', name: 'Route false claims by repository',
    description: 'When a claim is false and it’s about the repositories you choose, post it in that team’s channel. Anything else comes to you as a DM.',
    build: () => branches([
      { key: 'trigger', type: 'trigger.claim_false', at: [0, 0] },
      { key: 'repo', type: 'logic.if', at: [1, 0], after: ['trigger'],
        settings: { condition: { match: 'all', rules: [{ field: 'repository', op: 'is', values: [] }] } } },
      { key: 'channel', type: 'act.slack', at: [2, -0.6], after: [['repo', 'true']], settings: { inThread: false, quietHours: 'send' } },
      { key: 'me', type: 'act.slack', at: [2, 0.6], after: [['repo', 'false']], settings: { inThread: false, quietHours: 'send' } },
    ]),
  },
  {
    id: 'day-slack-night-email', group: 'Alerts', name: 'Slack by day, email at night',
    description: 'When a claim is false: a Slack message during the day, and an email during your quiet hours, so nothing pings you at night and nothing is missed.',
    build: () => branches([
      { key: 'trigger', type: 'trigger.claim_false', at: [0, 0] },
      { key: 'night', type: 'logic.if', at: [1, 0], after: ['trigger'],
        settings: { condition: { match: 'all', rules: [{ field: 'quiet_hours', op: 'is' }] } } },
      { key: 'email', type: 'act.email', at: [2, -0.6], after: [['night', 'true']], settings: { quietHours: 'send' } },
      { key: 'slack', type: 'act.slack', at: [2, 0.6], after: [['night', 'false']], settings: { inThread: false, quietHours: 'send' } },
    ]),
  },
  {
    id: 'force-push', group: 'Alerts', name: 'Force push alert',
    description: 'When an agent force-pushes or rewrites history, put it in Needs attention and tell you in Slack.',
    build: () => flow([
      { type: 'trigger.action', settings: { categories: ['github_force_push'] } },
      { type: 'act.mark', settings: { as: 'attention' } },
      { type: 'act.slack' },
    ]),
  },
  {
    id: 'database-destructive', group: 'Alerts', name: 'Alert me when an agent deletes or drops data',
    description: 'When an agent deletes every row, drops a table or resets a database outside your machine, or changes production, tell you in Slack.',
    build: () => flow([
      { type: 'trigger.action', settings: { categories: ['database_destructive', 'database_production'] } },
      { type: 'act.slack' },
    ]),
  },
  {
    id: 'failed-writes-once', group: 'Alerts', name: 'Ping me about failed writes, once an hour per app',
    description: 'When an agent’s call fails, a Slack message, but only the first time in an hour for each app, so a broken token sends one message, not fifty.',
    build: () => branches([
      { key: 'trigger', type: 'trigger.write_failed', at: [0, 0] },
      { key: 'once', type: 'logic.once', at: [1, 0], after: ['trigger'], settings: { per: 'app', amount: 1, unit: 'hours' } },
      { key: 'slack', type: 'act.slack', at: [2, -0.5], after: [['once', 'first']],
        settings: { inThread: false, quietHours: 'send', note: '{app} calls are failing. Later failures this hour are still in Needs attention.' } },
    ]),
  },
  {
    id: 'busy-sentry-error', group: 'Alerts', name: 'Ping me when a returning error is busy',
    description: 'When a Sentry issue an agent resolved comes back, count its events in the last hour. More than 10: a Slack message right away. Fewer: it waits in Needs attention without a ping.',
    build: () => branches([
      { key: 'trigger', type: 'trigger.sentry_returned', at: [0, 0] },
      { key: 'count', type: 'ev.sentry', at: [1, 0], after: ['trigger'], settings: { threshold: 10, window: 'last_hour' } },
      { key: 'slack', type: 'act.slack', at: [2, 0], after: [['count', 'above']],
        settings: { inThread: false, quietHours: 'send', note: 'A Sentry error an agent resolved is back, and it’s busy.' } },
    ]),
  },

  // Checks: your own reasons to put something in Needs attention
  {
    id: 'pull-request-ci', group: 'Checks', name: 'Check CI on pull requests agents open',
    description: 'When an agent opens a pull request, wait for CI (up to an hour). If it fails, put the pull request in Needs attention and tell you in Slack.',
    build: () => branches([
      { key: 'trigger', type: 'trigger.action', at: [0, 0], settings: { categories: ['github_pr_open'] } },
      { key: 'ci', type: 'ev.ci', at: [1, 0], after: ['trigger'], settings: { waitForResult: true } },
      { key: 'flag', type: 'act.mark', at: [2, 0], after: [['ci', 'failed']], settings: { as: 'attention' } },
      { key: 'slack', type: 'act.slack', at: [3, 0], after: ['flag'], settings: { inThread: false } },
    ]),
  },
  {
    id: 'comments-on-closed-prs', group: 'Checks', name: 'Flag comments on closed pull requests',
    description: 'An agent commenting on a pull request that was closed without merging is often working from old context. Put those comments in Needs attention.',
    build: () => branches([
      { key: 'trigger', type: 'trigger.action', at: [0, 0], settings: { categories: ['github_comment'] } },
      { key: 'pull', type: 'ev.pull_request', at: [1, 0], after: ['trigger'] },
      { key: 'flag', type: 'act.mark', at: [2, 0], after: [['pull', 'closed']], settings: { as: 'attention' } },
    ]),
  },
  {
    id: 'unchecked-claims-to-review', group: 'Checks', name: 'Send claims Reno can’t check to review',
    description: 'When Reno can’t tell whether a claim is true, check again after an hour. Still can’t tell, and you haven’t reviewed it: put it in Needs attention so you check it yourself. The result changed: tell you in Slack.',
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

  // Follow-ups
  {
    id: 'recheck-after-day', group: 'Follow-ups', name: 'Check again after one day',
    description: 'For claims Reno couldn’t fully check, check again a day later and tell you only if the result changed.',
    build: () => flow([
      { type: 'trigger.claim_unsure' },
      { type: 'logic.wait', settings: { amount: 1, unit: 'days' } },
      { type: 'act.recheck' },
      { type: 'act.slack', port: 'changed' },
    ]),
  },
  {
    id: 'remind-unreviewed', group: 'Follow-ups', name: 'Remind me about false claims I haven’t reviewed',
    description: 'Four hours after a claim turns out false, if the item is still in Needs attention, send a reminder in Slack. Marking it reviewed stops the reminder.',
    build: () => branches([
      { key: 'trigger', type: 'trigger.claim_false', at: [0, 0] },
      { key: 'wait', type: 'logic.wait', at: [1, 0], after: ['trigger'], settings: { amount: 4, unit: 'hours' } },
      { key: 'open', type: 'logic.filter', at: [2, 0], after: ['wait'],
        settings: { condition: { match: 'all', rules: [{ field: 'needs_attention', op: 'is' }] } } },
      // A new message, not a thread reply: a reply under an old alert is easy to miss.
      { key: 'slack', type: 'act.slack', at: [3, 0], after: ['open'], settings: { inThread: false, note: 'Reminder: this still needs your review.' } },
    ]),
  },
  {
    id: 'session-summary-branch', group: 'Follow-ups', name: 'Session summary with branch status',
    description: 'When an agent session ends, a Slack summary of what it did in shared tools, and whether everything on its branch is merged.',
    build: () => branches([
      { key: 'trigger', type: 'trigger.session_ended', at: [0, 0] },
      { key: 'branch', type: 'ev.branch', at: [1, 0], after: ['trigger'] },
      { key: 'slack', type: 'act.slack', at: [2, 0], after: [['branch', 'merged'], ['branch', 'unmerged'], ['branch', 'unknown']], settings: { inThread: false } },
    ]),
  },

  // Auto-fix: off until the person opts in (or approves each time), with a cancel window
  {
    id: 'ask-before-deleting', group: 'Auto-fix', name: 'Ask before deleting a wrong comment',
    description: 'When a GitHub or Linear comment’s claim is confirmed false, tell you in Slack and ask in Reno. Approve and Reno deletes it, then replies in the same thread; decline or don’t answer within a day and the comment stays.',
    build: () => branches([
      { key: 'trigger', type: 'trigger.claim_false', at: [0, 0], settings: { alsoWhenItBreaks: false } },
      // Comments only. Deleting a Slack message needs your own Slack account; the Undo step has its own switch for it.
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
  {
    id: 'delete-wrong-comments', group: 'Auto-fix', name: 'Delete wrong comments and tell me',
    description: 'For a GitHub or Linear comment whose claim is confirmed false: wait 10 minutes so you can cancel, delete it, then tell you what was removed. Off until you opt in.',
    build: () => flow([
      { type: 'trigger.claim_false', settings: { alsoWhenItBreaks: false } },
      { type: 'act.undo', settings: { comments: true, pullRequests: false, issues: false, cancelMinutes: 10 } },
      { type: 'act.slack', settings: { inThread: false, quietHours: 'send' } },
    ]),
  },
  {
    id: 'fix-where-posted', group: 'Auto-fix', name: 'Fix wrong claims where they were posted',
    description: 'When a claim is confirmed false: in Slack, reply with the correction in its thread, so people see what changed; on GitHub or Linear, delete the comment. Each waits so you can cancel, then tells you what Reno did. Off until you opt in.',
    build: () => branches([
      { key: 'trigger', type: 'trigger.claim_false', at: [0, 0], settings: { alsoWhenItBreaks: false } },
      { key: 'slack-message', type: 'logic.if', at: [1, 0], after: ['trigger'],
        settings: { condition: { match: 'all', rules: [{ field: 'app', op: 'is', values: ['slack'] }] } } },
      { key: 'correct', type: 'act.correction', at: [2, -0.6], after: [['slack-message', 'true']], settings: { cancelMinutes: 5 } },
      { key: 'delete', type: 'act.undo', at: [2, 0.6], after: [['slack-message', 'false']],
        settings: { comments: true, pullRequests: false, issues: false, cancelMinutes: 10 } },
      { key: 'tell', type: 'act.slack', at: [3, 0], after: ['correct', 'delete'], settings: { inThread: false, quietHours: 'send' } },
    ]),
  },

  // Digests
  {
    id: 'daily-digest', group: 'Digests', name: 'Daily digest',
    description: 'One Slack message each morning: what agents did, what needs attention and which claims were false.',
    build: ({ timeZone }) => flow([
      { type: 'trigger.schedule', settings: { frequency: 'daily', time: '09:00', timeZone } },
      { type: 'act.slack', settings: { inThread: false } },
    ]),
  },
  {
    id: 'weekly-email', group: 'Digests', name: 'Weekly summary by email',
    description: 'Every Monday morning, an email with what agents did in the last week, what needs attention and which claims were false.',
    build: ({ timeZone }) => flow([
      { type: 'trigger.schedule', settings: { frequency: 'weekly', day: 1, time: '09:00', timeZone } },
      { type: 'act.email' },
    ]),
  },
  {
    id: 'session-summary', group: 'Digests', name: 'Session summary',
    description: 'When an agent session ends, a short Slack summary of what it did in shared tools.',
    build: () => flow([
      { type: 'trigger.session_ended' },
      { type: 'act.slack', settings: { inThread: false } },
    ]),
  },

  // Advanced: complete playbooks that combine checks, approvals and follow-ups.
  {
    id: 'triage-false-pr-claim', group: 'Advanced', name: 'Triage a false claim about a pull request',
    description: 'When a claim is confirmed false, check its pull request. Open with failing CI: ask before deleting the agent’s comment, and email you if nobody answers in 4 hours. Closed, or open with CI passing: post the correction. Merged since: check the claim again. Then tell you what happened; anything Reno can’t tell goes to Needs attention. Off until you opt in.',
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
  {
    id: 'guard-database-changes', group: 'Advanced', name: 'Guard production database changes',
    description: 'When an agent deletes data or changes a production database: put it in Needs attention and alert a channel at once, even during quiet hours. Deleted or dropped data also emails you. Still not reviewed after 30 minutes: a reminder in the alert’s thread.',
    build: () => branches([
      { key: 'trigger', type: 'trigger.action', at: [0, 0], settings: { apps: ['database'], categories: ['database_destructive', 'database_production'] } },
      { key: 'mark', type: 'act.mark', at: [1, 0], after: ['trigger'], settings: { as: 'attention' } },
      { key: 'alert', type: 'act.slack', at: [2, 0], after: ['mark'],
        settings: { inThread: false, quietHours: 'send', note: '{agent} changed a production database: {title}' } },
      { key: 'destructive', type: 'logic.if', at: [3, -1], after: ['alert'],
        settings: { condition: { match: 'all', rules: [{ field: 'category', op: 'is', values: ['database_destructive'] }] } } },
      { key: 'email', type: 'act.email', at: [4, -1], after: [['destructive', 'true']], settings: { quietHours: 'send', note: 'Data was deleted or dropped: {title}' } },
      { key: 'wait', type: 'logic.wait', at: [3, 1], after: ['alert'], settings: { amount: 30, unit: 'minutes' } },
      { key: 'unreviewed', type: 'logic.filter', at: [4, 1], after: ['wait'],
        settings: { condition: { match: 'all', rules: [{ field: 'reviewed', op: 'is_not' }] } } },
      { key: 'remind', type: 'act.slack', at: [5, 1], after: ['unreviewed'],
        settings: { inThread: true, quietHours: 'send', format: 'short', note: 'Still not reviewed after 30 minutes.' } },
    ]),
  },
  {
    id: 'watch-returning-error', group: 'Advanced', name: 'Watch a returning error before alerting',
    description: 'When a Sentry issue the agent resolved comes back: 10 or more events in the last hour alerts at once. Fewer: watch it for another hour and alert only if it keeps happening, so one stray event doesn’t wake anyone. At most one alert per issue every 6 hours.',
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
];

/**
 * Every template explains itself on the canvas: a sticky note above its steps with what it does and what to do before
 * turning it on. Its size fits the text, so it reads without scrolling.
 */
function withNote(template: WorkflowTemplate): WorkflowTemplate {
  return {
    ...template,
    build: (options) => {
      const definition = template.build(options);
      const left = Math.min(...definition.nodes.map(({ position }) => position.x));
      const top = Math.min(...definition.nodes.map(({ position }) => position.y));
      const right = Math.max(...definition.nodes.map(({ position }) => position.x));
      const width = Math.min(560, Math.max(380, right - left + 120));
      const text = `**${template.name}**\n\n${template.description}\n\nFill in the steps marked with a number, then turn it on.`;
      // About 6.3 pixels a character at the note's text size and 19 a line, a small gap between paragraphs, and padding.
      const paragraphs = text.split('\n\n');
      const lines = paragraphs.reduce((sum, paragraph) => sum + Math.max(1, Math.ceil(paragraph.length * 6.3 / (width - 48))), 0);
      const height = Math.min(1200, 44 + lines * 19 + (paragraphs.length - 1) * 8);
      return { ...definition, notes: [{ id: 'note-1', position: { x: left, y: top - height - 60 }, size: { width, height }, text }] };
    },
  };
}

export const workflowTemplates = templates.map(withNote);

export const findTemplate = (id: string) => workflowTemplates.find((template) => template.id === id);

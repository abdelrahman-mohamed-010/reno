// Ready-made workflows. Each sets the safe options, so the easy path keeps "no false alarms". Blanks the person fills
// in (such as where a Slack message goes) show as problems on the step until they do. Every template is checked in
// packages/core/workflows.test.ts, and the ones with branches run end to end in tests/workflows.test.ts.
// A template earns its place by doing a job the inbox doesn't already do, and only one template does each job.
import { branches, flow } from './layout';
import type { WorkflowDefinition } from './schema';

export const templateGroups = ['Alerts', 'Checks', 'Follow-ups', 'Auto-fix', 'Digests'] as const;
export type TemplateGroup = typeof templateGroups[number];
export type WorkflowTemplate = {
  id: string; name: string; description: string; group: TemplateGroup;
  build(options: { timeZone: string }): WorkflowDefinition;
};

const templates: WorkflowTemplate[] = [
  // Alerts
  {
    id: 'claim-false-dm', group: 'Alerts', name: 'Ping me when a claim didn’t match',
    description: 'A Slack message with the evidence and the suggested correction, as soon as Reno confirms a claim didn’t match when it was sent, or a claim that matched stops holding.',
    build: () => flow([
      { type: 'trigger.claim_false' },
      { type: 'act.slack', settings: { inThread: false, quietHours: 'send' } },
    ]),
  },
  {
    id: 'pr-merged-closed', group: 'Alerts', name: 'Alert when an agent merges or closes a pull request',
    description: 'Merging and closing are the biggest things an agent does on GitHub in your name. A Slack message each time, with the pull request.',
    build: () => flow([
      { type: 'trigger.action', settings: { categories: ['github_pr_merge', 'github_pr_close'] } },
      { type: 'act.slack' },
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
    id: 'sensitive-places', group: 'Alerts', name: 'Heads-up when an agent posts somewhere sensitive',
    description: 'When an agent posts in a Slack channel you choose, such as a customer or shared channel, or acts in a repository you choose, such as another team’s: put it in Needs attention and tell you in Slack. Remove the rule you don’t need.',
    build: () => flow([
      { type: 'trigger.action', settings: { apps: ['slack', 'github'] } },
      { type: 'logic.filter', settings: { condition: { match: 'any', rules: [
        { field: 'slack_channel', op: 'is', values: [] }, { field: 'repository', op: 'is', values: [] },
      ] } } },
      { type: 'act.mark', settings: { as: 'attention' } },
      { type: 'act.slack', settings: { inThread: false } },
    ]),
  },
  {
    id: 'messages-at-night', group: 'Alerts', name: 'Heads-up when an agent messages people at night',
    description: 'When an agent sends a Slack message during your quiet hours, or at night (10 PM to 7 AM) for the person it messaged: put it in Needs attention. Their night needs Slack connected, so Reno knows their time zone.',
    build: () => flow([
      { type: 'trigger.action', settings: { apps: ['slack'], categories: ['slack_message'] } },
      { type: 'logic.filter', settings: { condition: { match: 'any', rules: [{ field: 'their_night', op: 'is' }, { field: 'quiet_hours', op: 'is' }] } } },
      { type: 'act.mark', settings: { as: 'attention' } },
    ]),
  },
  {
    id: 'guard-database-changes', group: 'Alerts', name: 'Guard production database changes',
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
  {
    id: 'webhook-false-claim', group: 'Alerts', name: 'Send false claims to a webhook',
    description: 'When Reno confirms an agent claim didn’t match, POST a signed HMAC-SHA256 JSON payload with the evidence and suggested correction to n8n, Zapier, Make, CI, or your own API.',
    build: () => flow([
      { type: 'trigger.claim_false' },
      { type: 'act.webhook', settings: { url: '', signingSecret: '', format: 'detailed', note: '' } },
    ]),
  },

  // Checks: your own reasons to put something in Needs attention
  {
    id: 'pushes-to-main', group: 'Checks', name: 'Flag pushes straight to main',
    description: 'When an agent pushes straight to main, master or a release branch, skipping review, put the push in Needs attention and tell you in Slack. Change the branches to match yours.',
    build: () => flow([
      { type: 'trigger.action', settings: { categories: ['github_push'] } },
      // Only pushes that landed: a rejected push changed nothing. A push whose branch git didn't print isn't flagged.
      { type: 'logic.filter', settings: { condition: { match: 'all', rules: [
        { field: 'result', op: 'is', values: ['ok'] }, { field: 'branch', op: 'is', values: ['main', 'master', 'release/*'] },
      ] } } },
      { type: 'act.mark', settings: { as: 'attention' } },
      { type: 'act.slack', settings: { inThread: false } },
    ]),
  },
  {
    id: 'merged-failing-ci', group: 'Checks', name: 'Flag merges with failing CI',
    description: 'When an agent merges a pull request, check its CI, waiting up to an hour if it’s still running. If it failed, put the pull request in Needs attention and tell you in Slack which checks failed.',
    build: () => branches([
      { key: 'trigger', type: 'trigger.action', at: [0, 0], settings: { categories: ['github_pr_merge'] } },
      // A merge that didn't happen has no CI to worry about.
      { key: 'merged', type: 'logic.filter', at: [1, 0], after: ['trigger'], settings: { condition: { match: 'all', rules: [{ field: 'result', op: 'is', values: ['ok'] }] } } },
      { key: 'ci', type: 'ev.ci', at: [2, 0], after: ['merged'], settings: { waitForResult: true } },
      { key: 'flag', type: 'act.mark', at: [3, 0], after: [['ci', 'failed']], settings: { as: 'attention' } },
      { key: 'slack', type: 'act.slack', at: [4, 0], after: ['flag'], settings: { inThread: false } },
    ]),
  },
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
    id: 'draft-agent-prs-for-review', group: 'Checks', name: 'Draft agent pull requests and request review',
    description: 'When an agent opens a pull request, move it to Draft right away, leave a note on the PR, and request review from CODEOWNERS (or teammates you add).',
    build: () => flow([
      { type: 'trigger.action', settings: { categories: ['github_pr_open'] } },
      { type: 'logic.filter', settings: { condition: { match: 'all', rules: [{ field: 'result', op: 'is', values: ['ok'] }] } } },
      { type: 'act.github_draft_pr', settings: { note: 'Moved to draft by Reno: {agent} opened this pull request on {repository}. Please review before marking ready.' } },
      { type: 'act.github_request_review', settings: { reviewers: [], teamReviewers: [], useCodeowners: true } },
    ]),
  },
  {
    id: 'draft-pr-on-failing-ci', group: 'Checks', name: 'Move agent pull request to draft when CI fails',
    description: 'When an agent opens a pull request, wait for CI (up to an hour). If checks fail, demote the PR to Draft with a note and alert you in Slack.',
    build: () => branches([
      { key: 'trigger', type: 'trigger.action', at: [0, 0], settings: { categories: ['github_pr_open'] } },
      { key: 'opened', type: 'logic.filter', at: [1, 0], after: ['trigger'], settings: { condition: { match: 'all', rules: [{ field: 'result', op: 'is', values: ['ok'] }] } } },
      { key: 'ci', type: 'ev.ci', at: [2, 0], after: ['opened'], settings: { waitForResult: true } },
      { key: 'draft', type: 'act.github_draft_pr', at: [3, 0], after: [['ci', 'failed']],
        settings: { note: 'Moved to draft by Reno because CI failed on {repository} ({branch}).' } },
      { key: 'slack', type: 'act.slack', at: [4, 0], after: ['draft'], settings: { inThread: false } },
    ]),
  },
  {
    id: 'request-security-reviewers', group: 'Checks', name: 'Request specific reviewers on sensitive repos',
    description: 'When an agent opens a pull request in a repository you choose, automatically request review from the teammates or GitHub teams you pick.',
    build: () => flow([
      { type: 'trigger.action', settings: { categories: ['github_pr_open'] } },
      { type: 'logic.filter', settings: { condition: { match: 'all', rules: [
        { field: 'result', op: 'is', values: ['ok'] }, { field: 'repository', op: 'is', values: [] },
      ] } } },
      { type: 'act.github_request_review', settings: { reviewers: [], teamReviewers: [], useCodeowners: false } },
    ]),
  },

  // Follow-ups
  {
    id: 'stale-agent-prs', group: 'Follow-ups', name: 'Remind me about agent pull requests still open after 2 days',
    description: 'Two days after an agent opens a pull request, check it. If it’s still open, a Slack reminder with the pull request. Merged and closed ones are left alone.',
    build: () => branches([
      { key: 'trigger', type: 'trigger.action', at: [0, 0], settings: { categories: ['github_pr_open'] } },
      { key: 'opened', type: 'logic.filter', at: [1, 0], after: ['trigger'], settings: { condition: { match: 'all', rules: [{ field: 'result', op: 'is', values: ['ok'] }] } } },
      { key: 'wait', type: 'logic.wait', at: [2, 0], after: ['opened'], settings: { amount: 2, unit: 'days' } },
      { key: 'pr', type: 'ev.pull_request', at: [3, 0], after: ['wait'] },
      { key: 'slack', type: 'act.slack', at: [4, 0], after: [['pr', 'open']], settings: { inThread: false, note: 'Still open after 2 days.' } },
    ]),
  },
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
    id: 'remind-unreviewed', group: 'Follow-ups', name: 'Remind me about claims that didn’t match and aren’t reviewed',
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
  {
    id: 'comment-session-timeline', group: 'Follow-ups', name: 'Post session timeline on linked GitHub PR and Linear issue',
    description: 'When an agent session ends, post a chronological summary of everything it did in shared tools onto the linked GitHub pull request and Linear issue.',
    build: () => flow([
      { type: 'trigger.session_ended' },
      { type: 'act.comment', settings: { target: 'both', includeSummary: true, note: 'Reno session summary ({agent} · {duration}):' } },
    ]),
  },
  {
    id: 'webhook-session-report', group: 'Follow-ups', name: 'Send signed session report to a webhook',
    description: 'When an agent session ends, POST a signed HMAC-SHA256 JSON payload with the full session timeline to n8n, Zapier, Make, CI, or your own API.',
    build: () => flow([
      { type: 'trigger.session_ended' },
      { type: 'act.webhook', settings: { url: '', signingSecret: '', format: 'detailed', note: '{agent} finished on {repository} ({branch}) — {action_count} actions ({duration})' } },
    ]),
  },

  // Auto-fix: off until the person opts in, with a cancel window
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

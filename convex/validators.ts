import { v } from 'convex/values';

export const workspaceId = v.optional(v.id('workspaces'));
export const folderStatus = v.union(v.literal('pending'), v.literal('linked'), v.literal('missing'), v.literal('conflict'));

export const provider = v.union(v.literal('slack'), v.literal('linear'), v.literal('github'), v.literal('vercel'), v.literal('sentry'));
export const sentryConnection = v.object({ organization: v.string(), region: v.union(v.literal('us'), v.literal('de')) });
export const sentryOutcome = v.object({
  checkedAt: v.number(), events: v.number(), capped: v.boolean(), url: v.string(), latestAt: v.optional(v.number()),
  issueStatus: v.union(v.literal('resolved'), v.literal('unresolved'), v.literal('ignored'), v.literal('other')),
});
export const verdict = v.union(v.literal('verified'), v.literal('pending'), v.literal('missing'), v.literal('failed'), v.literal('contradicted'), v.literal('unknown'));
export const claimType = v.union(v.literal('pr_merged'), v.literal('ci_passed'), v.literal('deployed'), v.literal('slack_posted'), v.literal('issue_status'), v.literal('fixed'), v.literal('outcome'));
export const result = v.union(v.literal('ok'), v.literal('error'));
export const captureMode = v.union(v.literal('skip'), v.literal('record'), v.literal('attention'));
export const activityNotifications = v.union(v.literal('off'), v.literal('attention'), v.literal('all'));
export const slackChannel = v.object({ id: v.string(), name: v.string(), private: v.boolean() });
const text = v.optional(v.string());
export const refs = v.object({ repo: text, pr: v.optional(v.number()), commit: text, issue: text, channel: text, messageId: text, threadId: text, commentId: text, author: text, project: text, deploymentId: text, url: text,
  sentryOrganization: text, sentryResolution: v.optional(v.boolean()),
});
export const capture = v.object({
  id: v.string(), sessionId: v.string(), kind: v.union(v.literal('start'), v.literal('tool'), v.literal('stop'), v.literal('end')),
  at: v.number(), tool: text, command: text, repo: text, branch: text, folder: text, content: text, destination: text,
  error: text, result: v.optional(result), refs,
});
export const action = v.object({
  id: v.string(), sessionId: v.string(), at: v.number(), app: v.union(provider, v.literal('other')),
  title: v.string(), type: v.string(), destination: v.string(), tool: v.string(), result,
  content: text, error: text, refs, reviewed: v.optional(v.boolean()), sentryOutcome: v.optional(sentryOutcome), reviewRequested: v.optional(v.boolean()),
});
export const evidence = v.object({
  provider, label: v.string(), value: v.string(), url: text, checkedAt: v.number(),
  signal: v.union(v.literal('confirms'), v.literal('opposes'), v.literal('pending'), v.literal('absent'), v.literal('unavailable')),
});
export const claim = v.object({
  id: v.string(), sessionId: v.string(), at: v.number(), actionId: text, type: claimType,
  text: v.string(), target: v.string(), expected: text, refs, verdict, reason: v.string(),
  evidence: v.array(evidence), history: v.array(v.object({ at: v.number(), verdict, reason: v.string() })),
  closedAt: v.optional(v.number()), reviewed: v.optional(v.boolean()),
});
export const settings = v.object({
  summaries: v.boolean(), quietStart: v.string(),
  quietEnd: v.string(), timeZone: text, slackUser: v.string(), slackRecipientName: text,
  captureRules: v.optional(v.record(v.string(), v.union(v.boolean(), captureMode))),
  slackChannel: v.optional(slackChannel), activityNotifications: v.optional(activityNotifications),
  // Retained for settings documents written before capture rules replaced Slack rules.
  alerts: v.optional(v.boolean()), notificationRules: v.optional(v.record(v.string(), v.boolean())),
  overrides: v.array(v.object({ pattern: v.string(), mode: v.union(v.literal('show'), v.literal('hide')) })),
});

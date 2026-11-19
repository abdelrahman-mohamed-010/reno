import { v } from 'convex/values';

export const workspaceId = v.optional(v.id('workspaces'));
export const folderStatus = v.union(v.literal('pending'), v.literal('linked'), v.literal('missing'), v.literal('conflict'));

export const provider = v.union(v.literal('slack'), v.literal('linear'), v.literal('github'), v.literal('vercel'), v.literal('sentry'));
export const sentryConnection = v.object({ organization: v.string(), region: v.union(v.literal('us'), v.literal('de')) });
export const githubInstallation = v.object({ id: v.number(), account: v.string(), type: v.string(), selection: v.union(v.literal('all'), v.literal('selected')) });
export const sentryOutcome = v.object({
  checkedAt: v.number(), events: v.number(), capped: v.boolean(), url: v.string(), latestAt: v.optional(v.number()),
  issueStatus: v.union(v.literal('resolved'), v.literal('unresolved'), v.literal('ignored'), v.literal('other')),
});
export const result = v.union(v.literal('ok'), v.literal('error'));
export const captureMode = v.union(v.literal('skip'), v.literal('record'), v.literal('attention'));
export const activityNotifications = v.union(v.literal('off'), v.literal('attention'), v.literal('all'));
export const slackChannel = v.object({ id: v.string(), name: v.string(), private: v.boolean() });
const text = v.optional(v.string());
export const refs = v.object({ repo: text, pr: v.optional(v.number()), commit: text, issue: text, channel: text, messageId: text, threadId: text, commentId: text, author: text, project: text, deploymentId: text, url: text, review: text,
  sentryOrganization: text, sentryResolution: v.optional(v.boolean()), created: v.optional(v.boolean()), commentEdited: v.optional(v.boolean()),
});
export const capture = v.object({
  id: v.string(), sessionId: v.string(), kind: v.union(v.literal('start'), v.literal('tool'), v.literal('stop'), v.literal('report'), v.literal('end')),
  at: v.number(), tool: text, command: text, repo: text, branch: text, folder: text, content: text, destination: text,
  error: text, result: v.optional(result), refs, agent: v.optional(v.literal('cursor')),
});
// Retired claims feature. Its rows stay valid until the 7-day retention removes them; nothing writes them now.
const legacyVerdict = v.union(v.literal('verified'), v.literal('pending'), v.literal('missing'), v.literal('failed'), v.literal('contradicted'), v.literal('unknown'));
const legacyClaimType = v.union(v.literal('pr_merged'), v.literal('ci_passed'), v.literal('deployed'), v.literal('slack_posted'), v.literal('issue_status'), v.literal('fixed'), v.literal('outcome'));
const legacyEvidence = v.object({
  provider, label: v.string(), value: v.string(), url: text, checkedAt: v.number(),
  signal: v.union(v.literal('confirms'), v.literal('opposes'), v.literal('pending'), v.literal('absent'), v.literal('unavailable')),
});
export const legacyClaim = v.object({
  id: v.string(), sessionId: v.string(), at: v.number(), actionId: text, type: legacyClaimType,
  text: v.string(), target: v.string(), expected: text, refs, verdict: legacyVerdict, reason: v.string(),
  evidence: v.array(legacyEvidence), history: v.array(v.object({ at: v.number(), verdict: legacyVerdict, reason: v.string() })),
  closedAt: v.optional(v.number()), reviewed: v.optional(v.boolean()),
});

export const claimState = v.union(v.literal('checking'), v.literal('true'), v.literal('partly'), v.literal('false'), v.literal('broke_later'), v.literal('cant_tell'));
export const action = v.object({
  id: v.string(), sessionId: v.string(), at: v.number(), app: v.union(provider, v.literal('other')),
  title: v.string(), type: v.string(), destination: v.string(), tool: v.string(), result,
  content: text, error: text, refs, reviewed: v.optional(v.boolean()), sentryOutcome: v.optional(sentryOutcome), reviewRequested: v.optional(v.boolean()),
  claimState: v.optional(claimState), claimAttention: v.optional(v.boolean()), claimCount: v.optional(v.number()), claimNote: text,
  slackNames: v.optional(v.object({ channel: text, people: v.array(v.object({ id: v.string(), name: v.string() })) })),
  undone: v.optional(v.object({ at: v.number(), note: text })),
  commentEdit: v.optional(v.object({ at: v.number(), body: v.string() })),
  agentEdit: v.optional(v.object({ revision: text, at: v.number(), tool: v.string(), sessionId: v.string(), original: text })),
  agent: v.optional(v.literal('cursor')),
});
export const claimCheck = v.object({
  name: v.string(),
  args: v.object({ repo: text, pr: v.optional(v.number()), issue: text, person: text, terms: v.optional(v.array(v.string())), what: text }),
  state: v.union(v.literal('pending'), v.literal('holds'), v.literal('fails'), v.literal('unavailable')),
  unavailable: v.optional(v.union(v.literal('not_connected'), v.literal('no_access'), v.literal('unsupported'), v.literal('not_linked'),
    v.literal('provider_error'), v.literal('timeout'), v.literal('limit'))),
  note: text, evidence: v.array(v.object({ label: v.string(), value: v.string(), url: text, at: v.number() })),
  runs: v.number(), strike: v.optional(v.boolean()), done: v.boolean(), nextAt: v.optional(v.number()),
  pinned: v.optional(v.object({ commit: text })),
});
export const claimFields = {
  id: v.string(), actionId: v.string(), sessionId: v.string(), at: v.number(),
  archivedAt: v.optional(v.number()),
  // audience: only set by a short-lived build that also checked the agent's final message. Not written any more.
  audience: v.optional(v.union(v.literal('others'), v.literal('you'))), quote: v.string(), meaning: v.string(),
  checks: v.array(claimCheck), state: claimState, verified: v.optional(v.boolean()), shareKey: v.string(),
  history: v.array(v.object({ at: v.number(), state: claimState })),
  generation: v.number(), job: v.optional(v.id('_scheduled_functions')), closedAt: v.optional(v.number()),
  correction: v.optional(v.object({ at: v.number(), url: text })),
};
export const settings = v.object({
  summaries: v.boolean(), quietStart: v.string(),
  quietEnd: v.string(), quietHoursEnabled: v.optional(v.boolean()), timeZone: text, slackUser: v.string(), slackRecipientName: text,
  captureRules: v.optional(v.record(v.string(), v.union(v.boolean(), captureMode))),
  slackChannel: v.optional(slackChannel), activityNotifications: v.optional(activityNotifications),
  claimChecks: v.optional(v.boolean()), urgentDuringQuiet: v.optional(v.boolean()),
  claimRule: v.optional(captureMode),
  // Retained for settings saved by a short-lived build with one rule per audience. claimMode reads `others` as a fallback.
  claimRules: v.optional(v.object({ others: v.optional(captureMode), you: v.optional(captureMode) })),
  // Retained for settings documents written before capture rules replaced Slack rules.
  alerts: v.optional(v.boolean()), notificationRules: v.optional(v.record(v.string(), v.boolean())),
  overrides: v.array(v.object({ pattern: v.string(), mode: v.union(v.literal('show'), v.literal('hide')) })),
});

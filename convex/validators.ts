import { v } from 'convex/values';
import { databases } from '../packages/core/database';
import { operationKinds, operationServices } from '../packages/core/operations';
import { secretTypes } from '../packages/core/secrets';

export const workspaceId = v.optional(v.id('workspaces'));
export const folderStatus = v.union(v.literal('pending'), v.literal('linked'), v.literal('missing'), v.literal('conflict'));

export const provider = v.union(v.literal('slack'), v.literal('linear'), v.literal('github'), v.literal('vercel'), v.literal('sentry'));
export const integrationProvider = v.union(provider, v.literal('email'));
// Slack: the person's own account, so Reno can delete or edit what the agent sent as them. See docs/slack-as-you.md.
export const slackAccountConnection = v.object({
  encryptedToken: v.string(), id: v.string(), name: v.optional(v.string()), scopes: v.array(v.string()),
  error: v.optional(v.string()), warning: v.optional(v.string()), correctionsAsYou: v.boolean(),
});
export const sentryConnection = v.object({ organization: v.string(), region: v.union(v.literal('us'), v.literal('de')) });
export const githubInstallation = v.object({ id: v.number(), account: v.string(), type: v.string(), selection: v.union(v.literal('all'), v.literal('selected')) });
export const sentryOutcome = v.object({
  checkedAt: v.number(), events: v.number(), capped: v.boolean(), url: v.string(), latestAt: v.optional(v.number()),
  issueStatus: v.union(v.literal('resolved'), v.literal('unresolved'), v.literal('ignored'), v.literal('other')),
});
export const result = v.union(v.literal('ok'), v.literal('error'));
// The agent an action names: Claude Code is the default and is never stored. See packages/core/agents.ts.
export const markedAgent = v.union(v.literal('cursor'), v.literal('codex'));
export const agent = v.union(v.literal('claude'), markedAgent);
// What a device's collector reports when it checks in: its version and the agents it set up.
export const collectorReport = v.object({ version: v.string(), agents: v.array(agent), at: v.number() });
export const captureMode = v.union(v.literal('skip'), v.literal('record'), v.literal('attention'));
export const activityNotifications = v.union(v.literal('off'), v.literal('attention'), v.literal('all'));
export const slackChannel = v.object({ id: v.string(), name: v.string(), private: v.boolean() });
const text = v.optional(v.string());
export const refs = v.object({ repo: text, pr: v.optional(v.number()), commit: text, issue: text, channel: text, messageId: text, threadId: text, commentId: text, author: text, project: text, deploymentId: text, url: text, review: text,
  sentryOrganization: text, sentryResolution: v.optional(v.boolean()), created: v.optional(v.boolean()), commentEdited: v.optional(v.boolean()),
  branch: text, parentId: text, reviewers: v.optional(v.array(v.string())),
  database: v.optional(v.union(...databases.map((name) => v.literal(name)))), target: text,
  environment: v.optional(v.union(v.literal('production'), v.literal('staging'))), destructive: v.optional(v.boolean()), change: text,
  // A money or production change: which service, and what it risks.
  service: v.optional(v.union(...operationServices.map((name) => v.literal(name)))), operation: v.optional(v.union(...operationKinds.map((name) => v.literal(name)))),
});
/** A kind of key found in what the agent sent to people (packages/core/secrets.ts). Never the key. */
export const secretType = v.union(...secretTypes.map((type) => v.literal(type)));
export const capture = v.object({
  id: v.string(), sessionId: v.string(), kind: v.union(v.literal('start'), v.literal('tool'), v.literal('stop'), v.literal('report'), v.literal('end')),
  at: v.number(), tool: text, command: text, repo: text, branch: text, folder: text, content: text, destination: text,
  error: text, result: v.optional(result), resultUnsure: v.optional(v.boolean()), refs, agent: v.optional(markedAgent),
  secretTypes: v.optional(v.array(secretType)),
});
// Retired claims feature. Its rows stay valid until the 14-day retention removes them; nothing writes them now.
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
/** Why a claim that didn't match stopped being a problem (`resolvedReasons` in packages/core/claims.ts). */
export const resolvedReason = v.union(v.literal('true_now'), v.literal('holding_again'), v.literal('fixed_in_edit'), v.literal('message_gone'), v.literal('marked_wrong'));
/**
 * The message as it is now, when Reno knows: still there, edited or deleted, by whom and when (`LiveState` in
 * packages/core). `actionId`: the captured action that changed it, such as the agent's own delete. `checkedAt`: when
 * Reno last looked at the provider. `note`: why Reno can't tell.
 */
export const liveState = v.object({
  state: v.union(v.literal('present'), v.literal('edited'), v.literal('deleted'), v.literal('unknown')),
  by: v.optional(v.union(v.literal('agent'), v.literal('reno'), v.literal('someone'))),
  at: v.number(), checkedAt: v.optional(v.number()), actionId: v.optional(v.string()), note: v.optional(v.string()),
});
/**
 * What one look at the provider found (inbox/lib/live.ts): still there, edited by someone since Reno last knew it (at
 * `editedAt`, with its text now), deleted, or "can't tell" and why. Never stored as is: it becomes the item's `live`.
 */
export const messageLook = v.union(
  v.object({ state: v.literal('present') }),
  v.object({ state: v.literal('edited'), editedAt: v.number(), text: v.optional(v.string()) }),
  v.object({ state: v.literal('deleted') }),
  v.object({ state: v.literal('unknown'), note: v.string() }),
);
export const action = v.object({
  id: v.string(), sessionId: v.string(), at: v.number(), app: v.union(provider, v.literal('database'), v.literal('operations'), v.literal('other')),
  title: v.string(), type: v.string(), destination: v.string(), tool: v.string(), result,
  content: text, error: text, refs, reviewed: v.optional(v.boolean()), sentryOutcome: v.optional(sentryOutcome), reviewRequested: v.optional(v.boolean()),
  claimState: v.optional(claimState), claimAttention: v.optional(v.boolean()), claimCount: v.optional(v.number()), claimNote: text,
  // When the call failed: Reno can't tell it was this write, the agent redid it, or GitHub showed it done (core write-checks.ts).
  resultUnsure: v.optional(v.boolean()), redoneBy: v.optional(v.object({ actionId: v.string(), at: v.number() })),
  githubConfirmed: v.optional(v.object({ at: v.number(), note: v.string() })),
  // Every claim alarm on the item resolved (true now, holding again, …): `claimState` keeps the "as said" verdict as history.
  claimResolved: v.optional(v.object({ at: v.number(), reason: resolvedReason })),
  // The AI was busy or unreachable: when the read is tried again, and why ("Google Gemini is busy right now").
  claimRetry: v.optional(v.object({ at: v.number(), reason: v.string() })),
  // `zones`: the time zones of the people it was for (the DM's other person, those @mentioned), when Slack shares them.
  slackNames: v.optional(v.object({ channel: text, people: v.array(v.object({ id: v.string(), name: v.string() })),
    zones: v.optional(v.array(v.object({ id: v.string(), name: v.string(), tz: v.string() }))) })),
  // Who undid it: you from the inbox, or a workflow's Undo step (`runId`). Rows from before this was recorded have neither.
  undone: v.optional(v.object({ at: v.number(), note: text, by: v.optional(v.union(v.literal('you'), v.literal('workflow'))), runId: text })),
  live: v.optional(liveState),
  // On the agent's own delete of a comment Reno captured: the item it deleted. That item's `live` points back here.
  deletes: v.optional(v.object({ actionId: v.string() })),
  commentEdit: v.optional(v.object({ at: v.number(), body: v.string() })),
  agentEdit: v.optional(v.object({ revision: text, at: v.number(), tool: v.string(), sessionId: v.string(), original: text })),
  agent: v.optional(markedAgent),
  // Set when a workflow marked the item as needing attention. Shown on the card as the reason.
  workflowFlag: v.optional(v.object({ workflowId: v.string(), name: v.string(), at: v.number() })),
  // Set when the person put the item in Needs attention themselves (inbox/items.ts flag).
  manualFlag: v.optional(v.object({ at: v.number() })),
  // The person's own note on the item. Never sent anywhere, except in a prompt they copy.
  note: v.optional(v.object({ text: v.string(), at: v.number() })),
  // Out of Needs attention until `until`, or sooner once its claim checks finish (`untilChecks`). `job` wakes it.
  snoozed: v.optional(v.object({ until: v.number(), untilChecks: v.optional(v.boolean()), job: v.optional(v.id('_scheduled_functions')) })),
  // Kinds of key the agent posted (packages/core/secrets.ts).
  secretTypes: v.optional(v.array(secretType)),
  // The same message posted again in one place (packages/core/repeats.ts): on the first copy, the count; on the others, the first.
  repeats: v.optional(v.object({ count: v.number(), lastAt: v.number(), clearedAt: v.optional(v.number()) })),
  repeatOf: v.optional(v.object({ actionId: v.string(), n: v.number() })),
});
export const claimCheck = v.object({
  name: v.string(),
  args: v.object({
    repo: text, pr: v.optional(v.number()), issue: text, person: text, terms: v.optional(v.array(v.string())), what: text,
    ref: text, path: text, count: v.optional(v.number()), commit: text, base: text, app: text, where: text, state: text,
    linkedBy: v.optional(v.union(v.literal('session'), v.literal('name'))),
  }),
  state: v.union(v.literal('pending'), v.literal('holds'), v.literal('fails'), v.literal('unavailable')),
  unavailable: v.optional(v.union(v.literal('not_connected'), v.literal('no_access'), v.literal('unsupported'), v.literal('not_linked'),
    v.literal('provider_error'), v.literal('timeout'), v.literal('limit'), v.literal('late'), v.literal('too_close'))),
  note: text, evidence: v.array(v.object({ label: v.string(), value: v.string(), url: text, at: v.number() })),
  runs: v.number(), strike: v.optional(v.boolean()), done: v.boolean(), nextAt: v.optional(v.number()),
  weak: v.optional(v.boolean()), firstLookAt: v.optional(v.number()),
  later: v.optional(v.object({ runs: v.number(), heldAt: v.optional(v.number()), since: v.optional(v.number()), from: v.optional(v.number()) })),
  pinned: v.optional(v.object({ commit: text })),
});
/** One run's result for a check, as `runCheck` returns it (`CheckResult` in packages/core/claims.ts). */
export const checkResult = v.object({
  state: v.union(v.literal('pending'), v.literal('holds'), v.literal('fails'), v.literal('unavailable')),
  unavailable: claimCheck.fields.unavailable, note: v.optional(v.string()), evidence: claimCheck.fields.evidence, pinned: claimCheck.fields.pinned,
  weak: v.optional(v.boolean()), changedAt: v.optional(v.number()), changed: v.optional(v.string()), since: v.optional(v.number()),
});
// `by: 'someone'`: edited or deleted outside Reno and the agent (`ClaimResolution` in packages/core/claims.ts).
export const statementResolution = v.object({ at: v.number(), reason: resolvedReason, since: v.optional(v.number()), by: v.optional(v.literal('someone')) });
export const claimFields = {
  id: v.string(), actionId: v.string(), sessionId: v.string(), at: v.number(),
  archivedAt: v.optional(v.number()),
  // audience: only set by a short-lived build that also checked the agent's final message. Not written any more.
  audience: v.optional(v.union(v.literal('others'), v.literal('you'))), quote: v.string(), meaning: v.string(),
  checks: v.array(claimCheck), state: claimState, verified: v.optional(v.boolean()), shareKey: v.string(),
  history: v.array(v.object({ at: v.number(), state: claimState })),
  generation: v.number(), job: v.optional(v.id('_scheduled_functions')), closedAt: v.optional(v.number()),
  correction: v.optional(v.object({ at: v.number(), url: text })),
  // A workflow asked Reno to check again. The result goes back to that workflow and starts no other workflow.
  recheckedBy: v.optional(v.literal('workflow')),
  // A statement that didn't match and no longer needs attention, and why. `state` stays the "as said" verdict.
  resolved: v.optional(statementResolution),
};
/** "Was Reno right?" on a claim that didn't match. No message text: the check, the verdict and the answer. */
export const feedbackReason = v.union(v.literal('too_late'), v.literal('wrong_subject'), v.literal('not_a_claim'), v.literal('was_true'));
/** A Slack DM or channel a workflow sends to (`slackTarget` in packages/core/workflows/nodes.ts checks the details). */
export const slackDestination = v.object({ kind: v.union(v.literal('dm'), v.literal('channel')), id: v.string(), name: v.string(), team: v.optional(v.string()) });
export const preferences = {
  timeFormat: v.optional(v.union(v.literal('system'), v.literal('24h'), v.literal('12h'))),
  dateFormat: v.optional(v.union(v.literal('system'), v.literal('month'), v.literal('day'), v.literal('iso'))),
  weekStart: v.optional(v.union(v.literal('system'), v.literal('monday'), v.literal('sunday'))),
  startPage: v.optional(v.union(v.literal('attention'), v.literal('all'))),
  afterReview: v.optional(v.union(v.literal('next'), v.literal('stay'))),
  shortcuts: v.optional(v.boolean()),
  groupBy: v.optional(v.union(v.literal('day'), v.literal('session'), v.literal('repo'))),
  density: v.optional(v.union(v.literal('comfortable'), v.literal('compact'))),
};

export const settings = v.object({
  summaries: v.boolean(), quietStart: v.string(),
  quietEnd: v.string(), quietHoursEnabled: v.optional(v.boolean()), timeZone: text, slackUser: v.string(), slackRecipientName: text,
  captureRules: v.optional(v.record(v.string(), v.union(v.boolean(), captureMode))),
  slackChannel: v.optional(slackChannel), activityNotifications: v.optional(activityNotifications),
  claimChecks: v.optional(v.boolean()), urgentDuringQuiet: v.optional(v.boolean()),
  claimRule: v.optional(captureMode),
  // True once the notification settings in this document became workflows. The migration clears them.
  workflowsMigrated: v.optional(v.boolean()),
  // Workflow settings: pause every workflow, turn off steps that undo or post corrections, and where Slack steps send
  // unless they say otherwise.
  workflowsPaused: v.optional(v.boolean()),
  workflowChangesOff: v.optional(v.boolean()),
  workflowSlack: v.optional(slackDestination),
  // Retained for settings saved by a short-lived build with one rule per audience. claimMode reads `others` as a fallback.
  claimRules: v.optional(v.object({ others: v.optional(captureMode), you: v.optional(captureMode) })),
  // Retained for settings documents written before capture rules replaced Slack rules.
  alerts: v.optional(v.boolean()), notificationRules: v.optional(v.record(v.string(), v.boolean())),
  overrides: v.array(v.object({ pattern: v.string(), mode: v.union(v.literal('show'), v.literal('hide')) })),
  redactions: v.optional(v.array(v.object({
    pattern: v.string(),
    mode: v.union(v.literal('prefix'), v.literal('exact')),
    label: v.optional(v.string()),
  }))),
});

// ---------------------------------------------------------------------------------------------
// Workflows. The definition's shape is checked here; every node's settings are checked with zod in
// packages/core/workflows, which the editor and the runner share.

export const workflowDefinition = v.object({
  version: v.literal(1),
  nodes: v.array(v.object({
    id: v.string(), type: v.string(), position: v.object({ x: v.number(), y: v.number() }), name: v.optional(v.string()), settings: v.any(),
  })),
  edges: v.array(v.object({ id: v.string(), source: v.string(), sourceHandle: v.string(), target: v.string() })),
  notes: v.optional(v.array(v.object({
    id: v.string(), position: v.object({ x: v.number(), y: v.number() }), size: v.object({ width: v.number(), height: v.number() }), text: v.string(),
  }))),
});
export const workflowEvent = v.union(
  v.object({ type: v.literal('action'), actionId: v.string() }),
  v.object({ type: v.literal('claim'), actionId: v.string(), claimId: v.string(), state: claimState, topic: v.string() }),
  v.object({ type: v.literal('sentry'), actionId: v.string() }),
  v.object({ type: v.literal('session'), sessionId: v.string() }),
  v.object({ type: v.literal('schedule'), at: v.number(), since: v.number() }),
);
export const runStatus = v.union(v.literal('running'), v.literal('succeeded'), v.literal('failed'), v.literal('canceled'), v.literal('skipped'));
const changeKind = v.union(v.literal('undo'), v.literal('correction'));
/**
 * Something a run is waiting on you for: a change during its cancel window (you can cancel it), or an "Ask me first"
 * question (you can approve or decline). `until` is when the window ends or the question expires.
 */
export const pendingChange = v.object({
  nodeId: v.string(), kind: v.union(changeKind, v.literal('approval')), label: v.string(), until: v.number(),
  /** The item it's about, so its card can show it. Absent for runs without one, such as a digest. */
  actionId: v.optional(v.string()),
  state: v.union(v.literal('waiting'), v.literal('running')),
});
/** A change a workflow made, kept in its run history with a way to reverse it where the provider allows. */
export const changeMade = v.object({
  nodeId: v.string(), kind: changeKind, label: v.string(), at: v.number(), actionId: v.string(), url: v.optional(v.string()),
  restore: v.optional(v.union(
    v.object({ kind: v.literal('reopen_pr'), repo: v.string(), pr: v.number(), done: v.optional(v.number()) }),
    v.object({ kind: v.literal('linear_trash'), issue: v.string() }),
    v.object({ kind: v.literal('copy'), text: v.string() }),
  )),
});

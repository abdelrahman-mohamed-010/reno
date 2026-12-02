// Every workflow node type: its settings (zod), ports, what it needs from the event, and what it may change.
// The editor, the backend validator and the runner all read this. See docs/workflows-plan.md.
//
// Settings schemas describe a draft's shape: they accept "not chosen yet" (an empty list, no Slack destination), so
// unfinished work autosaves. What a workflow needs before it can be turned on is checked in check.ts.
import { z } from 'zod';
import { agents } from '../agents';
import { captureGroups, type CaptureRule } from '../capture-rules';
import { checkNames, type ClaimState } from '../claims';
import { providers } from '../providers';
import { githubReviewerPattern, githubTeamPattern } from './webhook';

export const workflowApps = [...providers, 'database', 'operations', 'other'] as const;
export const workflowApp = z.enum(workflowApps);
export type WorkflowApp = z.infer<typeof workflowApp>;

const categoryKeys = captureGroups.flatMap(({ rules }) => rules.map(([key]) => key)) as [CaptureRule, ...CaptureRule[]];
export const workflowCategory = z.enum(categoryKeys);
export const workflowAgent = z.enum(agents);
export type WorkflowAgent = z.infer<typeof workflowAgent>;
export const workflowClaimState = z.enum(['checking', 'true', 'partly', 'false', 'broke_later', 'cant_tell'] satisfies ClaimState[]);
export const repositoryName = z.string().trim().min(3).max(160).regex(/^[\w.-]+\/[\w.-]+$/, 'Use owner/name, like acme/web.');
export const organizationName = z.string().trim().min(1).max(100).regex(/^[\w.-]+$/, 'Use the name in the URL, like acme.');
/** A branch name, where * stands for any text: release/* */
export const branchPattern = z.string().trim().min(1).max(160).regex(/^[\w./*-]+$/, 'Use a branch name like main or release/*.');
export const textPhrase = z.string().trim().min(1).max(80);
/** A Slack channel or person picked in the editor, saved with its name and its Slack workspace. */
const slackEntry = (id: RegExp) => z.object({ id: z.string().regex(id), name: z.string().trim().min(1).max(100), team: z.string().max(40).optional() });
export const slackChannelEntry = slackEntry(/^[CG][A-Z0-9]{5,29}$/);
export const slackPersonEntry = slackEntry(/^[UW][A-Z0-9]{5,29}$/);
export type SlackEntry = z.infer<typeof slackChannelEntry>;
const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

// ---------------------------------------------------------------------------------------------
// Conditions (If and Filter): plain rules about the item, its claim and the time. No expressions.

const listOp = z.enum(['is', 'is_not']);
const listRule = <F extends string, V extends z.ZodType>(field: F, value: V, max: number) =>
  z.object({ field: z.literal(field), op: listOp, values: z.array(value).max(max) });
const flagRule = <F extends string>(field: F) => z.object({ field: z.literal(field), op: listOp });

export const conditionRule = z.discriminatedUnion('field', [
  listRule('app', workflowApp, workflowApps.length),
  listRule('category', workflowCategory, categoryKeys.length),
  listRule('result', z.enum(['ok', 'error']), 2),
  listRule('agent', workflowAgent, agents.length),
  listRule('repository', repositoryName, 20),
  listRule('organization', organizationName, 20),
  /** The branch a push went to. */
  listRule('branch', branchPattern, 20),
  listRule('slack_channel', slackChannelEntry, 20),
  /** People the agent @mentioned in a Slack message. */
  listRule('slack_mention', slackPersonEntry, 20),
  /** Words or phrases in what the agent wrote: a message, comment, pull request or database statement. */
  listRule('text', textPhrase, 20),
  listRule('claim_state', workflowClaimState, 6),
  listRule('failed_check', z.enum(checkNames), checkNames.length),
  flagRule('needs_attention'),
  /** Whether you marked the item reviewed: "only if I haven't looked at it yet". */
  flagRule('reviewed'),
  /** Whether a Slack message went to a direct message rather than a channel. */
  flagRule('slack_dm'),
  /** Whether it was night (10 PM to 7 AM) where someone the Slack message was for is: its DM's other person or those @mentioned. */
  flagRule('their_night'),
  flagRule('quiet_hours'),
]);
export type ConditionRule = z.infer<typeof conditionRule>;
export type ConditionField = ConditionRule['field'];
export const condition = z.object({ match: z.enum(['all', 'any']), rules: z.array(conditionRule).max(10) });
export type Condition = z.infer<typeof condition>;

// ---------------------------------------------------------------------------------------------
// Settings per node type

export const slackTarget = z.object({
  kind: z.enum(['dm', 'channel']),
  id: z.string().regex(/^[CGUW][A-Z0-9]{5,29}$/),
  name: z.string().trim().min(1).max(100),
  /** The Slack workspace the ID belongs to, so a reconnect to another Slack workspace is caught. */
  team: z.string().max(40).optional(),
});
export type SlackTarget = z.infer<typeof slackTarget>;

const delivery = {
  /** During quiet hours, wait until they end, or send anyway. */
  quietHours: z.enum(['wait', 'send']).default('wait'),
  /** Your headline or custom intro above Reno's message, with fields such as {repository} or {branch} (workflows/message.ts). */
  note: z.string().max(1000).default(''),
  /** Detailed: Reno's whole message (evidence, correction, summary). Short: one line and the link. */
  format: z.enum(['detailed', 'short']).default('detailed'),
};

const githubReviewer = z.string().trim().min(1).max(39).regex(githubReviewerPattern, 'Use a GitHub username, like octocat.');
const githubTeamSlug = z.string().trim().min(1).max(100).regex(githubTeamPattern, 'Use a GitHub team slug, like security-team.');

export const nodeSettings = {
  'trigger.action': z.object({
    apps: z.array(workflowApp).max(workflowApps.length).default([]),
    categories: z.array(workflowCategory).max(categoryKeys.length).default([]),
    agents: z.array(workflowAgent).max(agents.length).default([]),
  }),
  'trigger.write_failed': z.object({ apps: z.array(workflowApp).max(workflowApps.length).default([]) }),
  'trigger.claim_false': z.object({ alsoWhenItBreaks: z.boolean().default(true) }),
  'trigger.claim_broke': z.object({}),
  'trigger.claim_unsure': z.object({ states: z.array(z.enum(['partly', 'cant_tell'])).max(2).default(['partly', 'cant_tell']) }),
  'trigger.sentry_returned': z.object({}),
  'trigger.session_ended': z.object({}),
  'trigger.schedule': z.object({
    frequency: z.enum(['daily', 'weekdays', 'weekly']).default('daily'),
    /** For weekly schedules: 0 is Sunday. */
    day: z.number().int().min(0).max(6).default(1),
    time: z.string().regex(clock, 'Use HH:MM.').default('09:00'),
    timeZone: z.string().min(1).max(64).default('UTC'),
  }),
  'logic.if': z.object({ condition: condition.prefault({ match: 'all', rules: [] }) }),
  'logic.filter': z.object({ condition: condition.prefault({ match: 'all', rules: [] }) }),
  'logic.wait': z.object({
    amount: z.number().int().min(1).max(10_080).default(1),
    unit: z.enum(['minutes', 'hours', 'days']).default('hours'),
  }),
  'logic.once': z.object({
    /** What counts as the same: the whole workflow, or the item's repository, app, or the item itself. */
    per: z.enum(['workflow', 'repository', 'app', 'item']).default('repository'),
    amount: z.number().int().min(1).max(10_080).default(1),
    unit: z.enum(['minutes', 'hours', 'days']).default('hours'),
  }),
  'logic.approval': z.object({
    /** What you're asked, such as "Delete this comment?". Empty uses a question from the workflow's name. */
    question: z.string().max(200).default(''),
    /** How long Reno waits for an answer before taking "No answer". */
    hours: z.number().int().min(1).max(168).default(24),
  }),
  'logic.stop': z.object({
    /** Ends only this branch, or the whole run, including steps still waiting on other branches. */
    scope: z.enum(['branch', 'run']).default('branch'),
    /** Why, shown in the run history. */
    reason: z.string().max(140).default(''),
  }),
  'ev.ci': z.object({ waitForResult: z.boolean().default(true) }),
  'ev.pull_request': z.object({}),
  'ev.branch': z.object({}),
  'ev.sentry': z.object({
    threshold: z.number().int().min(0).max(100_000).default(0),
    window: z.enum(['since_item', 'last_hour', 'last_day']).default('since_item'),
  }),
  'act.slack': z.object({ to: slackTarget.nullable().default(null), inThread: z.boolean().default(true), ...delivery }),
  'act.email': z.object(delivery),
  'act.webhook': z.object({
    /** Public HTTPS URL to POST a signed JSON payload to. */
    url: z.string().trim().max(500).default(''),
    /** Optional HMAC-SHA256 signing secret (sent as X-Reno-Signature-256: t=...,v1=...). */
    signingSecret: z.string().max(200).default(''),
    /** Optional custom message with template fields, sent as `message` in the JSON payload. */
    note: z.string().max(1000).default(''),
    /** Detailed includes full session/digest actions and evidence; short sends compact metadata. */
    format: z.enum(['detailed', 'short']).default('detailed'),
  }),
  'act.comment': z.object({
    /** Where to post: auto picks the event's GitHub PR/issue or Linear issue (or both on a session). */
    target: z.enum(['auto', 'github', 'linear', 'both']).default('auto'),
    /** Custom comment or header above Reno's structured summary, with template fields. */
    note: z.string().max(2000).default(''),
    /** Append Reno's structured markdown summary (timeline, claim evidence, or action summary). */
    includeSummary: z.boolean().default(true),
  }),
  'act.github_request_review': z.object({
    /** GitHub usernames to request review from (without leading @). */
    reviewers: z.array(githubReviewer).max(15).default([]),
    /** GitHub team slugs in the repo's org (without org/ prefix). */
    teamReviewers: z.array(githubTeamSlug).max(15).default([]),
    /** Also match changed PR files against the repository's CODEOWNERS file. */
    useCodeowners: z.boolean().default(false),
  }),
  'act.github_draft_pr': z.object({
    /** Optional PR comment explaining why Reno converted the pull request to a draft. */
    note: z.string().max(1000).default(''),
  }),
  'act.mark': z.object({ as: z.enum(['attention', 'reviewed']).default('attention') }),
  'act.undo': z.object({
    comments: z.boolean().default(true),
    pullRequests: z.boolean().default(false),
    issues: z.boolean().default(false),
    /** Messages the agent sent as you. Needs your Slack account (a user token) on the Slack connection. */
    slackMessages: z.boolean().default(false),
    cancelMinutes: z.number().int().min(2).max(60).default(10),
    /** The person confirmed they want Reno to delete or close things on its own. */
    optIn: z.boolean().default(false),
  }),
  'act.correction': z.object({
    cancelMinutes: z.number().int().min(2).max(60).default(5),
    optIn: z.boolean().default(false),
  }),
  'act.recheck': z.object({}),
} as const;

export type NodeType = keyof typeof nodeSettings;
export const nodeTypes = Object.keys(nodeSettings) as [NodeType, ...NodeType[]];
export type NodeSettings<T extends NodeType = NodeType> = z.output<typeof nodeSettings[T]>;
export const isNodeType = (value: string): value is NodeType => Object.hasOwn(nodeSettings, value);

// ---------------------------------------------------------------------------------------------
// What each node type is

export type NodeCategory = 'trigger' | 'logic' | 'evidence' | 'action';
/** What an event carries for later steps: the captured item, the claim about it, and the session they belong to. */
export type EventSubject = 'item' | 'claim' | 'session';
export type EventType = 'action' | 'claim' | 'sentry' | 'session' | 'schedule';
/** safe: changes only Reno. outward: posts where other people see it. destructive: deletes or closes something. */
export type NodeRisk = 'safe' | 'outward' | 'destructive';
export type Port = { id: string; label: string; tone?: 'ok' | 'bad' | 'mute' };
/** A connection the node needs. `email` is a server feature (Resend), not an integration. */
export type NodeRequirement = 'slack' | 'github' | 'sentry' | 'email' | 'undo' | 'comment';

export type NodeSpec = {
  category: NodeCategory;
  outputs: Port[];
  /** Triggers: the event that starts the workflow and what it carries. */
  event?: EventType;
  provides?: EventSubject[];
  /** Steps: what the event must carry for this step to work. */
  needs?: EventSubject;
  requires?: NodeRequirement;
  risk: NodeRisk;
  /** How the backend runs it: a database change, a call to a provider, or a pause. */
  runs: 'mutation' | 'action' | 'sleep' | 'none';
};

const next: Port[] = [{ id: 'main', label: 'Next' }];
const unknown: Port = { id: 'unknown', label: 'Can’t tell', tone: 'mute' };
const trigger = (event: EventType, provides: EventSubject[]): NodeSpec =>
  ({ category: 'trigger', outputs: next, event, provides, risk: 'safe', runs: 'none' });

export const nodeSpecs: Record<NodeType, NodeSpec> = {
  'trigger.action': trigger('action', ['item', 'session']),
  'trigger.write_failed': trigger('action', ['item', 'session']),
  'trigger.claim_false': trigger('claim', ['item', 'claim', 'session']),
  'trigger.claim_broke': trigger('claim', ['item', 'claim', 'session']),
  'trigger.claim_unsure': trigger('claim', ['item', 'claim', 'session']),
  'trigger.sentry_returned': trigger('sentry', ['item', 'session']),
  'trigger.session_ended': trigger('session', ['session']),
  'trigger.schedule': trigger('schedule', []),
  'logic.if': { category: 'logic', outputs: [{ id: 'true', label: 'Yes', tone: 'ok' }, { id: 'false', label: 'No', tone: 'mute' }], risk: 'safe', runs: 'mutation' },
  'logic.filter': { category: 'logic', outputs: next, risk: 'safe', runs: 'mutation' },
  'logic.wait': { category: 'logic', outputs: next, risk: 'safe', runs: 'sleep' },
  'logic.once': {
    category: 'logic', risk: 'safe', runs: 'mutation',
    outputs: [{ id: 'first', label: 'First time', tone: 'ok' }, { id: 'repeat', label: 'Again', tone: 'mute' }],
  },
  'logic.approval': {
    category: 'logic', risk: 'safe', runs: 'mutation',
    outputs: [{ id: 'approved', label: 'Approved', tone: 'ok' }, { id: 'declined', label: 'Declined', tone: 'bad' }, { id: 'expired', label: 'No answer', tone: 'mute' }],
  },
  // No outputs: nothing can come after it.
  'logic.stop': { category: 'logic', outputs: [], risk: 'safe', runs: 'mutation' },
  'ev.ci': {
    category: 'evidence', needs: 'item', requires: 'github', risk: 'safe', runs: 'action',
    outputs: [{ id: 'passed', label: 'Passed', tone: 'ok' }, { id: 'failed', label: 'Failed', tone: 'bad' }, unknown],
  },
  'ev.pull_request': {
    category: 'evidence', needs: 'item', requires: 'github', risk: 'safe', runs: 'action',
    outputs: [{ id: 'open', label: 'Open' }, { id: 'merged', label: 'Merged', tone: 'ok' }, { id: 'closed', label: 'Closed', tone: 'bad' }, unknown],
  },
  'ev.branch': {
    // The branch the agent worked on in the session. Every captured action belongs to one.
    category: 'evidence', needs: 'session', requires: 'github', risk: 'safe', runs: 'action',
    outputs: [{ id: 'merged', label: 'All merged', tone: 'ok' }, { id: 'unmerged', label: 'Unmerged', tone: 'bad' }, unknown],
  },
  'ev.sentry': {
    category: 'evidence', needs: 'item', requires: 'sentry', risk: 'safe', runs: 'action',
    outputs: [{ id: 'above', label: 'More', tone: 'bad' }, { id: 'within', label: 'Fewer', tone: 'ok' }, unknown],
  },
  'act.slack': { category: 'action', outputs: next, requires: 'slack', risk: 'safe', runs: 'action' },
  'act.email': { category: 'action', outputs: next, requires: 'email', risk: 'safe', runs: 'action' },
  'act.webhook': { category: 'action', outputs: next, risk: 'safe', runs: 'action' },
  'act.comment': { category: 'action', outputs: next, needs: 'session', requires: 'comment', risk: 'outward', runs: 'action' },
  'act.github_request_review': { category: 'action', outputs: next, needs: 'session', requires: 'github', risk: 'outward', runs: 'action' },
  'act.github_draft_pr': { category: 'action', outputs: next, needs: 'session', requires: 'github', risk: 'outward', runs: 'action' },
  'act.mark': { category: 'action', outputs: next, needs: 'item', risk: 'safe', runs: 'mutation' },
  'act.undo': { category: 'action', outputs: next, needs: 'claim', requires: 'undo', risk: 'destructive', runs: 'action' },
  'act.correction': { category: 'action', outputs: next, needs: 'claim', risk: 'outward', runs: 'action' },
  'act.recheck': {
    category: 'action', needs: 'claim', risk: 'safe', runs: 'action',
    outputs: [{ id: 'changed', label: 'Changed', tone: 'ok' }, { id: 'same', label: 'Same' }, { id: 'unknown', label: 'Still checking', tone: 'mute' }],
  },
};

export const isTrigger = (type: NodeType) => nodeSpecs[type].category === 'trigger';
/** Claim auto-fix steps (Undo, Correction): confirmed false claims only, opt-in, cancel window, rate-limited. */
export const isSensitive = (type: NodeType) => nodeSpecs[type].risk !== 'safe' && nodeSpecs[type].needs === 'claim';
/** Default settings for a new node of this type. */
export const defaultNodeSettings = <T extends NodeType>(type: T): NodeSettings<T> => nodeSettings[type].parse({}) as NodeSettings<T>;

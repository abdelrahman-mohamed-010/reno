import type { Capture, Refs } from './capture-schema';
import type { Agent, MarkedAgent } from './agents';
import { shellWrite } from './shell';
import { githubToolAction } from './github-tools';
export * from './agents';
import type { FolderStatus } from './folders';
import type { CaptureMode, CaptureRules } from './capture-rules';
import type { ClaimState, ResolvedReason } from './claims';
import { commentOperation, linearReviewComment, linearReviewSubmission, linearReviewTitle } from './comments';
import { attentionReason, type ActivityNotifications, type SlackChannel } from './notifications';
import { sentryToolOperation, type SentryConnection, type SentryOutcome } from './sentry';
import { emojiText, type SlackAccount } from './slack';
import { reviewRequestTitle } from './write-checks';
import { secretFormats, type SecretType } from './secrets';
import { applyRedactionRules, type RedactionRule } from './redaction';
export type { Capture, Refs } from './capture-schema';
export * from './write-checks';
export * from './secrets';
export * from './redaction';
export * from './repeats';
export { shellWrite, shellWrites, type ShellWrite } from './shell';
export { actionCaptureRule, isCaptureRule, captureEnabled, captureGroups, captureMode, type CaptureMode } from './capture-rules';
export * from './notifications';
export { commentOperation, commentLocation, editableComment, githubCommentLocation, linearReviewComment, linearReviewLocation, type CommentSource } from './comments';
export * from './undo';
export { sentryIssueId, sentryIssueLocation, type SentryConnection, type SentryOutcome } from './sentry';
export * from './claims';
import { providers, type IntegrationProvider, type Provider } from './providers';
export { integrationNames, integrationProviders, providers, providerNames, type IntegrationProvider, type Provider } from './providers';
export * from './workflows/index';
export * from './database';
export * from './operations';
export * from './slack';
export * from './ai';
import { databaseNames, databaseType, mcpDatabase } from './database';
import { operationServiceNames, operationType } from './operations';

/**
 * A captured message as it is now: still there, edited or deleted, by whom (`agent`, `reno` or `someone`) and when.
 * `at`: when it was edited (the provider's time) or deleted (the agent's or Reno's delete, or when Reno saw it gone);
 * for `present` and `unknown`, when Reno looked. `actionId`: the captured action that changed it, such as the agent's
 * delete. `checkedAt`: when Reno last looked. `note`: why Reno can't tell (`unknown`), in words that say how to fix it.
 */
export type LiveState = {
  state: 'present' | 'edited' | 'deleted' | 'unknown'; by?: 'agent' | 'reno' | 'someone'; at: number; checkedAt?: number; actionId?: string;
  note?: string;
};

export type ActionData = {
  app: Provider | 'database' | 'operations' | 'other';
  title: string;
  type: string;
  destination: string;
};
export type Action = ActionData & {
  id: string; sessionId: string; at: number; tool: string; result: 'ok' | 'error';
  content?: string; error?: string; refs: Refs; reviewed?: boolean;
  sentryOutcome?: SentryOutcome; reviewRequested?: boolean;
  claimState?: ClaimState; claimAttention?: boolean; claimCount?: number; claimNote?: string;
  /** Every claim alarm on the item resolved: when and why. `claimState` stays the "as said" verdict, as history. */
  claimResolved?: { at: number; reason: ResolvedReason };
  slackNames?: SlackNames;
  /** Who undid it and when: you from the inbox, or a workflow's Undo step (`runId`). Older rows have neither. */
  undone?: { at: number; note?: string; by?: 'you' | 'workflow'; runId?: string };
  /** The message as it is now, when Reno knows: deleted by the agent, for example. */
  live?: LiveState;
  /** On the agent's own delete of a captured comment: the item whose comment it deleted. */
  deletes?: { actionId: string };
  /** The call failed, but not necessarily this write: a later command in the same call may have (write-checks.ts). */
  resultUnsure?: boolean;
  /** The agent did this failed write again, and it worked: that item, and when. */
  redoneBy?: { actionId: string; at: number };
  /** For a write Reno couldn't tell about: what GitHub showed when Reno looked (`at`), so it counts as done. */
  githubConfirmed?: { at: number; note: string };
  commentEdit?: { at: number; body: string };
  agentEdit?: { revision?: string; at: number; tool: string; sessionId: string; original?: string };
  agent?: MarkedAgent;
  /** Set when a workflow put the item in Needs attention, naming the workflow as the reason. */
  workflowFlag?: { workflowId: string; name: string; at: number };
  /** Set when the person put the item in Needs attention themselves. Reviewing it takes it out, like any reason. */
  manualFlag?: { at: number };
  /** The person's own note on the item, in Markdown. */
  note?: { text: string; at: number };
  /** Reading the claims waits for the AI: when it's tried again, and why. */
  claimRetry?: { at: number; reason: string };
  /** Out of Needs attention until then, or until its claim checks finish. */
  snoozed?: { until: number; untilChecks?: boolean };
  /** Kinds of key found in what the agent sent to people (secrets.ts). Never the key itself. */
  secretTypes?: SecretType[];
  /**
   * On the first of several identical messages the agent posted in one place (repeats.ts): how many in all, when the
   * last came, and when Reno deleted the extra copies (`clearedAt`).
   */
  repeats?: { count: number; lastAt: number; clearedAt?: number };
  /** On a later identical copy: the first one, and which copy this is (2 for the second). */
  repeatOf?: { actionId: string; n: number };
};

/**
 * Readable names for a Slack message's IDs: its conversation, the people it @mentioned, and the time zones of the people
 * it was for (the DM's other person and those @mentioned), when Slack shares them.
 */
export type SlackNames = { channel?: string; people: { id: string; name: string }[]; zones?: { id: string; name: string; tz: string }[] };

/** The longest note on an item. */
export const noteLimit = 4_000;
export type ClaimRules = { others?: CaptureMode; you?: CaptureMode };
export type Session = {
  id: string; repo?: string; branch?: string; folder?: string; machineLabel?: string; startedAt: number; endedAt?: number;
};
/** What a session is called: its branch, else its repository or folder. */
export const sessionLabel = (session?: Pick<Session, 'branch' | 'repo' | 'folder'>) =>
  session?.branch || session?.repo?.split('/').at(-1) || session?.folder || 'Claude Code';
/** The letter on a session's badge, without a fix/ or feat/ prefix. */
export const glyph = (session?: Pick<Session, 'branch' | 'repo' | 'folder'>) => sessionLabel(session).replace(/^(?:fix|feat|chore)[/-]/, '').charAt(0).toUpperCase();
/** A device the collector reported from: its version and the agents it set up, the last time it checked in. */
export type CollectorReport = { version: string; agents: Agent[]; at: number };
export type Machine = {
  id: string; label: string; createdAt: number; lastSeenAt?: number; revokedAt?: number; folderRouting?: boolean;
  /** Absent for collectors older than 0.9.5, which don't report. */
  collector?: CollectorReport;
};
export type WorkspaceOption = { id: string; name: string; logo?: string };
export type LinkedFolder = { id: string; machineId: string; path: string; status: FolderStatus; checkedAt?: number };
export type Integration = {
  provider: IntegrationProvider; connected: boolean; lastSyncAt?: number; error?: string; sentry?: SentryConnection; warning?: string;
  githubApp?: { installations: { account: string; type: string; selection: 'all' | 'selected' }[] };
  /** Slack: the connected Slack workspace, so a workflow's Slack destination can be matched to it. */
  team?: string;
  /** Email: the address workflow emails come from. */
  sender?: string;
  /** Slack: the person's own account, when they added a user token so Reno can act as them. */
  slackAccount?: SlackAccount;
};
export type SlackMember = { id: string; name: string; handle?: string };
export type SlackDirectoryPage = { members: SlackMember[]; nextCursor: string; me?: SlackMember; team?: string };
export type Settings = {
  quietStart: string; quietEnd: string; quietHoursEnabled?: boolean; timeZone?: string; captureRules?: CaptureRules;
  claimChecks?: boolean; claimRule?: CaptureMode; claimRules?: ClaimRules;
  overrides: { pattern: string; mode: 'show' | 'hide' }[];
  /** The workspace's own secret formats (a prefix or exact text), hidden on the server like the built-in ones. */
  redactions?: RedactionRule[];
  /** True once the notification settings below became workflows (see workflows/migration.ts). */
  workflowsMigrated?: boolean;
  /** Automation settings: no workflow starts while paused. */
  workflowsPaused?: boolean;
  /** Steps that undo or post corrections skip while this is on. */
  workflowChangesOff?: boolean;
  /** Where Slack steps send unless they say otherwise: filled into templates and new steps. */
  workflowSlack?: { kind: 'dm' | 'channel'; id: string; name: string; team?: string };
  // Notification settings from before workflows. Only the migration reads them; it clears them as it converts them.
  summaries: boolean; slackUser: string; slackRecipientName?: string; slackChannel?: SlackChannel;
  activityNotifications?: ActivityNotifications; urgentDuringQuiet?: boolean;
};
export const defaultSettings: Settings = {
  summaries: false, quietStart: '', quietEnd: '', slackUser: '', overrides: [], workflowsMigrated: true,
};
/** How the app looks and behaves for one person, in every workspace and on every device. */
export type Preferences = {
  /** 24-hour (14:05), 12-hour (2:05 PM), or whatever the browser's language uses. */
  timeFormat: 'system' | '24h' | '12h';
  /** "Nov 23", "23 Nov", "2026-11-23", or the browser's language. */
  dateFormat: 'system' | 'month' | 'day' | 'iso';
  weekStart: 'system' | 'monday' | 'sunday';
  /** The page Reno opens on. */
  startPage: 'attention' | 'all';
  /** After E or Mark reviewed: open the next item to review, or stay. */
  afterReview: 'next' | 'stay';
  /** J, K, E and the other one-key shortcuts. Ctrl+K and Esc always work. */
  shortcuts: boolean;
  groupBy: 'day' | 'session' | 'repo';
  /** Two-line rows with a preview, or one-line rows (40px instead of 64px). */
  density: 'comfortable' | 'compact';
};
export const defaultPreferences: Preferences = {
  timeFormat: '24h', dateFormat: 'system', weekStart: 'system', startPage: 'attention', afterReview: 'next', shortcuts: true, groupBy: 'day', density: 'comfortable',
};

/** An inbox page and its filters, saved under a name in the sidebar. `query` is the filters' query string. */
export type SavedView = { id: string; name: string; path: 'inbox' | 'all'; query: string };
export const viewLimit = 30;
/** The filters in an address as a view keeps them: no open item or workspace, in a stable order. */
export function viewQuery(search: URLSearchParams | string) {
  const entries = [...new URLSearchParams(search)].filter(([key]) => key !== 'item' && key !== 'workspace');
  entries.sort((a, b) => { const [x, y] = [a.join('='), b.join('=')]; return x < y ? -1 : x > y ? 1 : 0; });
  return new URLSearchParams(entries).toString();
}

/** How many days Reno keeps captured activity (actions, claims, sessions), then deletes it. Run history stays a day longer. */
export const retentionDays = 14;
export const activityRetention = retentionDays * 24 * 60 * 60 * 1000;
/** The last time a snoozed item can come back: retention runs in a sweep every half hour, so an hour early. */
export const snoozeLimit = (at: number) => at + activityRetention - 60 * 60 * 1000;

export type Snapshot = {
  user?: { name: string; login: string };
  preferences: Preferences;
  views: SavedView[];
  actions: Action[]; sessions: Session[]; machines: Machine[];
  integrations: Integration[]; settings: Settings;
  folders: LinkedFolder[];
  activity?: ActivitySummary;
  unread?: { total: number; attention: number; partial: boolean };
};
/** The workspace's recent actions (up to 50): how many, how many need attention, from how many sessions, and when the last was. */
export type ActivitySummary = {
  total: number; attention: number; sessions: number; partial: boolean; latest?: number;
  /** Each agent's last action among those recent actions. An agent missing here did nothing recently. */
  agents?: Partial<Record<Agent, number>>;
};
const redactions = [
  /-----BEGIN [^-\r\n]+ PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]+ PRIVATE KEY-----|$)/g,
  /\b(?:sk-(?:ant-|proj-)?[\w-]{12,}|gh[opurs]_[\w]{12,}|github_pat_[\w]{12,}|xox[a-z]-[\w-]{10,}|AIza[\w-]{30,}|AKIA[A-Z0-9]{16}|lin_api_[\w]{12,})\b/g,
  /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s"'<>]+/gi,
  /\bBearer[ \t]+[\w./+=-]{8,}/gi,
  /(\b[\w.-]*(?:api[_-]?key|secret|pass(?:word|wd)|access[_-]?token|auth[_-]?token|credentials?)[\w.-]*["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}]+)(?!\w)/gi,
  /\b(?:eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g,
  // SQL sets passwords without = or :, as in ALTER USER app PASSWORD '…' or IDENTIFIED BY '…'.
  /\b(?:password|identified\s+by)\s+'[^'\r\n]*'/gi,
  // Every service format the secret warning knows (secrets.ts), and Stripe's test keys, which it doesn't warn about.
  ...secretFormats.map(({ pattern }) => pattern),
  /\b[sr]k_test_[A-Za-z0-9]{24,}\b/g,
];

export function redact(value: string, customRules?: RedactionRule[]): string {
  for (const pattern of redactions) value = value.replace(pattern, '[redacted]');
  value = applyRedactionRules(value, customRules);
  return value.replace(/\b[A-Za-z0-9_-]{28,}\b/g, (candidate) => {
    if (/^[a-f0-9]{40}$/i.test(candidate) || /^[a-f0-9-]{36}$/i.test(candidate)) return candidate;
    const frequency = new Map<string, number>();
    for (const char of candidate) frequency.set(char, (frequency.get(char) ?? 0) + 1);
    const entropy = [...frequency.values()].reduce((sum, count) => {
      const p = count / candidate.length;
      return sum - p * Math.log2(p);
    }, 0);
    return entropy > 4.2 && /[A-Z]/.test(candidate) && /[a-z]/.test(candidate) && /\d/.test(candidate)
      ? '[redacted]' : candidate;
  });
}

export function clean<T>(input: T, customRules?: RedactionRule[]): T {
  if (typeof input === 'string') return redact(input, customRules) as T;
  if (Array.isArray(input)) return input.map((item) => clean(item, customRules)) as T;
  if (input && typeof input === 'object') {
    return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, clean(value, customRules)])) as T;
  }
  return input;
}

export const slackId = /^[CDGUW][A-Z0-9]{7,}$/;
export const slackUserId = /^[UW][A-Z0-9]{7,}$/;

function shellTitle(type: string, title: string, event: Capture) {
  const pr = event.refs.pr ? `#${event.refs.pr}` : undefined;
  const repo = (event.refs.repo ?? event.repo)?.split('/')[1];
  const branch = event.refs.branch;
  switch (type) {
    case 'push': return branch ? `Pushed ${branch}${repo ? ` to ${repo}` : ''}` : title;
    case 'force_push': return branch ? `Force-pushed ${branch}${repo ? ` in ${repo}` : ''}` : title;
    case 'pr_open': return pr ? `Opened pull request ${pr}` : title;
    // `gh pr edit` that changed only the description or only the title says which (shell.ts).
    case 'pr_edit':
      if (!pr) return title;
      return / --body$/.test(event.command ?? '') ? `Updated the description of ${pr}` : / --title$/.test(event.command ?? '') ? `Renamed ${pr}` : `Edited pull request ${pr}`;
    case 'pr_merge': return pr ? `Merged pull request ${pr}` : title;
    case 'pr_close': return pr ? `Closed pull request ${pr}` : title;
    case 'pr_ready': return pr ? `Marked ${pr} ready for review` : title;
    case 'review_request': return reviewRequestTitle(event.refs);
    case 'pr_review': return pr ? `${title.replace(/ a pull request$/, '')} ${pr}` : title;
    default: return title;
  }
}

const pastTense: Record<string, string> = {
  Applied: 'apply', Changed: 'change', Cleared: 'clear', Created: 'create', Deleted: 'delete', Deployed: 'deploy', Dropped: 'drop',
  Emptied: 'empty', Inserted: 'insert', Loaded: 'load', Merged: 'merge', Paused: 'pause', Pushed: 'push', Ran: 'run', Removed: 'remove',
  Reset: 'reset', Restored: 'restore', Seeded: 'seed', Updated: 'update',
  Accepted: 'accept', Added: 'add', Canceled: 'cancel', Rolled: 'roll', Captured: 'capture', Charged: 'charge', Confirmed: 'confirm', Deregistered: 'deregister',
  Destroyed: 'destroy', Drained: 'drain', Finalized: 'finalize', Installed: 'install', Paid: 'pay', Published: 'publish', Purged: 'purge', Refunded: 'refund',
  Restarted: 'restart', Resumed: 'resume', Reversed: 'reverse', Scaled: 'scale', Sent: 'send', Started: 'start', Synced: 'sync', Terminated: 'terminate',
  Uninstalled: 'uninstall', Unpublished: 'unpublish', Upgraded: 'upgrade', Voided: 'void',
};
/** "Deleted rows from orders" as an attempt that failed: "Tried to delete rows from orders". */
function tried(change: string) {
  const [verb, ...rest] = change.split(' ');
  return pastTense[verb] ? `Tried to ${[pastTense[verb], ...rest].join(' ')}` : `Tried: ${change}`;
}

export function classify(event: Capture, overrides: Settings['overrides'] = []): ActionData | null {
  if (event.kind !== 'tool' || !event.tool) return null;
  const name = event.tool.toLowerCase();
  const override = overrides.find(({ pattern }) => name.includes(pattern.toLowerCase()));
  if (override?.mode === 'hide') return null;
  const placed = event.destination ?? event.refs.channel ?? event.refs.issue ?? (event.refs.pr ? `PR #${event.refs.pr}` : event.refs.project);
  // The folder's repository is a place only for what happened in it. A Slack message or a Linear reply that names no
  // place has none (a Linear reply's issue is looked up after capture, convex/capture/linearReplies.ts).
  const destination = placed ?? event.repo ?? '';
  const make = (app: ActionData['app'], type: string, title: string) =>
    ({ app, title, type, destination: app === 'slack' || app === 'linear' ? placed ?? '' : destination });
  // A change that can cost money or take production down, named by the collector (operations.ts).
  if (event.refs.service && event.refs.operation && event.refs.change) {
    const type = operationType({ kind: event.refs.operation, destructive: event.refs.destructive });
    return { app: 'operations', type, title: event.result === 'error' ? tried(event.refs.change) : event.refs.change,
      destination: event.refs.target ?? operationServiceNames[event.refs.service] };
  }
  // The collector names a database write it can place on a shared database; other database tool calls aren't recorded.
  if (event.refs.change) {
    const where = event.refs.target ?? (event.refs.database ? databaseNames[event.refs.database] : 'Database');
    const type = databaseType({ severity: event.refs.destructive ? 'destructive' : 'change', environment: event.refs.environment });
    return { app: 'database', type, title: event.result === 'error' ? tried(event.refs.change) : event.refs.change, destination: where };
  }
  if (name.startsWith('mcp__') && mcpDatabase(name)) return null;
  if (sentryToolOperation(name)) {
    return event.refs.sentryResolution
      ? make('sentry', 'issue_resolve', event.result === 'error' ? 'Tried to resolve a Sentry issue' : 'Resolved a Sentry issue') : null;
  }
  function comment(app: ActionData['app'], type: string) {
    const operation = commentOperation({ app, type });
    if (!operation) return;
    if (event.result === 'error') return make(app, type, linearReviewSubmission({ app, type }) ? 'Tried to submit a Linear code review' : `Tried to ${operation} a comment`);
    if (operation === 'draft') return make(app, type, 'Drafted a review comment');
    if (operation === 'edit') return make(app, type, 'Edited a comment');
    if (operation === 'delete') return make(app, type, 'Deleted a comment');
    if (linearReviewComment({ app, type, refs: event.refs })) {
      return make(app, type, linearReviewTitle({ app, type }, event.refs.pr));
    }
    return make(app, type, app === 'github' && (event.refs.pr || /^gh pr comment\b/i.test(event.command ?? '') || type.includes('pull_request'))
      ? 'Commented on a pull request' : 'Commented on an issue');
  }
  if (name === 'bash' || name === 'powershell') {
    const match = shellWrite(event.command ?? '', name);
    if (match) {
      return comment(match.app, match.type) ?? make(match.app, match.type, event.result === 'error'
        ? match.failedTitle ?? match.title : shellTitle(match.type, match.title, event));
    }
  } else if (name.startsWith('mcp__') || /^(slack|linear|github|vercel)[._]/.test(name)) {
    const parts = name.replace(/^mcp__/, '').split('__');
    const normalized = (parts.at(-1) ?? '').replace(/^(slack|linear|github|vercel)[._]/, '').replaceAll('.', '_');
    const app = providers.find((provider) => provider !== 'sentry' && name.includes(provider)) ?? 'other';
    // GitHub's MCP tools, named like the same action done with `gh`. Comments and reads go on to the rules below.
    if (app === 'github') {
      const named = githubToolAction(normalized, event);
      if (named !== undefined) return named && make(app, named.type, named.title);
    }
    // Read prefixes win even when the object's name contains a write verb.
    if (!/^(?:get|list|search|read|find|fetch|view|check|describe|lookup|retrieve|download|validate)_/.test(normalized)) {
      if (app === 'slack' && /^(?:(?:edit|update)_message|message_(?:edit|update)|chat_update)$/.test(normalized)) {
        return make(app, 'message_edit', event.result === 'error' ? 'Tried to edit a Slack message' : 'Edited a Slack message');
      }
      // A bare channel ID isn't a readable place. Names are filled in when Slack is connected.
      const place = placed && !slackId.test(placed) ? placed : undefined;
      const failed = event.result === 'error';
      // A reaction is an emoji on a message, not a message: "Reacted ✅ in #general". The collector passes its name.
      if (app !== 'github' && /(?:^|_)reactions?(?:_|$)/.test(normalized)) {
        const removed = /(?:^|_)(?:remove|delete)(?:_|$)/.test(normalized);
        const emoji = emojiText(/(?:^|\s)emoji=(\S+)/.exec(event.command ?? '')?.[1]);
        const where = place ? ` in ${place}` : app === 'slack' ? ' on a Slack message' : '';
        if (failed) return make(app, normalized, removed ? 'Tried to remove a reaction' : 'Tried to react');
        return make(app, normalized, removed ? `Removed the ${emoji ? `${emoji} ` : ''}reaction${where}` : `Reacted${emoji ? ` ${emoji}` : ''}${where}`);
      }
      // A draft stays with the person until they send it, so nobody else has seen it.
      if (app === 'slack' && /^(?:send_message_draft|message_draft|draft_message|(?:create|save)_draft)$/.test(normalized)) {
        return make(app, 'message_draft', failed ? 'Tried to draft a Slack message' : place ? `Drafted a message for ${place}` : 'Drafted a Slack message');
      }
      if (app === 'slack' && /(?:^|_)scheduled?_message$/.test(normalized)) {
        return make(app, 'message_scheduled', failed ? 'Tried to schedule a Slack message' : place ? `Scheduled a message in ${place}` : 'Scheduled a Slack message');
      }
      // Finishing an upload posts the file, with its caption, where people see it. Getting an upload address doesn't.
      if (app === 'slack' && /^(?:complete_file_upload|files?_upload(?:_v2)?|upload_files?|share_files?)$/.test(normalized)) {
        return make(app, 'file_share', failed ? 'Tried to share a file in Slack' : place ? `Shared a file in ${place}` : 'Shared a file in Slack');
      }
      if (app === 'slack' && /(?:post|send|reply)[_a-z]*message|reply_to/.test(normalized)) {
        if (failed) return make(app, 'message', place ? `Tried to post in ${place}` : 'Tried to send a Slack message');
        return make(app, 'message', place ? `Sent a message in ${place}` : 'Sent a Slack message');
      }
      if (app === 'linear' && /^(?:update|save|create)_issue/.test(normalized)) {
        // save_issue creates when it is called without an issue ID.
        const created = normalized.startsWith('create') || event.refs.created === true;
        const issue = event.refs.issue && /^[A-Z][A-Z0-9]*-\d+$/i.test(event.refs.issue) ? event.refs.issue.toUpperCase() : undefined;
        const failed = event.result === 'error';
        if (created) return make(app, 'issue_create', failed ? 'Tried to create a Linear issue' : `Created ${issue ?? 'a Linear issue'}`);
        return make(app, 'issue_update', failed ? `Tried to update ${issue ?? 'a Linear issue'}` : `Updated ${issue ?? 'a Linear issue'}`);
      }
      if (app === 'github' && /merge.*(?:pull|pr)/.test(normalized)) return make(app, 'pr_merge', 'Merged a pull request');
      // A deploy goes to production when the tool says so (the collector reads its target), or promotes or rolls one back.
      if (app === 'vercel' && /^(?:create_deployment|deploy|promote|rollback)/.test(normalized)) {
        return event.refs.environment === 'production' || /^(?:promote|rollback)/.test(normalized)
          ? make(app, 'production_deploy', event.result === 'error' ? 'Tried to deploy to production' : 'Deployed to production')
          : make(app, 'deploy', 'Started a deployment');
      }
      if (linearReviewSubmission({ app, type: normalized })) return comment(app, normalized) ?? null;
      if (app === 'linear' && normalized === 'save_comment' && event.refs.commentEdited) return comment(app, 'update_comment') ?? null;
      if (/(?:^|_)(?:post|send|reply|create|add|save|update|edit|set|comment|merge|close|delete|remove|push|deploy|publish|move|write|archive)(?:_|$)/.test(normalized)) {
        return comment(app, normalized) ?? make(app, normalized, normalized.replaceAll('_', ' ').replace(/^./, (first) => first.toUpperCase()));
      }
    }
  }
  return override?.mode === 'show' ? make('other', 'override', event.tool) : null;
}

export const needsAttention = (item: Action) => Boolean(attentionReason(item));
export * from './capability';
export * from './export';

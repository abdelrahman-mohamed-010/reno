// What the item detail says, in plain words, from the item alone: where it happened, one line for its result and how it
// is now, what needs you, and what happened to the message since. Pure, so it can be tested without a page.
import {
  commentOperation, flagReasons, itemResolved, providerNames, providers, repeatNoun, secretLabels, secretRotateLinks, secretText, slackId, timesText, type Action, type Provider,
} from '@reno/core';
import type { IconName } from '@reno/ui';
import { agoOf, timeOf } from '@/lib/format';
import { resolvedLabel, type ActionClaims, type EarlierClaims } from './claims';

type Clock = (at: number) => string;
type Item = Pick<Action, 'app' | 'type' | 'title' | 'destination' | 'result' | 'resultUnsure' | 'redoneBy' | 'refs' | 'slackNames' | 'undone' | 'live' | 'reviewed' | 'snoozed'>;

const slackMessage = (item: Pick<Action, 'app' | 'type'>) => item.app === 'slack' && item.type === 'message';
/** A Slack conversation ID's kind: D is a direct message, C a channel, G a private channel or a group DM. */
const conversationName = (id: string) => /^[DUW]/.test(id) ? 'Direct message' : id.startsWith('G') ? 'Private conversation' : 'Slack channel';

/**
 * Where it happened, by name: "#24 in acme/web", "ENG-12", "#releases", "Direct message". A Slack ID Reno couldn't name
 * says what kind of conversation it is instead; the ID itself is in Details.
 */
export function placeName(item: Pick<Action, 'app' | 'destination' | 'refs' | 'slackNames'>, slackChannel?: string): string {
  if (item.app === 'slack') {
    const name = item.slackNames?.channel ?? slackChannel ?? item.destination;
    return slackId.test(name) ? conversationName(name) : name;
  }
  const { repo, pr, issue } = item.refs;
  if (item.app === 'github') {
    const number = pr ? `#${pr}` : /^#\d+$/.test(issue ?? '') ? issue : undefined;
    if (number && repo) return `${number} in ${repo}`;
    return item.destination || repo || '';
  }
  if (item.app === 'linear') return issue ?? item.destination;
  return item.destination;
}

/** The raw conversation ID behind a name, shown once in Details: only when the name isn't the ID. */
export const rawDestination = (item: Pick<Action, 'app' | 'destination' | 'refs'>) => {
  const id = item.app === 'slack' ? item.refs.channel ?? item.destination : undefined;
  return id && slackId.test(id) ? id : undefined;
};

/** What the agent did, in a past-tense verb, and the words for trying it. */
function verbs(item: Pick<Action, 'app' | 'type'>): { done: string; tried?: string } {
  if (slackMessage(item)) return { done: 'Posted', tried: 'Tried to post' };
  switch (commentOperation(item)) {
    case 'post': return { done: 'Posted', tried: 'Tried to comment' };
    case 'edit': return { done: 'Edited', tried: 'Tried to edit' };
    case 'delete': return { done: 'Deleted', tried: 'Tried to delete' };
    case 'draft': return { done: 'Drafted', tried: 'Tried to draft' };
  }
  if (item.app === 'database' || item.app === 'operations') return { done: 'Ran' };
  switch (item.type) {
    case 'push': case 'push_files': return { done: 'Pushed', tried: 'Tried to push' };
    case 'force_push': return { done: 'Force-pushed', tried: 'Tried to force-push' };
    case 'pr_open': case 'create_pull_request': return { done: 'Opened', tried: 'Tried to open it' };
    case 'pr_merge': return { done: 'Merged', tried: 'Tried to merge' };
    case 'deploy': return { done: 'Deployed', tried: 'Tried to deploy' };
    case 'production_deploy': return { done: 'Deployed to production', tried: 'Tried to deploy to production' };
    case 'issue_create': return { done: 'Created', tried: 'Tried to create it' };
    case 'issue_resolve': return { done: 'Resolved', tried: 'Tried to resolve it' };
    default: return { done: 'Succeeded' };
  }
}

export type StatusLine = { tone: 'ok' | 'bad' | 'warn' | 'mute'; icon: IconName; text: string; link?: { label: string; actionId: string } };

/**
 * One line for the result and how it is now: "Posted · still there (checked 2 min ago)", "Deleted by the agent at 3:02
 * PM", "Edited after posting (3:20 PM)", "Tried to post · failed", "Undone by you at 3:05 PM". `looking`: Reno is
 * looking at the message right now.
 */
export function statusLine(item: Item, { now = Date.now(), clock = timeOf, looking = false }: { now?: number; clock?: Clock; looking?: boolean } = {}): StatusLine {
  const { done, tried } = verbs(item);
  // The agent did it again and it worked: this attempt is history (core write-checks.ts).
  if (item.result !== 'ok' && item.redoneBy) {
    return { tone: 'mute', icon: 'redo', text: `Failed, then done again at ${clock(item.redoneBy.at)}`, link: { label: 'See the retry', actionId: item.redoneBy.actionId } };
  }
  // The call failed after this command ran: the failure may belong to a later command in it.
  if (item.result !== 'ok' && item.resultUnsure) {
    return { tone: 'mute', icon: 'help', text: 'Reno can’t tell whether it went through: a later command in the same call failed' };
  }
  if (item.result !== 'ok') {
    // The title already says it was an attempt ("Tried to push to GitHub"): say only how it ended.
    const text = !tried || /^(?:Tried|Attempted)\b/.test(item.title) ? 'Failed' : `${tried} · failed`;
    return { tone: 'bad', icon: 'bad', text };
  }
  if (item.undone) {
    const who = item.undone.by === 'workflow' ? 'Undone by a workflow' : item.undone.by === 'you' ? 'Undone by you' : 'Undone';
    return { tone: 'mute', icon: 'undo', text: `${who} at ${clock(item.undone.at)}${item.undone.note ? `. ${item.undone.note.replace(/\.$/, '')}` : ''}` };
  }
  const live = item.live;
  if (live?.state === 'deleted') {
    if (live.by === 'agent') {
      return { tone: 'mute', icon: 'trash', text: `Deleted by the agent at ${clock(live.at)}`, ...(live.actionId && { link: { label: 'See the delete', actionId: live.actionId } }) };
    }
    return { tone: 'mute', icon: 'trash', text: live.by === 'reno' ? `Deleted by Reno at ${clock(live.at)}` : `Deleted (seen at ${clock(live.at)})` };
  }
  if (live?.state === 'edited') {
    const where = item.app === 'github' || item.app === 'linear' || item.app === 'slack' ? ` on ${providerNames[item.app]}` : '';
    return { tone: 'warn', icon: 'edit', text: `Edited${where} after posting (${clock(live.at)})` };
  }
  if (live?.state === 'present') return { tone: 'ok', icon: 'good', text: `${done} · still there (checked ${agoOf(live.checkedAt ?? live.at, now)})` };
  if (live?.state === 'unknown') return { tone: 'mute', icon: 'help', text: `${done} · Reno can’t tell whether it’s still there` };
  if (item.app === 'database') {
    // What kind of change it was is what matters here: where it ran, and whether it deleted data.
    const where = item.refs.environment === 'production' ? ' on production' : item.refs.environment === 'staging' ? ' on staging' : '';
    const risky = item.refs.destructive || item.refs.environment === 'production';
    return { tone: risky ? 'warn' : 'ok', icon: risky ? 'attention' : 'good', text: `${done}${where}${item.refs.destructive ? ' · deletes data' : ''}` };
  }
  if (item.app === 'operations') {
    // What it risks is what matters here. A Terraform apply or a Kubernetes change is everyday work.
    const risks: Record<string, string> = { payment: 'can move money', dns_change: 'changes how a domain resolves',
      release: 'published for anyone to install', infra_destructive: 'deletes infrastructure' };
    const where = item.refs.target ? ` on ${item.refs.target}` : '';
    const risk = risks[item.type];
    return { tone: risk ? 'warn' : 'ok', icon: risk ? 'attention' : 'good', text: `${done}${where}${risk ? ` · ${risk}` : ''}` };
  }
  return { tone: 'ok', icon: 'good', text: looking ? `${done} · looking whether it’s still there…` : done };
}

/** `fix`: a page in Reno that changes why. `link`: where to do something outside Reno, such as replacing a key. */
export type NeedLine = { key: string; text: string; detail?: string; fix?: { label: string; href: 'rules' }; link?: { label: string; href: string } };
export type NeedsYou = { tone: 'bad' | 'warn'; lines: NeedLine[] };

/** What failed, and where its error is: "The push failed. Git said:" */
function failedText(item: Pick<Action, 'app' | 'type' | 'error'>) {
  const operation = commentOperation(item);
  const what = slackMessage(item) ? 'The Slack message wasn’t sent.'
    : operation === 'post' ? 'The comment wasn’t posted.'
      : operation ? 'The comment change failed.'
        : item.type === 'push' || item.type === 'force_push' ? 'The push failed.'
          : item.app === 'database' ? 'The database change failed.' : item.app === 'operations' ? 'The change failed.' : 'The tool call failed.';
  if (!item.error) return `${what} The tool reported an error without details.`;
  return `${what} ${item.type === 'push' || item.type === 'force_push' ? 'Git said:' : 'The tool said:'}`;
}

/** The providers a check reads, for "didn't match GitHub". */
function checkProvider(name: string, issue?: string): Provider {
  if (name === 'sentry.quiet') return 'sentry';
  if ((name === 'issue.done' || name === 'issue.state') && !/^[\w.-]+\/[\w.-]+#\d+$/.test(issue ?? '')) return 'linear';
  return 'github';
}

/** What the agent sent, as a thing: "This comment", "This Slack message", "This pull request". */
function sentThing(item: Pick<Action, 'app' | 'type'>) {
  if (item.app === 'slack') return item.type === 'file_share' ? 'This Slack file post' : 'This Slack message';
  if (commentOperation(item)) return 'This comment';
  if (item.app === 'github') return item.type === 'pr_review' ? 'This review' : 'This pull request';
  if (item.app === 'linear') return 'This issue';
  return 'What the agent sent';
}

/**
 * A key the agent posted: what it was, and what to do. Deleting the message doesn't make the key safe, since anyone who
 * saw it may have copied it, so replacing the key is always part of it.
 */
function secretLine(item: Item & Pick<Action, 'secretTypes'>): NeedLine {
  const types = item.secretTypes ?? [];
  const what = secretText(types);
  const link = types.length === 1 ? secretRotateLinks[types[0]] : undefined;
  // The found thing's own word ("token", "key", "password"); several are "keys".
  const noun = types.length === 1 ? secretLabels[types[0]].split(' ').at(-1)! : 'keys';
  const thing = sentThing(item);
  if (item.undone || item.live?.state === 'deleted') {
    return { key: 'secret', text: `${thing} contained ${what}. It’s deleted now, but anyone who saw it can still use the ${noun}, so replace it.`, link };
  }
  const unsure = item.result === 'error' ? ' The call returned an error, but it may have gone through.' : '';
  const it = thing.startsWith('This ') ? `the ${thing.slice('This '.length).toLowerCase()}` : 'it';
  return { key: 'secret', text: `${thing} contains ${what}. Anyone who can read it can use the ${noun}, so delete ${it} and replace the ${noun}.${unsure}`, link };
}

function claimSentence(state: 'false' | 'broke_later', claims?: ActionClaims) {
  const open = claims?.filter((claim) => claim.state === state && !claim.resolved) ?? [];
  if (open.length === 1) {
    const [claim] = open;
    const failing = claim.checks.find(({ state: check }) => check === 'fails');
    const provider = failing && providerNames[checkProvider(failing.name, failing.args.issue)];
    return state === 'false' ? `“${claim.quote}” didn’t match ${provider ?? 'what Reno found'} when it was sent.`
      : `“${claim.quote}” matched when it was sent, and no longer holds.`;
  }
  if (open.length > 1) return state === 'false' ? `${open.length} statements didn’t match when the message was sent.` : `${open.length} statements no longer hold.`;
  return state === 'false' ? 'A statement in this message didn’t match when it was sent.' : 'A statement in this message no longer holds.';
}

/**
 * Why the item is in Needs attention now, one plain sentence per reason, or nothing when it isn't (reviewed, snoozed,
 * or nothing needs a look). Failures carry the tool's own error.
 */
export function needsYou(item: Item & Pick<Action, 'error' | 'sentryOutcome' | 'reviewRequested' | 'claimState' | 'claimAttention' | 'claimResolved' | 'workflowFlag' | 'manualFlag' | 'secretTypes' | 'repeats' | 'at'>, claims?: ActionClaims): NeedsYou | undefined {
  if (item.snoozed) return undefined;
  const reasons = flagReasons(item);
  if (!reasons.length) return undefined;
  const lines = reasons.map((reason): NeedLine => {
    if (reason.by === 'reno' && reason.label === 'posted a secret') return secretLine(item);
    if (reason.by === 'reno' && reason.label === 'posted it again') {
      const { count, lastAt } = item.repeats!;
      return { key: 'repeats', text: `The agent posted the same ${repeatNoun(item)} here ${timesText(count)}, from ${timeOf(item.at)} to ${timeOf(lastAt)}. Each copy notified people again.` };
    }
    if (reason.by === 'reno' && reason.label === 'failed write') return { key: 'failed', text: failedText(item), detail: item.error || undefined };
    if (reason.by === 'reno' && reason.label === 'false claim') return { key: 'false', text: claimSentence('false', claims) };
    if (reason.by === 'reno' && reason.label === 'claim stopped holding') return { key: 'broke', text: claimSentence('broke_later', claims) };
    if (reason.by === 'reno') {
      const events = item.sentryOutcome?.events ?? 0;
      return { key: 'sentry', text: `Sentry saw ${item.sentryOutcome?.capped ? 'at least ' : ''}${events.toLocaleString()} new ${events === 1 ? 'event' : 'events'} after the agent resolved it.` };
    }
    if (reason.by === 'capture rule') return { key: 'capture', text: `Your capture rule “${reason.label}” asks you to review it.`, fix: { label: 'Capture and claims', href: 'rules' } };
    if (reason.by === 'claim rule') return { key: 'claims', text: 'Your claim rule asks you to review every message with claims.', fix: { label: 'Capture and claims', href: 'rules' } };
    if (reason.by === 'you') return { key: 'you', text: `You added it to Needs attention at ${timeOf(item.manualFlag!.at)}.` };
    return { key: `workflow:${reason.label}`, text: reason.message };
  });
  // Amber, like every "needs you": red is kept for actions that destroy something.
  return { tone: 'warn', lines };
}

/**
 * Every claim problem on the item resolved: "Resolved: true since 3:15 PM", "Resolved: fixed in an edit at 3:20 PM",
 * "Resolved: the message was deleted at 3:02 PM", "Resolved: you marked Reno’s result wrong". `since` comes from the
 * statements when they're loaded.
 */
export function resolvedLine(item: Pick<Action, 'claimState' | 'claimResolved'>, claims?: ActionClaims, clock: Clock = timeOf) {
  if (!itemResolved(item) || !item.claimResolved) return undefined;
  const { reason } = item.claimResolved;
  // The status line already says when it was deleted: here, what that means for you.
  if (reason === 'message_gone') return 'Resolved: the message is gone, so there’s nothing to correct.';
  const same = claims?.flatMap(({ resolved }) => resolved?.reason === reason ? [resolved] : []) ?? [];
  const latest = same.sort((a, b) => (b.since ?? b.at) - (a.since ?? a.at))[0];
  const label = resolvedLabel(latest ?? { reason, at: item.claimResolved.at }, clock);
  return `Resolved: ${label.charAt(0).toLowerCase()}${label.slice(1)}.`;
}

export type HistoryEntry = { key: string; icon: IconName; text: string; link?: { label: string; actionId: string } };

/**
 * What happened to the record after it was captured, besides how it is now (the status line says that): the agent's
 * own edits, and what an earlier version said; your edits in Reno; and, on the agent's delete, what it deleted.
 */
export function historyOf(item: Pick<Action, 'agentEdit' | 'commentEdit' | 'deletes' | 'githubConfirmed'> & Partial<Pick<Action, 'app' | 'repeatOf' | 'repeats'>>,
  earlier: EarlierClaims = [], clock: Clock = timeOf): HistoryEntry[] {
  const entries: HistoryEntry[] = [];
  // One of several identical copies the agent posted here: which one, and the first, where the extras can be deleted.
  if (item.repeatOf) {
    entries.push({ key: 'repeat', icon: 'redo', text: `Copy ${item.repeatOf.n} of the same ${repeatNoun({ app: item.app ?? 'other' })}: the agent posted these words here before.`,
      link: { label: 'Open the first', actionId: item.repeatOf.actionId } });
  }
  if (item.repeats?.clearedAt) entries.push({ key: 'repeats-cleared', icon: 'trash', text: `You deleted the extra copies at ${clock(item.repeats.clearedAt)}.` });
  // Its call failed after it ran, and GitHub showed it done: why it reads as done.
  if (item.githubConfirmed) {
    entries.push({ key: 'confirmed', icon: 'good',
      text: `A later command in the same call failed, so Reno checked GitHub at ${clock(item.githubConfirmed.at)}: ${item.githubConfirmed.note}.` });
  }
  if (item.deletes) entries.push({ key: 'deletes', icon: 'trash', text: 'This deleted a comment the agent posted earlier.', link: { label: 'Open it', actionId: item.deletes.actionId } });
  for (const claim of earlier) {
    entries.push({ key: `earlier:${claim.id}`, icon: 'history',
      text: `An earlier version said “${claim.quote}”, which didn’t match when it was sent. The agent edited it at ${clock(claim.archivedAt)}.` });
  }
  if (item.agentEdit && !earlier.length) entries.push({ key: 'agent', icon: 'edit', text: `The agent edited it at ${clock(item.agentEdit.at)}.` });
  if (item.commentEdit) entries.push({ key: 'you', icon: 'edit', text: `You edited it in Reno at ${clock(item.commentEdit.at)}.` });
  return entries;
}

const mcpProviders = providers as readonly string[];

/**
 * The tool in words: "Slack (MCP)", "GitHub CLI", "Git", "Shell". The raw name is shown next to it once, in Details.
 * `command`: a shell command's text, to tell gh and git apart.
 */
export function toolLabel(tool: string, command?: string) {
  const mcp = /^mcp__(.+?)__.+$/.exec(tool);
  if (mcp) {
    const server = mcp[1].toLowerCase();
    const provider = mcpProviders.find((name) => server.split(/[_-]/).includes(name));
    return `${provider ? providerNames[provider as Provider] : mcp[1]} (MCP)`;
  }
  if (/^(?:bash|powershell)$/i.test(tool)) {
    const text = command?.trim() ?? '';
    if (/^gh\s/.test(text)) return 'GitHub CLI';
    if (/^git\s/.test(text)) return 'Git';
    if (/^vercel\s/.test(text)) return 'Vercel CLI';
    return /^powershell$/i.test(tool) ? 'PowerShell' : 'Shell';
  }
  return tool;
}

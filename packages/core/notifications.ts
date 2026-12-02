import type { Action, Settings } from './index';
import { agentNames } from './agents';
import { actionCaptureRule, captureRuleLabel, type CaptureMode } from './capture-rules';
import { openClaimAlarm, type ClaimResolution } from './claims';
import { failureStands } from './write-checks';
import { postedSecret, secretText } from './secrets';
import { repeatNoun, repeatStands, timesText } from './repeats';


export type ActivityNotifications = 'off' | 'attention' | 'all';
export type SlackChannel = { id: string; name: string; private: boolean };
export type SlackChannelPage = { channels: SlackChannel[]; nextCursor: string; team?: string };
export type SlackDestination = { kind: 'dm' | 'channel'; id: string };

export function quietHoursActive({ quietStart, quietEnd, quietHoursEnabled }: Pick<Settings, 'quietStart' | 'quietEnd' | 'quietHoursEnabled'>) {
  return quietHoursEnabled !== false && Boolean(quietStart && quietEnd && quietStart !== quietEnd);
}

type Attention = Pick<Action, 'reviewed' | 'result' | 'resultUnsure' | 'redoneBy' | 'sentryOutcome' | 'reviewRequested' | 'claimState' | 'claimAttention' | 'workflowFlag' | 'manualFlag' | 'app' | 'type' | 'title' | 'destination'
  | 'secretTypes' | 'repeats'>
  // Every claim alarm on the item resolved: its claim state is history, not a reason now.
  & { claimResolved?: Pick<ClaimResolution, 'at' | 'reason'> };

/**
 * Why an item is in Needs attention, most serious first: Reno's built-in rules, then your rules, then workflows, then
 * the person's own flag.
 */
export type FlagReason = { by: 'reno' | 'capture rule' | 'claim rule' | 'workflow' | 'you'; label: string; message: string };

export function flagReasons(item: Attention): FlagReason[] {
  if (item.reviewed) return [];
  const reasons: FlagReason[] = [];
  // Not when Reno can't tell whether the write failed, or the agent did it again since (write-checks.ts).
  // A key people can read is the most urgent: anyone who saw it can use it until it's replaced (secrets.ts).
  if (postedSecret(item)) reasons.push({ by: 'reno', label: 'posted a secret', message: `The agent posted ${secretText(item.secretTypes!)} where others can read it.` });
  if (failureStands(item)) reasons.push({ by: 'reno', label: 'failed write', message: 'The tool call returned an error.' });
  // The same message again and again in one place: each copy notified people (repeats.ts).
  if (repeatStands(item)) reasons.push({ by: 'reno', label: 'posted it again', message: `The agent posted the same ${repeatNoun(item)} ${timesText(item.repeats!.count)}.` });
  const alarm = openClaimAlarm(item);
  if (alarm && item.claimState === 'false') reasons.push({ by: 'reno', label: 'false claim', message: 'A claim in this message isn’t true.' });
  if (alarm && item.claimState === 'broke_later') reasons.push({ by: 'reno', label: 'claim stopped holding', message: 'A claim in this message stopped holding.' });
  if (item.sentryOutcome?.events) reasons.push({ by: 'reno', label: 'Sentry error came back', message: 'Sentry found new events after resolution.' });
  if (item.reviewRequested) {
    reasons.push({ by: 'capture rule', label: captureRuleLabel(actionCaptureRule(item)), message: 'Your capture rule requires review.' });
  }
  // claimAttention is also set for a false claim, which Reno's own reason above already covers.
  if (item.claimAttention && !alarm) reasons.push({ by: 'claim rule', label: 'review every claim', message: 'Your claim rule requires review.' });
  if (item.workflowFlag) {
    reasons.push({ by: 'workflow', label: item.workflowFlag.name, message: `The workflow “${item.workflowFlag.name}” flagged it.` });
  }
  if (item.manualFlag) reasons.push({ by: 'you', label: 'added by you', message: 'You added it to Needs attention.' });
  return reasons;
}

/** "Flagged by: false claim", "Capture rule: Branch force-pushed", "Workflow: Deploy check", "Added by you". */
export function flagLabel({ by, label }: FlagReason) {
  if (by === 'reno') return `Flagged by: ${label}`;
  if (by === 'you') return 'Added by you';
  return `${by === 'workflow' ? 'Workflow' : by === 'capture rule' ? 'Capture rule' : 'Claim rule'}: ${label}`;
}

export function attentionReason(item: Attention) {
  return flagReasons(item)[0]?.message;
}

/** Claim checks need the workspace switch on. The rule decides whether a false claim or every claim needs review. */
export function claimMode(settings: Settings): CaptureMode {
  if (!settings.claimChecks) return 'skip';
  return settings.claimRule ?? settings.claimRules?.others ?? 'record';
}

const slackPerson = /<@([UW][A-Z0-9]{7,})(?:\|([^>]{1,80}))?>/g;

/** Slack user IDs mentioned in a message, for name lookup. */
export const slackMentions = (text = '') => [...new Set([...text.matchAll(slackPerson)].map(([, id]) => id))].slice(0, 10);

/** Turns Slack markup into readable text: <@U123> → @Name, <#C1|eng> → #eng, <url|label> → label (url). */
export function slackReadable(text: string, people: { id: string; name: string }[] = []) {
  const names = new Map(people.map(({ id, name }) => [id, name]));
  return text
    .replace(slackPerson, (_, id: string, label?: string) => `@${names.get(id) ?? label ?? id}`)
    .replace(/<#([CG][A-Z0-9]{7,})(?:\|([^>]{0,80}))?>/g, (_, id: string, label?: string) => `#${label || id}`)
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, '@$1')
    .replace(/<(https?:\/\/[^|>\s]+)\|([^>]{1,200})>/g, '$2 ($1)')
    .replace(/<(https?:\/\/[^>\s]+)>/g, '$1');
}

/** Titles saved before Slack names were resolved can end in a bare channel ID. Show them as a plain Slack message. */
export function displayTitle({ app, title }: Pick<Action, 'app' | 'title'>) {
  if (app !== 'slack') return title;
  return title.replace(/^(Sent a message|Tried to post) in ([CDG][A-Z0-9]{7,})$/, (_, verb: string) =>
    verb === 'Sent a message' ? 'Sent a Slack message' : 'Tried to send a Slack message');
}

/** The agent that took the action, as shown to people. */
export const agentName = ({ agent }: Pick<Action, 'agent'>) => agentNames[agent ?? 'claude'];

/**
 * Slack's mrkdwn as standard Markdown, for display: *bold* → **bold**, ~strike~ → ~~strike~~, <url|label> → [label](url),
 * and mentions as names. Text inside code stays as written.
 */
export function slackToMarkdown(text: string, people: { id: string; name: string }[] = []) {
  const names = new Map(people.map(({ id, name }) => [id, name]));
  return text.split(/(```[\s\S]*?```|`[^`\n]*`)/).map((part, index) => index % 2 ? part : part
    .replace(slackPerson, (_, id: string, label?: string) => `@${names.get(id) ?? label ?? id}`)
    .replace(/<#([CG][A-Z0-9]{7,})(?:\|([^>]{0,80}))?>/g, (_, id: string, label?: string) => `#${label || id}`)
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, '@$1')
    .replace(/<(https?:\/\/[^|>\s]+)\|([^>]{1,200})>/g, (_, url: string, label: string) => `[${label.replace(/[[\]]/g, '')}](${url})`)
    .replace(/<(https?:\/\/[^>\s]+)>/g, '$1')
    .replace(/(^|[\s(])\*(?=\S)([^*\n]*?\S)\*(?=$|[\s).,!?:;])/gm, '$1**$2**')
    .replace(/(^|[\s(])~(?=\S)([^~\n]*?\S)~(?=$|[\s).,!?:;])/gm, '$1~~$2~~')).join('');
}

/** Markdown as one plain line, for previews: no symbols, links as their text, code as its content. */
export function plainPreview(text: string) {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_](\S[^*_\n]*?)[*_](?=$|[\s).,!?:;])/gm, '$1$2')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

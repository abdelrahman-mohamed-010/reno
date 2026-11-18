import type { Action, Settings } from './index';
import type { CaptureMode } from './capture-rules';


export type ActivityNotifications = 'off' | 'attention' | 'all';
export type SlackChannel = { id: string; name: string; private: boolean };
export type SlackChannelPage = { channels: SlackChannel[]; nextCursor: string };
export type SlackDestination = { kind: 'dm' | 'channel'; id: string };

export function quietHoursActive({ quietStart, quietEnd, quietHoursEnabled }: Pick<Settings, 'quietStart' | 'quietEnd' | 'quietHoursEnabled'>) {
  return quietHoursEnabled !== false && Boolean(quietStart && quietEnd && quietStart !== quietEnd);
}

export function slackDestination(settings: Settings): SlackDestination | undefined {
  if (settings.slackChannel) return { kind: 'channel', id: settings.slackChannel.id };
  if (settings.slackUser) return { kind: 'dm', id: settings.slackUser };
}

export function attentionReason({ reviewed, result, sentryOutcome, reviewRequested, claimState, claimAttention }: Action) {
  if (reviewed) return undefined;
  if (result === 'error') return 'The tool call returned an error.';
  if (claimState === 'false') return 'A claim in this message isn’t true.';
  if (claimState === 'broke_later') return 'A claim in this message stopped holding.';
  if (sentryOutcome?.events) return 'Sentry found new events after resolution.';
  if (reviewRequested) return 'Your capture rule requires review.';
  if (claimAttention) return 'Your claim rule requires review.';
}

export function slackActivityDestination(settings: Settings, item: Action) {
  if (settings.activityNotifications === 'all' ||
      (settings.activityNotifications === 'attention' && attentionReason(item))) return slackDestination(settings);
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
export const agentName = ({ agent }: Pick<Action, 'agent'>) => agent === 'cursor' ? 'Cursor' : 'Claude Code';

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

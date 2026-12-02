// Slack messages the agent sent as the person: which message exactly, what a user token needs, and Slack's text format
// for editing. See docs/slack-as-you.md.
import type { Refs } from './capture-schema';

export const slackConversation = /^[CDG][A-Z0-9]{5,29}$/;
export const slackTimestamp = /^\d{1,16}\.\d{1,6}$/;

export type SlackMessageTarget = { channel: string; ts: string; thread?: string };

/** The exact message: its channel ID and timestamp from the agent's own send, or from its permalink. */
export function slackMessageTarget(refs: Pick<Refs, 'channel' | 'messageId' | 'threadId' | 'url'>): SlackMessageTarget | undefined {
  const thread = refs.threadId && slackTimestamp.test(refs.threadId) ? refs.threadId : undefined;
  if (refs.channel && slackConversation.test(refs.channel) && refs.messageId && slackTimestamp.test(refs.messageId)) {
    return { channel: refs.channel, ts: refs.messageId, ...(thread && thread !== refs.messageId && { thread }) };
  }
  return slackPermalinkTarget(refs.url);
}

/** https://acme.slack.com/archives/C0123/p1795000000000100?thread_ts=… names one message. */
export function slackPermalinkTarget(value?: string): SlackMessageTarget | undefined {
  if (!value || value.length > 1000) return;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !/^(?:[a-z0-9-]+\.)?slack\.com$/.test(url.hostname)) return;
    const found = /^\/archives\/([CDG][A-Z0-9]{5,29})\/p(\d{10})(\d{6})\/?$/.exec(url.pathname);
    if (!found) return;
    const ts = `${found[2]}.${found[3]}`;
    const thread = url.searchParams.get('thread_ts') ?? undefined;
    return { channel: found[1], ts, ...(thread && slackTimestamp.test(thread) && thread !== ts && { thread }) };
  } catch { /* Not a Slack permalink. */ }
}

/** Slack's names for the emoji people react with most, as the emoji. Any other name is shown as Slack writes it. */
const emojiNames: Record<string, string> = {
  white_check_mark: '✅', heavy_check_mark: '✔️', ballot_box_with_check: '☑️', x: '❌', heavy_multiplication_x: '✖️', warning: '⚠️',
  '+1': '👍', thumbsup: '👍', '-1': '👎', thumbsdown: '👎', eyes: '👀', tada: '🎉', rocket: '🚀', heart: '❤️', fire: '🔥',
  raised_hands: '🙌', pray: '🙏', clap: '👏', ok_hand: '👌', muscle: '💪', wave: '👋', '100': '💯', star: '⭐', sparkles: '✨',
  thinking_face: '🤔', joy: '😂', smile: '😄', slightly_smiling_face: '🙂', hourglass: '⌛', hourglass_flowing_sand: '⏳',
  memo: '📝', bug: '🐛', ship: '🚢', rotating_light: '🚨', no_entry: '⛔', question: '❓', exclamation: '❗', bulb: '💡', pushpin: '📌',
};

/** A reaction's emoji from its Slack name ("white_check_mark" → ✅); a custom one stays `:shipit:`. */
export function emojiText(name?: string) {
  if (!name || !/^[\w+'-]{1,80}(?:::skin-tone-\d)?$/.test(name)) return undefined;
  const base = name.replace(/::skin-tone-\d$/, '');
  return emojiNames[base] ?? `:${base}:`;
}

/** The one user scope Reno needs. It can't be narrowed: it also lets a token post as the person. */
export const slackWriteScope = 'chat:write';
/** Optional user scopes, only for editing: reading a message first so an edit never overwrites newer text. */
export const slackHistoryScopes = {
  'channels:history': 'Public channels', 'groups:history': 'Private channels', 'im:history': 'Direct messages', 'mpim:history': 'Group DMs',
} as const;
export type SlackHistoryScope = keyof typeof slackHistoryScopes;

/** Optional user scope, only to name a direct message the Slack app isn't in: who it was with. */
export const slackDmNameScope = 'im:read';

/** Scopes beyond what Reno uses, for the least-privilege warning. */
export const extraSlackScopes = (scopes: readonly string[]) =>
  scopes.filter((scope) => scope !== slackWriteScope && scope !== slackDmNameScope && !(scope in slackHistoryScopes));

/** What the person sees about their connected Slack account. The token itself never leaves the backend. */
export type SlackAccount = { id: string; name?: string; scopes: string[]; error?: string; warning?: string; correctionsAsYou: boolean };

type Person = { id: string; name: string };
const control = /(<[^<>]*>)/;
const mention = /^<@([UW][A-Z0-9]{7,})(?:\|[^>]*)?>$/;
/** Slack's own markup: mentions, channels, special mentions and links. Anything else in angle brackets is text. */
const slackMarkup = /(<(?:[@#!]|https?:\/\/|mailto:)[^<>]*>)/;
const unescape = (text: string) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const pattern = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** People mentioned in a message, by ID. */
export const slackMentionIds = (text: string) => new Set([...text.matchAll(/<@([UW][A-Z0-9]{7,})(?:\|[^>]*)?>/g)].map(([, id]) => id));

/**
 * A Slack message as people edit it: mentions of people Reno knows read as @Name, and Slack's escaping is undone.
 * Links, channels and other Slack markup stay as written.
 */
export function slackTextForEditing(text: string, people: readonly Person[]) {
  const names = new Map(people.map(({ id, name }) => [id, name]));
  return text.split(control).map((part, index) => {
    if (index % 2 === 0) return unescape(part);
    const id = mention.exec(part)?.[1];
    return id && names.has(id) ? `@${names.get(id)}` : part;
  }).join('');
}

/**
 * Back to Slack's format. Only people who were mentioned in the original become mentions again, so a name typed as
 * plain text never pings anyone. Text is escaped; Slack markup that was left as written is kept.
 */
export function slackTextFromEditing(text: string, people: readonly Person[], original: string) {
  const mentioned = slackMentionIds(original);
  const byName = new Map<string, string | null>();
  for (const { id, name } of people) {
    if (!mentioned.has(id) || !name.trim()) continue;
    // Two people with one name can't be told apart; leave that name as text.
    byName.set(name, byName.has(name) && byName.get(name) !== id ? null : id);
  }
  const names = [...byName].filter((entry): entry is [string, string] => entry[1] !== null).sort(([a], [b]) => b.length - a.length);
  const nameMatch = names.length ? new RegExp(`@(${names.map(([name]) => pattern(name)).join('|')})(?![\\p{L}\\p{N}_])`, 'gu') : undefined;
  const ids = new Map(names);
  return text.split(slackMarkup).map((part, index) => {
    if (index % 2 === 1) return part;
    if (!nameMatch) return escape(part);
    let out = '';
    let last = 0;
    for (const found of part.matchAll(nameMatch)) {
      out += escape(part.slice(last, found.index)) + `<@${ids.get(found[1])}>`;
      last = found.index + found[0].length;
    }
    return out + escape(part.slice(last));
  }).join('');
}

/** Night where someone is: from 10 PM until 7 AM their time. */
export const nightHours = { from: 22, until: 7 };

/**
 * The local time a Slack message reached each person it was for (the DM's other person, those @mentioned), when Slack
 * shared their time zone: "3:12 AM" for Sam, and whether that's night for them. A time zone Slack gave that this
 * runtime doesn't know is left out.
 */
export function slackLocalTimes(item: { at: number; slackNames?: { zones?: { id: string; name: string; tz: string }[] } }) {
  return (item.slackNames?.zones ?? []).flatMap(({ id, name, tz }) => {
    try {
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit', hourCycle: 'h23' }).formatToParts(item.at);
      const hour = Number(parts.find((part) => part.type === 'hour')?.value);
      const minute = parts.find((part) => part.type === 'minute')?.value ?? '00';
      if (!Number.isInteger(hour) || hour < 0 || hour > 23) return [];
      const time = `${hour % 12 || 12}:${minute} ${hour < 12 ? 'AM' : 'PM'}`;
      return [{ id, name, tz, time, night: hour >= nightHours.from || hour < nightHours.until }];
    } catch { return []; }
  });
}

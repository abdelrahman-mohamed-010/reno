// Slack's Web API. Reads send their fields in the query string; writes as a form or JSON body.
import { z } from 'zod';
import { redact, slackUserId, type SlackChannel, type SlackDestination, type SlackMember } from '../../../packages/core/index';
import { ProviderReadError, readJson, readRetry, send, type RetryPolicy } from './http';

const api = (method: string) => `https://slack.com/api/${method}`;

/** A Slack method called with form fields (POST), such as `auth.test` or `conversations.open`. */
export const slackForm = (method: string, token: string, fields: Record<string, string>, retry?: RetryPolicy) =>
  send(api(method), { token, form: fields, retry });

/** A Slack read method with its fields in the query string (GET), such as `conversations.list`. */
export const slackGet = (method: string, token: string, fields: Record<string, string>, retry?: RetryPolicy) =>
  send(`${api(method)}?${new URLSearchParams(fields)}`, { token, retry });

/** A Slack method called with a JSON body, such as `chat.postMessage`. */
export const slackJson = (method: string, token: string, body: unknown, retry?: RetryPolicy) =>
  send(api(method), { token, json: body, retry });

/** A Slack read, retried, as JSON. Failures throw a ProviderReadError. */
export const slackRead = (method: string, token: string, fields: Record<string, string>) => readJson(slackGet(method, token, fields, readRetry));

// ---------------------------------------------------------------------------------------------
// Members and channels

export const memberId = /^[UW][A-Z0-9]{5,}$/;
export const slackMember = z.object({
  id: z.string(), name: z.string().nullish(), real_name: z.string().nullish(), deleted: z.boolean().optional(),
  is_bot: z.boolean().optional(), is_app_user: z.boolean().optional(), tz: z.string().nullish(),
  profile: z.object({ display_name: z.string().nullish(), real_name: z.string().nullish() }).nullish(),
});
export function directoryMember(row: z.infer<typeof slackMember>): SlackMember | undefined {
  if (row.deleted || row.is_bot || row.is_app_user || row.id === 'USLACKBOT' || !memberId.test(row.id)) return;
  const handle = row.name?.trim().slice(0, 100) || undefined;
  const name = [row.profile?.display_name, row.profile?.real_name, row.real_name, handle]
    .map((value) => value?.trim()).find(Boolean)?.slice(0, 100);
  return { id: row.id, name: name ?? 'Slack member', handle };
}
export const slackUserResponse = z.object({ ok: z.boolean(), error: z.string().optional(), user: slackMember.optional() });
export const slackDirectoryResponse = z.object({
  ok: z.boolean(), error: z.string().optional(), members: z.array(slackMember).optional(),
  response_metadata: z.object({ next_cursor: z.string().optional() }).optional(),
});

export const channelId = /^[CG][A-Z0-9]{5,29}$/;
export const slackConversation = z.object({
  id: z.string(), name: z.string().optional(), is_member: z.boolean().optional(), is_private: z.boolean().optional(),
  is_archived: z.boolean().optional(), is_read_only: z.boolean().optional(), is_frozen: z.boolean().optional(),
  is_thread_only: z.boolean().optional(), is_im: z.boolean().optional(), is_mpim: z.boolean().optional(), user: z.string().optional(),
});
export const slackChannelsResponse = z.object({
  ok: z.boolean(), error: z.string().optional(), channels: z.array(slackConversation).optional(),
  response_metadata: z.object({ next_cursor: z.string().optional() }).optional(),
});
export const slackChannelResponse = z.object({ ok: z.boolean(), error: z.string().optional(), channel: slackConversation.optional() });

export function availableChannel(row: z.infer<typeof slackConversation>): SlackChannel | undefined {
  const name = row.name?.trim().slice(0, 100);
  if (!name || !channelId.test(row.id) || !row.is_member || row.is_archived || row.is_read_only || row.is_frozen ||
      row.is_thread_only || row.is_im || row.is_mpim) return;
  return { id: row.id, name, private: row.is_private ?? false };
}

export function channelError(code?: string) {
  if (code === 'missing_scope' || code === 'invalid_types') {
    return 'Add channels:read for public channels or groups:read for private channels under Bot Token Scopes. Reinstall the Slack app, then use its bot token in Reno.';
  }
  return 'Reno couldn’t access this Slack channel. Invite the Slack app to the channel and check the connection.';
}

// ---------------------------------------------------------------------------------------------
// Names for the IDs in captured messages

/** `recipient`: a DM's other person, with their time zone when Slack shares it. */
/** `hidden`: a direct message the bot isn't in, which only the person's own token may see (readSlackDmAsPerson). */
export type SlackNameLookup = { channel?: string; error?: string; recipient?: { id: string; name: string; tz?: string }; hidden?: boolean };

/** A time zone name as Slack gives it (America/Los_Angeles), or nothing. */
const zoneName = (value?: string | null) => value && value.length <= 60 && /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(value) ? value : undefined;

export async function readSlackMember(token: string, id: string, retry = readRetry) {
  const result = slackUserResponse.safeParse(await readJson(slackGet('users.info', token, { user: id }, retry)).catch(() => null));
  const member = result.success && result.data.ok && result.data.user?.id === id ? directoryMember(result.data.user) : undefined;
  return { member, tz: member ? zoneName(result.success ? result.data.user?.tz : undefined) : undefined, code: result.success ? result.data.error : undefined };
}

export async function readSlackDmRecipient(token: string, userId: string, retry = readRetry): Promise<SlackNameLookup> {
  const { member, tz, code } = await readSlackMember(token, userId, retry);
  if (member) return { channel: `DM with ${member.name}`, recipient: { id: member.id, name: member.name, ...tz && { tz } } };
  if (code === 'missing_scope') return { error: 'Allow users:read on the Slack app, then reinstall it.' };
  if (code === 'invalid_auth' || code === 'token_revoked') return { error: 'Slack rejected this token. Replace it in Settings → Integrations → Slack.' };
  return { error: 'The Slack app couldn’t look up this DM recipient. Check that it’s installed in the same Slack workspace.' };
}

export async function readSlackDestination(token: string, id?: string, retry = readRetry): Promise<SlackNameLookup> {
  if (!id) return {};
  if (slackUserId.test(id)) return readSlackDmRecipient(token, id, retry);
  const result = slackChannelResponse.safeParse(await readJson(slackGet('conversations.info', token, { channel: id }, retry)).catch(() => null));
  const row = result.success && result.data.ok ? result.data.channel : undefined;
  if (row?.is_im && row.user) return readSlackDmRecipient(token, row.user, retry);
  if (row?.name) return { channel: `#${row.name.slice(0, 80)}` };
  switch (result.success ? result.data.error : undefined) {
    case 'missing_scope':
      return { error: id.startsWith('D') ? 'Allow im:read and users:read on the Slack app, then reinstall it.'
        : 'Allow channels:read for public channels or groups:read for private channels, then reinstall the Slack app.' };
    case 'channel_not_found':
    case 'access_denied':
    case 'not_in_channel':
      return id.startsWith('D') ? { error: 'The connected Slack app can’t see this direct message.', hidden: true }
        : { error: 'The connected Slack app can’t see this channel. Check that the app is in the same Slack workspace and invite it if the channel is private.' };
    case 'invalid_auth':
    case 'token_revoked':
      return { error: 'Slack rejected this token. Replace it in Settings → Integrations → Slack.' };
    default:
      return { error: 'Reno couldn’t look up this conversation in Slack.' };
  }
}

/**
 * A direct message the bot isn't in (the agent sent it as the person), read with the person's own Slack token:
 * `conversations.info` says who the other person is (it needs the optional im:read scope), and the bot names them.
 */
export async function readSlackDmAsPerson(personToken: string, botToken: string, id: string, retry = readRetry): Promise<SlackNameLookup> {
  const result = slackChannelResponse.safeParse(await readJson(slackGet('conversations.info', personToken, { channel: id }, retry)).catch(() => null));
  const row = result.success && result.data.ok ? result.data.channel : undefined;
  if (row?.is_im && row.user) return readSlackDmRecipient(botToken, row.user, retry);
  switch (result.success ? result.data.error : undefined) {
    case 'missing_scope':
      return { error: 'To name direct messages, add im:read to your Slack account’s User Token Scopes, reinstall the app and paste the new token in Settings → Integrations → Slack.' };
    case 'invalid_auth':
    case 'token_revoked':
    case 'account_inactive':
      return { error: 'Slack rejected your Slack account’s token. Replace it in Settings → Integrations → Slack.' };
    default:
      return { error: 'Neither the Slack app nor your Slack account can see this direct message.' };
  }
}

const conversationId = /^[CDG][A-Z0-9]{5,29}$/;
const messageTimestamp = /^\d{1,16}\.\d{1,6}$/;
const permalinkResponse = z.object({ ok: z.literal(true), permalink: z.string() });

export function slackMessageUrl(value?: string, channel?: string, timestamp?: string, threadTimestamp?: string) {
  if (!value || value.length > 1000) return;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !/^(?:[a-z0-9-]+\.)?slack\.com$/.test(url.hostname)) return;
    const message = /^\/archives\/([CDG][A-Z0-9]{5,29})\/p(\d{2,22})\/?$/.exec(url.pathname);
    if (!message || channel && conversationId.test(channel) && channel !== message[1] ||
        timestamp && messageTimestamp.test(timestamp) && timestamp.replace('.', '') !== message[2]) return;
    const thread = url.searchParams.get('thread_ts') ?? threadTimestamp;
    url.search = '';
    url.hash = '';
    if (thread && messageTimestamp.test(thread)) {
      url.searchParams.set('thread_ts', thread);
      url.searchParams.set('cid', message[1]);
    }
    if (redact(url.href) === url.href) return url.href;
  } catch { /* The capture may not contain a Slack permalink. */ }
}

/** A best-effort lookup. The alert still goes out if Slack cannot see the original message. */
export async function readSlackMessageUrl(token: string, channel?: string, timestamp?: string) {
  if (!channel || !timestamp || !conversationId.test(channel) || !messageTimestamp.test(timestamp)) return;
  const data = await readJson(slackGet('chat.getPermalink', token, { channel, message_ts: timestamp })).catch(() => null);
  const parsed = permalinkResponse.safeParse(data);
  if (parsed.success) return slackMessageUrl(parsed.data.permalink, channel, timestamp);
}

// ---------------------------------------------------------------------------------------------
// Sending notifications

export class SlackRateLimit extends Error {
  readonly delay: number;

  constructor(retryAfter: string | null) {
    super('Slack rate limited the notification');
    const seconds = Number(retryAfter);
    this.delay = Number.isFinite(seconds) && seconds > 0 ? seconds * 1_000 : 1_000;
  }
}

async function slackNotificationChannel(token: string, destination: SlackDestination) {
  if (destination.kind === 'channel') return destination.id;
  const open = z.object({ ok: z.literal(true), channel: z.object({ id: z.string() }) });
  try {
    const conversation = open.parse(await readJson(slackForm('conversations.open', token, { users: destination.id }, readRetry)));
    return conversation.channel.id;
  } catch (error) {
    if (error instanceof ProviderReadError && error.status === 429) throw new SlackRateLimit(error.retryAfter);
    throw error;
  }
}

/** Sends a notification and returns where it landed, so later updates can reply in its thread. */
export async function sendSlack(token: string, destination: SlackDestination, parts: readonly { text: string; url?: string }[],
  url?: string, thread?: { channel: string; ts: string }) {
  const channel = thread?.channel ?? await slackNotificationChannel(token, destination);
  const elements = [];
  let text = '';
  for (const part of parts) {
    const segment = part.text.slice(0, Math.max(0, 2800 - text.length));
    if (!segment) continue;
    text += segment;
    elements.push(part.url ? { type: 'link', url: part.url, text: segment } : { type: 'text', text: segment });
  }
  const blocks: unknown[] = [elements.some((part) => part.type === 'link')
    ? { type: 'rich_text', elements: [{ type: 'rich_text_section', elements }] }
    : { type: 'section', text: { type: 'plain_text', text } }];
  if (url) blocks.push({ type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text: 'Open in Reno' }, url }] });
  // A timed-out write may still have reached Slack, so don't retry the send.
  const response = await slackJson('chat.postMessage', token,
    { channel, text, blocks, mrkdwn: false, unfurl_links: false, unfurl_media: false, ...(thread && { thread_ts: thread.ts }) });
  if (response.status === 429) throw new SlackRateLimit(response.headers.get('Retry-After'));
  if (!response.ok) throw new ProviderReadError(response.status, null);
  const sent = z.object({ ok: z.literal(true), ts: z.string().optional() }).parse(await response.json());
  return { channel, ts: sent.ts };
}

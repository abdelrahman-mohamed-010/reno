// Turning a message (messages.ts) into what a channel sends: each captured action becomes its title and a link to
// where it happened, or to Reno. Workflow steps send through here (workflows/lib/delivery.ts).
import { env, type ActionCtx } from '../../_generated/server';
import type { Id } from '../../_generated/dataModel';
import { displayTitle, redact, slackId, type Action, type MessageSegment, type RedactionRule } from '../../../packages/core/index';
import { noRetry } from '../../integrations/providers/http';
import { readSlackDestination } from '../../integrations/providers/slack';
import { notificationSource } from './links';
import type { Message } from './messages';

export type Scope = { userId: string; workspaceId?: Id<'workspaces'> };
export type RenderedMessage = { subject: string; parts: { text: string; url?: string }[]; url?: string };

export function renoLink(path: string, workspaceId?: string) {
  const base = env.SITE_URL;
  if (!base?.startsWith('https://')) return undefined;
  const [pathname, query] = path.split('?');
  const params = new URLSearchParams(query);
  if (workspaceId) params.set('workspace', workspaceId);
  return base.replace(/\/$/, '') + pathname + (params.size ? `?${params}` : '');
}

async function actionSubject(item: Action, slackToken?: string) {
  const title = displayTitle(item);
  let place = item.slackNames?.channel ?? item.destination;
  if (item.app === 'slack' && (!place || slackId.test(place))) {
    const id = [place, item.refs.channel].find((value) => value && slackId.test(value));
    place = slackToken ? (await readSlackDestination(slackToken, id, noRetry)).channel ?? '' : '';
  }
  return place && !title.includes(place) ? `${title} · ${place}` : title;
}

/** Renders a message. Secrets are redacted from every part; links come from the provider or Reno. */
export async function renderMessage(ctx: ActionCtx, scope: Scope, message: Message, slackToken?: string, customRedactions?: RedactionRule[]): Promise<RenderedMessage> {
  const url = renoLink(message.path, scope.workspaceId);
  const parts = await Promise.all(message.parts.map(async (part) => {
    if (typeof part === 'string') return { text: redact(part, customRedactions) };
    const [subject, source] = await Promise.all([actionSubject(part, slackToken), notificationSource(ctx, scope, part, slackToken)]);
    return { text: redact(subject, customRedactions), url: source ?? renoLink(`/actions/${encodeURIComponent(part.id)}`, scope.workspaceId) };
  }));
  return { subject: redact(message.subject, customRedactions), parts, url };
}

/**
 * The person's headline above the message (workflows/message.ts fills its fields). Its text is redacted like the rest;
 * {link} becomes the link to Reno, and is left out when this server has no public address.
 */
export function withHeadline(message: RenderedMessage, segments: MessageSegment[], customRedactions?: RedactionRule[]): RenderedMessage {
  const parts = segments.flatMap((segment) => segment.link ? (message.url ? [{ text: segment.text, url: message.url }] : []) : [{ text: redact(segment.text, customRedactions) }]);
  return parts.some(({ text }) => text.trim()) ? { ...message, parts: [...parts, { text: '\n' }, ...message.parts] } : message;
}

/** Lines appended after the message, such as what a workflow changed. */
export const withLines = (message: RenderedMessage, lines: string[], customRedactions?: RedactionRule[]): RenderedMessage =>
  lines.length ? { ...message, parts: [...message.parts, { text: `\n${lines.map((line) => redact(line, customRedactions)).join('\n')}` }] } : message;

const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

export function emailBody(message: RenderedMessage) {
  const text = message.parts.map(({ text, url }) => url ? `${text} (${url})` : text).join('') + (message.url ? `\n\nOpen in Reno: ${message.url}` : '');
  const html = `<div style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.5;white-space:pre-wrap">${
    message.parts.map(({ text, url }) => url ? `<a href="${escape(url)}">${escape(text)}</a>` : escape(text)).join('')
  }${message.url ? `<p><a href="${escape(message.url)}">Open in Reno</a></p>` : ''}</div>`;
  return { text, html };
}

// Notifications: what each one says, when it may be sent (quiet hours, once per key), and delivering it through a
// channel (channels.ts), retrying when the provider rate limits.
import { v, type Infer } from 'convex/values';
import { env, type ActionCtx } from '../../_generated/server';
import { internal } from '../../_generated/api';
import type { Doc } from '../../_generated/dataModel';
import {
  attentionReason, checkLabel, claimAlarm, correction, displayTitle, quietHoursActive, redact, slackActivityDestination, slackDestination, slackId,
  type Action, type ClaimCheck, type Settings,
} from '../../../packages/core/index';
import { decrypt } from '../../model/crypto';
import { slackChannel, type NotificationChannel } from './channels';
import { notificationSource } from './links';
import { workspaceId } from '../../validators';
import { noRetry } from '../../integrations/providers/http';
import { readSlackDestination } from '../../integrations/providers/slack';

const minute = 60_000;
export const scope = { userId: v.string(), workspaceId };
const destination = v.object({ kind: v.union(v.literal('dm'), v.literal('channel')), id: v.string() });

/** One notification to deliver: a session summary, or an alert about an action, a Sentry recurrence or a claim. */
export const notification = v.union(
  v.object({ ...scope, kind: v.literal('summary'), sessionId: v.string() }),
  v.object({ ...scope, kind: v.union(v.literal('activity'), v.literal('sentry'), v.literal('claim')), id: v.string(), destination }),
);
export type Notification = Infer<typeof notification>;

/** Every notification goes through this channel today. Choosing a channel per workspace is the place to grow. */
const channel: NotificationChannel = slackChannel;

function quiet(settings: Settings) {
  if (!quietHoursActive(settings)) return false;
  const current = new Intl.DateTimeFormat('en-GB', {
    timeZone: settings.timeZone ?? 'UTC', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date());
  if (settings.quietStart < settings.quietEnd) return current >= settings.quietStart && current < settings.quietEnd;
  return current >= settings.quietStart || current < settings.quietEnd;
}

function renoLink(path: string, workspaceId?: string) {
  const base = env.SITE_URL;
  if (!base?.startsWith('https://')) return undefined;
  return base.replace(/\/$/, '') + path + (workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : '');
}

function summaryText(actions: Action[]) {
  const counts = new Map<string, number>();
  for (const item of actions) if (item.result === 'ok') counts.set(item.app, (counts.get(item.app) ?? 0) + 1);
  const total = [...counts.values()].reduce((sum, value) => sum + value, 0);
  if (!total) return;
  const appCounts = [...counts].map(([name, count]) => `${name}: ${count}`).join(', ');
  return `${total} action${total === 1 ? '' : 's'} reached shared tools (${appCounts}).`;
}

async function actionSubject(item: Action, token: string) {
  const title = displayTitle(item);
  let place = item.slackNames?.channel ?? item.destination;
  if (item.app === 'slack' && (!place || slackId.test(place))) {
    const id = [place, item.refs.channel].find((value) => value && slackId.test(value));
    place = (await readSlackDestination(token, id, noRetry)).channel ?? '';
  }
  return place && !title.includes(place) ? `${title} · ${place}` : title;
}

function claimText(name: string, claim: Doc<'statements'>, item: Action) {
  const heading = claim.state === 'broke_later' ? 'A claim stopped holding' : 'A claim isn’t true';
  const failed = claim.checks.filter((check) => check.state === 'fails').map((check) => `• ${check.note ?? checkLabel(check as ClaimCheck)}`);
  const unchecked = claim.checks.filter((check) => check.state === 'unavailable').length;
  const fix = correction(claim.checks as ClaimCheck[]);
  return [
    `${name} · ${heading}\nIn `, item,
    ['', `“${claim.quote}”`, ...failed,
      ...(unchecked ? [`${unchecked} other part${unchecked === 1 ? '' : 's'} couldn’t be checked.`] : []),
      ...(fix ? [`Suggested correction: ${fix}`] : []),
    ].join('\n'),
  ];
}

/** What to send for a notification and where, or undefined when it no longer applies (settings changed, item reviewed). */
async function notificationContent(ctx: ActionCtx, job: Notification) {
  const { userId, workspaceId } = job;
  if (job.kind === 'claim') {
    const context = await ctx.runQuery(internal.notifications.delivery.claimContext, { userId, workspaceId, id: job.id });
    if (!context || !claimAlarm(context.claim.state)) return undefined;
    const target = slackDestination(context.settings);
    if (!target || target.id !== job.destination.id || target.kind !== job.destination.kind) return undefined;
    // Repeats of the same statement in a session share one alert per state.
    return {
      settings: context.settings, target, parts: claimText(context.name, context.claim, context.item),
      path: `/actions/${encodeURIComponent(context.item.id)}`, key: `claim:${context.claim.shareKey}:${context.claim.state}`,
      // Reply under the item's earlier notification only when it went to the same destination.
      thread: context.thread?.target === target.id ? { channel: context.thread.channel, ts: context.thread.ts } : undefined,
      urgent: context.settings.urgentDuringQuiet !== false,
    };
  }
  if (job.kind === 'summary') {
    const { session, actions, settings } = await ctx.runQuery(internal.capture.ingest.context, { userId, workspaceId, sessionId: job.sessionId });
    const target = slackDestination(settings);
    if (!session?.endedAt || !settings.summaries || !target) return undefined;
    const text = summaryText(actions);
    if (!text) return undefined;
    return { settings, target, parts: [text], path: `/sessions/${encodeURIComponent(job.sessionId)}`, key: `summary:${job.sessionId}` };
  }
  const context = await ctx.runQuery(internal.notifications.delivery.activityContext, { userId, workspaceId, id: job.id });
  if (!context) return undefined;
  const { item, settings, name } = context;
  const target = slackActivityDestination(settings, item);
  if (!target || target.id !== job.destination.id || target.kind !== job.destination.kind) return undefined;
  if (job.kind === 'sentry' && (!item.sentryOutcome?.events || item.reviewed)) return undefined;
  const reason = attentionReason(item);
  const parts = [reason ? `${name} · Needs attention\n` : `${name} · `, item, ...(reason ? [`\n${reason}`] : [])];
  return { settings, target, parts, path: `/actions/${encodeURIComponent(item.id)}`, key: `${job.kind}:${item.id}` };
}

/**
 * Delivers one notification. Waits out quiet hours (unless it's urgent), sends each key once, retries rate limits
 * with backoff, and records delivery problems on the connection so Settings shows them.
 */
export async function deliver(ctx: ActionCtx, job: Notification, attempt = 0): Promise<void> {
  const content = await notificationContent(ctx, job);
  if (!content) return;
  const { settings, target, key, parts, path } = content;
  const thread = 'thread' in content ? content.thread : undefined;
  const urgent = 'urgent' in content && content.urgent;
  const { userId, workspaceId } = job;
  const connection = await ctx.runQuery(internal.integrations.connections.get, { userId, workspaceId, provider: channel.provider });
  if (!connection) return;
  if (quiet(settings) && !urgent) {
    await ctx.scheduler.runAfter(30 * minute, internal.notifications.delivery.deliverNotification, { notification: job, attempt });
    return;
  }
  const reservation = await ctx.runMutation(internal.notifications.delivery.reserveNotification, { userId, key });
  if (!reservation) return;
  try {
    const token = await decrypt(connection.encryptedToken);
    const url = renoLink(path, workspaceId);
    const message = await Promise.all(parts.map(async (part) => {
      if (typeof part === 'string') return { text: redact(part) };
      const [subject, source] = await Promise.all([
        actionSubject(part, token), notificationSource(ctx, { userId, workspaceId }, part, token),
      ]);
      return { text: redact(subject), url: source ?? url };
    }));
    const sent = await channel.send(token, target, { parts: message, url, thread });
    await ctx.runMutation(internal.notifications.delivery.saveDelivery, { reservation, target: target.id, channel: sent.channel, ts: sent.ts });
  } catch (error) {
    const wait = channel.retryAfter(error);
    if (wait !== undefined && attempt < 5) {
      const delay = Math.max(wait, 1_000 * 2 ** attempt) + Math.floor(Math.random() * 1_000);
      await ctx.runMutation(internal.notifications.delivery.retryNotification, { reservation, notification: job, attempt: attempt + 1, delay });
      return;
    }
    await ctx.runMutation(internal.integrations.connections.setStatus, { id: connection._id, encryptedToken: connection.encryptedToken, error: channel.failure });
    return;
  }
  if (connection.error) await ctx.runMutation(internal.integrations.connections.setStatus, {
    id: connection._id, encryptedToken: connection.encryptedToken,
  });
}

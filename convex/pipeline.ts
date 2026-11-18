import { v, type Infer } from 'convex/values';
import { internalAction, internalMutation, internalQuery, type ActionCtx } from './_generated/server';
import { internal } from './_generated/api';
import {
  attentionReason, checkLabel, claimAlarm, correction, defaultSettings, redact, slackActivityDestination, slackDestination,
  type Action, type ClaimCheck, type Settings,
} from '../packages/core/index';
import type { Doc } from './_generated/dataModel';
import { decrypt } from './lib';
import { sendSlack, SlackRateLimit } from './sources';
import { workspaceId } from './validators';

const minute = 60_000;
const scope = { userId: v.string(), workspaceId };
const destination = v.object({ kind: v.union(v.literal('dm'), v.literal('channel')), id: v.string() });
const notification = v.union(
  v.object({ ...scope, kind: v.literal('summary'), sessionId: v.string() }),
  v.object({ ...scope, kind: v.union(v.literal('activity'), v.literal('sentry'), v.literal('claim')), id: v.string(), destination }),
);
type Notification = Infer<typeof notification>;

const priorRecheck = { id: v.id('statements'), manual: v.optional(v.boolean()) };
export const processEvent = internalAction({ args: { eventId: v.id('events') }, handler: () => null });
export const queueRecheck = internalMutation({ args: priorRecheck, handler: () => null });
export const recheck = internalAction({ args: priorRecheck, handler: () => null });

function quiet(settings: Settings) {
  if (!settings.quietStart || !settings.quietEnd || settings.quietStart === settings.quietEnd) return false;
  const current = new Intl.DateTimeFormat('en-GB', {
    timeZone: settings.timeZone ?? 'UTC', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date());
  if (settings.quietStart < settings.quietEnd) return current >= settings.quietStart && current < settings.quietEnd;
  return current >= settings.quietStart || current < settings.quietEnd;
}

export const reserveNotification = internalMutation({
  args: { userId: v.string(), key: v.string() },
  handler: async (ctx, args) => {
    const existing = await ctx.db.query('notifications').withIndex('by_user_key', (q) => q.eq('userId', args.userId).eq('key', args.key)).unique();
    if (existing) return null;
    return await ctx.db.insert('notifications', { ...args, at: Date.now() });
  },
});

export const saveDelivery = internalMutation({
  args: { reservation: v.id('notifications'), target: v.string(), channel: v.string(), ts: v.optional(v.string()) },
  handler: async (ctx, { reservation, target, channel, ts }) => {
    if (await ctx.db.get('notifications', reservation)) await ctx.db.patch('notifications', reservation, { target, channel, ts });
  },
});

export const claimContext = internalQuery({
  args: { ...scope, id: v.string() },
  handler: async (ctx, { userId, workspaceId, id }) => {
    const claim = await ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
    if (!claim || claim.workspaceId !== workspaceId) return null;
    const [item, config, workspace, thread] = await Promise.all([
      ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', claim.actionId)).unique(),
      ctx.db.query('workspace').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).unique(),
      workspaceId ? ctx.db.get('workspaces', workspaceId) : null,
      ctx.db.query('notifications').withIndex('by_user_key', (q) => q.eq('userId', userId).eq('key', `activity:${claim.actionId}`)).unique(),
    ]);
    if (!item || item.workspaceId !== workspaceId) return null;
    return {
      claim, item, settings: config?.settings ?? defaultSettings, name: workspace?.name ?? config?.personalName ?? 'Personal',
      thread: thread?.channel && thread.ts && thread.target ? { target: thread.target, channel: thread.channel, ts: thread.ts } : undefined,
    };
  },
});

export const retryNotification = internalMutation({
  args: { notification, reservation: v.id('notifications'), delay: v.number(), attempt: v.number() },
  handler: async (ctx, { reservation, delay, notification, attempt }) => {
    if (!await ctx.db.get('notifications', reservation)) return;
    await ctx.db.delete('notifications', reservation);
    await ctx.scheduler.runAfter(delay, internal.pipeline.deliverNotification, { notification, attempt });
  },
});

export const activityContext = internalQuery({
  args: { ...scope, id: v.string() },
  handler: async (ctx, { userId, workspaceId, id }) => {
    const [item, config, workspace] = await Promise.all([
      ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique(),
      ctx.db.query('workspace').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).unique(),
      workspaceId ? ctx.db.get('workspaces', workspaceId) : null,
    ]);
    if (!item || item.workspaceId !== workspaceId) return null;
    return { item, settings: config?.settings ?? defaultSettings, name: workspace?.name ?? config?.personalName ?? 'Personal' };
  },
});

function renoLink(path: string, workspaceId?: string) {
  const base = process.env.SITE_URL;
  if (!base?.startsWith('https://')) return undefined;
  return base.replace(/\/$/, '') + path + (workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : '');
}

function summaryText(actions: Action[]) {
  const counts = new Map<string, number>();
  for (const item of actions) if (item.result === 'ok') counts.set(item.app, (counts.get(item.app) ?? 0) + 1);
  const total = [...counts.values()].reduce((sum, value) => sum + value, 0);
  const appCounts = [...counts].map(([name, count]) => `${name}: ${count}`).join(', ');
  return total ? `${total} actions reached shared tools (${appCounts}).` : 'No actions reached shared tools in this session.';
}

function claimText(name: string, claim: Doc<'statements'>, item: Doc<'actions'>) {
  const heading = claim.state === 'broke_later' ? 'A claim stopped holding' : 'A claim isn’t true';
  const where = claim.audience === 'you' ? 'In the final report to you' : `In ${item.destination ? `${item.title} · ${item.destination}` : item.title}`;
  const failed = claim.checks.filter((check) => check.state === 'fails').map((check) => `• ${check.note ?? checkLabel(check as ClaimCheck)}`);
  const unchecked = claim.checks.filter((check) => check.state === 'unavailable').length;
  const fix = correction(claim.checks as ClaimCheck[]);
  return [
    `${name} · ${heading}`, where, `“${claim.quote}”`, ...failed,
    ...(unchecked ? [`${unchecked} other part${unchecked === 1 ? '' : 's'} couldn’t be checked.`] : []),
    ...(fix && claim.audience === 'others' ? [`Suggested correction: ${fix}`] : []),
  ].join('\n');
}

async function notificationContent(ctx: ActionCtx, job: Notification) {
  const { userId, workspaceId } = job;
  if (job.kind === 'claim') {
    const context = await ctx.runQuery(internal.pipeline.claimContext, { userId, workspaceId, id: job.id });
    if (!context || !claimAlarm(context.claim.state)) return undefined;
    const target = slackDestination(context.settings);
    if (!target || target.id !== job.destination.id || target.kind !== job.destination.kind) return undefined;
    // Repeats of the same statement in a session share one alert per state.
    return {
      settings: context.settings, target, text: claimText(context.name, context.claim, context.item),
      path: `/actions/${encodeURIComponent(context.item.id)}`, key: `claim:${context.claim.shareKey}:${context.claim.state}`,
      // Reply under the item's earlier notification only when it went to the same destination.
      thread: context.thread?.target === target.id ? { channel: context.thread.channel, ts: context.thread.ts } : undefined,
      urgent: context.claim.audience === 'others' && context.settings.urgentDuringQuiet !== false,
    };
  }
  if (job.kind === 'summary') {
    const { session, actions, settings } = await ctx.runQuery(internal.capture.context, { userId, workspaceId, sessionId: job.sessionId });
    const target = slackDestination(settings);
    if (!session?.endedAt || !settings.summaries || !target) return undefined;
    return { settings, target, text: summaryText(actions), path: `/sessions/${encodeURIComponent(job.sessionId)}`, key: `summary:${job.sessionId}` };
  }
  const context = await ctx.runQuery(internal.pipeline.activityContext, { userId, workspaceId, id: job.id });
  if (!context) return undefined;
  const { item, settings, name } = context;
  const target = slackActivityDestination(settings, item);
  if (!target || target.id !== job.destination.id || target.kind !== job.destination.kind) return undefined;
  if (job.kind === 'sentry' && (!item.sentryOutcome?.events || item.reviewed)) return undefined;
  const reason = attentionReason(item);
  const subject = item.destination && !item.title.includes(item.destination) ? `${item.title} · ${item.destination}` : item.title;
  const text = reason ? `${name} · Needs attention\n${subject}\n${reason}` : `${name} · ${subject}`;
  return { settings, target, text, path: `/actions/${encodeURIComponent(item.id)}`, key: `${job.kind}:${item.id}` };
}

async function deliver(ctx: ActionCtx, job: Notification, attempt = 0): Promise<void> {
  const content = await notificationContent(ctx, job);
  if (!content) return;
  const { settings, target, key, text, path } = content;
  const thread = 'thread' in content ? content.thread : undefined;
  const urgent = 'urgent' in content && content.urgent;
  const { userId, workspaceId } = job;
  const connection = await ctx.runQuery(internal.workspace.getConnection, { userId, workspaceId, provider: 'slack' });
  if (!connection) return;
  if (quiet(settings) && !urgent) {
    await ctx.scheduler.runAfter(30 * minute, internal.pipeline.deliverNotification, { notification: job, attempt });
    return;
  }
  const reservation = await ctx.runMutation(internal.pipeline.reserveNotification, { userId, key });
  if (!reservation) return;
  try {
    const sent = await sendSlack(await decrypt(connection.encryptedToken), target, redact(text).slice(0, 2800), renoLink(path, workspaceId), thread);
    await ctx.runMutation(internal.pipeline.saveDelivery, { reservation, target: target.id, channel: sent.channel, ts: sent.ts });
  } catch (error) {
    if (error instanceof SlackRateLimit && attempt < 5) {
      const delay = Math.max(error.delay, 1_000 * 2 ** attempt) + Math.floor(Math.random() * 1_000);
      await ctx.runMutation(internal.pipeline.retryNotification, { reservation, notification: job, attempt: attempt + 1, delay });
      return;
    }
    await ctx.runMutation(internal.workspace.connectionStatus, {
      id: connection._id, encryptedToken: connection.encryptedToken, error: 'Slack couldn’t deliver the Reno notification. Check the destination and permissions.',
    });
    return;
  }
  if (connection.error) await ctx.runMutation(internal.workspace.connectionStatus, {
    id: connection._id, encryptedToken: connection.encryptedToken,
  });
}

export const deliverNotification = internalAction({
  args: { notification, attempt: v.optional(v.number()) },
  handler: async (ctx, { notification, attempt }): Promise<void> => deliver(ctx, notification, attempt),
});

export const notify = internalAction({
  args: { ...scope, sessionId: v.string(), claimId: v.optional(v.id('statements')), actionId: v.optional(v.id('actions')) },
  handler: async (ctx, { claimId, actionId, ...job }): Promise<void> => {
    if (claimId || actionId) return;
    await deliver(ctx, { ...job, kind: 'summary' });
  },
});

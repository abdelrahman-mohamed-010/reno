// Notifications: delivery, sending each one once, and the context each kind needs. The logic is in lib/deliver.ts.
import { v } from 'convex/values';
import { internalAction, internalMutation, internalQuery } from '../_generated/server';
import { internal } from '../_generated/api';
import { defaultSettings } from '../../packages/core/index';
import { workspaceRow } from '../model/settings';
import { deliver, notification, scope } from './lib/deliver';

/** Reserves a notification key, so each one is sent once. Null when it was already sent. */
export const reserveNotification = internalMutation({
  args: { userId: v.string(), key: v.string() },
  handler: async (ctx, args) => {
    const existing = await ctx.db.query('notifications').withIndex('by_user_key', (q) => q.eq('userId', args.userId).eq('key', args.key)).unique();
    if (existing) return null;
    return await ctx.db.insert('notifications', { ...args, at: Date.now() });
  },
});

/** Remembers where a notification landed, so later ones about the same item reply in its thread. */
export const saveDelivery = internalMutation({
  args: { reservation: v.id('notifications'), target: v.string(), channel: v.string(), ts: v.optional(v.string()) },
  handler: async (ctx, { reservation, target, channel, ts }) => {
    if (await ctx.db.get('notifications', reservation)) await ctx.db.patch('notifications', reservation, { target, channel, ts });
  },
});

/** Releases a reservation and schedules another attempt, after a rate limit. */
export const retryNotification = internalMutation({
  args: { notification, reservation: v.id('notifications'), delay: v.number(), attempt: v.number() },
  handler: async (ctx, { reservation, delay, notification, attempt }) => {
    if (!await ctx.db.get('notifications', reservation)) return;
    await ctx.db.delete('notifications', reservation);
    await ctx.scheduler.runAfter(delay, internal.notifications.delivery.deliverNotification, { notification, attempt });
  },
});

export const claimContext = internalQuery({
  args: { ...scope, id: v.string() },
  handler: async (ctx, { userId, workspaceId, id }) => {
    const claim = await ctx.db.query('statements').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique();
    if (!claim || claim.archivedAt || claim.workspaceId !== workspaceId) return null;
    const [item, config, workspace, thread] = await Promise.all([
      ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', claim.actionId)).unique(),
      workspaceRow(ctx, { userId, workspaceId }),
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

export const activityContext = internalQuery({
  args: { ...scope, id: v.string() },
  handler: async (ctx, { userId, workspaceId, id }) => {
    const [item, config, workspace] = await Promise.all([
      ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', id)).unique(),
      workspaceRow(ctx, { userId, workspaceId }),
      workspaceId ? ctx.db.get('workspaces', workspaceId) : null,
    ]);
    if (!item || item.workspaceId !== workspaceId) return null;
    return { item, settings: config?.settings ?? defaultSettings, name: workspace?.name ?? config?.personalName ?? 'Personal' };
  },
});

export const deliverNotification = internalAction({
  args: { notification, attempt: v.optional(v.number()) },
  handler: async (ctx, { notification, attempt }): Promise<void> => deliver(ctx, notification, attempt),
});

/** A session ended: send its summary. Action and claim alerts go through deliverNotification instead. */
export const notify = internalAction({
  args: { ...scope, sessionId: v.string(), claimId: v.optional(v.id('statements')), actionId: v.optional(v.id('actions')) },
  handler: async (ctx, { claimId, actionId, ...job }): Promise<void> => {
    if (claimId || actionId) return;
    await deliver(ctx, { ...job, kind: 'summary' });
  },
});

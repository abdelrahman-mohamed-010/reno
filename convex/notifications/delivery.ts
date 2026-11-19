// Sending each message once, and remembering where it landed so later messages about the same item reply in its
// thread. Workflow steps (workflows/lib/delivery.ts) decide what to send and where; messages live in lib/.
import { v } from 'convex/values';
import { internalMutation, internalQuery } from '../_generated/server';

const threadKey = (actionId: string, target: string) => `thread:${actionId}:${target}`;

/** Reserves a message key, so each message is sent once. Null when it was already sent. */
export const reserveNotification = internalMutation({
  args: { userId: v.string(), key: v.string() },
  handler: async (ctx, args) => {
    const existing = await ctx.db.query('notifications').withIndex('by_user_key', (q) => q.eq('userId', args.userId).eq('key', args.key)).unique();
    if (existing) return null;
    return await ctx.db.insert('notifications', { ...args, at: Date.now() });
  },
});

/** Gives a reservation back when the provider refused the message (a rate limit), so it can be sent later. */
export const releaseNotification = internalMutation({
  args: { reservation: v.id('notifications') },
  handler: async (ctx, { reservation }) => {
    if (await ctx.db.get('notifications', reservation)) await ctx.db.delete('notifications', reservation);
  },
});

/**
 * Remembers where a message landed. The first message about an item at a destination becomes the thread that later
 * messages about it reply in.
 */
export const saveDelivery = internalMutation({
  args: { userId: v.string(), reservation: v.id('notifications'), target: v.string(), channel: v.string(), ts: v.optional(v.string()), actionId: v.optional(v.string()) },
  handler: async (ctx, { userId, reservation, target, channel, ts, actionId }) => {
    if (await ctx.db.get('notifications', reservation)) await ctx.db.patch('notifications', reservation, { target, channel, ts });
    if (!actionId || !ts) return;
    const key = threadKey(actionId, target);
    const thread = await ctx.db.query('notifications').withIndex('by_user_key', (q) => q.eq('userId', userId).eq('key', key)).unique();
    if (!thread) await ctx.db.insert('notifications', { userId, key, at: Date.now(), target, channel, ts });
  },
});

/** The thread of Reno's earlier message about an item at this destination, if there is one. */
export const threadFor = internalQuery({
  args: { userId: v.string(), actionId: v.string(), target: v.string() },
  handler: async (ctx, { userId, actionId, target }) => {
    const find = (key: string) => ctx.db.query('notifications').withIndex('by_user_key', (q) => q.eq('userId', userId).eq('key', key)).unique();
    // Alerts sent before workflows were keyed by the action alone. They stay usable until retention removes them.
    const row = await find(threadKey(actionId, target)) ?? await find(`activity:${actionId}`);
    return row?.channel && row.ts && row.target === target ? { channel: row.channel, ts: row.ts } : null;
  },
});

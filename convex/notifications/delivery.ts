// Sending each message once, and remembering where it landed so later messages about the same item reply in its
// thread. Workflow steps (workflows/lib/delivery.ts) decide what to send and where; messages live in lib/. When an item's
// claim problem resolves, Reno replies once in each thread it started about it (`followUp`).
import { v } from 'convex/values';
import { internalAction, internalMutation, internalQuery } from '../_generated/server';
import { internal } from '../_generated/api';
import { claimAlarm, claimResolution, quietHours, resolvedUpdate, type ClaimCheck, type ClaimResolution } from '../../packages/core/index';
import { decrypt } from '../model/crypto';
import { readerTime } from '../model/preferences';
import { loadSettings } from '../model/settings';
import { currentClaims } from '../claims/lib/queue';
import { workspaceId } from '../validators';
import { slackChannel } from './lib/channels';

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
 * messages about it reply in; it names the item, so a follow-up finds every thread about it.
 */
export const saveDelivery = internalMutation({
  args: { userId: v.string(), reservation: v.id('notifications'), target: v.string(), channel: v.string(), ts: v.optional(v.string()), actionId: v.optional(v.string()) },
  handler: async (ctx, { userId, reservation, target, channel, ts, actionId }) => {
    if (await ctx.db.get('notifications', reservation)) await ctx.db.patch('notifications', reservation, { target, channel, ts });
    if (!actionId || !ts) return;
    const key = threadKey(actionId, target);
    const thread = await ctx.db.query('notifications').withIndex('by_user_key', (q) => q.eq('userId', userId).eq('key', key)).unique();
    if (!thread) await ctx.db.insert('notifications', { userId, key, at: Date.now(), target, channel, ts, actionId });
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

// ---------------------------------------------------------------------------------------------
// Follow-ups: "Update: #24 merged at 3:15 PM, so this is true now." in Reno's own alert threads, once per thread.

const scope = { userId: v.string(), workspaceId, actionId: v.string() };

export const followUpContext = internalQuery({
  args: scope,
  handler: async (ctx, { userId, workspaceId, actionId }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    // Still resolved: a check that failed again since takes it back, and then there's nothing to say.
    if (!item || item.workspaceId !== workspaceId || !item.claimResolved) return null;
    const threads = (await ctx.db.query('notifications').withIndex('by_user_action', (q) => q.eq('userId', userId).eq('actionId', actionId)).take(20))
      .flatMap((row) => row.key.startsWith('thread:') && row.target && row.channel && row.ts ? [{ target: row.target, channel: row.channel, ts: row.ts }] : []);
    if (!threads.length) return null;
    const [settings, slack, time, claims] = await Promise.all([
      loadSettings(ctx, { userId, workspaceId }),
      ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', 'slack')).unique(),
      readerTime(ctx, { userId, workspaceId }),
      currentClaims(ctx, userId, actionId).take(50),
    ]);
    // The statement whose resolution is the item's: the alarm that resolved last.
    const resolved = claims.flatMap((claim) => {
      const resolution = claim.workspaceId === workspaceId && claimAlarm(claim.state) ? claimResolution(claim) : undefined;
      return resolution ? [{ checks: claim.checks as ClaimCheck[], resolved: resolution }] : [];
    }).sort((a, b) => b.resolved.at - a.resolved.at)[0];
    if (!resolved) return null;
    return {
      threads, statement: resolved, deletedBy: item.live?.state === 'deleted' ? item.live.by : undefined,
      settings: { quietStart: settings.quietStart, quietEnd: settings.quietEnd, quietHoursEnabled: settings.quietHoursEnabled, timeZone: settings.timeZone, paused: Boolean(settings.workflowsPaused) },
      time, slack: slack && { encryptedToken: slack.encryptedToken },
    };
  },
});

/**
 * Replies once in each Slack thread Reno itself started about an item whose claim problem resolved. Only with the bot,
 * only in its own threads, never by email. Like workflow messages, nothing goes out while workflows are paused, and it
 * waits out quiet hours. Without Slack, or with the thread gone, it does nothing.
 */
export const followUp = internalAction({
  args: { ...scope, attempt: v.number() },
  handler: async (ctx, { attempt, ...args }): Promise<void> => {
    const data = await ctx.runQuery(internal.notifications.delivery.followUpContext, args);
    if (!data?.slack || data.settings.paused) return;
    const quiet = quietHours(data.settings, Date.now());
    if (quiet.quiet) {
      await ctx.scheduler.runAt(quiet.endsAt, internal.notifications.delivery.followUp, { ...args, attempt });
      return;
    }
    let token: string;
    try { token = await decrypt(data.slack.encryptedToken); } catch { return; }
    const statement = data.statement as { checks: ClaimCheck[]; resolved: ClaimResolution };
    const text = resolvedUpdate(statement, { time: data.time, deletedBy: data.deletedBy });
    for (const thread of data.threads) {
      const reservation = await ctx.runMutation(internal.notifications.delivery.reserveNotification, { userId: args.userId, key: `resolved:${args.actionId}:${thread.target}` });
      if (!reservation) continue;
      try {
        await slackChannel.send(token, { kind: 'channel', id: thread.target }, { subject: text, parts: [{ text }] }, { channel: thread.channel, ts: thread.ts });
      } catch (error) {
        const wait = slackChannel.retryAfter(error);
        // Slack asked to slow down, so the reply didn't land: try once more later. Anything else (the thread or the
        // channel is gone, the app was removed) is left alone, and a reply that may have landed is never sent twice.
        if (wait !== undefined && attempt < 3) {
          await ctx.runMutation(internal.notifications.delivery.releaseNotification, { reservation });
          await ctx.scheduler.runAfter(wait, internal.notifications.delivery.followUp, { ...args, attempt: attempt + 1 });
          return;
        }
      }
    }
  },
});

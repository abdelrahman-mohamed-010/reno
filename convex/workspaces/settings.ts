// Workspace settings: notifications, quiet hours, capture rules and claim checks.
import { ConvexError, v } from 'convex/values';
import { mutation } from '../_generated/server';
import { isCaptureRule } from '../../packages/core/index';
import { assertWorkspace, requireUser } from '../model/auth';
import { saveSettings } from '../model/settings';
import { captureMode, settings, workspaceId } from '../validators';

export const update = mutation({
  args: { value: settings.pick('quietStart', 'quietEnd', 'quietHoursEnabled', 'timeZone', 'overrides', 'summaries', 'activityNotifications', 'claimChecks', 'urgentDuringQuiet').partial(), workspaceId },
  handler: async (ctx, { value, workspaceId }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
    if ([value.quietStart, value.quietEnd].some((time) => time && !clock.test(time))) throw new ConvexError('Enter quiet hours in HH:MM format.');
    if (value.timeZone) {
      try { new Intl.DateTimeFormat('en', { timeZone: value.timeZone }).format(); }
      catch { throw new ConvexError('Use a valid time zone.'); }
    }
    if (value.overrides && (value.overrides.length > 40 || value.overrides.some(({ pattern }) => !pattern.trim() || pattern.length > 100))) {
      throw new ConvexError('Enter a tool name of up to 100 characters.');
    }
    await saveSettings(ctx, { userId, workspaceId }, (current) => ({ ...current, ...value }));
  },
});

export const updateCaptureRule = mutation({
  args: { workspaceId, rule: v.string(), mode: v.optional(captureMode), enabled: v.optional(v.boolean()) },
  handler: async (ctx, { workspaceId, rule, mode, enabled }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    if (!isCaptureRule(rule)) throw new ConvexError('Capture rule unavailable.');
    const value = mode ?? enabled;
    if (value === undefined) throw new ConvexError('Choose a capture mode.');
    await saveSettings(ctx, { userId, workspaceId }, (current) => ({ ...current, captureRules: { ...current.captureRules, [rule]: value } }));
  },
});

export const updateClaimRule = mutation({
  args: { workspaceId, mode: captureMode },
  handler: async (ctx, { workspaceId, mode }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    await saveSettings(ctx, { userId, workspaceId }, (current) => ({ ...current, claimRule: mode }));
  },
});

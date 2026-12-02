// Workspace settings: quiet hours (for workflow messages), workflow settings, capture rules and claim checks.
import { ConvexError, v } from 'convex/values';
import { mutation } from '../_generated/server';
import { isCaptureRule, maxRedactionRules, slackTarget, validateRedactionRule } from '../../packages/core/index';
import { assertWorkspace, requireUser } from '../model/auth';
import { saveSettings } from '../model/settings';
import { captureMode, settings, slackDestination, workspaceId } from '../validators';

export const update = mutation({
  args: { value: settings.pick('quietStart', 'quietEnd', 'quietHoursEnabled', 'timeZone', 'overrides', 'claimChecks', 'redactions').partial(), workspaceId },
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
    let cleanedRedactions = value.redactions;
    if (value.redactions) {
      if (value.redactions.length > maxRedactionRules) {
        throw new ConvexError(`Add up to ${maxRedactionRules} redaction patterns per workspace.`);
      }
      cleanedRedactions = value.redactions.map((rule) => {
        const problem = validateRedactionRule(rule);
        if (problem) throw new ConvexError(problem);
        const label = rule.label?.trim();
        return { pattern: rule.pattern.trim(), mode: rule.mode, ...(label ? { label } : {}) };
      });
    }
    await saveSettings(ctx, { userId, workspaceId }, (current) => ({
      ...current,
      ...value,
      ...(cleanedRedactions !== undefined ? { redactions: cleanedRedactions } : {}),
    }));
  },
});

/** Workflow settings: pause every workflow, turn steps that undo or post corrections off, and the default Slack destination. */
export const updateWorkflows = mutation({
  args: {
    workspaceId,
    value: v.object({
      workflowsPaused: v.optional(v.boolean()), workflowChangesOff: v.optional(v.boolean()),
      // null clears the default destination.
      workflowSlack: v.optional(v.union(v.null(), slackDestination)),
    }),
  },
  handler: async (ctx, { value, workspaceId }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    if (value.workflowSlack && !slackTarget.safeParse(value.workflowSlack).success) throw new ConvexError('Choose a Slack person or channel again.');
    await saveSettings(ctx, { userId, workspaceId }, (current) => ({
      ...current,
      ...value.workflowsPaused !== undefined && { workflowsPaused: value.workflowsPaused },
      ...value.workflowChangesOff !== undefined && { workflowChangesOff: value.workflowChangesOff },
      ...value.workflowSlack !== undefined && { workflowSlack: value.workflowSlack ?? undefined },
    }));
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

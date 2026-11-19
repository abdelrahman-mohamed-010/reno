// Starting runs: for an event another domain queued (lib/events.ts), and for scheduled workflows.
import { v } from 'convex/values';
import { internalMutation } from '../_generated/server';
import { parseDefinition, previousScheduledRun, triggerNode } from '../../packages/core/index';
import { workflowEvent, workspaceId } from '../validators';
import { dispatchEvent } from './lib/dispatch';
import { syncSchedule } from './lib/schedule';

export const dispatch = internalMutation({
  args: { userId: v.string(), workspaceId, event: workflowEvent },
  handler: async (ctx, { event, ...scope }) => { await dispatchEvent(ctx, scope, event); },
});

/** A scheduled workflow's time came: run it, then schedule its next run. */
export const fireSchedule = internalMutation({
  args: { workflowId: v.id('workflows'), at: v.number() },
  handler: async (ctx, { workflowId, at }) => {
    const workflow = await ctx.db.get('workflows', workflowId);
    // A job left over from before an edit or a turn-off does nothing.
    if (!workflow || !workflow.enabled || workflow.schedule?.at !== at) return;
    const parsed = parseDefinition(workflow.definition);
    const trigger = parsed.ok ? triggerNode(parsed.definition) : undefined;
    if (trigger?.type !== 'trigger.schedule') return;
    const scope = { userId: workflow.userId, workspaceId: workflow.workspaceId };
    await dispatchEvent(ctx, scope, { type: 'schedule', at, since: previousScheduledRun(trigger.settings, at) }, workflow);
    const current = await ctx.db.get('workflows', workflowId);
    if (current) await syncSchedule(ctx, current, at);
  },
});

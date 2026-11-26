// Scheduled housekeeping: removing activity past its retention period.
import { internalMutation } from '../_generated/server';
import { activityRetention } from '../../packages/core/index';
import { cancelSnooze } from '../model/snooze';
import { cancelEngine, cleanupEngine } from '../workflows/engine';

const day = 24 * 60 * 60 * 1000;

export const retention = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoff = Date.now() - activityRetention;
    for (const table of ['actions', 'claims', 'statements', 'notifications', 'deliveries'] as const) {
      const rows = await ctx.db.query(table).withIndex('by_at', (q) => q.lt('at', cutoff)).take(200);
      for (const row of rows) {
        if ('rechecks' in row) for (const job of row.rechecks ?? []) await ctx.scheduler.cancel(job);
        if ('job' in row && row.job && !row.closedAt) await ctx.scheduler.cancel(row.job);
        if ('snoozed' in row) await cancelSnooze(ctx, row);
        await ctx.db.delete(table, row._id);
      }
    }
    for (const row of await ctx.db.query('events').withIndex('by_at', (q) => q.lt('capture.at', cutoff)).take(200)) await ctx.db.delete('events', row._id);
    for (const row of await ctx.db.query('sessions').withIndex('by_started', (q) => q.lt('startedAt', cutoff)).take(200)) {
      await ctx.db.delete('sessions', row._id);
    }
    // "Only once per…" windows last at most seven days.
    for (const row of await ctx.db.query('workflowMarks').withIndex('by_at', (q) => q.lt('at', cutoff)).take(200)) await ctx.db.delete('workflowMarks', row._id);
    // Run history is kept a day longer than activity, so a run started near the end can still finish. The engine's copy goes with them.
    for (const run of await ctx.db.query('workflowRuns').withIndex('by_at', (q) => q.lt('at', cutoff - day)).take(100)) {
      if (run.engineId) {
        if (run.status === 'running') await cancelEngine(ctx, run.engineId);
        await cleanupEngine(ctx, run.engineId);
      }
      await ctx.db.delete('workflowRuns', run._id);
    }
  },
});

// Scheduled housekeeping: removing activity past its retention period.
import { internalMutation } from '../_generated/server';

export const retention = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const table of ['actions', 'claims', 'statements', 'notifications', 'deliveries'] as const) {
      const rows = await ctx.db.query(table).withIndex('by_at', (q) => q.lt('at', cutoff)).take(200);
      for (const row of rows) {
        if ('rechecks' in row) for (const job of row.rechecks ?? []) await ctx.scheduler.cancel(job);
        if ('job' in row && row.job && !row.closedAt) await ctx.scheduler.cancel(row.job);
        await ctx.db.delete(table, row._id);
      }
    }
    for (const row of await ctx.db.query('events').withIndex('by_at', (q) => q.lt('capture.at', cutoff)).take(200)) await ctx.db.delete('events', row._id);
    for (const row of await ctx.db.query('sessions').withIndex('by_started', (q) => q.lt('startedAt', cutoff)).take(200)) {
      await ctx.db.delete('sessions', row._id);
    }
  },
});

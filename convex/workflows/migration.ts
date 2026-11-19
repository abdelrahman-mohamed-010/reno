// Converting every workspace's notification settings into workflows at once. Each workspace also converts on its own
// before its first event after the upgrade (lib/events.ts), so this is only needed to finish early:
//   npx convex run workflows/migration:migrateAll
import { v } from 'convex/values';
import { internalMutation } from '../_generated/server';
import { internal } from '../_generated/api';
import { migrateRow } from './lib/migration';

export const migrateAll = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { cursor }) => {
    const page = await ctx.db.query('workspace').paginate({ cursor: cursor ?? null, numItems: 50 });
    let created = 0;
    for (const row of page.page) created += await migrateRow(ctx, row);
    if (!page.isDone) await ctx.scheduler.runAfter(0, internal.workflows.migration.migrateAll, { cursor: page.continueCursor });
    return { converted: page.page.length, created, done: page.isDone };
  },
});

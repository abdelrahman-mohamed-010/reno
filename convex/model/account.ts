// Deleting an account’s data, in batches a mutation can finish.
import type { MutationCtx } from '../_generated/server';
import { removeBuild } from '../workflows/builder';
import { cancelEngine, cleanupEngine } from '../workflows/engine';

// Account deletion works in batches: one mutation can only read so many documents, so a large account is
// finished by scheduled continuations. Each pass deletes up to deleteBatch rows from every table.
const deleteBatch = 200;

/** Deletes one batch of the account's data. True when nothing is left. */
export async function removeAccountBatch(ctx: MutationCtx, userId: string) {
  let done = true;
  const sweep = async <Row>(rows: Row[], remove: (row: Row) => Promise<void>) => {
    for (const row of rows) await remove(row);
    if (rows.length === deleteBatch) done = false;
  };
  for (const table of ['machines', 'pairCodes'] as const) {
    await sweep(await ctx.db.query(table).withIndex('by_user', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete(table, row._id));
  }
  await sweep(await ctx.db.query('workspaces').withIndex('by_user_name', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('workspaces', row._id));
  await sweep(await ctx.db.query('folderLinks').withIndex('by_user_workspace', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('folderLinks', row._id));
  await sweep(await ctx.db.query('workspace').withIndex('by_user_workspace', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('workspace', row._id));
  await sweep(await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('integrations', row._id));
  await sweep(await ctx.db.query('sessions').withIndex('by_user_workspace_start', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('sessions', row._id));
  await sweep(await ctx.db.query('events').withIndex('by_user_id', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('events', row._id));
  await sweep(await ctx.db.query('actions').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('actions', row._id));
  await sweep(await ctx.db.query('claims').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId)).take(deleteBatch), async (row) => {
    for (const job of row.rechecks ?? []) await ctx.scheduler.cancel(job);
    await ctx.db.delete('claims', row._id);
  });
  await sweep(await ctx.db.query('statements').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId)).take(deleteBatch), async (row) => {
    if (row.job && !row.closedAt) await ctx.scheduler.cancel(row.job);
    await ctx.db.delete('statements', row._id);
  });
  await sweep(await ctx.db.query('aiUsage').withIndex('by_user_month', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('aiUsage', row._id));
  await sweep(await ctx.db.query('notifications').withIndex('by_user_key', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('notifications', row._id));
  await sweep(await ctx.db.query('workflows').withIndex('by_user_workspace', (q) => q.eq('userId', userId)).take(deleteBatch), async (row) => {
    if (row.schedule) {
      const job = await ctx.db.system.get('_scheduled_functions', row.schedule.job);
      if (job?.state.kind === 'pending') await ctx.scheduler.cancel(job._id);
    }
    await ctx.db.delete('workflows', row._id);
  });
  await sweep(await ctx.db.query('workflowBuilds').withIndex('by_user', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => removeBuild(ctx, row));
  await sweep(await ctx.db.query('workflowMarks').withIndex('by_user', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('workflowMarks', row._id));
  await sweep(await ctx.db.query('workflowRuns').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId)).take(deleteBatch), async (row) => {
    if (row.engineId) {
      if (row.status === 'running') await cancelEngine(ctx, row.engineId);
      await cleanupEngine(ctx, row.engineId);
    }
    await ctx.db.delete('workflowRuns', row._id);
  });
  return done;
}

// Deleting an account’s or a workspace’s data, in batches a mutation can finish.
import type { MutationCtx } from '../_generated/server';
import type { Id } from '../_generated/dataModel';
import { removeBuild } from '../workflows/builder';
import { cancelSnooze } from './snooze';
import { cancelEngine, cleanupEngine } from '../workflows/engine';
import { deleteWorkflow } from '../workflows/manage';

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
  for (const table of ['machines', 'pairCodes', 'preferences'] as const) {
    await sweep(await ctx.db.query(table).withIndex('by_user', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete(table, row._id));
  }
  await sweep(await ctx.db.query('workspaces').withIndex('by_user_name', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('workspaces', row._id));
  await sweep(await ctx.db.query('folderLinks').withIndex('by_user_workspace', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('folderLinks', row._id));
  await sweep(await ctx.db.query('workspace').withIndex('by_user_workspace', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('workspace', row._id));
  await sweep(await ctx.db.query('views').withIndex('by_user_workspace', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('views', row._id));
  await sweep(await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('integrations', row._id));
  await sweep(await ctx.db.query('sessions').withIndex('by_user_workspace_start', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('sessions', row._id));
  await sweep(await ctx.db.query('events').withIndex('by_user_id', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('events', row._id));
  await sweep(await ctx.db.query('actions').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId)).take(deleteBatch), async (row) => {
    await cancelSnooze(ctx, row);
    await ctx.db.delete('actions', row._id);
  });
  await sweep(await ctx.db.query('claims').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId)).take(deleteBatch), async (row) => {
    for (const job of row.rechecks ?? []) await ctx.scheduler.cancel(job);
    await ctx.db.delete('claims', row._id);
  });
  await sweep(await ctx.db.query('statements').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId)).take(deleteBatch), async (row) => {
    if (row.job && !row.closedAt) await ctx.scheduler.cancel(row.job);
    await ctx.db.delete('statements', row._id);
  });
  // Your answers on claims outlive retention, but not your account.
  await sweep(await ctx.db.query('claimFeedback').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId)).take(deleteBatch), (row) => ctx.db.delete('claimFeedback', row._id));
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

/** Deletes one batch of a workspace's data. True when nothing is left. The account and its devices stay. */
export async function removeWorkspaceBatch(ctx: MutationCtx, userId: string, workspaceId: Id<'workspaces'>) {
  let done = true;
  const sweep = async <Row>(rows: Row[], limit: number, remove: (row: Row) => Promise<void>) => {
    for (const row of rows) await remove(row);
    if (rows.length === limit) done = false;
  };
  // Folder links go first, so linked devices stop sending this workspace's activity right away.
  await sweep(await ctx.db.query('folderLinks').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).take(deleteBatch), deleteBatch, async (row) => {
    const machine = await ctx.db.get('machines', row.machineId);
    if (machine) await ctx.db.patch('machines', machine._id, { folderRevision: (machine.folderRevision ?? 0) + 1, folderRemovedAt: Date.now() });
    await ctx.db.delete('folderLinks', row._id);
  });
  // Each workflow cancels its runs and chats, so fewer of them fit in one pass.
  await sweep(await ctx.db.query('workflows').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).take(20), 20,
    (row) => deleteWorkflow(ctx, row, 'Canceled: the workspace was deleted.'));
  await sweep(await ctx.db.query('workspace').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).take(deleteBatch), deleteBatch, (row) => ctx.db.delete('workspace', row._id));
  await sweep(await ctx.db.query('views').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).take(deleteBatch), deleteBatch, (row) => ctx.db.delete('views', row._id));
  await sweep(await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).take(deleteBatch), deleteBatch, (row) => ctx.db.delete('integrations', row._id));
  await sweep(await ctx.db.query('sessions').withIndex('by_user_workspace_start', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).take(deleteBatch), deleteBatch, (row) => ctx.db.delete('sessions', row._id));
  await sweep(await ctx.db.query('events').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).take(deleteBatch), deleteBatch, (row) => ctx.db.delete('events', row._id));
  await sweep(await ctx.db.query('actions').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).take(deleteBatch), deleteBatch, async (row) => {
    await cancelSnooze(ctx, row);
    await ctx.db.delete('actions', row._id);
  });
  await sweep(await ctx.db.query('claims').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).take(deleteBatch), deleteBatch, async (row) => {
    for (const job of row.rechecks ?? []) await ctx.scheduler.cancel(job);
    await ctx.db.delete('claims', row._id);
  });
  await sweep(await ctx.db.query('statements').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).take(deleteBatch), deleteBatch, async (row) => {
    if (row.job && !row.closedAt) await ctx.scheduler.cancel(row.job);
    await ctx.db.delete('statements', row._id);
  });
  await sweep(await ctx.db.query('claimFeedback').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).take(deleteBatch), deleteBatch,
    (row) => ctx.db.delete('claimFeedback', row._id));
  return done;
}

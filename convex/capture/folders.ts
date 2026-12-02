import { ConvexError, v } from 'convex/values';
import { internalMutation, mutation } from '../_generated/server';
import { normalizeFolderPath } from '../../packages/core/folders';
import { assertWorkspace, requireUser } from '../model/auth';
import { personalSettings } from '../model/settings';
import { agent, workspaceId } from '../validators';

export const link = mutation({
  args: { workspaceId, machineId: v.id('machines'), path: v.string() },
  handler: async (ctx, args) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, args.workspaceId);
    const machine = await ctx.db.get('machines', args.machineId);
    if (machine?.userId !== userId || machine.revokedAt) throw new ConvexError('Choose a linked device.');
    const folder = normalizeFolderPath(args.path);
    if (!folder) throw new ConvexError('Enter a full local folder path.');
    const existing = await ctx.db.query('folderLinks').withIndex('by_machine_path', (q) => q
      .eq('machineId', args.machineId).eq('pathKey', folder.pathKey)).unique();
    if (existing) {
      if (existing.userId !== userId) throw new ConvexError('Folder link unavailable.');
      if (existing.workspaceId !== args.workspaceId) {
        const name = existing.workspaceId
          ? (await ctx.db.get('workspaces', existing.workspaceId))?.name
          : (await personalSettings(ctx, userId))?.personalName;
        throw new ConvexError({ code: 'folder_in_another_workspace', folderId: existing._id,
          workspaceId: existing.workspaceId ?? 'personal', workspaceName: name ?? (existing.workspaceId ? 'another workspace' : 'Personal') });
      }
      return existing._id;
    }
    const routes = await ctx.db.query('folderLinks').withIndex('by_machine_path', (q) => q.eq('machineId', args.machineId)).take(100);
    if (routes.length >= 100) throw new ConvexError('This device already has 100 linked folders.');
    await ctx.db.patch('machines', machine._id, { folderRevision: (machine.folderRevision ?? 0) + 1 });
    return ctx.db.insert('folderLinks', {
      userId, workspaceId: args.workspaceId, machineId: args.machineId, ...folder,
      status: 'pending', createdAt: Date.now(),
    });
  },
});

export const move = mutation({
  args: { workspaceId, fromWorkspaceId: workspaceId, id: v.id('folderLinks') },
  handler: async (ctx, { workspaceId, fromWorkspaceId, id }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    await assertWorkspace(ctx, userId, fromWorkspaceId);
    const folder = await ctx.db.get('folderLinks', id);
    if (!folder || folder.userId !== userId) throw new ConvexError('Folder link unavailable.');
    const machine = await ctx.db.get('machines', folder.machineId);
    if (machine?.userId !== userId || machine.revokedAt) throw new ConvexError('Choose a linked device.');
    if (folder.workspaceId === workspaceId) return;
    if (folder.workspaceId !== fromWorkspaceId) throw new ConvexError('The folder link changed. Check where it is linked and try again.');
    // Keep the device's folder check and cut over only activity captured after the move.
    await ctx.db.patch('folderLinks', id, { workspaceId, createdAt: Date.now() });
    await ctx.db.patch('machines', machine._id, { folderRevision: (machine.folderRevision ?? 0) + 1 });
  },
});

export const unlink = mutation({
  args: { workspaceId, id: v.id('folderLinks') },
  handler: async (ctx, { workspaceId, id }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const folder = await ctx.db.get('folderLinks', id);
    if (!folder || folder.userId !== userId || folder.workspaceId !== workspaceId) throw new ConvexError('Folder link unavailable.');
    const machine = await ctx.db.get('machines', folder.machineId);
    if (machine) await ctx.db.patch('machines', machine._id, { folderRevision: (machine.folderRevision ?? 0) + 1, folderRemovedAt: Date.now() });
    await ctx.db.delete('folderLinks', id);
  },
});

const checkedStatus = v.union(v.literal('linked'), v.literal('missing'), v.literal('conflict'));
export const sync = internalMutation({
  args: {
    tokenHash: v.string(), revision: v.optional(v.number()),
    checks: v.array(v.object({ id: v.string(), status: checkedStatus })),
    // The collector's version and the agents it set up (0.9.5 and later). Saved only when it changed, or once an hour.
    collector: v.optional(v.object({ version: v.string(), agents: v.array(agent) })),
  },
  handler: async (ctx, { tokenHash, revision, checks, collector }) => {
    const machine = await ctx.db.query('machines').withIndex('by_token', (q) => q.eq('tokenHash', tokenHash)).unique();
    if (!machine || machine.revokedAt) return null;
    if (!machine.folderRouting) await ctx.db.patch('machines', machine._id, { folderRouting: true });
    const known = machine.collector;
    const now = Date.now();
    if (collector && (!known || known.version !== collector.version || known.agents.join() !== collector.agents.join() || now - known.at > 60 * 60_000)) {
      await ctx.db.patch('machines', machine._id, { collector: { ...collector, at: now } });
    }
    const routes = await ctx.db.query('folderLinks').withIndex('by_machine_path', (q) => q.eq('machineId', machine._id)).take(100);
    const currentRevision = machine.folderRevision ?? 0;
    const statuses = new Map((revision === currentRevision ? checks.slice(0, 100) : []).map(({ id, status }) => [id, status]));
    const folders = await Promise.all(routes.map(async (row) => {
      const status = statuses.get(row._id) ?? row.status;
      if (status !== row.status) await ctx.db.patch('folderLinks', row._id, { status, checkedAt: Date.now() });
      return { id: row._id, path: row.path, createdAt: row.createdAt, status };
    }));
    return { folders, revision: currentRevision, removedAt: machine.folderRemovedAt };
  },
});

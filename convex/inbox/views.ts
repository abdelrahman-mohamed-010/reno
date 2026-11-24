// Saved views: an inbox page with its filters, search and dates, kept under a name in the sidebar.
import { ConvexError, v } from 'convex/values';
import { mutation, type MutationCtx } from '../_generated/server';
import type { Id } from '../_generated/dataModel';
import { assertWorkspace, requireUser } from '../model/auth';
import { workspaceId } from '../validators';

export const viewLimit = 30;

function checkName(raw: string) {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name) throw new ConvexError('Name the view.');
  if (name.length > 48) throw new ConvexError('Keep the name under 48 characters.');
  return name;
}

async function own(ctx: MutationCtx, userId: string, workspace: Id<'workspaces'> | undefined, id: Id<'views'>) {
  const view = await ctx.db.get('views', id);
  if (!view || view.userId !== userId || view.workspaceId !== workspace) throw new ConvexError('This view is unavailable.');
  return view;
}

export const save = mutation({
  args: { workspaceId, name: v.string(), path: v.union(v.literal('inbox'), v.literal('all')), query: v.string() },
  handler: async (ctx, { workspaceId, name, path, query: raw }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    // The filters only: never the item that was open or the workspace, which the sidebar adds itself.
    const params = new URLSearchParams(raw);
    params.delete('item');
    params.delete('workspace');
    params.sort();
    const query = params.toString();
    if (query.length > 1000) throw new ConvexError('These filters are too long to save.');
    const views = await ctx.db.query('views').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).take(viewLimit + 1);
    if (views.length >= viewLimit) throw new ConvexError(`Keep up to ${viewLimit} views in a workspace.`);
    return ctx.db.insert('views', { userId, workspaceId, name: checkName(name), path, query, at: Date.now() });
  },
});

export const rename = mutation({
  args: { workspaceId, id: v.id('views'), name: v.string() },
  handler: async (ctx, { workspaceId, id, name }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    await own(ctx, userId, workspaceId, id);
    await ctx.db.patch('views', id, { name: checkName(name) });
  },
});

export const remove = mutation({
  args: { workspaceId, id: v.id('views') },
  handler: async (ctx, { workspaceId, id }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    await own(ctx, userId, workspaceId, id);
    await ctx.db.delete('views', id);
  },
});

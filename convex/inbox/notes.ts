// A person's own note on an inbox item: why they reviewed it, who they asked to fix it, what to check later.
import { ConvexError, v } from 'convex/values';
import { mutation } from '../_generated/server';
import { noteLimit } from '../../packages/core/index';
import { assertWorkspace, requireUser } from '../model/auth';
import { workspaceId } from '../validators';

/** Saves the note on an item. Empty text removes it. */
export const save = mutation({
  args: { workspaceId, actionId: v.string(), text: v.string() },
  handler: async (ctx, { workspaceId, actionId, text: raw }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) throw new ConvexError('This action is unavailable.');
    const text = raw.trim();
    if (text.length > noteLimit) throw new ConvexError(`Keep the note under ${noteLimit.toLocaleString('en-US')} characters.`);
    if (text === (item.note?.text ?? '')) return;
    await ctx.db.patch('actions', item._id, { note: text ? { text, at: Date.now() } : undefined });
  },
});

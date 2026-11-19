// Linked devices.
import { ConvexError, v } from 'convex/values';
import { mutation } from '../_generated/server';
import { requireUser } from '../model/auth';

export const revoke = mutation({
  args: { id: v.id('machines') },
  handler: async (ctx, { id }) => {
    const userId = await requireUser(ctx);
    const machine = await ctx.db.get('machines', id);
    if (machine?.userId !== userId) throw new ConvexError('Machine not found.');
    if (!machine.revokedAt) await ctx.db.patch('machines', id, { revokedAt: Date.now() });
  },
});

// A person's preferences: how dates and times read, where Reno opens, how reviewing and shortcuts behave.
import { mutation } from '../_generated/server';
import { requireUser } from '../model/auth';
import { preferences } from '../validators';

/** Changes only the preferences given; the rest stay as they are. */
export const update = mutation({
  args: preferences,
  handler: async (ctx, changes) => {
    const userId = await requireUser(ctx);
    const row = await ctx.db.query('preferences').withIndex('by_user', (q) => q.eq('userId', userId)).unique();
    if (row) await ctx.db.patch('preferences', row._id, changes);
    else await ctx.db.insert('preferences', { userId, ...changes });
  },
});

// The person's own profile: the name Reno shows for them. Kept apart from the user record, which a GitHub sign-in rewrites.
import { ConvexError, v } from 'convex/values';
import { mutation } from '../_generated/server';
import { requireUser } from '../model/auth';

export const rename = mutation({
  args: { name: v.string() },
  handler: async (ctx, { name: raw }) => {
    const userId = await requireUser(ctx);
    const name = raw.trim().replace(/\s+/g, ' ');
    if (!name) throw new ConvexError('Enter your name.');
    if (name.length > 60) throw new ConvexError('Keep your name under 60 characters.');
    const row = await ctx.db.query('preferences').withIndex('by_user', (q) => q.eq('userId', userId)).unique();
    if (row) await ctx.db.patch('preferences', row._id, { name });
    else await ctx.db.insert('preferences', { userId, name });
  },
});

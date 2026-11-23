// The person's own profile: the name Reno shows for them.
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
    await ctx.db.patch('users', userId, { name });
  },
});

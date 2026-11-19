// Deleting a person’s data.
import { v } from 'convex/values';
import { mutation, internalMutation, type MutationCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { requireUser } from '../model/auth';
import { removeAccountBatch } from '../model/account';

async function removeAccountData(ctx: MutationCtx, userId: string) {
  if (!await removeAccountBatch(ctx, userId)) await ctx.scheduler.runAfter(0, internal.account.data.continueDeletion, { userId });
}

export const deleteData = mutation({ args: {}, handler: async (ctx) => removeAccountData(ctx, await requireUser(ctx)) });

export const continueDeletion = internalMutation({
  args: { userId: v.string() },
  handler: (ctx, { userId }) => removeAccountData(ctx, userId),
});

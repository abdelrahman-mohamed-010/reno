// Who is asking, and whether they may see a workspace. Every public function starts here.
import { getAuthUserId } from '@convex-dev/auth/server';
import { ConvexError } from 'convex/values';
import type { ActionCtx, MutationCtx, QueryCtx } from '../_generated/server';
import type { Id } from '../_generated/dataModel';

/** A signed-in person and one of their workspaces (undefined is Personal). */
export type WorkspaceScope = { userId: string; workspaceId?: Id<'workspaces'> };

/** The signed-in user's ID, or an error asking them to sign in. */
export async function requireUser(ctx: QueryCtx | MutationCtx | ActionCtx) {
  const user = await getAuthUserId(ctx);
  if (!user) throw new ConvexError('Sign in to continue.');
  return user;
}

/** Throws unless the workspace belongs to the user. Personal (undefined) always does. */
export async function assertWorkspace(ctx: QueryCtx | MutationCtx, userId: string, workspaceId?: Id<'workspaces'>) {
  if (workspaceId && (await ctx.db.get('workspaces', workspaceId))?.userId !== userId) {
    throw new ConvexError('Workspace unavailable.');
  }
}

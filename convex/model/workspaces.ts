// Workspace names.
import { ConvexError } from 'convex/values';
import type { MutationCtx } from '../_generated/server';
import { personalSettings } from './settings';

export async function checkWorkspaceName(ctx: MutationCtx, userId: string, raw: string, currentId?: string) {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name || name.length > 48) throw new ConvexError('Enter a workspace name up to 48 characters.');
  const nameKey = name.toLowerCase();
  const [existing, personal] = await Promise.all([
    ctx.db.query('workspaces').withIndex('by_user_name', (q) => q.eq('userId', userId).eq('nameKey', nameKey)).unique(),
    personalSettings(ctx, userId),
  ]);
  if (existing && existing._id !== currentId || currentId !== 'personal' && nameKey === (personal?.personalName ?? 'Personal').toLowerCase()) {
    throw new ConvexError('A workspace with that name already exists.');
  }
  return { name, nameKey, personal };
}

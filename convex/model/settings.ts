// Reading and writing a workspace’s settings. Personal settings live in the row whose workspaceId is undefined.
import type { MutationCtx, QueryCtx } from '../_generated/server';
import { defaultSettings, type Settings } from '../../packages/core/index';
import type { WorkspaceScope } from './auth';

/** The workspace's settings row, or null until something has been saved. */
export function workspaceRow(ctx: QueryCtx | MutationCtx, { userId, workspaceId }: WorkspaceScope) {
  return ctx.db.query('workspace').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).unique();
}

/** The workspace's settings, or the defaults when none are saved. */
export async function loadSettings(ctx: QueryCtx | MutationCtx, scope: WorkspaceScope): Promise<Settings> {
  return (await workspaceRow(ctx, scope))?.settings ?? defaultSettings;
}

export const personalSettings = (ctx: MutationCtx | QueryCtx, userId: string) => workspaceRow(ctx, { userId, workspaceId: undefined });

export async function saveSettings(ctx: MutationCtx, scope: WorkspaceScope, update: (current: Settings) => Settings) {
  const current = await workspaceRow(ctx, scope);
  const settings = update(current?.settings ?? defaultSettings);
  if (current) await ctx.db.patch('workspace', current._id, { settings });
  else await ctx.db.insert('workspace', { userId: scope.userId, workspaceId: scope.workspaceId, settings });
}

export function clearSlackDestination(current: Settings): Settings {
  return { ...current, slackUser: '', slackRecipientName: undefined, slackChannel: undefined };
}

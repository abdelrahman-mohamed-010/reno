// Workspaces: the list, creating and renaming them, and the snapshot the app loads for one.
import { getAuthUserId } from '@convex-dev/auth/server';
import { ConvexError, v } from 'convex/values';
import { query, mutation, internalMutation, internalQuery, type MutationCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import type { Doc, Id } from '../_generated/dataModel';
import { removeWorkspaceBatch } from '../model/account';
import { defaultSettings, integrationProviders, needsAttention, viewLimit, type Agent, type Snapshot, type WorkspaceOption } from '../../packages/core/index';
import { assertWorkspace, requireUser } from '../model/auth';
import { toAction } from '../model/actions';
import { sessionData } from '../model/sessions';
import { preferencesOf } from '../model/preferences';
import { personalSettings, workspaceRow } from '../model/settings';
import { checkWorkspaceName } from '../model/workspaces';
import { workspaceId } from '../validators';

export const list = query({
  args: {},
  handler: async (ctx): Promise<WorkspaceOption[]> => {
    const userId = await requireUser(ctx);
    const [personal, rows] = await Promise.all([
      personalSettings(ctx, userId), ctx.db.query('workspaces').withIndex('by_user_name', (q) => q.eq('userId', userId)).take(50),
    ]);
    return [{ id: 'personal', name: personal?.personalName ?? 'Personal', logo: personal?.personalLogo }, ...rows.map(({ _id, name, logo }) => ({ id: _id, name, logo }))];
  },
});

export const create = mutation({
  args: { name: v.string() },
  handler: async (ctx, { name: raw }) => {
    const userId = await requireUser(ctx);
    const { name, nameKey } = await checkWorkspaceName(ctx, userId, raw);
    const rows = await ctx.db.query('workspaces').withIndex('by_user_name', (q) => q.eq('userId', userId)).take(50);
    if (rows.length >= 50) throw new ConvexError('You’ve reached the workspace limit.');
    return ctx.db.insert('workspaces', { userId, name, nameKey });
  },
});

export const updateProfile = mutation({
  args: { workspaceId, name: v.string(), logo: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { workspaceId, name: raw, logo }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const { name, nameKey, personal } = await checkWorkspaceName(ctx, userId, raw, workspaceId ?? 'personal');
    if (typeof logo === 'string' && (logo.length > 24_000 || !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(logo))) {
      throw new ConvexError('Choose a supported logo image.');
    }
    if (workspaceId) {
      await ctx.db.patch('workspaces', workspaceId, { name, nameKey, ...(logo !== undefined && { logo: logo ?? undefined }) });
    } else {
      const fields = { personalName: name, ...(logo !== undefined && { personalLogo: logo ?? undefined }) };
      if (personal) await ctx.db.patch('workspace', personal._id, fields);
      else await ctx.db.insert('workspace', { userId, settings: defaultSettings, ...fields });
    }
  },
});

// The workspace disappears at once; its data follows in batches. Personal, the default workspace, can't be deleted.
export const remove = mutation({
  args: { workspaceId: v.id('workspaces') },
  handler: async (ctx, { workspaceId }) => {
    const userId = await requireUser(ctx);
    const workspace = await ctx.db.get('workspaces', workspaceId);
    if (!workspace || workspace.userId !== userId) throw new ConvexError('Workspace unavailable.');
    await ctx.db.delete('workspaces', workspaceId);
    await removeWorkspaceData(ctx, userId, workspaceId);
  },
});

export const continueRemoval = internalMutation({
  args: { userId: v.string(), workspaceId: v.id('workspaces') },
  handler: (ctx, { userId, workspaceId }) => removeWorkspaceData(ctx, userId, workspaceId),
});

async function removeWorkspaceData(ctx: MutationCtx, userId: string, workspaceId: Id<'workspaces'>) {
  if (!await removeWorkspaceBatch(ctx, userId, workspaceId)) {
    await ctx.scheduler.runAfter(0, internal.workspaces.manage.continueRemoval, { userId, workspaceId });
  }
}

export const validateScope = internalQuery({
  args: { userId: v.string(), workspaceId },
  handler: async (ctx, { userId, workspaceId }) => assertWorkspace(ctx, userId, workspaceId),
});

export const snapshot = query({
  args: { workspaceId, overviewOnly: v.optional(v.boolean()) },
  handler: async (ctx, { workspaceId, overviewOnly }): Promise<Snapshot | null> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const user = await ctx.db.get('users', userId);
    if (!user || user.isAnonymous || !user.email && user.name === 'Local workspace') return null;
    await assertWorkspace(ctx, userId, workspaceId);
    const [workspace, actions, sessions, machines, connections, folders, unread, preferences, views] = await Promise.all([
      workspaceRow(ctx, { userId, workspaceId }),
      ctx.db.query('actions').withIndex('by_user_workspace_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).order('desc').take(overviewOnly ? 51 : 200),
      overviewOnly ? [] : ctx.db.query('sessions').withIndex('by_user_workspace_start', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).order('desc').take(100),
      ctx.db.query('machines').withIndex('by_user', (q) => q.eq('userId', userId)).take(100),
      ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).collect(),
      ctx.db.query('folderLinks').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).collect(),
      overviewOnly ? ctx.db.query('actions').withIndex('by_user_workspace_reviewed_at', (q) =>
        q.eq('userId', userId).eq('workspaceId', workspaceId).lt('reviewed', true)).take(101) : [],
      ctx.db.query('preferences').withIndex('by_user', (q) => q.eq('userId', userId)).unique(),
      ctx.db.query('views').withIndex('by_user_workspace', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId)).take(viewLimit),
    ]);
    const machineLabels = new Map(machines.map(({ _id, label }) => [_id, label]));
    const recent = overviewOnly ? actions.slice(0, 50) : [];
    return {
      user: { name: preferences?.name ?? user.name ?? 'Reno', login: user.email ?? '' },
      preferences: preferencesOf(preferences),
      views: views.map(({ _id, name, path, query }) => ({ id: _id, name, path, query })),
      actions: overviewOnly ? [] : actions.map(toAction),
      sessions: sessions.map((session) => sessionData(session, session.machineId ? machineLabels.get(session.machineId) : undefined)),
      machines: machines.map(({ _id, label, createdAt, revokedAt, lastSeenAt, folderRouting, collector }) => ({ id: _id, label, createdAt, revokedAt, lastSeenAt, folderRouting, collector })),
      folders: folders.map(({ _id, machineId, path, status, checkedAt }) => ({ id: _id, machineId, path, status, checkedAt })),
      integrations: integrationProviders.map((key) => {
        const row = connections.find((entry) => entry.provider === key);
        return { provider: key, connected: Boolean(row), lastSyncAt: row?.lastSyncAt, error: row?.error, sentry: row?.sentry, warning: row?.warning,
          team: key === 'slack' ? row?.team : undefined, sender: row?.sender,
          // Never the token itself: who it is, what it may do, and any problem the daily check found.
          slackAccount: key === 'slack' && row?.slackAccount ? slackAccountSummary(row.slackAccount) : undefined,
          githubApp: row?.githubApp && { installations: row.githubApp.installations.map(({ account, type, selection }) => ({ account, type, selection })) } };
      }),
      settings: workspace?.settings ?? defaultSettings,
      activity: overviewOnly ? { total: recent.length, attention: recent.filter((row) => !row.snoozed && needsAttention(row)).length,
        sessions: new Set(recent.map(({ sessionId }) => sessionId)).size, partial: actions.length > recent.length, latest: recent[0]?.at,
        // Newest first, so the first action seen for an agent is its last one.
        agents: recent.reduce<Partial<Record<Agent, number>>>((last, row) => ({ [row.agent ?? 'claude']: row.at, ...last }), {}) } : undefined,
      unread: overviewOnly ? { total: Math.min(100, unread.length),
        attention: unread.slice(0, 100).filter((row) => !row.snoozed && needsAttention(row)).length, partial: unread.length > 100 } : undefined,
    };
  },
});

/** Your Slack account as the app sees it: never the token. */
function slackAccountSummary({ id, name, scopes, error, warning, correctionsAsYou }: NonNullable<Doc<'integrations'>['slackAccount']>) {
  return { id, name, scopes, error, warning, correctionsAsYou };
}

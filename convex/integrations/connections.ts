// Integrations: connecting and disconnecting a provider, and the daily check that each connection still works.
import { ConvexError, v } from 'convex/values';
import { mutation, internalMutation, internalQuery, action, internalAction } from '../_generated/server';
import { internal } from '../_generated/api';
import { providerNames } from '../../packages/core/index';
import { sentryOrganization } from '../../packages/core/sentry';
import { assertWorkspace, requireUser } from '../model/auth';
import { decrypt, encrypt } from '../model/crypto';
import { ensureMigrated } from '../workflows/lib/migration';
import { readInstallation } from './providers/githubApp';
import { githubTokenWarning } from './providers/github';
import { verifyConnection } from './providers/registry';
import { provider, sentryConnection, workspaceId } from '../validators';

export const disconnect = mutation({
  args: { provider, workspaceId },
  handler: async (ctx, { provider, workspaceId }) => {
    const userId = await requireUser(ctx);
    await assertWorkspace(ctx, userId, workspaceId);
    const connection = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', provider)).unique();
    if (connection) {
      // Old Slack notification settings move into workflows first, keeping which Slack workspace they belong to.
      if (provider === 'slack') await ensureMigrated(ctx, { userId, workspaceId });
      await ctx.db.delete('integrations', connection._id);
    }
  },
});

export const get = internalQuery({
  args: { userId: v.string(), provider, workspaceId },
  handler: (ctx, { userId, provider, workspaceId }) => ctx.db.query('integrations')
    .withIndex('by_user_workspace_provider', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', provider)).unique(),
});

export const stale = internalQuery({
  args: { now: v.number() },
  handler: (ctx, { now }) => ctx.db.query('integrations').withIndex('by_sync', (q) => q.lt('lastSyncAt', now - 24 * 60 * 60 * 1000)).take(100),
});

export const save = internalMutation({
  args: { userId: v.string(), workspaceId, provider, encryptedToken: v.string(), project: v.optional(v.string()), team: v.optional(v.string()), sentry: v.optional(sentryConnection), warning: v.optional(v.string()) },
  handler: async (ctx, row) => {
    await assertWorkspace(ctx, row.userId, row.workspaceId);
    const previous = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', row.userId).eq('workspaceId', row.workspaceId).eq('provider', row.provider)).unique();
    // A workflow's Slack destination remembers its Slack workspace; reconnecting to another one is caught there.
    if (row.provider === 'slack') await ensureMigrated(ctx, row);
    const next = { ...row, lastSyncAt: Date.now() };
    if (previous) await ctx.db.replace('integrations', previous._id, next);
    else await ctx.db.insert('integrations', next);
  },
});

export const setStatus = internalMutation({
  // warning: a string sets it, null clears it, absent leaves it.
  args: { id: v.id('integrations'), encryptedToken: v.string(), error: v.optional(v.string()), warning: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { id, encryptedToken, error, warning }) => {
    const integration = await ctx.db.get('integrations', id);
    if (integration?.encryptedToken !== encryptedToken) return;
    await ctx.db.patch('integrations', id, { lastSyncAt: error ? integration.lastSyncAt : Date.now(), error, ...(warning !== undefined && { warning: warning ?? undefined }) });
  },
});

export const connect = action({
  args: { provider, token: v.string(), project: v.optional(v.string()), team: v.optional(v.string()), sentry: v.optional(sentryConnection), workspaceId },
  handler: async (ctx, args): Promise<void> => {
    const userId = await requireUser(ctx);
    await ctx.runQuery(internal.workspaces.manage.validateScope, { userId, workspaceId: args.workspaceId });
    const token = args.token.trim();
    const project = args.project?.trim() || undefined;
    const team = args.team?.trim() || undefined;
    const sentry = args.provider === 'sentry' && args.sentry ? { ...args.sentry, organization: args.sentry.organization.trim().toLowerCase() } : undefined;
    if (token.length < 10 || token.length > 2048 || /\s/.test(token)) throw new ConvexError('Enter a valid access token.');
    if (args.provider === 'vercel' && !project) throw new ConvexError('Enter a Vercel project name or ID.');
    if (args.provider === 'sentry' && (!sentry || !sentryOrganization.test(sentry.organization))) throw new ConvexError('Enter a valid Sentry organization slug.');
    if ([project, team].some((value) => value && !/^[a-zA-Z0-9_-]{1,100}$/.test(value))) throw new ConvexError('Enter a valid project or team ID.');
    let slackTeam: string | undefined;
    try { slackTeam = await verifyConnection(args.provider, token, { project, team, sentry }); }
    catch {
      throw new ConvexError(`Reno couldn’t connect to ${providerNames[args.provider]}. Check the token and its permissions.`);
    }
    const warning = args.provider === 'github' ? await githubTokenWarning(token) : undefined;
    await ctx.runMutation(internal.integrations.connections.save, {
      userId, workspaceId: args.workspaceId, provider: args.provider, encryptedToken: await encrypt(token), project, sentry,
      team: args.provider === 'slack' ? slackTeam : team, warning,
    });
  },
});

export const checkStale = internalAction({
  args: {},
  handler: async (ctx): Promise<void> => {
    const connections = await ctx.runQuery(internal.integrations.connections.stale, { now: Date.now() });
    for (let offset = 0; offset < connections.length; offset += 5) {
      await Promise.all(connections.slice(offset, offset + 5).map(async (connection) => {
        let error: string | undefined;
        let warning: string | null | undefined;
        if (connection.githubApp) {
          // App connections: each installation must still exist on GitHub.
          try {
            for (const row of connection.githubApp.installations) {
              if (!await readInstallation(row.id)) { error = `The Reno GitHub App was uninstalled from ${row.account}. Install it again from Integrations.`; break; }
            }
          } catch { error = 'Reno couldn’t reach GitHub to check the app installation.'; }
        } else {
          try {
            const token = await decrypt(connection.encryptedToken);
            await verifyConnection(connection.provider, token, connection);
            // Personal GitHub tokens are re-checked for more access than Reno needs.
            if (connection.provider === 'github') warning = await githubTokenWarning(token) ?? null;
          } catch { error = `Reno couldn’t verify the ${providerNames[connection.provider]} connection. Check the token and permissions.`; }
        }
        await ctx.runMutation(internal.integrations.connections.setStatus, { id: connection._id, encryptedToken: connection.encryptedToken, error, warning });
      }));
    }
  },
});

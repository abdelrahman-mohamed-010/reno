// Integrations: connecting and disconnecting a provider, and the daily check that each connection still works.
import { ConvexError, v } from 'convex/values';
import { mutation, internalMutation, internalQuery, action, internalAction, type ActionCtx, type QueryCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { extraSlackScopes, integrationNames } from '../../packages/core/index';
import { sentryOrganization } from '../../packages/core/sentry';
import { assertWorkspace, requireUser } from '../model/auth';
import { decrypt, encrypt } from '../model/crypto';
import { emailChannel } from '../notifications/lib/channels';
import { ensureMigrated } from '../workflows/lib/migration';
import { readInstallation } from './providers/githubApp';
import { githubTokenWarning } from './providers/github';
import { verifyConnection } from './providers/registry';
import { EmailRateLimit, EmailRefused, senderPattern } from './providers/resend';
import { canWrite, checkSlackAccount, SlackAccountError, slackAccountProblem } from './providers/slackAccount';
import { integrationProvider as provider, sentryConnection, slackAccountConnection, workspaceId } from '../validators';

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

export const accountEmail = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    const key = ctx.db.normalizeId('users', userId);
    return (key && (await ctx.db.get('users', key))?.email) ?? null;
  },
});

export const save = internalMutation({
  args: {
    userId: v.string(), workspaceId, provider, encryptedToken: v.string(), project: v.optional(v.string()), team: v.optional(v.string()),
    sentry: v.optional(sentryConnection), warning: v.optional(v.string()), sender: v.optional(v.string()),
  },
  handler: async (ctx, row) => {
    await assertWorkspace(ctx, row.userId, row.workspaceId);
    const previous = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', row.userId).eq('workspaceId', row.workspaceId).eq('provider', row.provider)).unique();
    // A workflow's Slack destination remembers its Slack workspace; reconnecting to another one is caught there.
    if (row.provider === 'slack') await ensureMigrated(ctx, row);
    // Your Slack account stays when the bot is reconnected to the same Slack workspace.
    const account = row.provider === 'slack' && previous?.slackAccount && row.team && row.team === previous.team ? previous.slackAccount : undefined;
    const next = { ...row, lastSyncAt: Date.now(), ...(account && { slackAccount: account }) };
    if (previous) await ctx.db.replace('integrations', previous._id, next);
    else await ctx.db.insert('integrations', next);
  },
});

// ---------------------------------------------------------------------------------------------
// Your Slack account: a user token, so Reno can delete or edit what the agent sent as you. See docs/slack-as-you.md.

async function slackConnection(ctx: QueryCtx, userId: string, workspaceId?: Id<'workspaces'>) {
  await assertWorkspace(ctx, userId, workspaceId);
  return ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
    q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', 'slack')).unique();
}

export const slackTeam = internalQuery({
  args: { userId: v.string(), workspaceId },
  handler: async (ctx, { userId, workspaceId }) => {
    const connection = await slackConnection(ctx, userId, workspaceId);
    return connection ? { team: connection.team ?? null, correctionsAsYou: connection.slackAccount?.correctionsAsYou ?? true } : null;
  },
});

export const saveSlackAccount = internalMutation({
  args: { userId: v.string(), workspaceId, account: slackAccountConnection, team: v.optional(v.string()) },
  handler: async (ctx, { userId, workspaceId, account, team }) => {
    const connection = await slackConnection(ctx, userId, workspaceId);
    // The bot was disconnected or moved to another Slack workspace while the token was being checked.
    if (!connection || connection.team !== team) throw new ConvexError('The Slack connection changed. Try again.');
    await ctx.db.patch('integrations', connection._id, { slackAccount: account });
  },
});

export const connectSlackAccount = action({
  args: { workspaceId, token: v.string() },
  handler: async (ctx, { workspaceId, token: raw }): Promise<void> => {
    const userId = await requireUser(ctx);
    const connection = await ctx.runQuery(internal.integrations.connections.slackTeam, { userId, workspaceId });
    if (!connection) throw new ConvexError('Connect Slack first, then add your Slack account.');
    const token = raw.trim();
    if (token.startsWith('xoxb-')) throw new ConvexError('That’s the bot token. Paste the User OAuth Token, which starts with xoxp-.');
    // Rotating tokens last 12 hours and can't be turned back into long-lived ones.
    if (token.startsWith('xoxe.')) throw new ConvexError('This token expires every 12 hours because token rotation is on for this Slack app. Reno needs a token that doesn’t expire, from an app without token rotation.');
    if (!/^xoxp-[\w-]{10,500}$/.test(token)) throw new ConvexError('Paste the User OAuth Token from your Slack app’s OAuth & Permissions page. It starts with xoxp-.');
    let account: Awaited<ReturnType<typeof checkSlackAccount>>;
    try { account = await checkSlackAccount(token); }
    catch { throw new ConvexError('Slack didn’t accept this token. Copy the User OAuth Token again.'); }
    if (connection.team && account.team !== connection.team) throw new ConvexError('This token is for a different Slack workspace than the Reno app you connected.');
    if (!canWrite(account.scopes)) throw new ConvexError('Add chat:write under User Token Scopes, reinstall the app, and paste the new User OAuth Token.');
    await ctx.runMutation(internal.integrations.connections.saveSlackAccount, {
      userId, workspaceId, team: connection.team ?? undefined,
      account: {
        encryptedToken: await encrypt(token), id: account.id, name: account.name, scopes: account.scopes ?? [],
        warning: slackScopeWarning(account.scopes), correctionsAsYou: connection.correctionsAsYou,
      },
    });
  },
});

/** Names what else the token can do, since user chat:write can't be narrowed and anything more is more than Reno uses. */
function slackScopeWarning(scopes?: readonly string[]) {
  const extra = extraSlackScopes(scopes ?? []);
  return extra.length ? `This token can also use ${extra.slice(0, 6).join(', ')}${extra.length > 6 ? ' and more' : ''}. Reno only uses chat:write, the history scopes to edit, and im:read to name direct messages.` : undefined;
}

export const removeSlackAccount = mutation({
  args: { workspaceId },
  handler: async (ctx, { workspaceId }) => {
    const connection = await slackConnection(ctx, await requireUser(ctx), workspaceId);
    if (connection?.slackAccount) await ctx.db.patch('integrations', connection._id, { slackAccount: undefined });
  },
});

export const setSlackCorrections = mutation({
  args: { workspaceId, asYou: v.boolean() },
  handler: async (ctx, { workspaceId, asYou }) => {
    const connection = await slackConnection(ctx, await requireUser(ctx), workspaceId);
    if (!connection?.slackAccount) throw new ConvexError('Add your Slack account first.');
    await ctx.db.patch('integrations', connection._id, { slackAccount: { ...connection.slackAccount, correctionsAsYou: asYou } });
  },
});

export const setSlackAccountStatus = internalMutation({
  args: { id: v.id('integrations'), encryptedToken: v.string(), error: v.optional(v.string()), scopes: v.optional(v.array(v.string())) },
  handler: async (ctx, { id, encryptedToken, error, scopes }) => {
    const account = (await ctx.db.get('integrations', id))?.slackAccount;
    if (account?.encryptedToken !== encryptedToken) return;
    await ctx.db.patch('integrations', id, { slackAccount: { ...account, error, ...(scopes && { scopes, warning: slackScopeWarning(scopes) }) } });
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
  args: {
    provider, token: v.string(), project: v.optional(v.string()), team: v.optional(v.string()), sentry: v.optional(sentryConnection),
    sender: v.optional(v.string()), workspaceId,
  },
  handler: async (ctx, args): Promise<void> => {
    const userId = await requireUser(ctx);
    await ctx.runQuery(internal.workspaces.manage.validateScope, { userId, workspaceId: args.workspaceId });
    const token = args.token.trim();
    const project = args.project?.trim() || undefined;
    const team = args.team?.trim() || undefined;
    const sentry = args.provider === 'sentry' && args.sentry ? { ...args.sentry, organization: args.sentry.organization.trim().toLowerCase() } : undefined;
    const sender = args.provider === 'email' ? args.sender?.trim() ?? '' : undefined;
    if (token.length < 10 || token.length > 2048 || /\s/.test(token)) throw new ConvexError('Enter a valid access token.');
    if (args.provider === 'vercel' && !project) throw new ConvexError('Enter a Vercel project name or ID.');
    if (args.provider === 'sentry' && (!sentry || !sentryOrganization.test(sentry.organization))) throw new ConvexError('Enter a valid Sentry organization slug.');
    if (sender !== undefined && !senderPattern.test(sender)) throw new ConvexError('Enter a sender such as reno@acme.dev or Reno <reno@acme.dev>.');
    if ([project, team].some((value) => value && !/^[a-zA-Z0-9_-]{1,100}$/.test(value))) throw new ConvexError('Enter a valid project or team ID.');
    let slackTeam: string | undefined;
    try { slackTeam = await verifyConnection(args.provider, token, { project, team, sentry }); }
    catch {
      throw new ConvexError(args.provider === 'email' ? 'Resend didn’t accept the API key. Check that it’s copied in full.'
        : `Reno couldn’t connect to ${integrationNames[args.provider]}. Check the token and its permissions.`);
    }
    if (sender !== undefined) await sendTestEmail(await ctx.runQuery(internal.integrations.connections.accountEmail, { userId }), { key: token, from: sender });
    const warning = args.provider === 'github' ? await githubTokenWarning(token) : undefined;
    await ctx.runMutation(internal.integrations.connections.save, {
      userId, workspaceId: args.workspaceId, provider: args.provider, encryptedToken: await encrypt(token), project, sentry,
      team: args.provider === 'slack' ? slackTeam : team, warning, sender,
    });
  },
});

/** Proves the sender's domain is verified in Resend: a key alone can't show that. */
async function sendTestEmail(to: string | null, sender: { key: string; from: string }) {
  if (!to) throw new ConvexError('Your Reno account has no email address to send to.');
  try {
    await emailChannel.send(to, { subject: 'Reno can send email', parts: [{ text: `Workflow emails in Reno will come from ${sender.from}.` }] }, sender);
  } catch (error) {
    if (error instanceof EmailRateLimit) throw new ConvexError('Resend is limiting emails right now. Try again in a minute.');
    if (error instanceof EmailRefused && error.reason) throw new ConvexError(`Resend didn’t send the test email: ${error.reason.replace(/\.$/, '')}.`);
    throw new ConvexError('Resend didn’t send the test email. Check the API key and sender.');
  }
}

/** Your Slack account's token still works, in the same Slack workspace, and can still write. Scopes are refreshed. */
async function checkSlackAccountStatus(ctx: ActionCtx, id: Id<'integrations'>, encryptedToken: string, team?: string) {
  let error: string | undefined;
  let scopes: string[] | undefined;
  try {
    const account = await checkSlackAccount(await decrypt(encryptedToken));
    scopes = account.scopes;
    if (team && account.team !== team) error = 'Your Slack user token is for a different Slack workspace than the Reno app. Paste a token from this workspace.';
    else if (!canWrite(account.scopes)) error = 'Your Slack user token lost chat:write. Add it under User Token Scopes, reinstall the app, and paste the new token.';
  } catch (problem) {
    error = problem instanceof SlackAccountError ? slackAccountProblem(problem, 'post') : 'Reno couldn’t reach Slack to check your Slack account.';
  }
  await ctx.runMutation(internal.integrations.connections.setSlackAccountStatus, { id, encryptedToken, error, scopes });
}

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
          } catch { error = `Reno couldn’t verify the ${integrationNames[connection.provider]} connection. Check the token and permissions.`; }
        }
        await ctx.runMutation(internal.integrations.connections.setStatus, { id: connection._id, encryptedToken: connection.encryptedToken, error, warning });
        if (connection.slackAccount) await checkSlackAccountStatus(ctx, connection._id, connection.slackAccount.encryptedToken, connection.team);
      }));
    }
  },
});

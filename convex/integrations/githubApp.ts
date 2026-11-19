// GitHub App install flow: start → GitHub install → setup page → GitHub sign-in (PKCE) → callback proves the installation.
// Authentication and tokens live in providers/githubApp.ts. See docs/github-app.md.
import { z } from 'zod';
import { ConvexError, v } from 'convex/values';
import { action, internalMutation, internalQuery } from '../_generated/server';
import { internal } from '../_generated/api';
import type { Id } from '../_generated/dataModel';
import { decrypt, encrypt, randomToken, sha256 } from '../model/crypto';
import { requireUser } from '../model/auth';
import { githubTokenExchange } from './providers/github';
import { appApi, appMarker, base64url, githubAppSettings, readInstallation } from './providers/githubApp';
import { workspaceId } from '../validators';

const intentLife = 30 * 60_000;

export const config = internalQuery({ args: {}, handler: () => githubAppSettings()?.slug ?? null });

export const saveIntent = internalMutation({
  args: { userId: v.string(), workspaceId },
  handler: async (ctx, { userId, workspaceId }) => {
    for (const row of await ctx.db.query('githubIntents').withIndex('by_user', (q) => q.eq('userId', userId)).take(20)) await ctx.db.delete('githubIntents', row._id);
    await ctx.db.insert('githubIntents', { userId, workspaceId, expiresAt: Date.now() + intentLife });
  },
});

export const startInstall = action({
  args: { workspaceId },
  handler: async (ctx, { workspaceId }): Promise<string> => {
    const userId = await requireUser(ctx);
    await ctx.runQuery(internal.workspaces.manage.validateScope, { userId, workspaceId });
    const settings = githubAppSettings();
    if (!settings) throw new ConvexError('The GitHub App isn’t set up on this Reno server.');
    await ctx.runMutation(internal.integrations.githubApp.saveIntent, { userId, workspaceId });
    return `https://github.com/apps/${settings.slug}/installations/new`;
  },
});

export const claimIntent = internalMutation({
  args: { userId: v.string(), installationId: v.number(), stateHash: v.string(), verifier: v.string() },
  handler: async (ctx, { userId, installationId, stateHash, verifier }) => {
    const intent = (await ctx.db.query('githubIntents').withIndex('by_user', (q) => q.eq('userId', userId)).take(20))
      .filter((row) => row.expiresAt > Date.now()).sort((a, b) => b.expiresAt - a.expiresAt)[0];
    if (!intent) return false;
    await ctx.db.patch('githubIntents', intent._id, { installationId, stateHash, verifier });
    return true;
  },
});

/** The setup page: tie the claimed installation to the user's intent and send them to GitHub to prove it. */
export const beginVerify = action({
  args: { installationId: v.number(), redirectUri: v.string() },
  handler: async (ctx, { installationId, redirectUri }): Promise<string> => {
    const userId = await requireUser(ctx);
    const settings = githubAppSettings();
    if (!settings) throw new ConvexError('The GitHub App isn’t set up on this Reno server.');
    if (!Number.isSafeInteger(installationId) || installationId <= 0) throw new ConvexError('GitHub sent an invalid installation.');
    if (!/^https?:\/\/[^/]+\/integrations\/github\/callback$/.test(redirectUri)) throw new ConvexError('Invalid return address.');
    const state = randomToken('state_');
    const verifier = randomToken('pkce_');
    const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    const claimed = await ctx.runMutation(internal.integrations.githubApp.claimIntent, {
      userId, installationId, stateHash: await sha256(state), verifier: await encrypt(verifier),
    });
    if (!claimed) throw new ConvexError('Start from Integrations → GitHub in Reno, then install the app.');
    const url = new URL('https://github.com/login/oauth/authorize');
    url.search = new URLSearchParams({ client_id: settings.clientId, redirect_uri: redirectUri, state, code_challenge: challenge, code_challenge_method: 'S256' }).toString();
    return url.href;
  },
});

export const intentByState = internalQuery({
  // Queries take the time as an argument (docs.convex.dev/understanding/best-practices).
  args: { userId: v.string(), stateHash: v.string(), now: v.number() },
  handler: async (ctx, { userId, stateHash, now }) => {
    const intent = await ctx.db.query('githubIntents').withIndex('by_state', (q) => q.eq('stateHash', stateHash)).unique();
    if (!intent || intent.userId !== userId || intent.expiresAt <= now || !intent.installationId || !intent.verifier) return null;
    return { id: intent._id, workspaceId: intent.workspaceId, installationId: intent.installationId, verifier: intent.verifier };
  },
});

export const saveInstallation = internalMutation({
  args: {
    userId: v.string(), intent: v.id('githubIntents'), workspaceId,
    installation: v.object({ id: v.number(), account: v.string(), type: v.string(), selection: v.union(v.literal('all'), v.literal('selected')) }),
    encryptedMarker: v.string(),
  },
  handler: async (ctx, { userId, intent, workspaceId, installation: row, encryptedMarker }) => {
    await ctx.db.delete('githubIntents', intent);
    const existing = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', 'github')).unique();
    const kept = existing?.githubApp?.installations.filter(({ id }) => id !== row.id) ?? [];
    const installations = [...kept, row];
    // Switching from a personal token to the app replaces the token: the app is the only credential kept.
    if (existing) await ctx.db.replace('integrations', existing._id, { userId, workspaceId, provider: 'github', encryptedToken: encryptedMarker, githubApp: { installations }, lastSyncAt: Date.now() });
    else await ctx.db.insert('integrations', { userId, workspaceId, provider: 'github', encryptedToken: encryptedMarker, githubApp: { installations }, lastSyncAt: Date.now() });
  },
});

/** The callback: prove the installation is the signed-in user's own, then connect it. */
export const finishVerify = action({
  args: { code: v.string(), state: v.string(), redirectUri: v.string() },
  handler: async (ctx, { code, state, redirectUri }): Promise<{ workspaceId?: Id<'workspaces'>; account: string }> => {
    const userId = await requireUser(ctx);
    const settings = githubAppSettings();
    if (!settings) throw new ConvexError('The GitHub App isn’t set up on this Reno server.');
    const intent = await ctx.runQuery(internal.integrations.githubApp.intentByState, { userId, stateHash: await sha256(state), now: Date.now() });
    if (!intent) throw new ConvexError('This GitHub sign-in expired or didn’t start here. Start again from Integrations.');
    const exchange = await githubTokenExchange({ client_id: settings.clientId, client_secret: settings.clientSecret, code, redirect_uri: redirectUri,
      code_verifier: await decrypt(intent.verifier) });
    const tokenReply = z.object({ access_token: z.string().optional(), error: z.string().optional() }).safeParse(await exchange.json().catch(() => null));
    const userToken = tokenReply.success ? tokenReply.data.access_token : undefined;
    if (!userToken) throw new ConvexError('GitHub didn’t confirm the sign-in. Start again from Integrations.');
    // The user's own installations of this app. The claimed installation must be one of them.
    let owned = false;
    for (let page = 1; page <= 10 && !owned; page += 1) {
      const response = await appApi(`user/installations?per_page=100&page=${page}`, userToken);
      if (!response.ok) throw new ConvexError('GitHub didn’t list your installations. Try again.');
      const rows = z.object({ installations: z.array(z.object({ id: z.number() })) }).parse(await response.json()).installations;
      owned = rows.some(({ id }) => id === intent.installationId);
      if (rows.length < 100) break;
    }
    if (!owned) throw new ConvexError('That installation isn’t one your GitHub account can access, so Reno didn’t connect it.');
    const row = await readInstallation(intent.installationId);
    if (!row) throw new ConvexError('The installation was removed on GitHub. Install the app again.');
    await ctx.runMutation(internal.integrations.githubApp.saveInstallation, {
      userId, intent: intent.id as Id<'githubIntents'>, workspaceId: intent.workspaceId, installation: row, encryptedMarker: await encrypt(appMarker),
    });
    return { workspaceId: intent.workspaceId, account: row.account };
  },
});

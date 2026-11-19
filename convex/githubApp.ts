// GitHub App: least-privilege access to GitHub, installed per org. See docs/github-app.md.
import { z } from 'zod';
import { ConvexError, v } from 'convex/values';
import { action, internalMutation, internalQuery, env } from './_generated/server';
import { internal } from './_generated/api';
import type { Id } from './_generated/dataModel';
import { decrypt, encrypt, randomToken, requireUser, sha256 } from './lib';
import { workspaceId } from './validators';

/** Marker stored as the integration's "token" when the workspace uses the GitHub App instead of a personal token. */
export const appMarker = 'reno:github-app';
const intentLife = 30 * 60_000;

export type GithubLevel = 'read' | 'write';
// Each token asks for less than the app has: checks never get write access.
const permissions: Record<GithubLevel, Record<string, string>> = {
  read: { metadata: 'read', pull_requests: 'read', issues: 'read', checks: 'read', statuses: 'read' },
  write: { metadata: 'read', pull_requests: 'write', issues: 'write' },
};

export function githubAppSettings() {
  const { RENO_GITHUB_APP_ID: id, RENO_GITHUB_APP_CLIENT_ID: clientId, RENO_GITHUB_APP_CLIENT_SECRET: clientSecret,
    RENO_GITHUB_APP_PRIVATE_KEY: privateKey, RENO_GITHUB_APP_SLUG: slug } = env;
  if (!id || !clientId || !clientSecret || !privateKey || !slug || !/^[a-z0-9-]{1,100}$/i.test(slug)) return undefined;
  return { id, clientId, clientSecret, privateKey, slug };
}
export const githubAppConfigured = () => Boolean(githubAppSettings());

// ---------------------------------------------------------------------------------------------
// App JWT (RS256). GitHub's private key is PKCS#1; Web Crypto needs PKCS#8, so it is wrapped.

const bytes = (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
const base64url = (data: Uint8Array) => btoa(String.fromCharCode(...data)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const text64 = (value: string) => base64url(new TextEncoder().encode(value));

function derLength(length: number) {
  if (length < 0x80) return [length];
  const out: number[] = [];
  for (let rest = length; rest > 0; rest >>= 8) out.unshift(rest & 0xff);
  return [0x80 | out.length, ...out];
}
const der = (tag: number, content: Uint8Array) => Uint8Array.from([tag, ...derLength(content.length), ...content]);
const rsaAlgorithm = Uint8Array.from([0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]);

/** Accepts the PEM GitHub downloads (PKCS#1) or a PKCS#8 key, with real or escaped newlines. */
export function pkcs8(pem: string) {
  const normalized = pem.replace(/\\n/g, '\n').trim();
  const body = (label: string) => new RegExp(`-----BEGIN ${label}-----([\\s\\S]+?)-----END ${label}-----`).exec(normalized)?.[1].replace(/\s+/g, '');
  const modern = body('PRIVATE KEY');
  if (modern) return bytes(modern);
  const legacy = body('RSA PRIVATE KEY');
  if (!legacy) throw new Error('The GitHub App private key isn’t a PEM key.');
  return der(0x30, Uint8Array.from([0x02, 0x01, 0x00, ...rsaAlgorithm, ...der(0x04, bytes(legacy))]));
}

export async function appJwt(settings = githubAppSettings(), now = Date.now()) {
  if (!settings) throw new ConvexError('The GitHub App isn’t set up on this Reno server.');
  const key = await crypto.subtle.importKey('pkcs8', pkcs8(settings.privateKey), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const seconds = Math.floor(now / 1000);
  const unsigned = `${text64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${text64(JSON.stringify({ iat: seconds - 60, exp: seconds + 540, iss: settings.clientId }))}`;
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
  return `${unsigned}.${base64url(signature)}`;
}

async function call(path: string, auth: string, init?: RequestInit) {
  return fetch(`https://api.github.com/${path}`, {
    ...init, redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { Authorization: `Bearer ${auth}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
  });
}

const installation = z.object({
  id: z.number(), repository_selection: z.enum(['all', 'selected']),
  account: z.object({ login: z.string(), type: z.string() }).nullish(),
});
export type Installation = { id: number; account: string; type: string; selection: 'all' | 'selected' };
const toInstallation = (row: z.infer<typeof installation>): Installation =>
  ({ id: row.id, account: row.account?.login ?? 'unknown', type: row.account?.type ?? 'User', selection: row.repository_selection });

/** Reads one installation as the app. Undefined when it was uninstalled. */
export async function readInstallation(id: number): Promise<Installation | undefined> {
  const response = await call(`app/installations/${id}`, await appJwt());
  if (response.status === 404) return undefined;
  if (!response.ok) throw new ConvexError('GitHub didn’t respond. Try again.');
  return toInstallation(installation.parse(await response.json()));
}

const repoPath = (repo: string) => repo.split('/').map(encodeURIComponent).join('/');

/**
 * A short-lived token for one repository, narrowed to what the caller needs. Only works for repositories
 * covered by one of the workspace's installations.
 */
export async function installationToken(installations: Installation[], repo: string, level: GithubLevel) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new ConvexError('Reno couldn’t tell which repository this is.');
  const jwt = await appJwt();
  const found = await call(`repos/${repoPath(repo)}/installation`, jwt);
  if (found.status === 404) throw new ConvexError(`The Reno GitHub App isn’t installed on ${repo}. Add the repository to the installation on GitHub.`);
  if (!found.ok) throw new ConvexError('GitHub didn’t respond. Try again.');
  const id = installation.parse(await found.json()).id;
  // The installation must be this workspace's: another org installing the app doesn't grant this workspace access.
  if (!installations.some((row) => row.id === id)) throw new ConvexError(`${repo} belongs to a GitHub installation this workspace hasn’t connected.`);
  const response = await call(`app/installations/${id}/access_tokens`, jwt, {
    method: 'POST', body: JSON.stringify({ repositories: [repo.split('/')[1]], permissions: permissions[level] }),
  });
  if (response.status === 422 || response.status === 403) {
    throw new ConvexError(level === 'write'
      ? 'The Reno GitHub App doesn’t have write access here. Approve its updated permissions on GitHub.'
      : 'The Reno GitHub App doesn’t have the access Reno needs here. Approve its permissions on GitHub.');
  }
  if (!response.ok) throw new ConvexError('GitHub didn’t respond. Try again.');
  return z.object({ token: z.string() }).parse(await response.json()).token;
}

/**
 * The token for a GitHub call about one repository: a narrowed app token, or the personal token as stored.
 * Every GitHub call in Reno goes through here.
 */
export async function githubAccess(connection: { encryptedToken: string; githubApp?: { installations: Installation[] } }, repo: string, level: GithubLevel) {
  const secret = await decrypt(connection.encryptedToken);
  if (secret !== appMarker) return secret;
  if (!connection.githubApp?.installations.length) throw new ConvexError('Install the Reno GitHub App on GitHub to connect it.');
  return installationToken(connection.githubApp.installations, repo, level);
}

// ---------------------------------------------------------------------------------------------
// Install flow: start → GitHub install → setup page → GitHub sign-in (PKCE) → callback proves the installation.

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
    await ctx.runQuery(internal.workspace.validateScope, { userId, workspaceId });
    const settings = githubAppSettings();
    if (!settings) throw new ConvexError('The GitHub App isn’t set up on this Reno server.');
    await ctx.runMutation(internal.githubApp.saveIntent, { userId, workspaceId });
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
    const claimed = await ctx.runMutation(internal.githubApp.claimIntent, {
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
    const intent = await ctx.runQuery(internal.githubApp.intentByState, { userId, stateHash: await sha256(state), now: Date.now() });
    if (!intent) throw new ConvexError('This GitHub sign-in expired or didn’t start here. Start again from Integrations.');
    const exchange = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: settings.clientId, client_secret: settings.clientSecret, code, redirect_uri: redirectUri,
        code_verifier: await decrypt(intent.verifier) }),
    });
    const tokenReply = z.object({ access_token: z.string().optional(), error: z.string().optional() }).safeParse(await exchange.json().catch(() => null));
    const userToken = tokenReply.success ? tokenReply.data.access_token : undefined;
    if (!userToken) throw new ConvexError('GitHub didn’t confirm the sign-in. Start again from Integrations.');
    // The user's own installations of this app. The claimed installation must be one of them.
    let owned = false;
    for (let page = 1; page <= 10 && !owned; page += 1) {
      const response = await call(`user/installations?per_page=100&page=${page}`, userToken);
      if (!response.ok) throw new ConvexError('GitHub didn’t list your installations. Try again.');
      const rows = z.object({ installations: z.array(z.object({ id: z.number() })) }).parse(await response.json()).installations;
      owned = rows.some(({ id }) => id === intent.installationId);
      if (rows.length < 100) break;
    }
    if (!owned) throw new ConvexError('That installation isn’t one your GitHub account can access, so Reno didn’t connect it.');
    const row = await readInstallation(intent.installationId);
    if (!row) throw new ConvexError('The installation was removed on GitHub. Install the app again.');
    await ctx.runMutation(internal.githubApp.saveInstallation, {
      userId, intent: intent.id as Id<'githubIntents'>, workspaceId: intent.workspaceId, installation: row, encryptedMarker: await encrypt(appMarker),
    });
    return { workspaceId: intent.workspaceId, account: row.account };
  },
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { convexTest } from 'convex-test';
import retrier from '@convex-dev/action-retrier/test';
import limiter from '@convex-dev/rate-limiter/test';
import workpool from '@convex-dev/workpool/test';
import schema from '../convex/schema';
import { api } from '../convex/_generated/api';
import { appJwt, appMarker, githubAccess, installationToken, pkcs8 } from '../convex/integrations/providers/githubApp';
import { githubTokenWarning } from '../convex/integrations/providers/github';
import { runCheck } from '../convex/claims/lib/checks';
import { encrypt } from '../convex/model/crypto';

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
// GitHub downloads private keys as PKCS#1 ("BEGIN RSA PRIVATE KEY").
const pkcs1 = keys.privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
const settings = { id: '123', clientId: 'Iv1.client', clientSecret: 'secret', privateKey: pkcs1, slug: 'reno-test' };

function app() {
  vi.stubEnv('RENO_ENCRYPTION_KEY', 'fixture-encryption-key-abcdefghijklmnopqrstuvwxyz');
  vi.stubEnv('RENO_GITHUB_APP_ID', settings.id);
  vi.stubEnv('RENO_GITHUB_APP_CLIENT_ID', settings.clientId);
  vi.stubEnv('RENO_GITHUB_APP_CLIENT_SECRET', settings.clientSecret);
  // Environment variables often carry escaped newlines.
  vi.stubEnv('RENO_GITHUB_APP_PRIVATE_KEY', pkcs1.replace(/\n/g, '\\n'));
  vi.stubEnv('RENO_GITHUB_APP_SLUG', settings.slug);
}
type Call = { method: string; url: string; auth?: string; body?: Record<string, unknown> };
function github(route: (call: Call) => Response) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const call = { method: init?.method ?? 'GET', url: input, auth: headers.get('authorization') ?? undefined,
      body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    return route(call);
  }));
  return calls;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('signing as the app', () => {
  it('converts GitHub’s PKCS#1 key and signs a JWT GitHub accepts', async () => {
    expect(pkcs8(pkcs1)[0]).toBe(0x30);
    const jwt = await appJwt(settings, Date.parse('2026-11-18T12:00:00Z'));
    const [header, payload, signature] = jwt.split('.');
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' });
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    expect(claims).toEqual({ iss: 'Iv1.client', iat: claims.exp - 600, exp: Date.parse('2026-11-18T12:09:00Z') / 1000 });
    const verifier = createVerify('RSA-SHA256');
    verifier.update(`${header}.${payload}`);
    expect(verifier.verify(keys.publicKey, Buffer.from(signature, 'base64url'))).toBe(true);
  });
});

describe('tokens per call', () => {
  const installations = [{ id: 7, account: 'acme', type: 'Organization', selection: 'selected' as const }];

  it('asks for one repository and only the permissions the call needs', async () => {
    app();
    const calls = github(({ url }) => url.endsWith('/installation') ? Response.json({ id: 7, repository_selection: 'selected' })
      : Response.json({ token: 'ghs_short' }, { status: 201 }));
    await expect(installationToken(installations, 'acme/api', 'read')).resolves.toBe('ghs_short');
    expect(calls[1]).toMatchObject({ method: 'POST', url: 'https://api.github.com/app/installations/7/access_tokens',
      body: { repositories: ['api'], permissions: { metadata: 'read', pull_requests: 'read', issues: 'read', checks: 'read', statuses: 'read' } } });
    expect(calls[0].auth).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
    await installationToken(installations, 'acme/api', 'write');
    expect(calls[3].body).toMatchObject({ permissions: { metadata: 'read', pull_requests: 'write', issues: 'write' } });
    expect(calls[3].body?.permissions).not.toHaveProperty('checks');
  });

  it('refuses a repository from an installation this workspace never connected', async () => {
    app();
    const calls = github(() => Response.json({ id: 99, repository_selection: 'all' }));
    await expect(installationToken(installations, 'someone-else/repo', 'read')).rejects.toThrow('hasn’t connected');
    expect(calls).toHaveLength(1);
  });

  it('says plainly when the app isn’t installed on a repository', async () => {
    app();
    github(() => new Response(null, { status: 404 }));
    await expect(installationToken(installations, 'acme/new-repo', 'read')).rejects.toThrow('isn’t installed on acme/new-repo');
  });

  it('passes a personal token through unchanged, and uses the app only for the marker', async () => {
    app();
    github(() => Response.json({ token: 'never' }));
    await expect(githubAccess({ encryptedToken: await encrypt('ghp_personal') }, 'a/b', 'write')).resolves.toBe('ghp_personal');
    await expect(githubAccess({ encryptedToken: await encrypt(appMarker) }, 'a/b', 'read')).rejects.toThrow('Install the Reno GitHub App');
  });

  it('turns a missing installation into an honest “can’t check”, not a failure', async () => {
    const result = await runCheck({ name: 'pr.merged', args: { repo: 'acme/web', pr: 1 }, state: 'pending', evidence: [], runs: 0, done: false },
      { github: async () => { const { ConvexError } = await import('convex/values'); throw new ConvexError('The Reno GitHub App isn’t installed on acme/web.'); } }, Date.now());
    expect(result).toMatchObject({ state: 'unavailable', unavailable: 'no_access', note: 'The Reno GitHub App isn’t installed on acme/web.' });
  });
});

describe('personal token warning', () => {
  it.each([
    ['repo, workflow, read:org', 'can change every repository it can reach (repo, workflow)'],
    ['read:org, read:user', undefined],
  ])('scopes %s', async (scopes, expected) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { headers: { 'x-oauth-scopes': scopes } })));
    const warning = await githubTokenWarning('token');
    if (expected) expect(warning).toContain(expected);
    else expect(warning).toBeUndefined();
  });
  it('says when a fine-grained token doesn’t report its permissions', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
    expect(await githubTokenWarning('github_pat_x')).toContain('can’t see this token’s permissions');
  });
});

describe('installing the app', () => {
  async function setup() {
    app();
    const t = convexTest(schema, import.meta.glob('../convex/**/*.ts'));
    retrier.register(t);
    limiter.register(t);
    workpool.register(t, 'claimChecks');
    const [me, other] = await t.run(async (ctx) => [await ctx.db.insert('users', { name: 'Me' }), await ctx.db.insert('users', { name: 'Other' })]);
    const account = t.withIdentity({ subject: me });
    const workspaceId = await account.mutation(api.workspaces.manage.create, { name: 'Acme' });
    return { t, account, stranger: t.withIdentity({ subject: other }), workspaceId };
  }
  const redirectUri = 'http://127.0.0.1:5173/integrations/github/callback';
  const githubFor = (owned: number[]) => github(({ url }) => {
    if (url === 'https://github.com/login/oauth/access_token') return Response.json({ access_token: 'ghu_user' });
    if (url.includes('/user/installations')) return Response.json({ installations: owned.map((id) => ({ id })) });
    if (url.endsWith('/app/installations/7')) return Response.json({ id: 7, repository_selection: 'selected', account: { login: 'acme', type: 'Organization' } });
    throw new Error(`Unexpected ${url}`);
  });

  it('connects only after GitHub confirms the installation is the user’s own', async () => {
    const { t, account, workspaceId } = await setup();
    expect(await account.action(api.integrations.githubApp.startInstall, { workspaceId })).toBe('https://github.com/apps/reno-test/installations/new');
    const authorize = new URL(await account.action(api.integrations.githubApp.beginVerify, { installationId: 7, redirectUri }));
    expect(authorize.searchParams.get('client_id')).toBe('Iv1.client');
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    const calls = githubFor([3, 7]);
    await expect(account.action(api.integrations.githubApp.finishVerify, { code: 'c', state: authorize.searchParams.get('state')!, redirectUri }))
      .resolves.toEqual({ workspaceId, account: 'acme' });
    // The PKCE verifier matches the challenge sent to GitHub.
    const verifier = String(calls[0].body?.code_verifier);
    const { createHash } = await import('node:crypto');
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(authorize.searchParams.get('code_challenge'));
    const snapshot = await account.query(api.workspaces.manage.snapshot, { workspaceId });
    expect(snapshot?.integrations.find((row) => row.provider === 'github')).toMatchObject({
      connected: true, githubApp: { installations: [{ account: 'acme', type: 'Organization', selection: 'selected' }] },
    });
    // The intent is used up: the same sign-in can't connect twice.
    await expect(account.action(api.integrations.githubApp.finishVerify, { code: 'c', state: authorize.searchParams.get('state')!, redirectUri })).rejects.toThrow('expired');
    expect(await t.run((ctx) => ctx.db.query('githubIntents').collect())).toEqual([]);
  });

  it('refuses an installation the user can’t access, and saves nothing', async () => {
    const { account, workspaceId } = await setup();
    await account.action(api.integrations.githubApp.startInstall, { workspaceId });
    const authorize = new URL(await account.action(api.integrations.githubApp.beginVerify, { installationId: 7, redirectUri }));
    githubFor([3]);
    await expect(account.action(api.integrations.githubApp.finishVerify, { code: 'c', state: authorize.searchParams.get('state')!, redirectUri }))
      .rejects.toThrow('isn’t one your GitHub account can access');
    expect((await account.query(api.workspaces.manage.snapshot, { workspaceId }))?.integrations.find((row) => row.provider === 'github')?.connected).toBe(false);
  });

  it('refuses a sign-in started by someone else, or without starting from Reno', async () => {
    const { account, stranger, workspaceId } = await setup();
    await expect(account.action(api.integrations.githubApp.beginVerify, { installationId: 7, redirectUri })).rejects.toThrow('Start from Integrations');
    await account.action(api.integrations.githubApp.startInstall, { workspaceId });
    const authorize = new URL(await account.action(api.integrations.githubApp.beginVerify, { installationId: 7, redirectUri }));
    githubFor([7]);
    await expect(stranger.action(api.integrations.githubApp.finishVerify, { code: 'c', state: authorize.searchParams.get('state')!, redirectUri })).rejects.toThrow('expired');
    await expect(stranger.action(api.integrations.githubApp.startInstall, { workspaceId })).rejects.toThrow();
  });

  it('refuses a return address that isn’t Reno’s callback page', async () => {
    const { account, workspaceId } = await setup();
    await account.action(api.integrations.githubApp.startInstall, { workspaceId });
    await expect(account.action(api.integrations.githubApp.beginVerify, { installationId: 7, redirectUri: 'https://evil.example/steal' })).rejects.toThrow('Invalid return address');
  });
});

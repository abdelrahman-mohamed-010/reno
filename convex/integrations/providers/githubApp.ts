// GitHub App authentication: the app's JWT, short-lived installation tokens narrowed to one repository and the
// least permission a call needs, and githubAccess(), the one gate every GitHub request goes through.
// See docs/github-app.md.
import { z } from 'zod';
import { ConvexError } from 'convex/values';
import { env } from '../../_generated/server';
import { decrypt } from '../../model/crypto';
import { github as githubApi, repoPath } from './github';

/** Marker stored as the integration's "token" when the workspace uses the GitHub App instead of a personal token. */
export const appMarker = 'reno:github-app';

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
export const base64url = (data: Uint8Array) => btoa(String.fromCharCode(...data)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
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

/** GitHub's API as the app (a JWT) or as a user, with GitHub's own media type. */
export const appApi = (path: string, auth: string, options: { method?: string; json?: unknown } = {}) =>
  githubApi(path, { token: auth, headers: { Accept: 'application/vnd.github+json' }, ...options });

const installation = z.object({
  id: z.number(), repository_selection: z.enum(['all', 'selected']),
  account: z.object({ login: z.string(), type: z.string() }).nullish(),
});
export type Installation = { id: number; account: string; type: string; selection: 'all' | 'selected' };
const toInstallation = (row: z.infer<typeof installation>): Installation =>
  ({ id: row.id, account: row.account?.login ?? 'unknown', type: row.account?.type ?? 'User', selection: row.repository_selection });

/** Reads one installation as the app. Undefined when it was uninstalled. */
export async function readInstallation(id: number): Promise<Installation | undefined> {
  const response = await appApi(`app/installations/${id}`, await appJwt());
  if (response.status === 404) return undefined;
  if (!response.ok) throw new ConvexError('GitHub didn’t respond. Try again.');
  return toInstallation(installation.parse(await response.json()));
}


/**
 * A short-lived token for one repository, narrowed to what the caller needs. Only works for repositories
 * covered by one of the workspace's installations.
 */
export async function installationToken(installations: Installation[], repo: string, level: GithubLevel) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new ConvexError('Reno couldn’t tell which repository this is.');
  const jwt = await appJwt();
  const found = await appApi(`repos/${repoPath(repo)}/installation`, jwt);
  if (found.status === 404) throw new ConvexError(`The Reno GitHub App isn’t installed on ${repo}. Add the repository to the installation on GitHub.`);
  if (!found.ok) throw new ConvexError('GitHub didn’t respond. Try again.');
  const id = installation.parse(await found.json()).id;
  // The installation must be this workspace's: another org installing the app doesn't grant this workspace access.
  if (!installations.some((row) => row.id === id)) throw new ConvexError(`${repo} belongs to a GitHub installation this workspace hasn’t connected.`);
  const response = await appApi(`app/installations/${id}/access_tokens`, jwt, {
    method: 'POST', json: { repositories: [repo.split('/')[1]], permissions: permissions[level] },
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

/** A short-lived read-only token for one installation, used to search GitHub reviewers and teams in workflow pickers. */
export async function installationDirectoryToken(id: number): Promise<string | undefined> {
  try {
    const jwt = await appJwt();
    const response = await appApi(`app/installations/${id}/access_tokens`, jwt, {
      method: 'POST', json: { permissions: { metadata: 'read', pull_requests: 'read' } },
    });
    if (!response.ok) return undefined;
    return z.object({ token: z.string() }).parse(await response.json()).token;
  } catch { return undefined; }
}


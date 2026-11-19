// GitHub's REST API. Every GitHub request in Reno goes through here.
import { send, type SendOptions } from './http';

export const githubApiVersion = '2022-11-28';

/** "owner/repo" as a URL path, each part encoded. */
export const repoPath = (repo: string) => repo.split('/').map(encodeURIComponent).join('/');

/** A request to api.github.com. `path` has no leading slash, e.g. `repos/acme/web/pulls/1`. */
export function github(path: string, { headers, ...options }: SendOptions) {
  return send(`https://api.github.com/${path}`, { ...options, headers: { 'X-GitHub-Api-Version': githubApiVersion, ...headers } });
}

/** Trades an OAuth code for a user token on github.com (not the API host), as GitHub's web flow requires. */
export function githubTokenExchange(fields: Record<string, string>) {
  return fetch('https://github.com/login/oauth/access_token', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify(fields),
  });
}

// Scopes that let a token change repositories. Reno reads, and writes only for Undo and corrections.
const writeScopes = /^(?:repo|public_repo|workflow|delete_repo|write:.+|admin:.+)$/;

/** A plain warning when a personal token can do more than Reno needs. Classic and OAuth tokens report their scopes. */
export async function githubTokenWarning(token: string) {
  try {
    const response = await github('user', { token });
    const header = response.headers.get('x-oauth-scopes');
    if (header === null) return 'Reno can’t see this token’s permissions. Make sure it is read-only, or install the GitHub App instead.';
    const scopes = header.split(',').map((scope) => scope.trim()).filter(Boolean);
    const risky = scopes.filter((scope) => writeScopes.test(scope));
    return risky.length ? `This token can change every repository it can reach (${risky.join(', ')}). Reno only reads, and writes only for Undo. Install the GitHub App instead.` : undefined;
  } catch { return undefined; }
}

// GitHub directory search for workflow pickers: reviewers (@user), org teams, repositories, and organizations.
import { ConvexError, v } from 'convex/values';
import { action, internalQuery } from '../_generated/server';
import { internal } from '../_generated/api';
import type { GithubDirectoryEntry } from '../../packages/core/index';
import { assertWorkspace, requireUser } from '../model/auth';
import { decrypt } from '../model/crypto';
import { github, repoPath } from './providers/github';
import { appMarker, installationDirectoryToken, type Installation } from './providers/githubApp';
import { jsonBody } from './providers/http';
import { workspaceId } from '../validators';

const repoPattern = /^[\w.-]+\/[\w.-]+$/;

type GithubUserRow = { login?: string; name?: string | null; avatar_url?: string; type?: string };
type GithubTeamRow = { slug?: string; name?: string; organization?: { login?: string } };
type GithubRepoRow = { full_name?: string; private?: boolean; description?: string | null };
type GithubOrgRow = { login?: string; avatar_url?: string; description?: string | null };

export const access = internalQuery({
  args: { userId: v.id('users'), workspaceId },
  handler: async (ctx, { userId, workspaceId }) => {
    await assertWorkspace(ctx, userId, workspaceId);
    const connection = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', 'github')).unique();
    const recent = await ctx.db.query('actions')
      .withIndex('by_user_workspace_app_at', (q) => q.eq('userId', userId).eq('workspaceId', workspaceId).eq('app', 'github'))
      .order('desc').take(100);
    const repos: string[] = [];
    for (const row of recent) {
      const repo = row.refs.repo;
      if (repo && repoPattern.test(repo) && !repos.includes(repo)) repos.push(repo);
      if (repos.length >= 20) break;
    }
    return { connection, repos };
  },
});

async function safeJson<T>(path: string, token: string): Promise<T | undefined> {
  try {
    const reply = await github(path, { token });
    if (!reply.ok) return undefined;
    return await jsonBody(reply) as T;
  } catch { return undefined; }
}

async function resolveDirectoryTokens(
  connection: { encryptedToken: string; githubApp?: { installations: Installation[] } },
): Promise<{ tokens: string[]; isApp: boolean; installations: Installation[] }> {
  const secret = await decrypt(connection.encryptedToken);
  if (secret !== appMarker) return { tokens: [secret], isApp: false, installations: [] };
  const installations = connection.githubApp?.installations ?? [];
  const tokens = (await Promise.all(installations.slice(0, 3).map(({ id }) => installationDirectoryToken(id))))
    .filter((token): token is string => Boolean(token));
  return { tokens, isApp: true, installations };
}

function matchesQuery(entry: GithubDirectoryEntry, search: string): boolean {
  if (!search) return true;
  return `${entry.value} ${entry.label} ${entry.detail ?? ''}`.toLocaleLowerCase().includes(search);
}

export const search = action({
  args: {
    workspaceId,
    kind: v.union(v.literal('user'), v.literal('team'), v.literal('repo'), v.literal('org')),
    query: v.string(),
  },
  handler: async (ctx, { workspaceId, kind, query }): Promise<GithubDirectoryEntry[]> => {
    const userId = await requireUser(ctx);
    const { connection, repos: capturedRepos } = await ctx.runQuery(internal.integrations.githubDirectory.access, { userId, workspaceId });

    const clean = query.trim().replace(/^@+/, '').slice(0, 80);
    const searchLower = clean.toLocaleLowerCase();

    // Repositories and organizations can still suggest recently captured workspace repos even before GitHub is connected.
    if (!connection) {
      if (kind === 'repo') {
        return capturedRepos
          .map((repo): GithubDirectoryEntry => ({ value: repo, label: repo, detail: 'Recent' }))
          .filter((entry) => matchesQuery(entry, searchLower))
          .slice(0, 20);
      }
      if (kind === 'org') {
        const owners = [...new Set(capturedRepos.map((repo) => repo.split('/')[0]).filter(Boolean))];
        return owners
          .map((owner): GithubDirectoryEntry => ({ value: owner, label: owner, detail: 'Recent' }))
          .filter((entry) => matchesQuery(entry, searchLower))
          .slice(0, 20);
      }
      throw new ConvexError('Connect GitHub in Settings → Integrations to search reviewers.');
    }

    const { tokens, isApp, installations } = await resolveDirectoryTokens(connection);
    const primaryToken = tokens[0];
    if (!primaryToken) throw new ConvexError('GitHub couldn’t issue a directory token. Check the GitHub App connection.');

    if (kind === 'repo') {
      const seen = new Map<string, GithubDirectoryEntry>();
      const addRepo = (fullName: string | undefined, detail?: string) => {
        const name = fullName?.trim();
        if (!name || !repoPattern.test(name)) return;
        const key = name.toLowerCase();
        if (seen.has(key)) return;
        seen.set(key, { value: name, label: name, detail });
      };
      for (const repo of capturedRepos) addRepo(repo, 'Recent');

      const searchTerm = clean.replace(/[^\w./-]/g, '');
      const [connectedLists, searched] = await Promise.all([
        isApp
          ? Promise.all(tokens.map((token) => safeJson<{ repositories?: GithubRepoRow[] }>('installation/repositories?per_page=50', token)
            .then((res) => res?.repositories ?? [])))
          : safeJson<GithubRepoRow[]>('user/repos?sort=pushed&per_page=50', primaryToken).then((rows) => [rows ?? []]),
        searchTerm.length >= 2
          ? safeJson<{ items?: GithubRepoRow[] }>(`search/repositories?q=${encodeURIComponent(`${searchTerm} in:name`)}&per_page=10`, primaryToken)
          : Promise.resolve(undefined),
      ]);
      for (const list of connectedLists) {
        for (const repo of list) addRepo(repo.full_name, repo.private ? 'Private' : 'Public');
      }
      const localMatches = [...seen.values()].filter((entry) => matchesQuery(entry, searchLower));
      const merged = new Map<string, GithubDirectoryEntry>(localMatches.map((entry) => [entry.value.toLowerCase(), entry]));
      for (const repo of searched?.items ?? []) {
        const name = repo.full_name?.trim();
        if (!name || !repoPattern.test(name)) continue;
        const key = name.toLowerCase();
        if (merged.has(key)) continue;
        merged.set(key, { value: name, label: name, detail: repo.private ? 'Private' : 'GitHub' });
      }
      return [...merged.values()].slice(0, 20);
    }

    if (kind === 'org') {
      const seen = new Map<string, GithubDirectoryEntry>();
      const addOrg = (login: string | undefined, detail?: string, avatarUrl?: string) => {
        const name = login?.trim();
        if (!name) return;
        const key = name.toLowerCase();
        const existing = seen.get(key);
        if (existing) {
          if (!existing.avatarUrl && avatarUrl) existing.avatarUrl = avatarUrl;
          return;
        }
        seen.set(key, { value: name, label: name, detail, avatarUrl });
      };
      for (const repo of capturedRepos) addOrg(repo.split('/')[0], 'Recent');
      for (const inst of installations) addOrg(inst.account, inst.type);

      if (!isApp) {
        const [orgs, me, repos] = await Promise.all([
          safeJson<GithubOrgRow[]>('user/orgs?per_page=50', primaryToken),
          safeJson<GithubUserRow>('user', primaryToken),
          safeJson<GithubRepoRow[]>('user/repos?sort=pushed&per_page=30', primaryToken),
        ]);
        for (const org of orgs ?? []) addOrg(org.login, 'Organization', org.avatar_url);
        if (me?.login) addOrg(me.login, 'Personal account', me.avatar_url);
        for (const repo of repos ?? []) addOrg(repo.full_name?.split('/')[0], 'Repository owner');
      }
      return [...seen.values()].filter((entry) => matchesQuery(entry, searchLower)).slice(0, 20);
    }

    // Supplement captured repos with installation/user repos when the workspace has no captured GitHub activity yet.
    const candidateRepos = [...capturedRepos.slice(0, 4)];
    if (!candidateRepos.length) {
      if (isApp) {
        const listed = await safeJson<{ repositories?: GithubRepoRow[] }>('installation/repositories?per_page=4', primaryToken);
        for (const repo of listed?.repositories ?? []) {
          if (repo.full_name && repoPattern.test(repo.full_name) && !candidateRepos.includes(repo.full_name)) candidateRepos.push(repo.full_name);
        }
      } else {
        const listed = await safeJson<GithubRepoRow[]>('user/repos?sort=pushed&per_page=4', primaryToken);
        for (const repo of listed ?? []) {
          if (repo.full_name && repoPattern.test(repo.full_name) && !candidateRepos.includes(repo.full_name)) candidateRepos.push(repo.full_name);
        }
      }
    }

    if (kind === 'team') {
      const seen = new Map<string, GithubDirectoryEntry>();
      const addTeam = (team: GithubTeamRow, fallbackOrg?: string) => {
        const slug = team.slug?.trim();
        if (!slug) return;
        const org = team.organization?.login ?? fallbackOrg;
        const key = `${(org ?? '').toLowerCase()}/${slug.toLowerCase()}`;
        if (seen.has(key)) return;
        seen.set(key, {
          value: slug,
          label: org ? `${org}/${slug}` : slug,
          detail: team.name && team.name.toLowerCase() !== slug.toLowerCase() ? team.name : org ? `${org} team` : undefined,
        });
      };

      const orgNames = new Set<string>(installations.filter((row) => row.type === 'Organization').map((row) => row.account));
      for (const repo of candidateRepos) {
        const owner = repo.split('/')[0];
        if (owner) orgNames.add(owner);
      }

      const [myTeams, ...orgTeamLists] = await Promise.all([
        !isApp ? safeJson<GithubTeamRow[]>('user/teams?per_page=50', primaryToken) : Promise.resolve(undefined),
        ...[...orgNames].slice(0, 4).map(async (org) => ({
          org,
          rows: await safeJson<GithubTeamRow[]>(`orgs/${encodeURIComponent(org)}/teams?per_page=50`, primaryToken),
        })),
      ]);
      for (const team of myTeams ?? []) addTeam(team);
      for (const { org, rows } of orgTeamLists) {
        for (const team of rows ?? []) addTeam(team, org);
      }
      const normalizedSearch = searchLower.includes('/') ? searchLower.slice(searchLower.indexOf('/') + 1) : searchLower;
      return [...seen.values()]
        .filter((entry) => matchesQuery(entry, searchLower) || (normalizedSearch ? matchesQuery(entry, normalizedSearch) : true))
        .slice(0, 15);
    }

    // kind === 'user': combine workspace repo collaborators (ranked first) + live GitHub user search.
    const seen = new Map<string, GithubDirectoryEntry>();
    const addUser = (row: GithubUserRow, detail?: string) => {
      const login = row.login?.trim();
      if (!login || row.type === 'Bot') return;
      const key = login.toLowerCase();
      if (seen.has(key)) return;
      seen.set(key, {
        value: login,
        label: `@${login}`,
        detail: row.name?.trim() || detail,
        avatarUrl: row.avatar_url,
      });
    };

    const searchToken = clean.replace(/[^\w-]/g, '');
    const [me, collaboratorLists, searchResult] = await Promise.all([
      !isApp ? safeJson<GithubUserRow>('user', primaryToken) : Promise.resolve(undefined),
      Promise.all(candidateRepos.slice(0, 4).map(async (repo) => ({
        repo,
        rows: await safeJson<GithubUserRow[]>(`repos/${repoPath(repo)}/collaborators?per_page=30`, primaryToken),
      }))),
      searchToken.length >= 1
        ? safeJson<{ items?: GithubUserRow[] }>(`search/users?q=${encodeURIComponent(`${searchToken} type:user`)}&per_page=10`, primaryToken)
        : Promise.resolve(undefined),
    ]);

    for (const { repo, rows } of collaboratorLists) {
      for (const user of rows ?? []) addUser(user, repo);
    }
    if (me) addUser(me, 'You');

    const localMatches = [...seen.values()].filter((entry) => matchesQuery(entry, searchLower));
    const merged = new Map<string, GithubDirectoryEntry>(localMatches.map((entry) => [entry.value.toLowerCase(), entry]));

    for (const user of searchResult?.items ?? []) {
      const login = user.login?.trim();
      if (!login || user.type === 'Bot') continue;
      const key = login.toLowerCase();
      if (merged.has(key)) continue;
      merged.set(key, {
        value: login,
        label: `@${login}`,
        detail: 'GitHub',
        avatarUrl: user.avatar_url,
      });
    }

    return [...merged.values()].slice(0, 15);
  },
});

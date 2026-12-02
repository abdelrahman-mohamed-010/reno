// An inbox item that is a GitHub pull request: its state, read from GitHub when the item is shown, and the Reviewers
// list, read each time it opens. The person's own changes go from there (ask someone, take a request back, move the pull
// request back to draft). Each change is one click by the person; writes never retry.
import { ConvexError, v, type Infer } from 'convex/values';
import { action, internalQuery, type ActionCtx } from '../_generated/server';
import { internal } from '../_generated/api';
import { githubReviewerPattern, githubTeamPattern, normalizeGithubReviewer, normalizeGithubTeam } from '../../packages/core/index';
import { assertWorkspace, requireUser } from '../model/auth';
import { github, githubGraphql, repoPath } from '../integrations/providers/github';
import { githubAccess, type GithubLevel } from '../integrations/providers/githubApp';
import { jsonBody, readRetry } from '../integrations/providers/http';
import { workspaceId } from '../validators';
import { convertToDraftMutation, githubTargetFromAction } from '../workflows/lib/steps/outward';

type UserRow = { login?: string; avatar_url?: string; type?: string };
type PullRow = {
  title?: string; html_url?: string; state?: string; merged?: boolean; draft?: boolean; node_id?: string; user?: UserRow;
  requested_reviewers?: UserRow[]; requested_teams?: { slug?: string; name?: string }[];
};
type ReviewRow = { user?: UserRow | null; state?: string };

/** The person's latest review. */
export type ReviewState = 'approved' | 'changes' | 'commented';
/** `asked`: a review request is open now. `review`: what they said last, if they reviewed. */
export type PullReviewer = { kind: 'user' | 'team'; name: string; label: string; avatarUrl?: string; asked: boolean; review?: ReviewState };
export type PullStatus = {
  repo: string; number: number; title: string; url: string;
  state: 'open' | 'draft' | 'merged' | 'closed';
  author?: string;
  reviewers: PullReviewer[];
};
/**
 * Who can be asked: people who can be assigned in the repository, and the organization's teams. `complete`: GitHub
 * sent everyone (less than a page), so the list needs no search.
 */
export type PullPeople = { people: { name: string; avatarUrl?: string }[]; teams: { name: string; label: string }[]; complete: boolean };

export const context = internalQuery({
  args: { userId: v.string(), workspaceId, actionId: v.string() },
  handler: async (ctx, { userId, workspaceId, actionId }) => {
    await assertWorkspace(ctx, userId, workspaceId);
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId) return null;
    const connection = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', 'github')).unique();
    return {
      target: githubTargetFromAction(item, true),
      github: connection && { encryptedToken: connection.encryptedToken, githubApp: connection.githubApp },
    };
  },
});

const itemArgs = { workspaceId, actionId: v.string() };

async function connect(ctx: ActionCtx, args: { workspaceId?: Infer<typeof workspaceId>; actionId: string }, level: GithubLevel) {
  const userId = await requireUser(ctx);
  const data = await ctx.runQuery(internal.inbox.pullRequest.context, { userId, workspaceId: args.workspaceId, actionId: args.actionId });
  if (!data) throw new ConvexError('Reno can’t find this item anymore.');
  if (!data.target) throw new ConvexError('This item isn’t a GitHub pull request.');
  if (!data.github) throw new ConvexError('Connect GitHub in Settings → Integrations to see this pull request.');
  const { repo, number } = data.target;
  return { repo, number, token: await githubAccess(data.github, repo, level) };
}

/** GitHub's own reason when it refuses a change (such as "Reviews may only be requested from collaborators"). */
async function refusal(reply: Response, repo: string, fallback: string) {
  if (reply.status === 401 || reply.status === 403) {
    return `Your GitHub connection can’t change reviewers in ${repo}. It needs Pull requests: Read and write.`;
  }
  const body = await jsonBody(reply) as { message?: string; errors?: { message?: string }[] } | null;
  const reason = body?.errors?.[0]?.message ?? body?.message;
  return reason ? `${fallback} GitHub says: ${reason.replace(/\.$/, '')}.` : fallback;
}

const reviewStates: Record<string, ReviewState | undefined> = { APPROVED: 'approved', CHANGES_REQUESTED: 'changes', COMMENTED: 'commented', DISMISSED: 'commented' };

/** The pull request's state and reviewers, as GitHub shows them in its Reviewers box. */
async function readStatus(token: string, repo: string, number: number): Promise<PullStatus> {
  const base = `repos/${repoPath(repo)}/pulls/${number}`;
  const [pullReply, reviewsReply] = await Promise.all([
    github(base, { token, retry: readRetry }),
    github(`${base}/reviews?per_page=100`, { token, retry: readRetry }),
  ]);
  if (pullReply.status === 404) throw new ConvexError(`GitHub can’t find #${number} in ${repo}, or your connection can’t see it.`);
  if (pullReply.status === 401 || pullReply.status === 403) throw new ConvexError(`Your GitHub connection can’t read ${repo}. Check its access in Settings → Integrations.`);
  if (!pullReply.ok) throw new ConvexError(`GitHub didn’t answer for #${number} (HTTP ${pullReply.status}). Try again.`);
  const pull = await jsonBody(pullReply) as PullRow | null;
  if (!pull) throw new ConvexError(`GitHub sent an empty answer for #${number}. Try again.`);
  const reviews = reviewsReply.ok ? (await jsonBody(reviewsReply) as ReviewRow[] | null) ?? [] : [];
  const author = pull.user?.login;
  const owner = repo.split('/')[0];

  // Each person's latest review; a comment doesn't replace an approval or a change request.
  const reviewed = new Map<string, { login: string; avatarUrl?: string; state: ReviewState }>();
  for (const review of Array.isArray(reviews) ? reviews : []) {
    const login = review.user?.login;
    const state = review.state && reviewStates[review.state];
    if (!login || !state || login === author) continue;
    const before = reviewed.get(login.toLowerCase());
    if (state === 'commented' && before && before.state !== 'commented' && review.state !== 'DISMISSED') continue;
    reviewed.set(login.toLowerCase(), { login, avatarUrl: review.user?.avatar_url, state });
  }

  const asked: PullReviewer[] = (pull.requested_reviewers ?? []).flatMap((user) => {
    if (!user.login) return [];
    const review = reviewed.get(user.login.toLowerCase())?.state;
    return [{ kind: 'user' as const, name: user.login, label: `@${user.login}`, avatarUrl: user.avatar_url, asked: true, ...review ? { review } : {} }];
  });
  const teams: PullReviewer[] = (pull.requested_teams ?? []).flatMap((team) => team.slug ? [{
    kind: 'team' as const, name: team.slug, label: `@${owner}/${team.slug}`, asked: true,
  }] : []);
  const askedNames = new Set(asked.map(({ name }) => name.toLowerCase()));
  const done: PullReviewer[] = [...reviewed.values()].filter(({ login }) => !askedNames.has(login.toLowerCase()))
    .map(({ login, avatarUrl, state }) => ({ kind: 'user', name: login, label: `@${login}`, avatarUrl, asked: false, review: state }));

  return {
    repo, number, title: pull.title ?? `#${number}`, url: pull.html_url ?? `https://github.com/${repo}/pull/${number}`,
    state: pull.merged ? 'merged' : pull.state === 'closed' ? 'closed' : pull.draft ? 'draft' : 'open',
    ...author ? { author } : {},
    reviewers: [...asked, ...teams, ...done],
  };
}

/** The pull request now: its state and its reviewers. Read when the item is shown, and again when Reviewers opens. */
export const status = action({
  args: itemArgs,
  handler: async (ctx, args): Promise<PullStatus> => {
    const { repo, number, token } = await connect(ctx, args, 'read');
    return await readStatus(token, repo, number);
  },
});

/** One page of each list. Fewer than a page means GitHub sent everyone. */
const peoplePage = 50;

/** Who can be asked, for the Reviewers list. Bots can't review; the app leaves out the author. */
export const people = action({
  args: itemArgs,
  handler: async (ctx, args): Promise<PullPeople> => {
    const { repo, token } = await connect(ctx, args, 'read');
    const owner = repo.split('/')[0];
    const [peopleReply, teamsReply] = await Promise.all([
      github(`repos/${repoPath(repo)}/assignees?per_page=${peoplePage}`, { token, retry: readRetry }),
      // Only organizations have teams; a personal repository answers 404, and a token without org access 403.
      github(`orgs/${encodeURIComponent(owner)}/teams?per_page=${peoplePage}`, { token, retry: readRetry }),
    ]);
    const peopleRows = peopleReply.ok ? await jsonBody(peopleReply) as UserRow[] | null : null;
    const teamRows = teamsReply.ok ? await jsonBody(teamsReply) as { slug?: string }[] | null : null;
    const people = Array.isArray(peopleRows) ? peopleRows : [];
    const teams = Array.isArray(teamRows) ? teamRows : [];
    return {
      people: people.flatMap((user) => user.login && user.type !== 'Bot' ? [{ name: user.login, ...user.avatar_url ? { avatarUrl: user.avatar_url } : {} }] : []),
      teams: teams.flatMap((team) => team.slug ? [{ name: team.slug, label: `@${owner}/${team.slug}` }] : []),
      // A list GitHub didn't send (no access) isn't complete either: the search lets the person type a username.
      complete: Array.isArray(peopleRows) && people.length < peoplePage && teams.length < peoplePage,
    };
  },
});

const whoArgs = { ...itemArgs, kind: v.union(v.literal('user'), v.literal('team')), name: v.string() };

function reviewerBody(kind: 'user' | 'team', raw: string) {
  const name = kind === 'user' ? normalizeGithubReviewer(raw) : normalizeGithubTeam(raw);
  if (!(kind === 'user' ? githubReviewerPattern : githubTeamPattern).test(name)) {
    throw new ConvexError(kind === 'user' ? 'Use a GitHub username, like octocat.' : 'Use a team name, like web-team.');
  }
  return { name, body: kind === 'user' ? { reviewers: [name] } : { team_reviewers: [name] } };
}

/** Asks one person or team to review (again, for someone who already reviewed). */
export const ask = action({
  args: whoArgs,
  handler: async (ctx, args): Promise<PullStatus> => {
    const { repo, number, token } = await connect(ctx, args, 'write');
    const { name, body } = reviewerBody(args.kind, args.name);
    const reply = await github(`repos/${repoPath(repo)}/pulls/${number}/requested_reviewers`, { token, json: body });
    if (!reply.ok) throw new ConvexError(await refusal(reply, repo, `GitHub didn’t ask ${name} to review #${number}.`));
    return await readStatus(token, repo, number);
  },
});

/** Takes back a review request that is still open. GitHub already notified them; that stays. */
export const withdraw = action({
  args: whoArgs,
  handler: async (ctx, args): Promise<PullStatus> => {
    const { repo, number, token } = await connect(ctx, args, 'write');
    const { name, body } = reviewerBody(args.kind, args.name);
    const reply = await github(`repos/${repoPath(repo)}/pulls/${number}/requested_reviewers`, { token, method: 'DELETE', json: body });
    if (!reply.ok) throw new ConvexError(await refusal(reply, repo, `GitHub didn’t take back the request for ${name} on #${number}.`));
    return await readStatus(token, repo, number);
  },
});

/** Moves an open pull request back to draft, so it can't be merged until someone marks it ready again. */
export const toDraft = action({
  args: itemArgs,
  handler: async (ctx, args): Promise<PullStatus> => {
    const { repo, number, token } = await connect(ctx, args, 'write');
    const pullReply = await github(`repos/${repoPath(repo)}/pulls/${number}`, { token, retry: readRetry });
    const pull = pullReply.ok ? await jsonBody(pullReply) as PullRow | null : null;
    if (!pull?.node_id) throw new ConvexError(`GitHub didn’t answer for #${number}. Try again.`);
    if (pull.merged || pull.state === 'closed') throw new ConvexError(`#${number} is ${pull.merged ? 'merged' : 'closed'}, so it can’t go back to draft.`);
    if (!pull.draft) {
      const reply = await githubGraphql(convertToDraftMutation, { pullRequestId: pull.node_id }, { token });
      const answer = await jsonBody(reply) as { data?: { convertPullRequestToDraft?: { pullRequest?: { isDraft?: boolean } } }; errors?: { message?: string }[] } | null;
      if (!reply.ok || answer?.errors?.length || !answer?.data?.convertPullRequestToDraft?.pullRequest?.isDraft) {
        const reason = answer?.errors?.[0]?.message;
        throw new ConvexError(`GitHub didn’t move #${number} back to draft.${reason ? ` GitHub says: ${reason.replace(/\.$/, '')}.` : ' Try again.'}`);
      }
    }
    return await readStatus(token, repo, number);
  },
});

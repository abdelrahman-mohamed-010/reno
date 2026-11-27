// A review request Reno can't tell about: its call failed, but a later command in it may be what failed
// ("gh pr edit --add-reviewer …; gh pr view …"). Reno asks GitHub once, right after capture, who is asked to review the
// pull request now. When everyone the agent named is there, the request counts as done, and the item says what GitHub
// showed and when. Otherwise nothing changes: it stays "can't tell". Reads only, with the workspace's GitHub connection.
import { v } from 'convex/values';
import { internalAction, internalMutation, internalQuery } from '../_generated/server';
import { internal } from '../_generated/api';
import { reviewerNames, reviewRequestTitle } from '../../packages/core/index';
import { githubAccess } from '../integrations/providers/githubApp';
import { github, repoPath } from '../integrations/providers/github';
import { readRetry } from '../integrations/providers/http';
import { workspaceId } from '../validators';

const scope = { userId: v.string(), workspaceId, actionId: v.string() };

/** A review request Reno can't tell about, with what it needs to look: the repository, pull request and reviewers. */
export const toConfirm = internalQuery({
  args: scope,
  handler: async (ctx, { userId, workspaceId, actionId }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    const { repo, pr, reviewers } = item?.refs ?? {};
    if (!item || item.workspaceId !== workspaceId || item.type !== 'review_request' || item.result !== 'error' || !item.resultUnsure) return null;
    if (!repo || !pr || !reviewers?.length) return null;
    const connection = await ctx.db.query('integrations').withIndex('by_user_workspace_provider', (q) =>
      q.eq('userId', userId).eq('workspaceId', workspaceId).eq('provider', 'github')).unique();
    return connection && { repo, pr, reviewers, connection: { encryptedToken: connection.encryptedToken, githubApp: connection.githubApp } };
  },
});

/** Who GitHub lists as asked to review a pull request now: people by login, teams by slug. Undefined when it won't say. */
async function askedNow(token: string, repo: string, pr: number) {
  const reply = await github(`repos/${repoPath(repo)}/pulls/${pr}/requested_reviewers`, { token, retry: readRetry });
  if (reply.status !== 200) return undefined;
  const body = await reply.json().catch(() => undefined) as { users?: { login?: unknown }[]; teams?: { slug?: unknown }[] } | undefined;
  const names = (rows: { [key: string]: unknown }[] | undefined, key: string) =>
    new Set((Array.isArray(rows) ? rows : []).flatMap((row) => typeof row?.[key] === 'string' ? [(row[key] as string).toLowerCase()] : []));
  return { users: names(body?.users, 'login'), teams: names(body?.teams, 'slug') };
}

export const confirm = internalAction({
  args: scope,
  handler: async (ctx, args) => {
    const data = await ctx.runQuery(internal.capture.reviewRequests.toConfirm, args);
    if (!data) return;
    let asked: Awaited<ReturnType<typeof askedNow>>;
    try { asked = await askedNow(await githubAccess(data.connection, data.repo, 'read'), data.repo, data.pr); }
    catch { return; } // Not connected for this repository, or GitHub unreachable: it stays "can't tell".
    // A team is "org/team" in the capture and its slug on GitHub.
    const all = asked && data.reviewers.every((name) => name.includes('/')
      ? asked.teams.has(name.split('/').at(-1)!.toLowerCase()) : asked.users.has(name.toLowerCase()));
    if (!all) return;
    const note = `${reviewerNames(data.reviewers)} ${data.reviewers.length === 1 ? 'is' : 'are'} asked to review #${data.pr}`;
    await ctx.runMutation(internal.capture.reviewRequests.save, { ...args, note, at: Date.now() });
  },
});

/** GitHub showed the request in place: it counts as done. The call's error stays in the record. */
export const save = internalMutation({
  args: { ...scope, note: v.string(), at: v.number() },
  handler: async (ctx, { userId, workspaceId, actionId, note, at }) => {
    const item = await ctx.db.query('actions').withIndex('by_user_id', (q) => q.eq('userId', userId).eq('id', actionId)).unique();
    if (!item || item.workspaceId !== workspaceId || item.result !== 'error' || !item.resultUnsure) return;
    await ctx.db.patch('actions', item._id, {
      result: 'ok', resultUnsure: undefined, title: reviewRequestTitle(item.refs), githubConfirmed: { at, note },
    });
  },
});

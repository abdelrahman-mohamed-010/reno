// Reversing what the agent did, with the workspace's own connection. Used by Undo in the inbox (inbox/undo.ts) and by
// the workflow Undo step. Undo looks first: it reads what it is about to delete, and calls something deleted only when
// the provider says it's gone and the connection can still see where it was ("not found" also means "can't see"). It
// says when someone edited a comment since Reno last knew it. Writes are never retried: a timed-out write may have landed.
import { ConvexError } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import {
  clockTime, closedOnGithub, reviewerNames, sentryIssueLocation, slackMessageTarget, undoPlan,
  type ReaderTime, type SentryConnection, type UndoKind, type UndoPlan,
} from '../../../packages/core/index';
import { githubCommentLocation } from '../../../packages/core/comments';
import { decrypt } from '../../model/crypto';
import { githubAccess, type GithubLevel, type Installation } from '../../integrations/providers/githubApp';
import { readRetry } from '../../integrations/providers/http';
import { github as githubApi, repoPath } from '../../integrations/providers/github';
import { linear as linearApi } from '../../integrations/providers/linear';
import { loadIssue, SentryReadError, unresolveSentryIssue } from '../../integrations/providers/sentry';
import { deleteSlackMessage, slackAccountProblem } from '../../integrations/providers/slackAccount';
import {
  commentLook, githubDown, githubMissing, gone, linearDown, linearMissing, linearRead, lookGithubComment, lookLinearComment, result, row, cantSee,
  type LiveLook, type Looked, type UndoLook,
} from './live';

export type { UndoLook } from './live';
export type UndoConnection = {
  encryptedToken: string; githubApp?: { installations: Installation[] }; slackAccount?: { encryptedToken: string; correctionsAsYou?: boolean };
  /** Sentry: the organization the token belongs to, and its region. */
  sentry?: SentryConnection;
};

/** The agent sent Slack messages as you, so only your own Slack account can delete them, never Reno's bot. */
export const noSlackAccount = 'Add your Slack account in Settings → Integrations → Slack so Reno can delete messages the agent sent as you.';
type Item = Pick<Doc<'actions'>, 'app' | 'type' | 'result' | 'refs' | 'destination' | 'at' | 'agentEdit' | 'commentEdit' | 'live'>;

/** Someone edited the comment after Reno last knew it (at `editedAt`), and the person didn't confirm deleting that edit. `text`: the comment now. */
export class EditedSince extends ConvexError<string> {
  constructor(readonly editedAt: number, message: string, readonly text?: string) { super(message); }
}

/** How long an Undo holds the item: longer than its reads and write can take, short enough to recover from a crash. */
export const undoLeaseMs = 120_000;
/** An Undo or an edit holds the item now. */
export const busy = (item: Pick<Doc<'actions'>, 'undoLease' | 'commentEditLease'>, now: number) =>
  Boolean(item.undoLease && item.undoLease.until > now || item.commentEditLease && item.commentEditLease.until > now);

const noGithubAccess = 'The GitHub connection isn’t allowed to do this. Reconnect GitHub with a token that can write issues and pull requests.';
const noLinearAccess = 'The Linear connection isn’t allowed to do this. Reconnect Linear with a key that can edit issues and comments.';
const noSentryAccess = 'The Sentry token can only read issues. Reconnect Sentry with a token that has Issues & Events → Write (event:write).';
const sentryDown = 'Sentry didn’t respond, so nothing was changed. Try again.';

async function linearWrite(token: string, query: string, variables: Record<string, string>) {
  const reply = await result(linearApi(token, query, variables));
  if (reply.status === 401 || reply.status === 403) throw new ConvexError(noLinearAccess);
  if (reply.status >= 400 && reply.status !== 400) throw new ConvexError('Linear didn’t respond. Try again.');
  const errors = Array.isArray(reply.body?.errors) ? reply.body.errors as { message?: string; extensions?: { type?: string } }[] : [];
  if (errors.some((error) => /forbidden|permission|not authorized|access/i.test(`${error.message} ${error.extensions?.type}`))) throw new ConvexError(noLinearAccess);
  return { data: (reply.body?.data ?? {}) as Record<string, Record<string, unknown> | null>, failed: errors.length > 0 };
}

async function token(item: Item, plan: Extract<UndoPlan, { ok: true }>, connection: UndoConnection, level: GithubLevel) {
  if (plan.provider === 'slack') {
    if (!connection.slackAccount) throw new ConvexError(noSlackAccount);
    try { return await decrypt(connection.slackAccount.encryptedToken); }
    catch { throw new ConvexError('Reno couldn’t read your Slack user token. Paste it again in Integrations.'); }
  }
  if (plan.provider === 'sentry') {
    const organization = connection.sentry?.organization;
    // Only the organization the agent resolved it in: a short ID such as WEB-2 can name another issue elsewhere.
    if (!organization || [sentryIssueLocation(item.refs.url)?.organization, item.refs.sentryOrganization].some((slug) => slug && slug !== organization)) {
      throw new ConvexError('This issue is in a different Sentry organization than the one connected here, so nothing was changed.');
    }
  }
  const repo = plan.kind === 'github_pr' || plan.kind === 'github_review_request' ? item.refs.repo ?? ''
    : plan.kind === 'github_pr_reopen' || plan.kind === 'github_issue_reopen' ? closedOnGithub(item)?.repo ?? '' : githubCommentLocation(item.refs.url)?.repo ?? '';
  try { return plan.provider === 'github' ? await githubAccess(connection, repo, level) : await decrypt(connection.encryptedToken); }
  catch (error) {
    if (error instanceof ConvexError) throw error;
    throw new ConvexError('Reconnect the integration to undo this.');
  }
}

// ---------------------------------------------------------------------------------------------
// Looking first: comments are read as the record reads them (lib/live.ts); pull requests and issues here.

async function lookPull(item: Item, token: string): Promise<UndoLook> {
  const repo = item.refs.repo!;
  const reply = await result(githubApi(`repos/${repoPath(repo)}/pulls/${item.refs.pr}`, { token, retry: readRetry }));
  if (reply.status === 404) {
    const parent = await githubMissing(token, repo);
    // A pull request can't be deleted, so "not found" in a repository Reno can see is a mistake, not "already gone".
    return parent.state === 'gone' ? { state: 'unknown', note: `GitHub can’t find #${item.refs.pr} in ${repo}, so nothing was changed.` } : parent;
  }
  if (reply.status === 401 || reply.status === 403) return { state: 'no_access', note: cantSee('GitHub', repo) };
  if (reply.status !== 200) return { state: 'unknown', note: githubDown };
  // A merged pull request can't be undone by closing it.
  if (reply.body?.merged === true) return { state: 'unknown', note: `#${item.refs.pr} is already merged, so closing it wouldn’t undo anything. Revert it on GitHub.` };
  if (reply.body?.state === 'closed') return gone('It was already closed.');
  return { state: 'ready' };
}

/**
 * Who the agent asked to review and is still asked now. A person who has since reviewed, or whose request someone
 * removed, is no longer on GitHub's list, so there's nothing left to take back for them. "org/team" names a team.
 */
async function lookReviewRequest(item: Item, token: string): Promise<Looked> {
  const repo = item.refs.repo!;
  const reply = await result(githubApi(`repos/${repoPath(repo)}/pulls/${item.refs.pr}/requested_reviewers`, { token, retry: readRetry }));
  if (reply.status === 404) {
    const parent = await githubMissing(token, repo);
    return { look: parent.state === 'gone' ? { state: 'unknown', note: `GitHub can’t find #${item.refs.pr} in ${repo}, so nothing was changed.` } : parent };
  }
  if (reply.status === 401 || reply.status === 403) return { look: { state: 'no_access', note: cantSee('GitHub', repo) } };
  if (reply.status !== 200) return { look: { state: 'unknown', note: githubDown } };
  const listed = (key: string, field: string) => new Set((Array.isArray(reply.body?.[key]) ? reply.body[key] as Record<string, unknown>[] : [])
    .map((entry) => String(entry[field] ?? '').toLowerCase()));
  const [users, teams] = [listed('users', 'login'), listed('teams', 'slug')];
  const asked = item.refs.reviewers ?? [];
  const pending = {
    users: asked.filter((name) => !name.includes('/') && users.has(name.toLowerCase())),
    teams: asked.flatMap((name) => name.includes('/') && teams.has(name.split('/').at(-1)!.toLowerCase()) ? [name.split('/').at(-1)!] : []),
  };
  if (!pending.users.length && !pending.teams.length) {
    return { look: gone(`There’s no review request left to remove: ${reviewerNames(asked)} already reviewed it, or the request was removed.`) };
  }
  return { look: { state: 'ready' }, pending };
}

async function lookLinearIssue(key: string, token: string): Promise<Looked> {
  const found = await linearRead(token, 'query RenoIssue($id: String!) { issue(id: $id) { id identifier trashed } }', { id: key });
  if (found.state === 'denied') return { look: { state: 'no_access', note: cantSee('Linear', key) } };
  if (found.state === 'down' || found.state === 'limited') return { look: { state: 'unknown', note: linearDown } };
  const issue = found.state === 'ok' ? row(found.data.issue) : undefined;
  if (!issue || typeof issue.id !== 'string') return { look: await linearMissing(token, key) };
  // Only the exact issue the agent created.
  if (String(issue.identifier).toUpperCase() !== key) return { look: { state: 'unknown', note: 'Linear returned a different issue, so nothing was changed.' } };
  if (issue.trashed === true) return { look: gone('It was already in Linear’s trash.') };
  return { look: { state: 'ready' }, id: issue.id };
}

/** How much later than the capture GitHub may date the agent's close: the device's clock can be a little off. */
const closeSlack = 5 * 60_000;

/**
 * A pull request or issue the agent closed, as it is now. Reopens only what is still closed from the agent's close: one
 * that was reopened and closed again since was someone's later decision, and one that was merged can't be reopened.
 */
async function lookClosed(item: Item, token: string, time?: ReaderTime): Promise<UndoLook> {
  const { repo, number, pull } = closedOnGithub(item)!;
  const reply = await result(githubApi(`repos/${repoPath(repo)}/issues/${number}`, { token, retry: readRetry }));
  if (reply.status === 404 || reply.status === 410) {
    const parent = await githubMissing(token, repo);
    return parent.state === 'gone' ? { state: 'unknown', note: `GitHub can’t find #${number} in ${repo}, so nothing was changed.` } : parent;
  }
  if (reply.status === 401 || reply.status === 403) return { state: 'no_access', note: cantSee('GitHub', repo, 'changed') };
  if (reply.status !== 200) return { state: 'unknown', note: githubDown };
  const body = reply.body ?? {};
  const pullRequest = body.pull_request as { merged_at?: string | null } | undefined;
  if (pull && !pullRequest) return { state: 'unknown', note: `#${number} in ${repo} isn’t a pull request, so nothing was changed.` };
  if (pullRequest?.merged_at) return { state: 'unknown', note: `#${number} was merged since, so there’s nothing to reopen.` };
  if (body.state === 'open') return gone('It’s already open again.');
  const closedAt = typeof body.closed_at === 'string' ? Date.parse(body.closed_at) : NaN;
  if (closedAt > item.at + closeSlack) {
    return { state: 'unknown', note: `It was reopened and closed again at ${clockTime(closedAt, time)}, after the agent closed it, so Reno left it closed. Reopen it on GitHub if you still want it open.` };
  }
  return { state: 'ready' };
}

/** A Sentry issue the agent resolved, as it is now. Its numeric ID comes back as `id`: Sentry changes issues by it. */
async function lookSentry(plan: Extract<UndoPlan, { ok: true }>, connection: UndoConnection, token: string): Promise<Looked> {
  let issue: Awaited<ReturnType<typeof loadIssue>>;
  try { issue = await loadIssue(connection.sentry!, token, plan.issue!); }
  catch (error) {
    if (error instanceof SentryReadError && (error.status === 401 || error.status === 403)) {
      return { look: { state: 'no_access', note: 'The Sentry connection can’t open this issue anymore, so nothing was changed. Check the token and organization.' } };
    }
    if (error instanceof SentryReadError && error.status === 404) return { look: { state: 'unknown', note: `Sentry can’t find ${plan.issue}, so nothing was changed.` } };
    return { look: { state: 'unknown', note: sentryDown } };
  }
  // Unresolved already: by someone, or by Sentry itself when the error came back.
  if (issue.status === 'unresolved') return { look: gone('It’s already unresolved in Sentry.') };
  if (issue.status === 'ignored') return { look: { state: 'unknown', note: 'It was archived in Sentry since, so Reno left it alone.' } };
  if (issue.status !== 'resolved') return { look: { state: 'unknown', note: 'Reno can’t tell the issue’s status in Sentry, so nothing was changed.' } };
  return { look: { state: 'ready' }, id: issue.id };
}

async function lookAt(item: Item, plan: Extract<UndoPlan, { ok: true }>, connection: UndoConnection, access: string, time?: ReaderTime): Promise<Looked> {
  switch (plan.kind) {
    case 'github_comment':
    case 'github_review_comment': return lookGithubComment(item, plan.kind, access, time);
    case 'github_pr': return { look: await lookPull(item, access) };
    case 'github_review_request': return lookReviewRequest(item, access);
    case 'github_pr_reopen':
    case 'github_issue_reopen': return { look: await lookClosed(item, access, time) };
    case 'linear_comment': return lookLinearComment(item, access, time);
    case 'linear_issue': return lookLinearIssue(plan.issue!, access);
    // Reading a Slack message needs history scopes Reno doesn't ask for; deleting says when it's already gone.
    case 'slack_message': return { look: { state: 'ready' } };
    case 'sentry_unresolve': return lookSentry(plan, connection, access);
  }
}

function plannedFor(item: Item) {
  const plan = undoPlan(item);
  if (!plan) throw new ConvexError('There is nothing to undo for this action.');
  if (!plan.ok) throw new ConvexError(plan.reason);
  return plan;
}

/** Undo kinds that delete a message the agent sent, whose look (or delete) also tells the record what became of it. */
export const messageKinds = new Set<UndoKind>(['github_comment', 'github_review_comment', 'linear_comment', 'slack_message']);
const readsComment = (kind: UndoKind) => kind !== 'slack_message' && messageKinds.has(kind);

/**
 * Looks at what Undo would change, without changing anything: for the confirm in the inbox. Never throws for what the
 * provider says; a connection Reno can't use comes back as `no_access`. `message`: for a comment, what the look found
 * as the item records it (lib/live.ts), so the item shows what Undo saw.
 */
export async function lookBeforeUndo(item: Item, connection: UndoConnection, time?: ReaderTime): Promise<{ look: UndoLook; message?: LiveLook['look'] }> {
  const plan = plannedFor(item);
  let access: string;
  try { access = await token(item, plan, connection, 'read'); }
  catch (error) { return { look: { state: 'no_access', note: error instanceof ConvexError && typeof error.data === 'string' ? error.data : 'Reconnect the integration to undo this.' } }; }
  let looked: Looked;
  try { looked = await lookAt(item, plan, connection, access, time); }
  catch { return { look: { state: 'unknown', note: 'Reno couldn’t reach the service, so nothing was changed. Try again.' } }; }
  return { look: looked.look, ...(readsComment(plan.kind) && { message: commentLook(looked, plan.provider === 'github' ? 'GitHub' : 'Linear').look }) };
}

// ---------------------------------------------------------------------------------------------
// Undoing

/**
 * Undoes one action, after looking first. Returns a note when there was nothing left to undo (already deleted or closed).
 * Throws a ConvexError that says what to do when it can't, and `EditedSince` when someone edited the comment after Reno
 * last knew it, unless `editedAt` says the person saw that edit (its time, from `lookBeforeUndo`) and confirmed.
 * The caller checks the connection and that it wasn't undone, and holds the item's Undo lease.
 */
export async function runUndo(item: Item, connection: UndoConnection, options: { editedAt?: number; time?: ReaderTime } = {}): Promise<{ kind: UndoKind; note?: string }> {
  const plan = plannedFor(item);
  const access = await token(item, plan, connection, 'write');
  let note: string | undefined;
  try {
    const { look, id, text, pending } = await lookAt(item, plan, connection, access, options.time);
    if (look.state === 'gone') return { kind: plan.kind, note: look.note };
    if (look.state === 'edited' && (options.editedAt === undefined || (look.editedAt ?? 0) > options.editedAt)) throw new EditedSince(look.editedAt ?? 0, look.note!, text);
    if (look.state !== 'ready' && look.state !== 'edited') throw new ConvexError(look.note ?? 'Reno couldn’t check it first, so nothing was changed.');
    switch (plan.kind) {
      case 'github_comment':
      case 'github_review_comment': {
        const location = githubCommentLocation(item.refs.url)!;
        const route = plan.kind === 'github_review_comment' ? 'pulls' : 'issues';
        const reply = await result(githubApi(`repos/${repoPath(location.repo)}/${route}/comments/${location.id}`, { token: access, method: 'DELETE' }));
        if (reply.status === 404) {
          // Deleted between the look and now, or out of sight: the same rule as the look.
          const missing = await githubMissing(access, location.repo);
          if (missing.state !== 'gone') throw new ConvexError(missing.note!);
          note = missing.note;
        } else if (reply.status === 401 || reply.status === 403) throw new ConvexError(noGithubAccess);
        else if (reply.status !== 204) throw new ConvexError('GitHub didn’t delete the comment. Try again.');
        break;
      }
      case 'github_pr': {
        const path = `repos/${repoPath(item.refs.repo!)}/pulls/${item.refs.pr}`;
        const closed = await result(githubApi(path, { token: access, method: 'PATCH', json: { state: 'closed' } }));
        if (closed.status === 401 || closed.status === 403) throw new ConvexError(noGithubAccess);
        if (closed.status !== 200) throw new ConvexError('GitHub didn’t close the pull request. Try again.');
        break;
      }
      case 'github_review_request': {
        // Only the requests still open: someone who already reviewed keeps their review.
        const path = `repos/${repoPath(item.refs.repo!)}/pulls/${item.refs.pr}/requested_reviewers`;
        const removed = await result(githubApi(path, { token: access, method: 'DELETE', json: { reviewers: pending!.users, team_reviewers: pending!.teams } }));
        if (removed.status === 401 || removed.status === 403) throw new ConvexError(noGithubAccess);
        if (removed.status !== 200) throw new ConvexError('GitHub didn’t remove the review request. Try again.');
        break;
      }
      case 'linear_comment': {
        const deleted = await linearWrite(access, 'mutation RenoUndoComment($id: String!) { commentDelete(id: $id) { success } }', { id: id! });
        if (deleted.data.commentDelete?.success !== true) {
          // Only call it "already deleted" when Linear says it's gone and the connection still sees its issue.
          const after = (await lookLinearComment(item, access, options.time)).look;
          if (after.state === 'gone') { note = after.note; break; }
          throw new ConvexError(after.state === 'ready' || after.state === 'edited' ? 'Linear didn’t delete the comment. Try again.' : after.note!);
        }
        break;
      }
      case 'slack_message': {
        // The exact message the agent sent: its channel and timestamp came from Slack's own reply to the send.
        try { if (!await deleteSlackMessage(access, slackMessageTarget(item.refs)!)) note = 'It was already deleted.'; }
        catch (error) { throw new ConvexError(slackAccountProblem(error, 'delete')); }
        break;
      }
      case 'linear_issue': {
        const deleted = await linearWrite(access, 'mutation RenoUndoIssue($id: String!) { issueDelete(id: $id) { success } }', { id: id! });
        if (deleted.data.issueDelete?.success !== true) throw new ConvexError('Linear didn’t delete the issue. Try again.');
        break;
      }
      case 'github_pr_reopen':
      case 'github_issue_reopen': {
        const { repo, number, pull } = closedOnGithub(item)!;
        await reopenOnGithub(access, repo, number, pull);
        break;
      }
      case 'sentry_unresolve': {
        const changed = await unresolveSentryIssue(connection.sentry!, access, id!);
        if (changed.status === 401 || changed.status === 403) throw new ConvexError(noSentryAccess);
        if (changed.status === 404) throw new ConvexError(`Sentry can’t find ${plan.issue} anymore. Nothing was changed.`);
        if (changed.status !== 200) throw new ConvexError('Sentry didn’t mark the issue unresolved. Try again.');
        break;
      }
    }
  } catch (error) {
    if (error instanceof ConvexError) throw error;
    throw new ConvexError('Reno couldn’t reach the service. Nothing was changed. Try again.');
  }
  return { kind: plan.kind, note };
}

/**
 * Reopens a pull request or issue: Undo for one the agent closed, and the run history for one a workflow closed. The
 * caller looks first. Writes once: a write that timed out may have landed.
 */
async function reopenOnGithub(access: string, repo: string, number: number, pull: boolean) {
  const path = `repos/${repoPath(repo)}/${pull ? 'pulls' : 'issues'}/${number}`;
  const opened = await result(githubApi(path, { token: access, method: 'PATCH', json: { state: 'open' } }));
  if (opened.status === 401 || opened.status === 403) throw new ConvexError(noGithubAccess);
  // A pull request whose branch was deleted can't be reopened until the branch is back.
  if (opened.status === 422 && pull) throw new ConvexError(`GitHub can’t reopen #${number}. Its branch may have been deleted: restore the branch on GitHub, then try again.`);
  if (opened.status !== 200) throw new ConvexError(`GitHub didn’t reopen the ${pull ? 'pull request' : 'issue'}. Try again.`);
}

/** Reopens a pull request a workflow closed. Refuses one that was merged or reopened since. */
export async function reopenPullRequest(connection: UndoConnection, repo: string, pr: number): Promise<{ note?: string }> {
  let access: string;
  try { access = await githubAccess(connection, repo, 'write'); }
  catch (error) {
    if (error instanceof ConvexError) throw error;
    throw new ConvexError('Reconnect GitHub to reopen the pull request.');
  }
  try {
    const path = `repos/${repoPath(repo)}/pulls/${pr}`;
    const current = await result(githubApi(path, { token: access }));
    if (current.status === 401 || current.status === 403 || current.status === 404) throw new ConvexError(noGithubAccess);
    if (current.status !== 200) throw new ConvexError('GitHub didn’t respond. Try again.');
    if (current.body?.merged === true) throw new ConvexError(`#${pr} was merged, so it can’t be reopened.`);
    if (current.body?.state === 'open') return { note: 'It was already open.' };
    await reopenOnGithub(access, repo, pr, true);
    return {};
  } catch (error) {
    if (error instanceof ConvexError) throw error;
    throw new ConvexError('Reno couldn’t reach GitHub. Nothing was changed. Try again.');
  }
}

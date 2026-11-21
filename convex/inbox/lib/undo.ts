// Reversing what the agent did, with the workspace's own connection. Used by Undo in the inbox (inbox/undo.ts) and by
// the workflow Undo step. Writes are never retried: a timed-out write may have landed.
import { ConvexError } from 'convex/values';
import type { Doc } from '../../_generated/dataModel';
import { slackMessageTarget, undoPlan, type UndoKind } from '../../../packages/core/index';
import { githubCommentLocation, linearCommentId, linearCommentLocation } from '../../../packages/core/comments';
import { decrypt } from '../../model/crypto';
import { githubAccess, type Installation } from '../../integrations/providers/githubApp';
import { jsonBody } from '../../integrations/providers/http';
import { github as githubApi, repoPath } from '../../integrations/providers/github';
import { linear as linearApi } from '../../integrations/providers/linear';
import { deleteSlackMessage, slackAccountProblem } from '../../integrations/providers/slackAccount';

export type UndoConnection = { encryptedToken: string; githubApp?: { installations: Installation[] }; slackAccount?: { encryptedToken: string; correctionsAsYou?: boolean } };

/** The agent sent Slack messages as you, so only your own Slack account can delete them, never Reno's bot. */
export const noSlackAccount = 'Add your Slack account in Settings → Integrations → Slack so Reno can delete messages the agent sent as you.';
type Item = Pick<Doc<'actions'>, 'app' | 'type' | 'result' | 'refs' | 'destination'>;

type Reply = { status: number; body: Record<string, unknown> | null };
/** A write's reply: its status, and the JSON body when there is one. Never retried: the write may have landed. */
async function result(request: Promise<Response>): Promise<Reply> {
  const response = await request;
  return { status: response.status, body: await jsonBody(response) as Record<string, unknown> | null };
}

const noGithubAccess = 'The GitHub connection isn’t allowed to do this. Reconnect GitHub with a token that can write issues and pull requests.';
const noLinearAccess = 'The Linear connection isn’t allowed to do this. Reconnect Linear with a key that can edit issues and comments.';

async function linear(token: string, query: string, variables: Record<string, string>) {
  const reply = await result(linearApi(token, query, variables));
  if (reply.status === 401 || reply.status === 403) throw new ConvexError(noLinearAccess);
  if (reply.status >= 400 && reply.status !== 400) throw new ConvexError('Linear didn’t respond. Try again.');
  const errors = Array.isArray(reply.body?.errors) ? reply.body.errors as { message?: string; extensions?: { type?: string } }[] : [];
  if (errors.some((error) => /forbidden|permission|not authorized|access/i.test(`${error.message} ${error.extensions?.type}`))) throw new ConvexError(noLinearAccess);
  return { data: (reply.body?.data ?? {}) as Record<string, Record<string, unknown> | null>, failed: errors.length > 0 };
}

async function token(item: Item, kind: UndoKind, provider: 'github' | 'linear' | 'slack', connection: UndoConnection) {
  if (provider === 'slack') {
    if (!connection.slackAccount) throw new ConvexError(noSlackAccount);
    try { return await decrypt(connection.slackAccount.encryptedToken); }
    catch { throw new ConvexError('Reno couldn’t read your Slack user token. Paste it again in Integrations.'); }
  }
  const repo = kind === 'github_pr' ? item.refs.repo ?? '' : githubCommentLocation(item.refs.url)?.repo ?? '';
  try { return provider === 'github' ? await githubAccess(connection, repo, 'write') : await decrypt(connection.encryptedToken); }
  catch (error) {
    if (error instanceof ConvexError) throw error;
    throw new ConvexError('Reconnect the integration to undo this.');
  }
}

/**
 * Undoes one action. Throws a ConvexError that says what to do when it can't; returns a note when there was nothing
 * left to undo (already deleted or closed). The caller checks the plan, the connection and that it wasn't undone.
 */
export async function runUndo(item: Item, connection: UndoConnection): Promise<{ kind: UndoKind; note?: string }> {
  const plan = undoPlan(item);
  if (!plan) throw new ConvexError('There is nothing to undo for this action.');
  if (!plan.ok) throw new ConvexError(plan.reason);
  const access = await token(item, plan.kind, plan.provider, connection);
  let note: string | undefined;
  try {
    switch (plan.kind) {
      case 'github_comment':
      case 'github_review_comment': {
        const location = githubCommentLocation(item.refs.url)!;
        const route = plan.kind === 'github_review_comment' ? 'pulls' : 'issues';
        const reply = await result(githubApi(`repos/${repoPath(location.repo)}/${route}/comments/${location.id}`, { token: access, method: 'DELETE' }));
        if (reply.status === 404) note = 'It was already deleted.';
        else if (reply.status === 401 || reply.status === 403) throw new ConvexError(noGithubAccess);
        else if (reply.status !== 204) throw new ConvexError('GitHub didn’t delete the comment. Try again.');
        break;
      }
      case 'github_pr': {
        const path = `repos/${repoPath(item.refs.repo!)}/pulls/${item.refs.pr}`;
        const current = await result(githubApi(path, { token: access }));
        if (current.status === 401 || current.status === 403 || current.status === 404) throw new ConvexError(noGithubAccess);
        if (current.status !== 200) throw new ConvexError('GitHub didn’t respond. Try again.');
        // A merged pull request can't be undone by closing it.
        if (current.body?.merged === true) throw new ConvexError(`#${item.refs.pr} is already merged, so closing it wouldn’t undo anything. Revert it on GitHub.`);
        if (current.body?.state === 'closed') { note = 'It was already closed.'; break; }
        const closed = await result(githubApi(path, { token: access, method: 'PATCH', json: { state: 'closed' } }));
        if (closed.status === 401 || closed.status === 403) throw new ConvexError(noGithubAccess);
        if (closed.status !== 200) throw new ConvexError('GitHub didn’t close the pull request. Try again.');
        break;
      }
      case 'linear_comment': {
        let id = linearCommentId(item.refs.commentId);
        if (!id) {
          const hash = linearCommentLocation(item.refs.url)?.id ?? '';
          const found = await linear(access, 'query RenoComment($hash: String) { comment(hash: $hash) { id } }', { hash });
          id = typeof found.data.comment?.id === 'string' ? found.data.comment.id : undefined;
          if (!id) { note = 'It was already deleted.'; break; }
        }
        const deleted = await linear(access, 'mutation RenoUndoComment($id: String!) { commentDelete(id: $id) { success } }', { id });
        if (deleted.data.commentDelete?.success !== true) {
          // Only call it "already deleted" when Linear confirms the comment is gone.
          const check = await linear(access, 'query RenoCommentExists($id: String!) { comment(id: $id) { id } }', { id });
          if (deleted.failed && check.failed && !check.data.comment) { note = 'It was already deleted.'; break; }
          throw new ConvexError('Linear didn’t delete the comment. Try again.');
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
        const key = item.refs.issue!.toUpperCase();
        const found = await linear(access, 'query RenoIssue($id: String!) { issue(id: $id) { id identifier trashed } }', { id: key });
        const issue = found.data.issue;
        // Only delete the exact issue the agent created.
        if (!issue || typeof issue.id !== 'string' || String(issue.identifier).toUpperCase() !== key) { note = 'It was already deleted.'; break; }
        if (issue.trashed === true) { note = 'It was already in Linear’s trash.'; break; }
        const deleted = await linear(access, 'mutation RenoUndoIssue($id: String!) { issueDelete(id: $id) { success } }', { id: issue.id });
        if (deleted.data.issueDelete?.success !== true) throw new ConvexError('Linear didn’t delete the issue. Try again.');
        break;
      }
    }
  } catch (error) {
    if (error instanceof ConvexError) throw error;
    throw new ConvexError('Reno couldn’t reach the service. Nothing was changed. Try again.');
  }
  return { kind: plan.kind, note };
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
    const opened = await result(githubApi(path, { token: access, method: 'PATCH', json: { state: 'open' } }));
    if (opened.status === 401 || opened.status === 403) throw new ConvexError(noGithubAccess);
    if (opened.status === 422) throw new ConvexError(`GitHub can’t reopen #${pr}. Its branch may have been deleted.`);
    if (opened.status !== 200) throw new ConvexError('GitHub didn’t reopen the pull request. Try again.');
    return {};
  } catch (error) {
    if (error instanceof ConvexError) throw error;
    throw new ConvexError('Reno couldn’t reach GitHub. Nothing was changed. Try again.');
  }
}

import type { Capture } from './capture-schema';

/**
 * GitHub's MCP server (github/github-mcp-server) and the connectors that mirror it, named the way Reno names the same
 * thing done with `gh`: "Opened pull request #24", not "Create pull request". Several tools take what they do from
 * their input (issue_write's `method`, a review's `event`, a `state`, a reaction instead of a comment); the collector
 * passes those along in the capture's `command` as `method=create event=APPROVE state=closed reaction`.
 *
 * Returns the type and title, `null` for a tool that changes nothing anyone sees (deleting a draft review), or
 * `undefined` to leave the tool to the general rules (comments, reads, anything not listed here).
 */
export function githubToolAction(name: string, event: Pick<Capture, 'refs' | 'command' | 'result'>): { type: string; title: string } | null | undefined {
  const operation = Object.fromEntries((event.command ?? '').split(/\s+/).filter(Boolean).map((part) => {
    const [key, ...value] = part.split('=');
    return [key, value.join('=') || 'true'];
  }));
  const failed = event.result === 'error';
  const pr = event.refs.pr ? `#${event.refs.pr}` : undefined;
  const issue = event.refs.issue && /^#\d+$/.test(event.refs.issue) ? event.refs.issue : undefined;
  const branch = event.refs.branch;
  const named = (type: string, done: string, tried: string) => ({ type, title: failed ? tried : done });
  const on = (what?: string) => what ? ` ${what}` : '';

  // A reaction (an emoji) on an issue, a pull request or a comment: not a comment.
  if (operation.reaction && /^(?:add_issue_comment|add_reply_to_pull_request_comment)$/.test(name)) {
    return named('reaction', `Reacted on${on(pr ?? issue) || ' GitHub'}`, 'Tried to react on GitHub');
  }
  // Asking for a review (request_pull_request_reviewers, request_copilot_review), like `gh pr edit --add-reviewer`.
  if (/^request_[a-z_]*review(?:ers?)?$/.test(name)) {
    const who = event.refs.reviewers?.length ? ` from ${event.refs.reviewers.join(', ')}` : '';
    return named('review_request', `Requested a review${who}${pr ? ` on ${pr}` : ''}`, 'Tried to request a review');
  }
  // A review: published with an event (approve, request changes, comment), or kept as a draft only the agent sees.
  const reviewTool = name === 'pull_request_review_write' || /^(?:create_and_submit|submit_pending|create_pending|delete_pending)_pull_request_review$/.test(name);
  if (reviewTool) {
    const method = operation.method ?? (name.startsWith('create_and_submit') ? 'create' : name.startsWith('submit_pending') ? 'submit_pending'
      : name.startsWith('create_pending') ? 'create' : name.startsWith('delete_pending') ? 'delete_pending' : undefined);
    const verdict = name.startsWith('create_pending') ? undefined : operation.event?.toUpperCase();
    if (method === 'delete_pending') return null;
    if (method === 'resolve_thread') return named('review_thread_resolve', `Resolved a review thread${pr ? ` on ${pr}` : ''}`, 'Tried to resolve a review thread');
    if (method === 'unresolve_thread') return named('review_thread_reopen', `Reopened a review thread${pr ? ` on ${pr}` : ''}`, 'Tried to reopen a review thread');
    if (!verdict) return named('review_draft', `Started a draft review${pr ? ` on ${pr}` : ''}`, 'Tried to start a draft review');
    if (verdict === 'APPROVE') return named('pr_review', `Approved pull request${on(pr)}`.trim(), 'Tried to approve a pull request');
    if (verdict === 'REQUEST_CHANGES') return named('pr_review', `Requested changes on${on(pr) || ' a pull request'}`, 'Tried to request changes on a pull request');
    return named('pr_review', pr ? `Reviewed pull request ${pr}` : 'Reviewed a pull request', 'Tried to review a pull request');
  }
  switch (name) {
    case 'create_pull_request': return named('create_pull_request', pr ? `Opened pull request ${pr}` : 'Opened a pull request', 'Tried to open a pull request');
    case 'update_pull_request':
      if (operation.state === 'closed') return named('pr_close', pr ? `Closed pull request ${pr}` : 'Closed a pull request', 'Tried to close a pull request');
      if (operation.state === 'open') return named('pr_reopen', pr ? `Reopened pull request ${pr}` : 'Reopened a pull request', 'Tried to reopen a pull request');
      // Only the description, or only the title (the collector lists what the call changed: `changes=body`).
      if (operation.changes === 'body') {
        return named('update_pull_request', pr ? `Updated the description of ${pr}` : 'Updated a pull request’s description', 'Tried to update a pull request’s description');
      }
      if (operation.changes === 'title') return named('update_pull_request', pr ? `Renamed ${pr}` : 'Renamed a pull request', 'Tried to rename a pull request');
      return named('update_pull_request', pr ? `Edited pull request ${pr}` : 'Edited a pull request', 'Tried to edit a pull request');
    case 'merge_pull_request': return named('pr_merge', pr ? `Merged pull request ${pr}` : 'Merged a pull request', 'Tried to merge a pull request');
    case 'update_pull_request_branch': return named('pr_update_branch', `Updated the branch of${on(pr) || ' a pull request'}`, 'Tried to update a pull request’s branch');
    case 'create_pull_request_with_copilot': return named('copilot_task', 'Asked Copilot to open a pull request', 'Tried to ask Copilot to open a pull request');
    case 'issue_write':
    case 'create_issue':
    case 'update_issue': {
      if (operation.method === 'create' || name === 'create_issue') return named('issue_create', issue ? `Opened issue ${issue}` : 'Opened an issue', 'Tried to open an issue');
      if (operation.state === 'closed') return named('issue_close', issue ? `Closed issue ${issue}` : 'Closed an issue', 'Tried to close an issue');
      if (operation.state === 'open') return named('issue_reopen', issue ? `Reopened issue ${issue}` : 'Reopened an issue', 'Tried to reopen an issue');
      return named('issue_update', issue ? `Updated issue ${issue}` : 'Updated an issue', 'Tried to update an issue');
    }
    case 'sub_issue_write': {
      const where = issue ? ` ${operation.method === 'remove' ? 'from' : operation.method === 'reprioritize' ? 'of' : 'to'} ${issue}` : '';
      if (operation.method === 'remove') return named('sub_issue_remove', `Removed a sub-issue${where}`, 'Tried to remove a sub-issue');
      if (operation.method === 'reprioritize') return named('sub_issue_reorder', `Reordered the sub-issues${where}`, 'Tried to reorder sub-issues');
      return named('sub_issue_add', `Added a sub-issue${where}`, 'Tried to add a sub-issue');
    }
    case 'assign_copilot_to_issue':
    case 'assign_copilot_to_issue_with_intent': return named('copilot_assign', `Assigned Copilot to${on(issue) || ' an issue'}`, 'Tried to assign Copilot to an issue');
    case 'push_files': return named('push_files', branch ? `Pushed files to ${branch}` : 'Pushed files', 'Tried to push files');
    case 'create_or_update_file': return named('file_write', branch ? `Committed a file to ${branch}` : 'Committed a file', 'Tried to commit a file');
    case 'delete_file': return named('file_delete', branch ? `Deleted a file on ${branch}` : 'Deleted a file', 'Tried to delete a file');
    case 'create_branch': return named('branch_create', branch ? `Created branch ${branch}` : 'Created a branch', 'Tried to create a branch');
    case 'create_repository': return named('repo_create', 'Created a repository', 'Tried to create a repository');
    case 'delete_repository': return named('repo_delete', event.refs.repo ? `Deleted repository ${event.refs.repo}` : 'Deleted a repository', 'Tried to delete a repository');
    case 'fork_repository': return named('repo_fork', event.refs.repo ? `Forked ${event.refs.repo}` : 'Forked a repository', 'Tried to fork a repository');
    case 'label_write': return named('labels', 'Changed labels', 'Tried to change labels');
    case 'create_gist': return named('gist_create', 'Created a gist', 'Tried to create a gist');
    case 'update_gist': return named('gist_update', 'Updated a gist', 'Tried to update a gist');
  }
  return undefined;
}

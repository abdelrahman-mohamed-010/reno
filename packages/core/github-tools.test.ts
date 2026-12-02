import { describe, expect, it } from 'vitest';
import { claimSource, classify, type Capture } from './index';

// Tool names and inputs from github/github-mcp-server (pkg/github, README "Tools"), as Claude Code and Cursor report
// them: mcp__<server>__<tool>. `command` carries what the tool's input said it did, as the collector passes it.
const call = (name: string, refs: Capture['refs'] = { repo: 'acme/web', pr: 24 }, command?: string, result: 'ok' | 'error' = 'ok') =>
  classify({ id: 'a', sessionId: 's', at: 1, kind: 'tool', tool: `mcp__github__${name}`, refs, command, result });

describe('GitHub MCP tools, named like the same action with gh', () => {
  it('opens, edits, closes, reopens and merges pull requests', () => {
    expect(call('create_pull_request')).toMatchObject({ app: 'github', type: 'create_pull_request', title: 'Opened pull request #24' });
    expect(call('update_pull_request')).toMatchObject({ type: 'update_pull_request', title: 'Edited pull request #24' });
    expect(call('update_pull_request', undefined, 'changes=body')).toMatchObject({ type: 'update_pull_request', title: 'Updated the description of #24' });
    expect(call('update_pull_request', undefined, 'changes=title')).toMatchObject({ type: 'update_pull_request', title: 'Renamed #24' });
    expect(call('update_pull_request', undefined, 'changes=title,body')?.title).toBe('Edited pull request #24');
    expect(call('update_pull_request', undefined, 'changes=body', 'error')?.title).toBe('Tried to update a pull request’s description');
    expect(call('update_pull_request', undefined, 'state=closed')).toMatchObject({ type: 'pr_close', title: 'Closed pull request #24' });
    expect(call('update_pull_request', undefined, 'state=open')).toMatchObject({ type: 'pr_reopen', title: 'Reopened pull request #24' });
    expect(call('merge_pull_request')).toMatchObject({ type: 'pr_merge', title: 'Merged pull request #24' });
    expect(call('create_pull_request', {}, undefined, 'error')).toMatchObject({ title: 'Tried to open a pull request' });
  });

  it('names reviews by what they said, keeps drafts apart, and skips deleting a draft', () => {
    expect(call('pull_request_review_write', undefined, 'method=create event=APPROVE')).toMatchObject({ type: 'pr_review', title: 'Approved pull request #24' });
    expect(call('pull_request_review_write', undefined, 'method=submit_pending event=REQUEST_CHANGES')).toMatchObject({ title: 'Requested changes on #24' });
    expect(call('pull_request_review_write', undefined, 'method=create event=COMMENT')).toMatchObject({ title: 'Reviewed pull request #24' });
    expect(call('pull_request_review_write', undefined, 'method=create')).toMatchObject({ type: 'review_draft', title: 'Started a draft review on #24' });
    expect(call('pull_request_review_write', undefined, 'method=delete_pending')).toBeNull();
    expect(call('pull_request_review_write', undefined, 'method=resolve_thread')).toMatchObject({ title: 'Resolved a review thread on #24' });
    // The older tool names.
    expect(call('create_and_submit_pull_request_review', undefined, 'event=APPROVE')).toMatchObject({ title: 'Approved pull request #24' });
    expect(call('submit_pending_pull_request_review', undefined, 'event=COMMENT')).toMatchObject({ type: 'pr_review' });
  });

  it('opens, updates, closes and reopens issues with issue_write', () => {
    const issue = { repo: 'acme/web', issue: '#12' };
    expect(call('issue_write', issue, 'method=create')).toMatchObject({ type: 'issue_create', title: 'Opened issue #12' });
    expect(call('issue_write', issue, 'method=update')).toMatchObject({ type: 'issue_update', title: 'Updated issue #12' });
    expect(call('issue_write', issue, 'method=update state=closed')).toMatchObject({ type: 'issue_close', title: 'Closed issue #12' });
    expect(call('issue_write', issue, 'method=update state=open')).toMatchObject({ type: 'issue_reopen', title: 'Reopened issue #12' });
    expect(call('sub_issue_write', issue, 'method=add')).toMatchObject({ title: 'Added a sub-issue to #12' });
    expect(call('assign_copilot_to_issue', issue)).toMatchObject({ title: 'Assigned Copilot to #12' });
  });

  it('records reactions apart from comments, and comments as before', () => {
    expect(call('add_issue_comment', undefined, 'reaction')).toMatchObject({ type: 'reaction', title: 'Reacted on #24' });
    expect(call('add_issue_comment')).toMatchObject({ type: 'add_issue_comment', title: 'Commented on a pull request' });
    expect(call('update_issue_comment')).toMatchObject({ title: 'Edited a comment' });
    expect(call('add_reply_to_pull_request_comment')).toMatchObject({ title: 'Commented on a pull request' });
  });

  it('names file and repository changes, with the branch', () => {
    const branch = { repo: 'acme/web', branch: 'fix/login' };
    expect(call('push_files', branch)).toMatchObject({ type: 'push_files', title: 'Pushed files to fix/login' });
    expect(call('create_or_update_file', branch)).toMatchObject({ title: 'Committed a file to fix/login' });
    expect(call('delete_file', branch)).toMatchObject({ title: 'Deleted a file on fix/login' });
    expect(call('create_branch', branch)).toMatchObject({ title: 'Created branch fix/login' });
    expect(call('fork_repository', { repo: 'acme/web' })).toMatchObject({ title: 'Forked acme/web' });
    expect(call('delete_repository', { repo: 'acme/web' })).toMatchObject({ title: 'Deleted repository acme/web' });
  });

  it('still ignores reads, and checks the claims in a published review', () => {
    for (const read of ['pull_request_read', 'issue_read', 'get_file_contents', 'list_pull_requests', 'search_code']) expect(call(read)).toBeNull();
    expect(claimSource({ app: 'github', type: 'pr_review', result: 'ok', content: 'Looks good: #24 is merged and CI is green.' })).toEqual({ source: 'GitHub review' });
  });
});

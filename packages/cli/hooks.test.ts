import { describe, expect, it } from 'vitest';
import { classify, undoPlan } from '../core/index';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enrich, localPath, normalize, normalizeAll, pushResults } from './hooks';

function captureShell(tool_name: string, command: string, tool_response?: unknown) {
  const result = normalize({
    hook_event_name: 'PostToolUse', session_id: 'test-session', tool_name, tool_use_id: 'test-tool',
    tool_input: { command }, tool_response,
  });
  if (!result) throw new Error('Expected a captured shell event');
  return result.record;
}

describe('collector shell capture', () => {
  it('records a review requested through gh api, with who was asked, as the agent ran it in PowerShell', () => {
    const record = captureShell('PowerShell', 'gh api -X POST repos/acme/web/pulls/331/requested_reviewers -f "reviewers[]=sam" -f "reviewers[]=lee" | Out-Null; '
      + 'gh pr view 331 -R acme/web --json reviewRequests');
    expect(record.refs).toMatchObject({ repo: 'acme/web', pr: 331, reviewers: ['sam', 'lee'] });
    expect(classify(record)).toMatchObject({ app: 'github', type: 'review_request', title: 'Requested a review from sam, lee on #331' });
    // A team, and the --method= form; a GET or a DELETE isn't a request.
    const team = captureShell('Bash', "gh api --method=POST /repos/acme/web/pulls/12/requested_reviewers -f 'team_reviewers[]=web-team' --jq '.url'");
    expect(team.refs).toMatchObject({ pr: 12, reviewers: ['acme/web-team'] });
    expect(classify(captureShell('Bash', 'gh api repos/acme/web/pulls/12/requested_reviewers'))).toBeNull();
    expect(classify(captureShell('Bash', 'gh api -X DELETE repos/acme/web/pulls/12/requested_reviewers -f "reviewers[]=sam"'))).toBeNull();
  });

  it('captures a remote push after local commands in a PowerShell tool call', () => {
    const record = captureShell('PowerShell', 'git add file.ts; git commit -m "Fix; review"; git push -q origin feature; git log --oneline -1');
    expect(record.command).toBe('git push');
    expect(classify(record)).toMatchObject({ app: 'github', type: 'push' });
  });

  it('keeps PR references after changing directories in Bash', () => {
    const record = captureShell('Bash', 'cd "/some path" && gh pr merge 142');
    expect(record.refs.pr).toBe(142);
    expect(classify(record)).toMatchObject({ app: 'github', type: 'pr_merge' });
  });

  it('captures a literal PowerShell comment and its exact link', () => {
    const record = captureShell('PowerShell', "gh pr comment 12 --body 'It''s ready; please review.'", {
      stdout: 'https://github.com/example/fixture/pull/12?ignored=yes#issuecomment-4100\r\n',
    });
    expect(record).toMatchObject({ command: 'gh pr comment', content: "It's ready; please review.", destination: 'PR #12',
      refs: { repo: 'example/fixture', pr: 12, commentId: '4100', url: 'https://github.com/example/fixture/pull/12#issuecomment-4100' } });
  });

  it('keeps the output link for body-file comments and leaves the file untouched', () => {
    const record = captureShell('Bash', 'gh pr comment 12 --body-file "/private/example.md"', {
      content: [{ text: 'https://github.com/example/fixture/pull/12#issuecomment-4200' }],
    });
    expect(record.refs.url).toBe('https://github.com/example/fixture/pull/12#issuecomment-4200');
    expect(record.content).toBeUndefined();
    expect(JSON.stringify(record)).not.toContain('/private/');
  });

  it('records an edited comment and leaves dynamic arguments or mismatched links out', () => {
    const record = captureShell('Bash', 'gh pr comment 12 --edit-last --body "$COMMENT"', {
      stdout: 'https://github.com/example/fixture/pull/13#issuecomment-4300',
    });
    expect(record.content).toBeUndefined();
    expect(record.refs.url).toBeUndefined();
    expect(classify(record)).toMatchObject({ type: 'comment_edit', title: 'Edited a comment' });
  });

  it.each([
    ['Bash', 'echo "example; git push origin main"'],
    ['PowerShell', "Write-Output 'example; git push origin main'"],
    ['PowerShell', 'git status # example; git push origin main'],
    ['Bash', 'npx vercel logs'],
  ])('keeps read commands and quoted examples out of the action feed (%s)', (tool, command) => {
    const record = captureShell(tool, command);
    expect(record.command).toBeUndefined();
    expect(classify(record)).toBeNull();
  });
});

describe('collector comment details', () => {
  function comment(tool_name: string, tool_input: unknown, tool_response: unknown) {
    return normalize({ hook_event_name: 'PostToolUse', session_id: 'sample', tool_name, tool_input, tool_response })?.record;
  }

  it('records the body, parent issue, author, and permanent link from GitHub MCP', () => {
    const record = comment('mcp__github__add_issue_comment', { owner: 'example', repo: 'fixture', issue_number: 42, body: 'Before' }, {
      structuredContent: { body: 'Posted body', user: { login: 'sample-user' }, html_url: 'https://github.com/example/fixture/issues/42#issuecomment-4410' },
    });
    expect(record).toMatchObject({ content: 'Posted body', destination: 'Issue #42', refs: {
      issue: '#42', author: 'sample-user', url: 'https://github.com/example/fixture/issues/42#issuecomment-4410',
    } });
    expect(record?.refs.pr).toBeUndefined();
  });

  it('captures Linear’s issue link and short comment hash from a structured result', () => {
    const id = 'bab2bab2-0101-4101-8101-bab2bab2bab2';
    const record = comment('mcp__linear__create_comment', { issueId: 'DEMO-42', body: 'Sent from Claude' }, {
      content: [{ text: JSON.stringify({ comment: { id, body: 'Posted in Linear', user: { name: 'Fixture User' },
        issue: { identifier: 'DEMO-42' }, url: 'https://linear.app/example/issue/DEMO-42/task#comment-bab2bab2' } }) }],
    });
    expect(record).toMatchObject({ content: 'Posted in Linear', destination: 'DEMO-42', refs: {
      commentId: id, author: 'Fixture User', url: 'https://linear.app/example/issue/DEMO-42/task#comment-bab2bab2',
    } });
  });

  it('keeps the ID of a Linear comment the agent deletes, so Reno links the delete to it', () => {
    const id = 'bab2bab2-0101-4101-8101-bab2bab2bab2';
    const record = comment('mcp__linear__delete_comment', { id }, { content: [{ text: JSON.stringify({ success: true }) }] });
    expect(record?.refs).toMatchObject({ commentId: id });
    expect(record?.refs.commentEdited).toBeUndefined();
  });

  it('keeps attempted text for rejected comments and ignores response bodies claiming success', () => {
    const record = comment('mcp__linear__create_comment', { issueId: 'DEMO-42', body: 'Attempted text' }, {
      data: { commentCreate: { success: false, comment: { body: 'Fixture response' } } },
    });
    expect(record).toMatchObject({ result: 'error', content: 'Attempted text' });
  });
});

describe('collector Sentry resolutions', () => {
  const input = { organizationSlug: 'fixture-sentry', issueId: 'WEB-42', status: 'resolved' };

  it('captures a resolution from the Sentry tool gateway', () => {
    const capture = normalize({ hook_event_name: 'PostToolUse', session_id: 'fixture', tool_name: 'mcp__plugin_sentry_sentry__execute_sentry_tool',
      tool_input: { name: 'update_issue', arguments: input }, tool_response: { structuredContent: {
        organizationSlug: 'fixture-sentry', issueId: 'WEB-42', updated: true, changes: { status: { to: 'resolved' } },
        issueUrl: 'https://fixture-sentry.sentry.io/issues/247/?source=fixture',
      } },
    })?.record;
    expect(capture).toMatchObject({ destination: 'WEB-42', result: 'ok', refs: {
      sentryOrganization: 'fixture-sentry', sentryResolution: true, issue: 'WEB-42', url: 'https://fixture-sentry.sentry.io/issues/247/',
    } });
    expect(capture && classify(capture)).toMatchObject({ app: 'sentry', type: 'issue_resolve' });
  });

  it('uses issue URLs as structured input for the direct tool and records failed attempts', () => {
    const capture = normalize({ hook_event_name: 'PostToolUseFailure', session_id: 'fixture', tool_name: 'mcp__sentry__update_issue',
      tool_input: { status: 'resolved', issueUrl: 'https://sentry.io/organizations/fixture-sentry/issues/247/?token=fixture' },
      error: 'Access denied',
    })?.record;
    expect(capture?.refs).toEqual({ issue: '247', sentryOrganization: 'fixture-sentry', sentryResolution: true,
      url: 'https://fixture-sentry.sentry.io/issues/247/' });
    expect(capture && classify(capture)?.title).toBe('Tried to resolve a Sentry issue');
  });

  it.each([
    { args: input, response: { updated: false } },
    { args: input, response: { updated: true, changes: { status: null } } },
    { args: { ...input, status: 'resolvedInNextRelease' }, response: {} },
    { args: { ...input, status: 'unresolved' }, response: {} },
  ])('keeps other Sentry updates and no-op resolutions out of the resolve feed', ({ args, response }) => {
    const capture = normalize({ hook_event_name: 'PostToolUse', session_id: 'fixture', tool_name: 'mcp__sentry__update_issue',
      tool_input: args, tool_response: { structuredContent: response },
    })?.record;
    expect(capture && classify(capture)).toBeNull();
  });
});

describe('clear titles', () => {
  const linear = (input: Record<string, unknown>, response: Record<string, unknown>) => normalize({
    hook_event_name: 'PostToolUse', session_id: 's', tool_name: 'mcp__claude_ai_Linear__save_issue', tool_use_id: JSON.stringify(input),
    tool_input: input, tool_response: { structuredContent: response },
  })!.record;

  it('says a Linear issue was created when save_issue has no issue ID', () => {
    const record = linear({ team: 'ENG', title: 'Checkout retries only run for saved carts' }, { identifier: 'ENG-1463', url: 'https://linear.app/acme/issue/ENG-1463/x' });
    expect(classify(record)).toMatchObject({ app: 'linear', type: 'issue_create', title: 'Created ENG-1463', destination: 'Checkout retries only run for saved carts' });
  });

  it('says a Linear issue was updated when save_issue names one', () => {
    const record = linear({ id: 'ENG-1449', title: 'Report split' }, { identifier: 'ENG-1449' });
    expect(classify(record)).toMatchObject({ type: 'issue_update', title: 'Updated ENG-1449' });
  });

  it('doesn’t put a bare Slack channel ID in the title', () => {
    const record = normalize({
      hook_event_name: 'PostToolUse', session_id: 's', tool_name: 'mcp__claude_ai_Slack__slack_send_message', tool_use_id: 'm',
      tool_input: { channel_id: 'C0ACMEENG01', message: 'Opened ENG-1463 for it.' }, tool_response: { structuredContent: { channel: 'C0ACMEENG01', ts: '1.2' } },
    })!.record;
    expect(classify(record)).toMatchObject({ title: 'Sent a Slack message', destination: 'C0ACMEENG01' });
  });
});

describe('collector claim sources', () => {
  it('ignores the agent’s final message to the user: only what it sends to people is checked', () => {
    expect(normalize({ hook_event_name: 'Stop', session_id: 's', last_assistant_message: 'Merged #42 and CI is green.' })).toBeNull();
  });

  it('captures a pull request title and heredoc body, and the number GitHub prints', () => {
    const command = ['gh pr create --title "Fix refetch 403" --body "$(cat <<\'EOF\'', '## Summary', 'Fixes ENG-1387. CI is green.', 'EOF', ')"'].join('\n');
    const record = captureShell('Bash', command, { stdout: 'https://github.com/acme/web/pull/57\n' });
    expect(classify(record)).toMatchObject({ app: 'github', type: 'pr_open' });
    expect(record.content).toBe('Fix refetch 403\n\n## Summary\nFixes ENG-1387. CI is green.');
    expect(record.refs.pr).toBe(57);
  });

  it('captures an edited pull request body and leaves dynamic or file bodies out', () => {
    expect(captureShell('Bash', 'gh pr edit 57 --body "Now merged."')).toMatchObject({ content: 'Now merged.', refs: { pr: 57 } });
    expect(captureShell('Bash', 'gh pr edit 57 --body "$(git log -1)"').content).toBeUndefined();
    expect(captureShell('Bash', 'gh pr create --title T --body-file ./body.md').content).toBe('T');
  });

  it('captures the title and body from the GitHub MCP tool', () => {
    const record = normalize({
      hook_event_name: 'PostToolUse', session_id: 's', tool_name: 'mcp__github__create_pull_request', tool_use_id: 'x',
      tool_input: { owner: 'acme', repo: 'web', title: 'Export totals', body: 'Uses the list totals (ENG-1387).' },
      tool_response: { structuredContent: { number: 58, html_url: 'https://github.com/acme/web/pull/58' } },
    })?.record;
    expect(record).toMatchObject({ content: 'Export totals\n\nUses the list totals (ENG-1387).', refs: { repo: 'acme/web', pr: 58 } });
  });

  it('keeps which Slack message Claude’s connector sent, so it can be undone or edited exactly', () => {
    const sent = { message_link: 'https://acme.slack.com/archives/C0ACMEENG1/p1795000000000200?thread_ts=1795000000.000100&cid=C0ACMEENG1',
      message_context: { message_ts: '1795000000.000200', channel_id: 'C0ACMEENG1' } };
    const record = normalize({
      hook_event_name: 'PostToolUse', session_id: 's', tool_name: 'mcp__claude_ai_Slack__slack_send_message', tool_use_id: 'x',
      tool_input: { channel_id: 'C0ACMEENG1', thread_ts: '1795000000.000100', message: '#42 is merged.' },
      tool_response: [{ type: 'text', text: JSON.stringify(sent) }],
    })?.record;
    expect(record).toMatchObject({
      content: '#42 is merged.',
      refs: { channel: 'C0ACMEENG1', messageId: '1795000000.000200', threadId: '1795000000.000100', url: 'https://acme.slack.com/archives/C0ACMEENG1/p1795000000000200' },
    });
  });
});

describe('Slack files, scheduled messages and drafts', () => {
  const slack = (tool: string, tool_input: Record<string, unknown>, text: string) => normalize({
    hook_event_name: 'PostToolUse', session_id: 's', tool_name: `mcp__claude_ai_Slack__${tool}`, tool_use_id: tool,
    tool_input, tool_response: [{ type: 'text', text }],
  })?.record;

  it('records a shared file with its caption as a message people see, linked to the file', () => {
    const record = slack('slack_complete_file_upload', { file_id: 'F0FIXTURE01', channel_id: 'D0FIXTURE01', title: '1. Upload tab',
      initial_comment: 'Six more screens for the same feature. CI is green on #42.' },
    JSON.stringify({ result: 'File upload completed successfully!\n\nFile ID: F0FIXTURE01\nTitle: 1. Upload tab\nLink: https://acme.slack.com/files/U0FIXTURE01/F0FIXTURE01/1-upload-tab.png\n' }));
    expect(record).toMatchObject({
      content: 'Six more screens for the same feature. CI is green on #42.', destination: 'D0FIXTURE01',
      refs: { channel: 'D0FIXTURE01', url: 'https://acme.slack.com/files/U0FIXTURE01/F0FIXTURE01/1-upload-tab.png' },
    });
    // The file's title names the file, not the place it went.
    expect(classify(record!)).toMatchObject({ app: 'slack', type: 'file_share', title: 'Shared a file in Slack' });
    const plain = slack('slack_complete_file_upload', { file_id: 'F0FIXTURE02', channel_id: 'C0ACMEENG01', title: '2. Review rows' }, '{"result":"File upload completed successfully!"}');
    expect(plain?.content).toBeUndefined();
    expect(classify(plain!)).toMatchObject({ type: 'file_share' });
  });

  it('leaves out getting an upload address: nobody sees anything yet', () => {
    const record = slack('slack_get_file_upload_url', { filename: '1-upload-tab.png', content_length: 82324 }, '{"result":"Upload URL generated successfully!"}');
    expect(record && classify(record)).toBeNull();
  });

  it('records a scheduled message, and a draft as a draft', () => {
    const scheduled = slack('slack_schedule_message', { channel_id: 'C0ACMEENG01', message: 'Release is done.', post_at: 1795000000 }, '{"ok":true}');
    expect(scheduled?.content).toBe('Release is done.');
    expect(classify(scheduled!)).toMatchObject({ type: 'message_scheduled', title: 'Scheduled a Slack message' });
    const draft = slack('slack_send_message_draft', { channel_id: 'C0ACMEENG01', message: 'Maybe ship today?' }, '{"ok":true}');
    expect(classify(draft!)).toMatchObject({ type: 'message_draft', title: 'Drafted a Slack message' });
  });
});

describe('Linear issue text', () => {
  it('captures the title and description of a new issue', () => {
    const record = normalize({
      hook_event_name: 'PostToolUse', session_id: 's', tool_name: 'mcp__claude_ai_Linear__save_issue', tool_use_id: 'n',
      tool_input: { team: 'ENG', title: 'Open onboarding to all companies', description: 'Fixed in #314, merged.' },
      tool_response: { structuredContent: { identifier: 'ENG-1463' } },
    })!.record;
    expect(record.content).toBe('Open onboarding to all companies\n\nFixed in #314, merged.');
  });
});

describe('Cursor’s agent', async () => {
  const { isCursorPayload, normalizeCursor } = await import('./hooks');
  const common = { conversation_id: 'conv-1', generation_id: 'gen-1', cursor_version: '3.1.0', workspace_roots: ['/work/acme'] };
  const shellName = process.platform === 'win32' ? 'PowerShell' : 'Bash';

  it('tells Cursor payloads apart from Claude Code ones', () => {
    expect(isCursorPayload({ ...common, hook_event_name: 'postToolUse' })).toBe(true);
    expect(isCursorPayload({ hook_event_name: 'PostToolUse', session_id: 's' })).toBe(false);
  });

  it('records a shell push with its exit code, as Cursor’s agent', () => {
    const record = normalizeCursor({ ...common, hook_event_name: 'postToolUse', tool_name: 'Shell', tool_use_id: 't1', cwd: '/work/acme',
      tool_input: { command: 'git push origin main' }, tool_output: JSON.stringify({ exitCode: 0, stdout: 'done' }) })!.record;
    expect(record).toMatchObject({ agent: 'cursor', sessionId: 'conv-1', tool: shellName, result: 'ok', command: 'git push' });
    expect(classify(record)).toMatchObject({ app: 'github', type: 'push' });
  });

  it('marks a rejected shell command as failed from its exit code', () => {
    const record = normalizeCursor({ ...common, hook_event_name: 'postToolUse', tool_name: 'Shell', tool_use_id: 't2',
      tool_input: { command: 'git push' }, tool_output: JSON.stringify({ exitCode: 1, stdout: 'rejected' }) })!.record;
    expect(record.result).toBe('error');
  });

  it('takes MCP calls from afterMCPExecution, which names the server', () => {
    const record = normalizeCursor({ ...common, hook_event_name: 'afterMCPExecution', tool_name: 'slack_send_message', mcp_server_name: 'Slack',
      tool_input: JSON.stringify({ channel_id: 'C1', message: 'Merged #42.' }), result_json: JSON.stringify({ content: [{ type: 'text', text: '{"ok":true,"ts":"1.2"}' }] }) })!.record;
    expect(record).toMatchObject({ agent: 'cursor', tool: 'mcp__slack__slack_send_message', content: 'Merged #42.', refs: { messageId: '1.2' } });
    expect(classify(record)).toMatchObject({ app: 'slack', type: 'message' });
  });

  it('records an MCP error result as a failed attempt', () => {
    const record = normalizeCursor({ ...common, hook_event_name: 'afterMCPExecution', tool_name: 'save_comment', mcp_server_name: 'Linear',
      tool_input: { issueId: 'ENG-1', body: 'Done.' }, result_json: JSON.stringify({ isError: true, content: [{ type: 'text', text: 'forbidden' }] }) })!.record;
    expect(record.result).toBe('error');
    expect(classify(record)).toMatchObject({ app: 'linear' });
  });

  it('skips postToolUse for MCP and local tools, so nothing is recorded twice', () => {
    expect(normalizeCursor({ ...common, hook_event_name: 'postToolUse', tool_name: 'MCP:slack_send_message', tool_use_id: 'x', tool_output: '{}' })).toBeNull();
    expect(normalizeCursor({ ...common, hook_event_name: 'postToolUse', tool_name: 'Read', tool_use_id: 'y', tool_output: '{}' })).toBeNull();
  });

  it('records a failed MCP call only when the tool name says which app it was', () => {
    expect(normalizeCursor({ ...common, hook_event_name: 'postToolUseFailure', tool_name: 'MCP:slack_send_message', tool_use_id: 'f1',
      tool_input: { channel_id: 'C1', message: 'Hi' }, error_message: 'timeout' })!.record).toMatchObject({ result: 'error', agent: 'cursor' });
    expect(normalizeCursor({ ...common, hook_event_name: 'postToolUseFailure', tool_name: 'MCP:save_comment', tool_use_id: 'f2', error_message: 'timeout' })).toBeNull();
  });

  it('starts and ends sessions from the conversation', () => {
    expect(normalizeCursor({ ...common, hook_event_name: 'sessionStart' })!.record).toMatchObject({ kind: 'start', sessionId: 'conv-1', agent: 'cursor' });
    expect(normalizeCursor({ ...common, hook_event_name: 'sessionEnd' })!.record).toMatchObject({ kind: 'end' });
  });

  it('gives two different MCP calls in one turn different IDs, and a repeat the same ID', () => {
    const call = (message: string) => normalizeCursor({ ...common, hook_event_name: 'afterMCPExecution', tool_name: 'slack_send_message', mcp_server_name: 'slack',
      tool_input: { channel_id: 'C1', message }, result_json: '{"content":[]}' })!.record.id;
    expect(call('one')).not.toBe(call('two'));
    expect(call('one')).toBe(call('one'));
  });
});

describe('Codex', async () => {
  const { codexCommand, codexExitCode, normalizeCodexAll } = await import('./hooks');
  const common = { session_id: 'codex-1', cwd: '/work/acme', turn_id: 't', model: 'gpt-5-codex', permission_mode: 'default', transcript_path: null };
  const one = (payload: object, platform: NodeJS.Platform = 'linux') => normalizeCodexAll({ ...common, ...payload }, 1, platform)[0]?.record;

  it('records a shell push as Codex’s agent, with Bash or PowerShell quoting by platform', () => {
    const push = { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'c1', tool_input: { command: 'git push origin main' },
      tool_response: 'To https://github.com/acme/web.git\n   1a2b3c4..5d6e7f8  main -> main\n' };
    expect(one(push)).toMatchObject({ agent: 'codex', sessionId: 'codex-1', tool: 'Bash', result: 'ok', command: 'git push' });
    expect(one(push, 'win32')).toMatchObject({ tool: 'PowerShell', result: 'ok' });
    expect(classify(one(push)!)).toMatchObject({ app: 'github', type: 'push' });
  });

  it('marks a command failed from its exit code, keeping the end of its output as the error', () => {
    const record = one({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_use_id: 'c2', tool_input: { command: 'gh pr comment 24 --body "Done."' },
      tool_response: { exit_code: 1, output: 'GraphQL: Could not resolve to a PullRequest with the number of 24.' } });
    expect(record).toMatchObject({ result: 'error', error: expect.stringContaining('Could not resolve') });
    expect(codexExitCode('Exit code: 0\nWall time: 0.2 seconds\nOutput:\nok')).toBe(0);
    expect(codexExitCode('Process exited with code 128\nOutput:\nfatal')).toBe(128);
    expect(codexExitCode('plain output')).toBeUndefined();
  });

  it('reads the command from a string or an argv, without the shell wrapper', () => {
    expect(codexCommand({ command: 'git push' })).toBe('git push');
    expect(codexCommand({ command: ['bash', '-lc', 'git push origin main'] })).toBe('git push origin main');
    expect(codexCommand({ command: ['C:\\Program Files\\PowerShell\\7\\pwsh.exe', '-Command', 'git push'] })).toBe('git push');
    expect(codexCommand({ cmd: 'git status' })).toBe('git status');
  });

  it('records Slack messages and GitHub connector calls from MCP tools', () => {
    const slack = one({ hook_event_name: 'PostToolUse', tool_name: 'mcp__slack__slack_send_message', tool_use_id: 'c3',
      tool_input: { channel_id: 'C0123ABCD', message: 'Merged #42.' }, tool_response: { content: [{ type: 'text', text: '{"ok":true,"ts":"1795000000.0001"}' }] } });
    expect(slack).toMatchObject({ agent: 'codex', tool: 'mcp__slack__slack_send_message', content: 'Merged #42.', refs: { messageId: '1795000000.0001' } });
    expect(classify(slack!)).toMatchObject({ app: 'slack', type: 'message' });
    const pr = one({ hook_event_name: 'PostToolUse', tool_name: 'mcp__codex_apps__github_merge_pull_request', tool_use_id: 'c4',
      tool_input: { owner: 'acme', repo: 'web', pull_number: 24 }, tool_response: { Ok: { content: [{ type: 'text', text: '{"merged":true}' }] } } });
    expect(pr).toMatchObject({ result: 'ok', refs: { repo: 'acme/web', pr: 24 } });
    expect(classify(pr!)).toMatchObject({ app: 'github', type: 'pr_merge' });
    expect(one({ hook_event_name: 'PostToolUse', tool_name: 'mcp__slack__slack_send_message', tool_use_id: 'c5',
      tool_input: { channel_id: 'C1', message: 'Hi' }, tool_response: { Err: 'not_in_channel' } })).toMatchObject({ result: 'error', error: 'not_in_channel' });
  });

  it('keeps who a GitHub connector asked to review, people and teams, so Undo can take it back', () => {
    const asked = one({ hook_event_name: 'PostToolUse', tool_name: 'mcp__codex_apps__github_request_pull_request_reviewers', tool_use_id: 'c7',
      tool_input: { repository_full_name: 'acme/web', pull_number: 24, reviewers: ['@sam'], team_reviewers: ['web-team'] }, tool_response: { content: [] } });
    expect(asked?.refs).toMatchObject({ repo: 'acme/web', pr: 24, reviewers: ['sam', 'acme/web-team'] });
    expect(classify(asked!)).toMatchObject({ type: 'review_request', title: 'Requested a review from sam, acme/web-team on #24' });
  });

  it('never records file edits or reads, and starts and ends sessions', () => {
    expect(one({ hook_event_name: 'PostToolUse', tool_name: 'apply_patch', tool_use_id: 'c6', tool_input: { command: '*** Begin Patch' }, tool_response: 'ok' })).toBeUndefined();
    expect(one({ hook_event_name: 'SessionStart', source: 'startup' })).toMatchObject({ kind: 'start', sessionId: 'codex-1', agent: 'codex' });
    expect(one({ hook_event_name: 'SessionEnd', reason: 'other' })).toMatchObject({ kind: 'end' });
    expect(one({ hook_event_name: 'Stop', stop_hook_active: false })).toBeUndefined();
  });
});

describe('GitHub MCP tools', () => {
  // As github/github-mcp-server takes and answers them: owner, repo, pullNumber or issue_number; JSON in a text block.
  const mcp = (name: string, tool_input: object, reply: object = {}) => normalize({
    hook_event_name: 'PostToolUse', session_id: 's', tool_name: `mcp__github__${name}`, tool_use_id: name,
    tool_input, tool_response: { content: [{ type: 'text', text: JSON.stringify(reply) }] },
  })!.record;

  it('keeps a published review’s verdict and text, so its claims can be checked', () => {
    const review = mcp('pull_request_review_write', { method: 'create', owner: 'acme', repo: 'web', pullNumber: 24, event: 'APPROVE', body: 'Looks good. #24 is merged and CI is green.' });
    expect(review).toMatchObject({ refs: { repo: 'acme/web', pr: 24 }, content: 'Looks good. #24 is merged and CI is green.' });
    expect(classify(review)).toMatchObject({ type: 'pr_review', title: 'Approved pull request #24' });
  });

  it('names a new issue by the number GitHub gave it, and a closed one as closed', () => {
    const opened = mcp('issue_write', { method: 'create', owner: 'acme', repo: 'web', title: 'Login fails on Safari', body: 'Steps…' },
      { number: 12, html_url: 'https://github.com/acme/web/issues/12' });
    expect(classify(opened)).toMatchObject({ type: 'issue_create', title: 'Opened issue #12' });
    const closed = mcp('issue_write', { method: 'update', owner: 'acme', repo: 'web', issue_number: 12, state: 'closed', state_reason: 'completed' });
    expect(classify(closed)).toMatchObject({ type: 'issue_close', title: 'Closed issue #12' });
  });

  it('tells a reaction from a comment, and keeps the branch files were pushed to', () => {
    expect(classify(mcp('add_issue_comment', { owner: 'acme', repo: 'web', issue_number: 24, reaction: '+1' }))).toMatchObject({ type: 'reaction' });
    const comment = mcp('add_issue_comment', { owner: 'acme', repo: 'web', issue_number: 24, body: 'Fixed in the latest push.' },
      { id: 41, html_url: 'https://github.com/acme/web/pull/24#issuecomment-41' });
    expect(classify(comment)).toMatchObject({ type: 'add_issue_comment', title: 'Commented on a pull request' });
    expect(comment.refs).toMatchObject({ url: 'https://github.com/acme/web/pull/24#issuecomment-41' });
    const pushed = mcp('push_files', { owner: 'acme', repo: 'web', branch: 'fix/login', message: 'Fix login', files: [{ path: 'a.ts', content: 'x' }] });
    expect(classify(pushed)).toMatchObject({ type: 'push_files', title: 'Pushed files to fix/login' });
  });

  it('closes a pull request through update_pull_request as a close, and opens one with its number', () => {
    expect(classify(mcp('update_pull_request', { owner: 'acme', repo: 'web', pullNumber: 24, state: 'closed' }))).toMatchObject({ type: 'pr_close', title: 'Closed pull request #24' });
    const opened = mcp('create_pull_request', { owner: 'acme', repo: 'web', title: 'Fix login', body: 'Retries once after a timeout.', head: 'fix/login', base: 'main' },
      { number: 31, html_url: 'https://github.com/acme/web/pull/31' });
    expect(opened).toMatchObject({ refs: { pr: 31 }, content: 'Fix login\n\nRetries once after a timeout.' });
    expect(classify(opened)).toMatchObject({ type: 'create_pull_request', title: 'Opened pull request #31' });
  });
});

describe('database writes', () => {
  const mcp = (tool_name: string, tool_input: object, tool_response: unknown = { content: [] }) => normalize({
    hook_event_name: 'PostToolUse', session_id: 'test-session', tool_name, tool_use_id: 'db-call', tool_input, tool_response,
  })!.record;

  it('records a statement sent to a remote database, without its credentials', () => {
    const record = captureShell('Bash', 'cd api && psql "postgres://app:s3cret-pass@db.acme.supabase.co:5432/postgres" -c "delete from carts where id = 3"');
    expect(record).toMatchObject({ command: 'psql', content: 'delete from carts where id = 3',
      refs: { database: 'supabase', target: 'db.acme.supabase.co/postgres', change: 'Deleted rows from carts' } });
    expect(JSON.stringify(record)).not.toContain('s3cret-pass');
    expect(classify(record)).toMatchObject({ app: 'database', type: 'change', title: 'Deleted rows from carts' });
  });

  it('records nothing about a database on this machine', () => {
    const record = captureShell('Bash', 'psql -h localhost -c "drop table carts"');
    expect(record.refs.change).toBeUndefined();
    expect(classify(record)).toBeNull();
  });

  it('records writes through a database MCP tool, and nothing for reads', () => {
    const write = mcp('mcp__supabase__execute_sql', { project_id: 'acme', query: 'truncate table carts' });
    expect(write).toMatchObject({ content: 'truncate table carts', refs: { database: 'supabase', destructive: true, change: 'Emptied carts', target: 'acme' } });
    expect(classify(write)).toMatchObject({ app: 'database', type: 'destructive_change' });
    const password = mcp('mcp__supabase__execute_sql', { project_id: 'acme', query: "alter user app with password 'hunter2-fixture'" });
    expect(JSON.stringify(password)).not.toContain('hunter2-fixture');
    const read = mcp('mcp__supabase__execute_sql', { project_id: 'acme', query: 'select * from carts' });
    expect(read.content).toBeUndefined();
    expect(classify(read)).toBeNull();
  });
});

describe('money and production changes', () => {
  const mcp = (tool_name: string, tool_input: object, tool_response: unknown = { content: [] }) => normalize({
    hook_event_name: 'PostToolUse', session_id: 'test-session', tool_name, tool_use_id: 'ops-call', tool_input, tool_response,
  })!.record;

  it('records the command that deleted infrastructure, without its keys', () => {
    const record = captureShell('Bash', 'cd infra && AWS_SECRET_ACCESS_KEY=fixture-secret-key-123 terraform destroy -auto-approve');
    expect(record).toMatchObject({ command: 'terraform destroy',
      refs: { service: 'terraform', operation: 'infrastructure', destructive: true, change: 'Destroyed Terraform resources' } });
    expect(record.content).toContain('terraform destroy -auto-approve');
    expect(JSON.stringify(record)).not.toContain('fixture-secret-key-123');
    expect(classify(record)).toMatchObject({ app: 'operations', type: 'infra_destructive', title: 'Destroyed Terraform resources' });
  });

  it('records a live Stripe refund through MCP, and nothing in test mode', () => {
    const live = mcp('mcp__stripe__create_refund', { payment_intent: 'pi_123' }, { id: 're_1', object: 'refund', livemode: true });
    expect(live.refs).toMatchObject({ service: 'stripe', operation: 'payment', change: 'Refunded a payment', target: 'pi_123' });
    expect(classify(live)).toMatchObject({ app: 'operations', type: 'payment', destination: 'pi_123' });
    const test = mcp('mcp__stripe__create_refund', { payment_intent: 'pi_123' }, { id: 're_2', object: 'refund', livemode: false });
    expect(test.refs.service).toBeUndefined();
  });

  it('knows a Vercel deployment went to production', () => {
    expect(classify(captureShell('Bash', 'vercel deploy --prod --yes'))).toMatchObject({ app: 'vercel', type: 'production_deploy' });
    expect(classify(mcp('mcp__vercel__deploy_to_vercel', { target: 'production' }))).toMatchObject({ type: 'production_deploy' });
    expect(classify(captureShell('Bash', 'vercel'))).toMatchObject({ type: 'deploy' });
  });
});

describe('pull request identity', () => {
  it('keeps repo overrides and direct PR targets even when gh prints no URL', () => {
    expect(captureShell('Bash', 'gh pr edit 57 --repo example/target --title "Updated title"').refs)
      .toMatchObject({ repo: 'example/target', pr: 57 });
    expect(captureShell('Bash', 'gh pr edit https://github.com/example/target/pull/57 --title "Updated title"').refs)
      .toMatchObject({ repo: 'example/target', pr: 57, url: 'https://github.com/example/target/pull/57' });
  });

  it('keeps the repo and number of the pull request gh printed, even when it is not the working folder’s repo', () => {
    const record = captureShell('Bash', 'gh pr create --repo acme/api --title "Checkout switch" --body "ENG-1463"', {
      stdout: 'https://github.com/acme/api/pull/2170\n',
    });
    expect(record.refs).toMatchObject({ repo: 'acme/api', pr: 2170 });
    expect(classify(record)).toMatchObject({ type: 'pr_open', destination: 'PR #2170' });
  });

  it('records no number when the output shows two different pull requests', () => {
    const record = captureShell('Bash', 'gh pr create --title T --body B', {
      stdout: 'https://github.com/acme/web/pull/1\nhttps://github.com/acme/api/pull/2\n',
    });
    expect(record.refs.pr).toBeUndefined();
  });
});

describe('collector: every write in a command, where it ran', () => {
  const all = (tool_name: string, command: string, tool_response?: unknown, tool_input: Record<string, unknown> = { command }) =>
    normalizeAll({ hook_event_name: 'PostToolUse', session_id: 'test-session', tool_name, tool_use_id: 'test-tool', tool_input, tool_response });

  it('records a push, a new pull request and a comment from one command, each with its own reference', () => {
    const output = {
      stdout: 'https://github.com/acme/api/pull/8\nhttps://github.com/acme/api/pull/7#issuecomment-41\n',
      stderr: 'To https://github.com/acme/api.git\n   1a2b3c4..5d6e7f8  feature/login -> feature/login\n',
    };
    const records = all('Bash', 'cd ../api && git push origin feature/login && gh pr create --title "Login" --body-file pr.md && gh pr comment 7 --body "Done"', output);
    expect(records.map(({ record }) => record.command)).toEqual(['git push', 'gh pr create', 'gh pr comment']);
    const [push, opened, commented] = records;
    expect(push.record.id).toMatch(/^[a-f0-9]{64}$/);
    expect(opened.record.id).toBe(`${push.record.id}:2`);
    expect(push).toMatchObject({ dir: '../api', record: { refs: { repo: 'acme/api', branch: 'feature/login', commit: '5d6e7f8' } } });
    expect(classify(push.record)?.title).toBe('Pushed feature/login to api');
    expect(opened.record.refs).toMatchObject({ repo: 'acme/api', pr: 8 });
    expect(classify(opened.record)?.title).toBe('Opened pull request #8');
    expect(classify(commented.record)).toMatchObject({ type: 'comment', title: 'Commented on a pull request' });
    expect(commented.record.content).toBe('Done');
  });

  it('follows Set-Location, Push-Location and git -C, and gives up on folders it can’t know', () => {
    expect(all('PowerShell', String.raw`Set-Location ..\mobile; git push`)[0]).toMatchObject({ dir: String.raw`..\mobile` });
    expect(all('PowerShell', String.raw`Push-Location -Path "C:\work\api"; git push; Pop-Location; git push`).map(({ dir }) => dir))
      .toEqual([String.raw`C:\work\api`, undefined]);
    expect(all('Bash', 'git -C ../web push origin main')[0]).toMatchObject({ dir: '../web', record: { command: 'git push' } });
    expect(all('Bash', 'cd ../a && cd b && git push')[0].dir).toBe('../a/b');
    expect(all('Bash', 'cd "$REPO" && git push')[0]).toMatchObject({ dirUnknown: true });
  });

  it('tells a review request, a review and a CI re-run apart from editing a pull request', () => {
    const [request] = all('Bash', 'gh pr edit 2170 --repo acme/mobile --add-reviewer sam-rivera,mike');
    expect(request.record.refs).toMatchObject({ pr: 2170, repo: 'acme/mobile', reviewers: ['sam-rivera', 'mike'] });
    expect(classify(request.record)).toMatchObject({ type: 'review_request', title: 'Requested a review from sam-rivera, mike on #2170' });
    const [edited] = all('Bash', 'gh pr edit 2170 --body-file body.md --add-reviewer mike');
    expect(classify(edited.record)).toMatchObject({ type: 'pr_edit', title: 'Edited pull request #2170' });
    expect(classify(all('Bash', 'gh pr review 12 --approve')[0].record)).toMatchObject({ type: 'pr_review', title: 'Approved #12' });
    expect(classify(all('Bash', 'gh pr review 12 --request-changes -b "Two things"')[0].record)?.title).toBe('Requested changes on #12');
    expect(classify(all('Bash', 'gh run rerun 4432 --failed')[0].record)).toMatchObject({ type: 'ci_rerun', title: 'Re-ran CI' });
  });

  it('reads where each push went from git’s output, and whether its refs moved', () => {
    expect(pushResults([
      // A remote Reno doesn't name keeps its place, so the pushes after it stay in order.
      'To github.com:acme/web.git',
      'To https://github.com/acme/web.git',
      ' * [new branch]      feature -> feature',
      'To git@github.com:acme/api.git',
      ' + 1111111...2222222 main -> main (forced update)',
      'To ssh://git@github.com/acme/docs.git',
      ' - [deleted]         old-docs',
      'Everything up-to-date',
      'To https://github.com/acme/mobile.git',
      '   3333333..4444444  feature -> feature',
      ' ! [rejected]        main -> main (fetch first)',
      ' ! [remote rejected] release -> release (protected branch hook declined)',
      "error: failed to push some refs to 'https://github.com/acme/mobile.git'",
    ].join('\n'))).toEqual([
      {},
      { repo: 'acme/web', branch: 'feature', updated: true },
      { repo: 'acme/api', branch: 'main', commit: '2222222', updated: true },
      { repo: 'acme/docs', updated: true },
      { updated: true },
      { repo: 'acme/mobile', branch: 'feature', commit: '4444444', updated: true,
        rejected: '! [rejected]        main -> main (fetch first)\n! [remote rejected] release -> release (protected branch hook declined)' },
    ]);
  });

  it('reads nothing from lines that only look like git’s', () => {
    expect(pushResults('To be done: ship it\n * [new branch] feature -> feature\n= [up to date] main -> main')).toEqual([]);
    expect(pushResults('To https://github.com/acme/web.git\n = [up to date]      main -> main\n')).toEqual([{ repo: 'acme/web' }]);
  });

  it('keeps the comment a Linear reply answers, so Reno can find its issue', () => {
    const [reply] = all('mcp__linear__save_comment', '', { id: 'c2', body: 'Answered above' }, { parentId: 'c1', body: 'Answered above' });
    expect(reply.record.refs.parentId).toBe('c1');
  });
});

describe('collector: a failed call is the write’s own failure only when nothing ran after it', () => {
  const failed = (tool_name: string, command: string, lines: string[]) => normalizeAll({
    hook_event_name: 'PostToolUseFailure', session_id: 'test-session', tool_name, tool_use_id: 'call', tool_input: { command }, error: lines.join('\n'),
  });

  it('can’t tell for a write with a command after it, such as a check that broke on quoting', () => {
    const [asked] = failed('PowerShell', `gh pr edit 332 -R acme/web --add-reviewer sam,lee | Out-Null; gh pr view 332 -R acme/web --json reviewRequests --jq '[.reviewRequests[].login] | join(",")'`,
      ['Exit code 1', 'failed to parse jq expression (line 1, column 72)']);
    expect(asked.record).toMatchObject({ result: 'error', resultUnsure: true, refs: { repo: 'acme/web', pr: 332, reviewers: ['sam', 'lee'] } });
    expect(classify(asked.record)).toMatchObject({ type: 'review_request' });
    const [edited] = failed('Bash', 'gh pr edit 24 --title "Login" && gh pr view 24 --json title', ['Exit code 1', 'GraphQL: Something went wrong']);
    expect(edited.record).toMatchObject({ result: 'error', resultUnsure: true });
  });

  it('keeps a failure that can only be the write’s: alone, last, or only dropping its output', () => {
    for (const [tool, command] of [['Bash', 'gh pr comment 24 --body "Ready"'], ['Bash', 'cd web && gh pr comment 24 --body "Ready"'],
      ['PowerShell', 'gh pr edit 24 --add-reviewer sam | Out-Null']]) {
      const [write] = failed(tool, command, ['Exit code 1', 'GraphQL: Something went wrong']);
      expect(write.record.result).toBe('error');
      expect(write.record.resultUnsure).toBeUndefined();
    }
  });

  it('says nothing more for a write in a call that worked', () => {
    const [done] = normalizeAll({ hook_event_name: 'PostToolUse', session_id: 'test-session', tool_name: 'Bash', tool_use_id: 'call',
      tool_input: { command: 'gh pr comment 24 --body "Ready"; gh pr view 24' }, tool_response: { stdout: '', stderr: '' } });
    expect(done.record.result).toBe('ok');
    expect(done.record.resultUnsure).toBeUndefined();
  });
});

describe('collector: a push’s own result, whatever the rest of the command did', () => {
  // Claude Code puts a failed call's output in `error`, after "Exit code N".
  const failed = (tool_name: string, command: string, lines: string[]) => normalizeAll({
    hook_event_name: 'PostToolUseFailure', session_id: 'test-session', tool_name, tool_use_id: 'push-call', tool_input: { command }, error: lines.join('\n'),
  });
  const finished = (tool_name: string, command: string, tool_response: unknown) => normalizeAll({
    hook_event_name: 'PostToolUse', session_id: 'test-session', tool_name, tool_use_id: 'push-call', tool_input: { command }, tool_response,
  });
  const newBranch = [
    'remote: ', "remote: Create a pull request for 'feature' on GitHub by visiting:", 'remote:      https://github.com/acme/web/pull/new/feature', 'remote: ',
    'To https://github.com/acme/web.git', ' * [new branch]      feature -> feature', "branch 'feature' set up to track 'origin/feature'.",
  ];

  it('records a push that created its branch as done when a later command failed', () => {
    const [push, opened] = failed('Bash', 'git push -u origin feature && gh pr create --title "Login" --body "Adds login."',
      ['Exit code 1', ...newBranch, 'pull request create failed: GraphQL: No commits between main and feature (createPullRequest)']);
    expect(push.record).toMatchObject({ command: 'git push', result: 'ok', refs: { repo: 'acme/web', branch: 'feature' } });
    expect(push.record.error).toBeUndefined();
    expect(classify(push.record)?.title).toBe('Pushed feature to web');
    expect(opened.record).toMatchObject({ command: 'gh pr create', result: 'error', error: expect.stringContaining('pull request create failed') });
    expect(classify(opened.record)?.title).toBe('Tried to open a pull request');
  });

  it('records a rejected push as failed, with git’s reason, even when the command as a whole worked', () => {
    const [rejected] = failed('Bash', 'git push origin main', [
      'Exit code 1', 'To https://github.com/acme/web.git', ' ! [rejected]        main -> main (fetch first)',
      "error: failed to push some refs to 'https://github.com/acme/web.git'", 'hint: Updates were rejected because the remote contains work that you do not',
    ]);
    expect(rejected.record).toMatchObject({ result: 'error', error: '! [rejected]        main -> main (fetch first)', refs: { repo: 'acme/web' } });
    expect(classify(rejected.record)).toMatchObject({ type: 'push', title: 'Tried to push to GitHub' });
    const [declined] = finished('Bash', 'git push origin main; echo done', {
      stdout: 'done\n', stderr: 'To https://github.com/acme/web.git\n ! [remote rejected] main -> main (protected branch hook declined)\n',
    });
    expect(declined.record).toMatchObject({ result: 'error', error: '! [remote rejected] main -> main (protected branch hook declined)' });
  });

  it('counts a push as failed when any of its refs was rejected', () => {
    const [push] = finished('Bash', 'git push origin feature main', {
      stderr: 'To https://github.com/acme/web.git\n   1a2b3c4..5d6e7f8  feature -> feature\n ! [rejected]        main -> main (non-fast-forward)\n', exitCode: 1,
    });
    expect(push.record).toMatchObject({ result: 'error', refs: { branch: 'feature', commit: '5d6e7f8' } });
    expect(classify(push.record)?.title).toBe('Tried to push to GitHub');
  });

  it('matches several pushes in one command to their own blocks', () => {
    const records = failed('Bash', 'git push origin main && git push backup main && pnpm test', [
      'Exit code 1',
      'To https://github.com/acme/web.git', '   1a2b3c4..5d6e7f8  main -> main',
      'To https://github.com/acme/web-backup.git', ' ! [remote rejected] main -> main (protected branch hook declined)',
      "error: failed to push some refs to 'https://github.com/acme/web-backup.git'",
    ]);
    expect(records.map(({ record }) => [record.result, record.refs.repo, record.refs.commit])).toEqual([
      ['ok', 'acme/web', '5d6e7f8'], ['error', 'acme/web-backup', undefined],
    ]);
  });

  it('records a deleted branch and a force push from their own lines', () => {
    const [deleted, forced] = failed('Bash', 'git push origin --delete old-login && git push --force origin feature && pnpm test', [
      'Exit code 1', 'To https://github.com/acme/web.git', ' - [deleted]         old-login',
      'To https://github.com/acme/web.git', ' + 1111111...2222222 feature -> feature (forced update)', 'FAIL  src/login.test.ts',
    ]);
    expect(classify(deleted.record)).toMatchObject({ type: 'branch_delete', title: 'Deleted a remote branch' });
    expect(deleted.record.result).toBe('ok');
    expect(forced.record).toMatchObject({ result: 'ok', refs: { branch: 'feature', commit: '2222222' } });
    expect(classify(forced.record)?.title).toBe('Force-pushed feature in web');
  });

  it('reads git’s output from PowerShell, plain or as error records', () => {
    const [plain] = finished('PowerShell', 'git push origin feature; gh pr create --title Login --body "Adds login."', {
      stdout: '', stderr: 'To https://github.com/acme/web.git\r\n * [new branch]      feature -> feature\r\n', exitCode: 1,
    });
    expect(plain.record).toMatchObject({ result: 'ok', refs: { repo: 'acme/web', branch: 'feature' } });
    const [wrapped, opened] = failed('PowerShell', 'git push origin feature; gh pr create --title Login --body "Adds login."', [
      'git : To https://github.com/acme/web.git', 'At line:1 char:1', '+ git push origin feature; gh pr create --title Login --body "Adds login."',
      '+ ~~~~~~~~~~~~~~~~~~~~~~~', '    + CategoryInfo          : NotSpecified: (To https://github.com/acme/web.git:String) [], RemoteException',
      '    + FullyQualifiedErrorId : NativeCommandError', ' ', ' * [new branch]      feature -> feature', 'pull request create failed: GraphQL: Head sha can\'t be blank',
    ].map((line) => `${line}\r`));
    expect(wrapped.record).toMatchObject({ result: 'ok', refs: { repo: 'acme/web', branch: 'feature' } });
    expect(opened.record.result).toBe('error');
  });

  it('records a push with nothing to send as done', () => {
    const [push, opened] = failed('Bash', 'git push && gh pr create --fill', [
      'Exit code 1', 'Everything up-to-date', 'a pull request for branch "feature" into branch "main" already exists:', 'https://github.com/acme/web/pull/24',
    ]);
    expect(push.record.result).toBe('ok');
    expect(opened.record.result).toBe('error');
    expect(finished('Bash', 'git push', { stdout: '', stderr: 'Everything up-to-date\n' })[0].record.result).toBe('ok');
  });

  it('keeps the call’s result when it can’t tell whose output is whose', () => {
    // Porcelain output isn't read.
    const [porcelain] = failed('Bash', 'git push --porcelain origin feature && pnpm release', [
      'Exit code 1', 'To https://github.com/acme/web.git', '*\trefs/heads/feature:refs/heads/feature\t[new branch]', 'Done', 'ERR_PNPM_NO_SCRIPT  Missing script: release',
    ]);
    expect(porcelain.record).toMatchObject({ result: 'error', refs: { repo: 'acme/web' } });
    // A quiet push prints nothing, so the one block could be either push's.
    const both = failed('Bash', 'git push -q origin main && git push origin feature && pnpm test', ['Exit code 1', ...newBranch]);
    expect(both.map(({ record }) => record.result)).toEqual(['error', 'error']);
    // A push that never reached GitHub prints no block at all.
    const [lost] = failed('Bash', 'git push', ['Exit code 128', 'fatal: The current branch feature has no upstream branch.']);
    expect(lost.record).toMatchObject({ result: 'error', error: expect.stringContaining('no upstream branch') });
    expect(classify(lost.record)?.title).toBe('Tried to push to GitHub');
  });
});

describe('collector: a failed write never reads as done', () => {
  it.each([
    ['git push origin main', 'Tried to push to GitHub'],
    ['git push --force-with-lease origin feature', 'Tried to force-push a branch'],
    ['git push origin --delete feature', 'Tried to delete a remote branch'],
    ['gh pr merge 24 --squash', 'Tried to merge a pull request'],
    ['gh pr create --title "Login" --body "Adds login."', 'Tried to open a pull request'],
    ['gh pr edit 24 --add-reviewer sam-rivera', 'Tried to request a review'],
    ['gh pr review 24 --approve', 'Tried to approve a pull request'],
    ['gh pr comment 24 --body "Done."', 'Tried to post a comment'],
    ['gh run rerun 4432 --failed', 'Tried to re-run CI'],
    ['npx vercel deploy --prod', 'Tried to deploy to production'],
  ])('titles a failed %s', (command, title) => {
    const [failure] = normalizeAll({ hook_event_name: 'PostToolUseFailure', session_id: 'test-session', tool_name: 'Bash', tool_use_id: 'failed-call',
      tool_input: { command }, error: 'Exit code 1\nHTTP 403: Resource not accessible by integration' });
    expect(failure.record.result).toBe('error');
    expect(classify(failure.record)?.title).toBe(title);
  });
});

describe('Linear issue keys from the captured link', () => {
  // Linear's connector answers save_issue without an `identifier`: the new issue's key is only in its link.
  const reply = [{ type: 'text', text: JSON.stringify({
    id: '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f', title: 'Checkout retries only run for saved carts',
    url: 'https://linear.app/acme/issue/ENG-12/checkout-retries-only-run-for-saved-carts',
    gitBranchName: 'sam/eng-12-checkout-retries-only-run-for-saved-carts', status: 'Backlog', team: 'Engineering',
    createdAt: '2026-11-20T14:11:36.000Z', updatedAt: '2026-11-20T14:11:36.000Z',
  }) }];
  const capture = (tool_name: string, tool_input: Record<string, unknown>, tool_response: unknown) => normalize({
    hook_event_name: 'PostToolUse', session_id: 's', tool_name, tool_use_id: 'linear-call', tool_input, tool_response,
  })!.record;

  it('names a new issue from the link in the connector’s reply, so Undo can find it', () => {
    const record = capture('mcp__claude_ai_Linear__save_issue', { team: 'ENG', title: 'Checkout retries only run for saved carts' }, reply);
    expect(record.refs).toMatchObject({ issue: 'ENG-12', created: true, url: 'https://linear.app/acme/issue/ENG-12/checkout-retries-only-run-for-saved-carts' });
    const action = classify(record);
    expect(action).toMatchObject({ app: 'linear', type: 'issue_create', title: 'Created ENG-12', destination: 'Checkout retries only run for saved carts' });
    expect(undoPlan({ ...action!, result: record.result!, refs: record.refs })).toMatchObject({ ok: true, kind: 'linear_issue', issue: 'ENG-12' });
  });

  it('prefers a key the reply names, and reads keys only from Linear tools', () => {
    expect(capture('mcp__claude_ai_Linear__save_issue', { team: 'ENG', title: 'T' }, { structuredContent: {
      identifier: 'ENG-1463', url: 'https://linear.app/acme/issue/ENG-12/x' } }).refs.issue).toBe('ENG-1463');
    expect(capture('mcp__custom__create_record', { title: 'T' }, { structuredContent: { url: 'https://linear.app/acme/issue/ENG-12/x' } }).refs.issue).toBeUndefined();
  });
});

describe('collector: folders as this machine names them', () => {
  it('reads Git Bash drive paths on Windows and leaves other paths alone', () => {
    expect(localPath('/c/work/api', 'win32')).toBe('C:/work/api');
    expect(localPath('/c/work/api', 'linux')).toBe('/c/work/api');
    expect(localPath(String.raw`..\mobile`, 'win32')).toBe(String.raw`..\mobile`);
  });
});

describe('collector: a key in what the agent sent to people', () => {
  // A made-up token in GitHub's format.
  const token = 'ghp_aZ3kQ9mX2pL7vB4nW8cR1tY6uJ5sD0fGaZ3k';
  const mcp = (tool_name: string, tool_input: Record<string, unknown>, tool_response: unknown = { ok: true }) => normalize({
    hook_event_name: 'PostToolUse', session_id: 'test-session', tool_name, tool_use_id: 'call', tool_input, tool_response,
  })!.record;

  it('says which kind it was, and redacts the key itself', () => {
    const comment = captureShell('Bash', `gh pr comment 24 --body 'Tested with ${token} and it works'`, { stdout: 'https://github.com/acme/web/pull/24#issuecomment-1', stderr: '' });
    expect(comment.secretTypes).toEqual(['github']);
    expect(JSON.stringify(comment)).not.toContain(token);
    const slack = mcp('mcp__claude_ai_Slack__slack_send_message', { channel_id: 'C0RELEASES', message: 'Bot token is xoxb-123456789012-1234567890123-aZ3kQ9mX2pL7vB4nW8cR1tY6' });
    expect(slack.secretTypes).toEqual(['slack']);
    const pr = mcp('mcp__github__create_pull_request', { owner: 'acme', repo: 'web', title: 'Fix login', body: `Set GITHUB_TOKEN=${token}` }, { number: 25, html_url: 'https://github.com/acme/web/pull/25' });
    expect(pr.secretTypes).toEqual(['github']);
  });

  it('says nothing for a key that only ran on this machine, or a message without one', () => {
    // A token in a command's own header authenticates the call; nobody reads it.
    const api = captureShell('Bash', `gh api -H "Authorization: token ${token}" -X POST repos/acme/web/issues/24/comments -f body="Ready for review"`);
    expect(api.secretTypes).toBeUndefined();
    const statement = mcp('mcp__supabase__execute_sql', { query: "ALTER USER app PASSWORD 'Xk9mQ2vL7pB4'; -- postgres://app:Xk9mQ2vL7pB4@db.acme-internal.io/orders" });
    expect(statement.secretTypes).toBeUndefined();
    expect(captureShell('Bash', "gh pr comment 24 --body 'Set GITHUB_TOKEN=ghp_your_token_here'").secretTypes).toBeUndefined();
  });
});

describe('collector: writes inside blocks, and only when they ran', () => {
  const run = (tool_name: string, command: string, tool_response: unknown) => normalizeAll({
    hook_event_name: 'PostToolUse', session_id: 'test-session', tool_name, tool_use_id: 'block-call', tool_input: { command }, tool_response,
  });
  const pushed = 'To https://github.com/acme/web.git\n * [new branch]      feature/login -> feature/login\n';

  it('finds a push inside PowerShell’s `if ($?) { … }` and records it from git’s own output', () => {
    const command = String.raw`cd "C:\work\web"; git add -- src/login.ts; if ($?) { git commit -F "C:\tmp\msg.txt" }; if ($?) { git push -u origin feature/login }; git status`;
    const [push] = run('PowerShell', command, { stdout: '[feature/login 1a2b3c4] Add login\n', stderr: pushed });
    expect(push).toMatchObject({ dir: String.raw`C:\work\web`, record: { command: 'git push', result: 'ok', refs: { repo: 'acme/web', branch: 'feature/login' } } });
    expect(classify(push.record)?.title).toBe('Pushed feature/login to web');
  });

  it('records nothing for a write in a block when its output doesn’t show it ran', () => {
    // The commit failed, so `if ($?)` skipped the push, and PowerShell still exited 0.
    expect(run('PowerShell', 'git commit -m "x"; if ($?) { git push origin main }; git status', { stdout: 'nothing to commit, working tree clean\n' })).toEqual([]);
    expect(run('Bash', 'gh pr view 7 || gh pr create --title "Login" --body "Adds login."', { stdout: 'title:\tLogin\nstate:\tOPEN\n' })).toEqual([]);
    expect(run('Bash', 'if git diff --quiet; then echo clean; else gh pr comment 7 --body "Updated"; fi', { stdout: 'clean\n' })).toEqual([]);
    expect(run('Bash', '[ -f release.txt ] && git push origin main', { stdout: '' })).toEqual([]);
  });

  it('records a write in a block when gh printed what it made', () => {
    const [opened] = run('Bash', 'gh pr view 7 || gh pr create --title "Login" --body "Adds login."', { stdout: 'https://github.com/acme/web/pull/8\n' });
    expect(opened.record).toMatchObject({ command: 'gh pr create', refs: { repo: 'acme/web', pr: 8 } });
    const [comment] = run('PowerShell', 'foreach ($n in 7) { gh pr comment 7 --body "Ready" }', { stdout: 'https://github.com/acme/web/pull/7#issuecomment-41\n' });
    expect(comment.record).toMatchObject({ command: 'gh pr comment', refs: { commentId: '41' } });
  });

  it('reads the command on the right of a PowerShell assignment', () => {
    expect(run('PowerShell', '$out = git push origin main 2>&1; $out', {}).map(({ record }) => record.refs.branch)).toEqual(['main']);
  });

  it('keeps a write inside try, a group or a subshell, which always runs', () => {
    expect(run('PowerShell', 'try { git push origin main } catch { Write-Host "failed" }', {}).map(({ record }) => record.command)).toEqual(['git push']);
    const [inside, after] = run('Bash', '(cd ../api && git push origin main) && git push origin main', {});
    expect([inside.dir, after.dir]).toEqual(['../api', undefined]);
  });

  it('doesn’t read a commit message as commands', () => {
    const hereString = "git commit -q -m @'\nfeat: it's {done} (now)\n\ngit push origin main\n'@\ngit log --oneline -1";
    expect(run('PowerShell', hereString, {}).filter(({ record }) => classify(record))).toEqual([]);
    const heredoc = 'git commit -m "$(cat <<\'END\'\nSay "hi" { (\nEND\n)" && git push origin main';
    expect(run('Bash', heredoc, { stderr: pushed.replaceAll('feature/login', 'main') }).map(({ record }) => record.refs.branch)).toEqual(['main']);
    const file = 'cat <<END > notes.md\ngit push --force\n}\nEND\ngit push origin main';
    expect(run('Bash', file, {}).map(({ record }) => record.command)).toEqual(['git push']);
  });
});

describe('collector: a push whose output was hidden', () => {
  const run = (tool_name: string, command: string) => normalizeAll({
    hook_event_name: 'PostToolUse', session_id: 'test-session', tool_name, tool_use_id: 'quiet-push', tool_input: { command }, tool_response: { stdout: '' },
  });

  it('takes the branch from the push’s own arguments, and the folder from a variable set in the same command', () => {
    const [push] = run('PowerShell', String.raw`$m = "C:\work\web"; git -C $m push origin feature/login 2>$null | Select-Object -Last 2`);
    expect(push).toMatchObject({ dir: String.raw`C:\work\web`, record: { refs: { branch: 'feature/login' } } });
    expect(push.dirUnknown).toBeUndefined();
    expect(run('PowerShell', String.raw`$M = "C:\work"; git -C "$m\api" push origin HEAD:fix-1 2>&1 | Out-Null`)[0])
      .toMatchObject({ dir: String.raw`C:\work\api`, record: { refs: { branch: 'fix-1' } } });
    expect(run('Bash', 'WEB=~/work/web; cd "$WEB" && git push origin HEAD:fix/retry')[0]).toMatchObject({ dir: '~/work/web', record: { refs: { branch: 'fix/retry' } } });
    expect(run('Bash', 'git push -f origin +main:release')[0].record.refs.branch).toBe('release');
  });

  it('never guesses: an unknown variable, no branch named, or several', () => {
    expect(run('PowerShell', 'git -C $repo push origin main')[0]).toMatchObject({ dirUnknown: true });
    expect(run('PowerShell', '$m = Get-Location; git -C $m push')[0]).toMatchObject({ dirUnknown: true });
    expect(run('PowerShell', 'if ($x) { $m = "C:\\other" }; git -C $m push')[0]).toMatchObject({ dirUnknown: true });
    expect(run('Bash', 'git push')[0].record.refs.branch).toBeUndefined();
    expect(run('Bash', 'git push origin main feature')[0].record.refs.branch).toBeUndefined();
    expect(run('Bash', 'git push --tags origin')[0].record.refs.branch).toBeUndefined();
  });

  it('reads the repository of the remote it named, not origin’s', () => {
    expect(run('Bash', 'git push https://github.com/acme/api.git main')[0].record.refs).toMatchObject({ repo: 'acme/api', branch: 'main' });
    expect(run('Bash', 'git push upstream main')[0]).toMatchObject({ remote: 'upstream' });
    expect(run('Bash', 'git push origin main')[0].remote).toBeUndefined();
  });

  it('looks up a named remote in the repository when sending, and gives no repository for one it can’t read', () => {
    const repo = mkdtempSync(join(tmpdir(), 'reno-remote-'));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
    try {
      git('init', '-q');
      git('remote', 'add', 'origin', 'https://github.com/acme/web.git');
      git('remote', 'add', 'upstream', 'git@github.com:acme/web-upstream.git');
      git('remote', 'add', 'mirror', 'https://git.example.com/acme/web.git');
      const [push] = run('Bash', 'git push upstream main');
      expect(enrich(push.record, repo, { remote: 'upstream' })).toMatchObject({ repo: 'acme/web', refs: { repo: 'acme/web-upstream', branch: 'main' } });
      expect(enrich(push.record, repo, { remote: 'mirror' }).refs.repo).toBeUndefined();
      expect(enrich(push.record, repo, { remote: 'gone' }).refs.repo).toBeUndefined();
      expect(enrich(push.record, repo).refs.repo).toBe('acme/web');
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });
});

describe('collector: what a pull request edit changed, and a Slack reaction’s emoji', () => {
  const shell = (command: string) => normalizeAll({ hook_event_name: 'PostToolUse', session_id: 's', tool_name: 'Bash', tool_use_id: command, tool_input: { command } })[0].record;
  const mcp = (tool_name: string, tool_input: object) => normalize({ hook_event_name: 'PostToolUse', session_id: 's', tool_name, tool_use_id: 'm', tool_input })!.record;

  it('says when only the description or only the title changed', () => {
    expect(classify(shell('gh pr edit 24 --body-file body.md'))).toMatchObject({ type: 'pr_edit', title: 'Updated the description of #24' });
    const renamed = shell('gh pr edit 24 --title "Retry once"');
    expect(classify(renamed)).toMatchObject({ type: 'pr_edit', title: 'Renamed #24', destination: 'PR #24' });
    expect(renamed.content).toBe('Retry once');
    expect(classify(shell('gh pr edit 24 --title "Retry once" --add-label bug'))?.title).toBe('Edited pull request #24');
    const update = (input: object) => classify(mcp('mcp__github__update_pull_request', { owner: 'acme', repo: 'web', pullNumber: 24, ...input }))?.title;
    expect(update({ body: 'Retries once.' })).toBe('Updated the description of #24');
    expect(update({ title: 'Retry once' })).toBe('Renamed #24');
    expect(update({ title: 'Retry once', body: 'Retries once.' })).toBe('Edited pull request #24');
  });

  it('names a Slack reaction by its emoji', () => {
    const reacted = mcp('mcp__claude_ai_Slack__slack_add_reaction', { channel_id: 'C0ACMEWEB01', message_ts: '1795000000.000100', emoji: 'white_check_mark' });
    expect(reacted.command).toBe('emoji=white_check_mark');
    expect(classify(reacted)).toMatchObject({ app: 'slack', type: 'add_reaction', title: 'Reacted ✅ on a Slack message', destination: 'C0ACMEWEB01' });
  });
});

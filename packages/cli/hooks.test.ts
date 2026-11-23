import { describe, expect, it } from 'vitest';
import { classify } from '../core/index';
import { localPath, normalize, normalizeAll, pushResults } from './hooks';

function captureShell(tool_name: string, command: string, tool_response?: unknown) {
  const result = normalize({
    hook_event_name: 'PostToolUse', session_id: 'test-session', tool_name, tool_use_id: 'test-tool',
    tool_input: { command }, tool_response,
  });
  if (!result) throw new Error('Expected a captured shell event');
  return result.record;
}

describe('collector shell capture', () => {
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

  it('reads where each push went from git’s output', () => {
    expect(pushResults([
      'To github.com:acme/web.git', // not a URL git prints: ignored
      'To https://github.com/acme/web.git',
      ' * [new branch]      feature -> feature',
      'To git@github.com:acme/api.git',
      ' + 1111111...2222222 main -> main (forced update)',
    ].join('\n'))).toEqual([
      { repo: 'acme/web', branch: 'feature' },
      { repo: 'acme/api', branch: 'main', commit: '2222222' },
    ]);
  });

  it('keeps the comment a Linear reply answers, so Reno can find its issue', () => {
    const [reply] = all('mcp__linear__save_comment', '', { id: 'c2', body: 'Answered above' }, { parentId: 'c1', body: 'Answered above' });
    expect(reply.record.refs.parentId).toBe('c1');
  });
});

describe('collector: folders as this machine names them', () => {
  it('reads Git Bash drive paths on Windows and leaves other paths alone', () => {
    expect(localPath('/c/work/api', 'win32')).toBe('C:/work/api');
    expect(localPath('/c/work/api', 'linux')).toBe('/c/work/api');
    expect(localPath(String.raw`..\mobile`, 'win32')).toBe(String.raw`..\mobile`);
  });
});

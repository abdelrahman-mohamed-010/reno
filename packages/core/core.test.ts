import { describe, expect, it } from 'vitest';
import { actionCaptureRule, captureEnabled, classify, defaultSettings, redact, type Capture } from './index';

const event = (tool: string, command?: string): Capture => ({ id: 'a', sessionId: 'b', at: 1, kind: 'tool', tool, command, refs: {} });

describe('Claude Code activity classification', () => {
  it.each([
    ['mcp__slack__post_message', 'slack', 'message'],
    ['mcp__linear__update_issue', 'linear', 'issue_update'],
    ['mcp__github__merge_pull_request', 'github', 'pr_merge'],
    ['mcp__vercel__create_deployment', 'vercel', 'deploy'],
    ['mcp__custom__create_record', 'other', 'create_record'],
  ])('classifies %s', (tool, app, type) => expect(classify(event(tool))).toMatchObject({ app, type }));
  it.each(['Read', 'Write', 'Edit', 'Grep', 'mcp__github__get_pull_request', 'mcp__slack__search_messages', 'mcp__linear__list_issues'])('hides %s', (tool) => expect(classify(event(tool))).toBeNull());
  it('records a review request made through an MCP tool, like the shell’s, naming who was asked', () => {
    const asked = { ...event('mcp__codex_apps__github_request_pull_request_reviewers'), result: 'ok' as const, refs: { repo: 'acme/web', pr: 24, reviewers: ['sam'] } };
    expect(classify(asked)).toMatchObject({ app: 'github', type: 'review_request', title: 'Requested a review from sam on #24' });
    expect(classify({ ...event('mcp__github__request_copilot_review'), result: 'error' })).toMatchObject({ type: 'review_request', title: 'Tried to request a review' });
    expect(classify(event('mcp__github__list_pull_request_reviews'))).toBeNull();
  });
  it.each([
    ['git push origin main', 'push'], ['git push origin --delete feature', 'branch_delete'],
    ['git push --force-with-lease', 'force_push'], ['gh pr merge 142', 'pr_merge'], ['pnpm dlx vercel deploy', 'deploy'],
  ])('classifies incrementally captured command %s', (command, type) => expect(classify(event('Bash', command))).toMatchObject({ type }));
  it.each(['git status', 'pnpm install', 'npm test', 'gh pr view', 'vercel logs'])('hides local or read-only command %s', (command) => expect(classify(event('Bash', command))).toBeNull());
  it('applies matching overrides', () => {
    expect(classify(event('Read'), [{ pattern: 'read', mode: 'show' }])).toMatchObject({ type: 'override' });
    expect(classify(event('mcp__slack__post_message'), [{ pattern: 'slack', mode: 'hide' }])).toBeNull();
  });
});

describe('capture rules', () => {
  it.each([
    ['PowerShell', 'gh pr comment 5'],
    ['mcp__github__add_issue_comment', undefined],
    ['mcp__github__update_pull_request_review_comment', undefined],
  ])('uses the same GitHub comment category for %s', (tool, command) => {
    const action = classify(event(tool, command));
    if (!action) throw new Error('Expected a classified action');
    const rule = actionCaptureRule(action);
    expect(rule).toBe('github_comment');
    expect(captureEnabled(defaultSettings, rule)).toBe(true);
    expect(captureEnabled({ ...defaultSettings, captureRules: { github_comment: false } }, rule)).toBe(false);
  });
  it.each([
    ['mcp__claude_ai_Slack__slack_send_message', 'slack_message'],
    ['mcp__claude_ai_Slack__slack_complete_file_upload', 'slack_message'],
    ['mcp__slack__files_upload_v2', 'slack_message'],
    ['mcp__claude_ai_Slack__slack_schedule_message', 'slack_message'],
    ['mcp__claude_ai_Slack__slack_send_message_draft', 'slack_other'],
  ])('puts %s under %s: what people see counts as a message, a draft doesn’t', (tool, rule) => {
    const action = classify(event(tool));
    if (!action) throw new Error('Expected a classified action');
    expect(actionCaptureRule(action)).toBe(rule);
  });
});

describe('collector redaction', () => {
  it.each([
    'X_API_KEY=synthetic-secret-abc123', 'Bearer abc.12345-xyz', 'postgresql://example:secret@localhost:5432/test',
    'ghp_ThisIsAnExampleSecret123', '-----BEGIN RSA PRIVATE KEY-----\nsynthetic\n-----END RSA PRIVATE KEY-----',
  ])('removes a credential-shaped value', (value) => expect(redact(value)).toBe('[redacted]'));
  it('retains an exact commit hash and repeatable event IDs', () => {
    const hashes = '0123456789abcdef0123456789abcdef01234567 8559f7e7e44b3c7ad65c886cffa38ffd24ccad99ddcf723cc66f032d78ce4d00';
    expect(redact(hashes)).toBe(hashes);
  });
});

describe('Slack text', () => {
  it('shows names for mentions, channels and links', async () => {
    const { slackReadable, slackMentions } = await import('./notifications');
    const text = '<@U0ACMEDEV01> opened ENG-1463 in <#C0ACMEENG01|eng>, see <https://linear.app/x|the ticket> <!here>';
    expect(slackMentions(text)).toEqual(['U0ACMEDEV01']);
    expect(slackReadable(text, [{ id: 'U0ACMEDEV01', name: 'Jordan' }])).toBe('@Jordan opened ENG-1463 in #eng, see the ticket (https://linear.app/x) @here');
    expect(slackReadable('<@U0ACMEDEV01> hi')).toBe('@U0ACMEDEV01 hi');
  });
});

describe('display titles', () => {
  it('hides a bare Slack channel ID from older titles', async () => {
    const { displayTitle } = await import('./notifications');
    expect(displayTitle({ app: 'slack', title: 'Sent a message in C0ACMEENG01' })).toBe('Sent a Slack message');
    expect(displayTitle({ app: 'slack', title: 'Tried to post in C0ACMEENG01' })).toBe('Tried to send a Slack message');
    expect(displayTitle({ app: 'slack', title: 'Sent a message in #eng' })).toBe('Sent a message in #eng');
  });
});

describe('Slack formatting as Markdown', () => {
  it('converts bold, strike, links and mentions, and leaves code alone', async () => {
    const { slackToMarkdown } = await import('./notifications');
    expect(slackToMarkdown('<@U0ACMEDEV01> *merged* ~not~ <https://x.dev/a|the PR>', [{ id: 'U0ACMEDEV01', name: 'Jordan' }]))
      .toBe('@Jordan **merged** ~~not~~ [the PR](https://x.dev/a)');
    expect(slackToMarkdown('run `a *b* c` and\n```\n*keep*\n```')).toBe('run `a *b* c` and\n```\n*keep*\n```');
    expect(slackToMarkdown('2 * 3 * 4 and *bold*.')).toBe('2 * 3 * 4 and **bold**.');
  });
});

describe('plain previews', () => {
  it('drops Markdown symbols but keeps the words', async () => {
    const { plainPreview } = await import('./notifications');
    expect(plainPreview('Thanks, addressed in a1b2c3d.\n\n**Must do:** the wiring\n- Route test (`src/a.tsx`): [see](https://x.dev)\n> quoted\n```\ncode\n```'))
      .toBe('Thanks, addressed in a1b2c3d. Must do: the wiring Route test (src/a.tsx): see quoted');
  });
});

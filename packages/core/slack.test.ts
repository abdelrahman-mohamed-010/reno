import { describe, expect, it } from 'vitest';
import { classify, editableComment, emojiText, extraSlackScopes, slackMessageTarget, slackTextForEditing, slackTextFromEditing, undoPlan, type Action } from './index';

const people = [{ id: 'U0SAMRIVERA', name: 'Sam Rivera' }, { id: 'U0SAMOTHER1', name: 'Sam' }];

describe('which Slack message', () => {
  it('uses the channel ID and timestamp from the send, or the permalink', () => {
    expect(slackMessageTarget({ channel: 'C0ACMEENG1', messageId: '1795000000.000100' })).toEqual({ channel: 'C0ACMEENG1', ts: '1795000000.000100' });
    expect(slackMessageTarget({ channel: 'C0ACMEENG1', messageId: '1795000000.000200', threadId: '1795000000.000100' }))
      .toEqual({ channel: 'C0ACMEENG1', ts: '1795000000.000200', thread: '1795000000.000100' });
    expect(slackMessageTarget({ url: 'https://acme.slack.com/archives/C0ACMEENG1/p1795000000000200?thread_ts=1795000000.000100&cid=C0ACMEENG1' }))
      .toEqual({ channel: 'C0ACMEENG1', ts: '1795000000.000200', thread: '1795000000.000100' });
    // A channel name or a missing timestamp can't name one message.
    expect(slackMessageTarget({ channel: '#eng', messageId: '1795000000.000100' })).toBeUndefined();
    expect(slackMessageTarget({ channel: 'C0ACMEENG1' })).toBeUndefined();
    expect(slackMessageTarget({ url: 'https://evil.example.com/archives/C0ACMEENG1/p1795000000000200' })).toBeUndefined();
  });

  it('offers Undo and Edit only for the exact message the agent sent', () => {
    const message = { app: 'slack', type: 'message', result: 'ok', destination: '#eng', refs: { channel: 'C0ACMEENG1', messageId: '1795000000.000100' } } as Action;
    expect(undoPlan(message)).toMatchObject({ ok: true, provider: 'slack', kind: 'slack_message', label: 'Delete message', confirm: expect.stringContaining('in #eng') });
    expect(undoPlan({ ...message, refs: { channel: 'C0ACMEENG1' } })).toMatchObject({ ok: false, reason: expect.stringContaining('which Slack message') });
    expect(editableComment(message)).toEqual({ app: 'slack', channel: 'C0ACMEENG1', ts: '1795000000.000100' });
    expect(editableComment({ ...message, undone: { at: 1 } })).toBeUndefined();
    expect(editableComment({ ...message, type: 'message_edit' })).toBeUndefined();
  });

  it('names the scopes Reno doesn’t use', () => {
    expect(extraSlackScopes(['chat:write', 'channels:history', 'im:history', 'files:write', 'admin'])).toEqual(['files:write', 'admin']);
  });
});

describe('editing Slack text', () => {
  const original = '<@U0SAMRIVERA> CI is green &amp; #42 is merged. See <https://github.com/acme/web/pull/42|the PR> in <#C0ACMEENG1|eng>.';

  it('shows mentions as names and undoes Slack’s escaping, keeping links and channels as written', () => {
    expect(slackTextForEditing(original, people)).toBe('@Sam Rivera CI is green & #42 is merged. See <https://github.com/acme/web/pull/42|the PR> in <#C0ACMEENG1|eng>.');
    // Someone Reno doesn't know stays as Slack wrote it.
    expect(slackTextForEditing('<@U0UNKNOWN1> hi', people)).toBe('<@U0UNKNOWN1> hi');
  });

  it('saves back in Slack’s format: the same mentions, escaped text, markup kept', () => {
    const edited = '@Sam Rivera CI is still running & #42 is open. See <https://github.com/acme/web/pull/42|the PR> in <#C0ACMEENG1|eng>. 1 < 2';
    expect(slackTextFromEditing(edited, people, original))
      .toBe('<@U0SAMRIVERA> CI is still running &amp; #42 is open. See <https://github.com/acme/web/pull/42|the PR> in <#C0ACMEENG1|eng>. 1 &lt; 2');
  });

  it('never turns a typed name into a mention that wasn’t there', () => {
    // Sam (U0SAMOTHER1) wasn't mentioned, so "@Sam" stays text and pings nobody; the longer name still matches first.
    expect(slackTextFromEditing('@Sam Rivera and @Sam', people, original)).toBe('<@U0SAMRIVERA> and @Sam');
    expect(slackTextFromEditing('@Sam Rivera', people, 'no mentions')).toBe('@Sam Rivera');
  });

  it('round-trips a message unchanged', () => {
    expect(slackTextFromEditing(slackTextForEditing(original, people), people, original)).toBe(original);
  });
});

describe('Slack reactions and places', () => {
  const item = (tool: string, extra: Partial<Parameters<typeof classify>[0]> = {}) => classify({ id: 'a', sessionId: 's', at: 1, kind: 'tool', tool, refs: {}, result: 'ok', ...extra });

  it('names a reaction by its emoji and where it was, never by the tool', () => {
    expect(item('mcp__slack__slack_add_reaction', { command: 'emoji=white_check_mark', destination: '#deploys' })).toMatchObject({ app: 'slack', title: 'Reacted ✅ in #deploys' });
    expect(item('mcp__slack__reactions_add', { command: 'emoji=shipit', refs: { channel: 'C0ACMEWEB01' } })).toMatchObject({ title: 'Reacted :shipit: on a Slack message', destination: 'C0ACMEWEB01' });
    expect(item('mcp__slack__reactions_remove', { command: 'emoji=+1::skin-tone-3', destination: '#web' })?.title).toBe('Removed the 👍 reaction in #web');
    expect(item('mcp__slack__slack_add_reaction', { result: 'error' })?.title).toBe('Tried to react');
    expect(item('mcp__slack__slack_get_reactions')).toBeNull();
    expect(emojiText('eyes')).toBe('👀');
    expect(emojiText('not an emoji')).toBeUndefined();
  });

  it('never places a Slack or Linear item on the folder’s repository', () => {
    expect(item('mcp__slack__slack_post_message', { repo: 'acme/web' })).toMatchObject({ title: 'Sent a Slack message', destination: '' });
    expect(item('mcp__linear__save_comment', { repo: 'acme/web', refs: { parentId: 'comment-1' } })).toMatchObject({ app: 'linear', destination: '' });
    expect(item('mcp__linear__save_comment', { repo: 'acme/web', refs: { issue: 'ENG-14' } })?.destination).toBe('ENG-14');
    // GitHub still is: the repository is where it happened.
    expect(item('Bash', { command: 'git push', repo: 'acme/web' })?.destination).toBe('acme/web');
  });

  it('allows im:read on the person’s Slack account, to name direct messages', () => {
    expect(extraSlackScopes(['chat:write', 'im:read', 'im:history', 'users:read'])).toEqual(['users:read']);
  });
});

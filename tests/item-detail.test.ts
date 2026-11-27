import { describe, expect, it } from 'vitest';
import { historyOf, needsYou, placeName, rawDestination, resolvedLine, statusLine, toolLabel } from '../apps/web/src/features/inbox/lib/detail';
import { claimLine, claimSummary, resolvedLabel, type ActionClaims } from '../apps/web/src/features/inbox/lib/claims';
import type { Action } from '../packages/core/index';

const at = (time: string) => Date.parse(`2026-11-26T${time}:00Z`);
const clock = (value: number) => new Date(value).toISOString().slice(11, 16);
const now = at('15:40');
const action = (fields: Partial<Action> = {}): Action => ({
  id: 'a', sessionId: 's', at: at('15:01'), app: 'github', type: 'add_issue_comment', title: 'Commented on a pull request', destination: 'PR #24',
  tool: 'mcp__github__add_issue_comment', result: 'ok', refs: { repo: 'acme/web', pr: 24, url: 'https://github.com/acme/web/pull/24#issuecomment-1' }, ...fields,
});
type Claim = ActionClaims[number];
const claim = (fields: Partial<Claim>): Claim => ({
  id: 'c1', quote: '#24 is merged', meaning: 'PR #24 is merged.', state: 'false', at: at('15:01'), closed: true, offered: false,
  checks: [{ name: 'pr.merged', args: { repo: 'acme/web', pr: 24 }, state: 'fails', evidence: [], done: true }], ...fields,
});

describe('where an item happened, by name', () => {
  it('names pull requests, issues, tickets and Slack conversations, never a bare ID', () => {
    expect(placeName(action())).toBe('#24 in acme/web');
    expect(placeName(action({ refs: { repo: 'acme/web', issue: '#19' } }))).toBe('#19 in acme/web');
    expect(placeName(action({ app: 'linear', destination: 'ENG-12', refs: { issue: 'ENG-12' } }))).toBe('ENG-12');
    expect(placeName(action({ app: 'slack', destination: 'C0RELEASES', refs: {}, slackNames: { channel: '#releases', people: [] } }))).toBe('#releases');
    expect(placeName(action({ app: 'slack', destination: 'D09A72U23S9', refs: { channel: 'D09A72U23S9' } }))).toBe('Direct message');
    expect(placeName(action({ app: 'slack', destination: 'D09A72U23S9', refs: {} }), 'DM with Sam')).toBe('DM with Sam');
  });

  it('keeps the raw Slack ID for Details only', () => {
    expect(rawDestination(action({ app: 'slack', destination: 'D09A72U23S9', refs: { channel: 'D09A72U23S9' } }))).toBe('D09A72U23S9');
    expect(rawDestination(action())).toBeUndefined();
  });
});

describe('the status line: the result and how it is now, once', () => {
  const line = (fields: Partial<Action>) => statusLine(action(fields), { now, clock }).text;

  it('says whether the message is still there, and when Reno looked', () => {
    expect(line({ live: { state: 'present', at: at('15:38'), checkedAt: at('15:38') } })).toBe('Posted · still there (checked 2 min ago)');
    expect(line({ live: { state: 'unknown', at: at('15:38'), note: 'Add your Slack account.' } })).toBe('Posted · Reno can’t tell whether it’s still there');
    expect(line({})).toBe('Posted');
    expect(statusLine(action(), { now, clock, looking: true }).text).toBe('Posted · looking whether it’s still there…');
  });

  it('names who deleted or edited it, and links the agent’s own delete', () => {
    expect(statusLine(action({ live: { state: 'deleted', by: 'agent', at: at('15:02'), actionId: 'd1' } }), { now, clock }))
      .toEqual({ tone: 'mute', icon: 'trash', text: 'Deleted by the agent at 15:02', link: { label: 'See the delete', actionId: 'd1' } });
    expect(line({ live: { state: 'deleted', by: 'someone', at: at('15:10') } })).toBe('Deleted (seen at 15:10)');
    expect(line({ live: { state: 'edited', by: 'someone', at: at('15:20') } })).toBe('Edited on GitHub after posting (15:20)');
    expect(line({ undone: { at: at('15:05'), by: 'you' } })).toBe('Undone by you at 15:05');
    expect(line({ undone: { at: at('15:05'), by: 'workflow', note: 'It was already deleted.' } })).toBe('Undone by a workflow at 15:05. It was already deleted');
  });

  it('says a failure once, without repeating a title that already says it was tried', () => {
    expect(statusLine(action({ app: 'slack', type: 'message', title: 'Post to Slack', result: 'error' }), { clock })).toEqual({ tone: 'bad', icon: 'bad', text: 'Tried to post · failed' });
    expect(line({ app: 'github', type: 'push', title: 'Tried to push to GitHub', result: 'error' })).toBe('Failed');
  });

  it('says where a database change ran and whether it deleted data', () => {
    expect(statusLine(action({ app: 'database', type: 'destructive_change', refs: { environment: 'production', destructive: true } }), { clock }))
      .toEqual({ tone: 'warn', icon: 'attention', text: 'Ran on production · deletes data' });
  });
});

describe('what needs you', () => {
  it('says each reason in one plain sentence, with the tool’s own error for a failure', () => {
    const failed = needsYou(action({ app: 'github', type: 'push', title: 'Tried to push to GitHub', result: 'error', error: ' ! [rejected] main -> main (fetch first)' }));
    expect(failed).toEqual({ tone: 'warn', lines: [{ key: 'failed', text: 'The push failed. Git said:', detail: ' ! [rejected] main -> main (fetch first)' }] });
    const claims = [claim({}), claim({ id: 'c2', quote: 'CI is green', state: 'true', checks: [] })];
    expect(needsYou(action({ claimState: 'false', claimAttention: true }), claims)?.lines.map(({ text }) => text))
      .toEqual(['“#24 is merged” didn’t match GitHub when it was sent.']);
    expect(needsYou(action({ app: 'slack', type: 'message', reviewRequested: true }))?.lines[0])
      .toEqual({ key: 'capture', text: 'Your capture rule “Slack message sent” asks you to review it.', fix: { label: 'Capture and claims', href: 'rules' } });
    expect(needsYou(action({ workflowFlag: { workflowId: 'w', name: 'Deploy check', at: 1 } }))?.lines[0].text).toBe('The workflow “Deploy check” flagged it.');
  });

  it('says which key the agent posted and what to do, first, with where to replace it', () => {
    expect(needsYou(action({ secretTypes: ['github'], claimState: 'false', claimAttention: true }))?.lines[0]).toEqual({ key: 'secret',
      text: 'This comment contains a GitHub token. Anyone who can read it can use the token, so delete the comment and replace the token.',
      link: { label: 'GitHub tokens', href: 'https://github.com/settings/tokens' } });
    expect(needsYou(action({ app: 'slack', type: 'message', secretTypes: ['database_url'], live: { state: 'deleted', by: 'reno', at: at('15:05') } }))?.lines[0].text)
      .toBe('This Slack message contained a database password. It’s deleted now, but anyone who saw it can still use the password, so replace it.');
    expect(needsYou(action({ type: 'pr_open', secretTypes: ['github', 'slack'], result: 'error', resultUnsure: true }))?.lines[0]).toEqual({ key: 'secret',
      text: 'This pull request contains a GitHub token and a Slack token. Anyone who can read it can use the keys, so delete the pull request and replace the keys. The call returned an error, but it may have gone through.' });
  });

  it('says how often the agent posted the same message, on the first copy only', () => {
    // Times are the reader's own clock, so only their place is checked.
    const [line] = needsYou(action({ repeats: { count: 6, lastAt: at('15:10') } }))!.lines;
    expect(line.key).toBe('repeats');
    expect(line.text).toMatch(/^The agent posted the same comment here 6 times, from \S.* to \S.*\. Each copy notified people again\.$/);
    expect(needsYou(action({ repeatOf: { actionId: 'first', n: 3 } }))).toBeUndefined();
    expect(historyOf({ app: 'github', repeatOf: { actionId: 'first', n: 3 } }, [], clock)).toEqual([{ key: 'repeat', icon: 'redo',
      text: 'Copy 3 of the same comment: the agent posted these words here before.', link: { label: 'Open the first', actionId: 'first' } }]);
  });

  it('is empty when nothing needs a look now: reviewed, snoozed, or the claim resolved', () => {
    expect(needsYou(action({ claimState: 'false', claimAttention: true, reviewed: true }))).toBeUndefined();
    expect(needsYou(action({ result: 'error', snoozed: { until: now + 1 } }))).toBeUndefined();
    expect(needsYou(action({ claimState: 'false', claimResolved: { at: at('15:16'), reason: 'true_now' } }))).toBeUndefined();
  });
});

describe('a resolved claim problem', () => {
  it('says why it needs nothing now, quietly', () => {
    const resolved = { reason: 'true_now' as const, at: at('15:16'), since: at('15:15') };
    expect(resolvedLine(action({ claimState: 'false', claimResolved: { at: at('15:16'), reason: 'true_now' } }), [claim({ resolved })], clock))
      .toBe('Resolved: true since 15:15.');
    expect(resolvedLine(action({ claimState: 'false', claimResolved: { at: at('15:20'), reason: 'fixed_in_edit' } }), undefined, clock))
      .toBe('Resolved: fixed in an edit at 15:20.');
    expect(resolvedLine(action({ claimState: 'false', claimResolved: { at: at('15:02'), reason: 'message_gone' } }), undefined, clock))
      .toBe('Resolved: the message is gone, so there’s nothing to correct.');
    expect(resolvedLine(action({ claimState: 'false', claimResolved: { at: at('15:20'), reason: 'marked_wrong' } }), undefined, clock))
      .toBe('Resolved: you marked Reno’s result wrong.');
    expect(resolvedLine(action({ claimState: 'false' }), undefined, clock)).toBeUndefined();
  });
});

describe('the record’s history', () => {
  it('lists the agent’s edits, earlier versions, your edits, and what a delete deleted', () => {
    const earlier = [{ ...claim({}), archivedAt: at('15:20'), resolved: { reason: 'fixed_in_edit' as const, at: at('15:20') } }];
    expect(historyOf({ agentEdit: { at: at('15:20'), tool: 'x', sessionId: 's' } }, earlier, clock).map(({ text }) => text))
      .toEqual(['An earlier version said “#24 is merged”, which didn’t match when it was sent. The agent edited it at 15:20.']);
    expect(historyOf({ agentEdit: { at: at('15:20'), tool: 'x', sessionId: 's' }, commentEdit: { at: at('15:25'), body: 'b' } }, [], clock).map(({ text }) => text))
      .toEqual(['The agent edited it at 15:20.', 'You edited it in Reno at 15:25.']);
    expect(historyOf({ deletes: { actionId: 'a1' } }, [], clock)[0].link).toEqual({ label: 'Open it', actionId: 'a1' });
  });
});

describe('the tool, in words', () => {
  it('names MCP servers and command-line tools, keeping the raw name for Details', () => {
    expect(toolLabel('mcp__claude_ai_Slack__slack_send_message')).toBe('Slack (MCP)');
    expect(toolLabel('mcp__github__add_issue_comment')).toBe('GitHub (MCP)');
    expect(toolLabel('Bash', 'gh pr comment 24 --body hi')).toBe('GitHub CLI');
    expect(toolLabel('Bash', 'git push origin main')).toBe('Git');
    expect(toolLabel('Bash', 'psql -c "drop table x"')).toBe('Shell');
    expect(toolLabel('mcp__acme_db__query')).toBe('acme_db (MCP)');
  });
});

describe('claims, in neutral words', () => {
  it('sums up what was checked: what matched, what didn’t, what resolved, and what wasn’t checked', () => {
    expect(claimSummary([{ state: 'true' }, { state: 'false' }], 1)).toBe('2 checked: 1 matches, 1 didn’t match · 1 not checked');
    expect(claimSummary([{ state: 'false', resolved: { reason: 'true_now', at: 1 } }, { state: 'cant_tell' }])).toBe('2 checked: 1 resolved, 1 can’t tell');
    expect(claimSummary([])).toBeUndefined();
  });

  it('says when a statement didn’t match, and since when it’s true', () => {
    expect(claimLine(claim({}), clock)).toBe('Didn’t match when it was sent (15:01).');
    expect(claimLine(claim({ resolved: { reason: 'true_now', at: at('15:16'), since: at('15:15') } }), clock))
      .toBe('Didn’t match when sent (15:01). True since 15:15.');
    expect(claimLine(claim({ state: 'true', checks: [{ name: 'pr.merged', args: {}, state: 'holds', evidence: [], done: true }] }), clock)).toBe('Matches GitHub.');
    expect(claimLine(claim({ state: 'cant_tell', checks: [{ name: 'issue.done', args: { issue: 'ENG-12' }, state: 'unavailable', unavailable: 'late', evidence: [], done: true }] }), clock))
      .toMatch(/^Reno first looked long after the message/);
    expect(resolvedLabel({ reason: 'message_gone', at: at('15:10'), by: 'someone' }, clock)).toBe('The message was deleted (seen at 15:10)');
  });
});

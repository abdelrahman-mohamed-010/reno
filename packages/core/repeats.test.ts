import { describe, expect, it } from 'vitest';
import { evaluateCondition, flagReasons, repeatCounts, repeatPlace, repeatText, slackLocalTimes, workflowFacts, type Action } from './index';

const item = (fields: Partial<Action>): Action => ({
  id: 'a1', sessionId: 's1', at: Date.UTC(2026, 10, 26, 15, 1), tool: 'mcp__github__add_issue_comment', result: 'ok',
  app: 'github', type: 'add_issue_comment', title: 'Commented on a pull request', destination: 'PR #24', refs: { repo: 'acme/web', pr: 24 }, ...fields,
});

describe('the same message again in one place', () => {
  it('keys a new message by where it went', () => {
    expect(repeatPlace(item({}))).toBe('github:acme/web:24');
    // The same pull request, named as an issue number: the same place.
    expect(repeatPlace(item({ refs: { repo: 'Acme/Web', issue: '#24' } }))).toBe('github:acme/web:24');
    expect(repeatPlace(item({ app: 'slack', type: 'message', refs: { channel: 'C0RELEASES', threadId: '1795703700.000100' } }))).toBe('slack:C0RELEASES:1795703700.000100');
    expect(repeatPlace(item({ app: 'linear', type: 'create_comment', refs: { issue: 'eng-12' } }))).toBe('linear:ENG-12');
  });

  it('leaves out edits, deletes, pull requests and review comments', () => {
    expect(repeatPlace(item({ type: 'update_issue_comment' }))).toBeUndefined();
    expect(repeatPlace(item({ type: 'delete_issue_comment' }))).toBeUndefined();
    expect(repeatPlace(item({ type: 'pr_open' }))).toBeUndefined();
    expect(repeatPlace(item({ type: 'add_pull_request_review_comment' }))).toBeUndefined();
    expect(repeatPlace(item({ app: 'slack', type: 'message_edit', refs: { channel: 'C0RELEASES' } }))).toBeUndefined();
    expect(repeatPlace(item({ refs: { pr: 24 } }))).toBeUndefined();
  });

  it('compares words, not spacing or capitals, and counts a short message from its third copy', () => {
    expect(repeatText('  Fixed the test,\n please re-review ')).toBe(repeatText('fixed the test, please re-review'));
    expect(repeatText('   ')).toBeUndefined();
    expect(repeatCounts('fixed the test, please re-review', 2)).toBe(true);
    expect(repeatCounts('done', 2)).toBe(false);
    expect(repeatCounts('done', 3)).toBe(true);
  });

  it('puts the first copy in Needs attention until the extras are deleted', () => {
    expect(flagReasons(item({ repeats: { count: 6, lastAt: 1 } }))[0]).toMatchObject({ label: 'posted it again', message: 'The agent posted the same comment 6 times.' });
    expect(flagReasons(item({ repeats: { count: 2, lastAt: 1 } }))[0].message).toBe('The agent posted the same comment twice.');
    expect(flagReasons(item({ repeats: { count: 6, lastAt: 1, clearedAt: 2 } }))).toEqual([]);
    expect(flagReasons(item({ repeatOf: { actionId: 'a0', n: 3 } }))).toEqual([]);
  });

  it('puts a posted key first, and not a write Reno is sure failed', () => {
    expect(flagReasons(item({ secretTypes: ['github'], result: 'error', resultUnsure: true }))[0])
      .toMatchObject({ label: 'posted a secret', message: 'The agent posted a GitHub token where others can read it.' });
    expect(flagReasons(item({ secretTypes: ['github'], result: 'error' })).map(({ label }) => label)).toEqual(['failed write']);
  });
});

describe('night for the people a Slack message was for', () => {
  // 3:12 AM in Los Angeles, 1:12 PM in Cairo (UTC+2 in November).
  const at = Date.UTC(2026, 10, 26, 11, 12);
  const slack = (zones: { id: string; name: string; tz: string }[]) =>
    item({ app: 'slack', type: 'message', at, refs: { channel: 'D0SAM' }, slackNames: { channel: 'DM with Sam', people: [], zones } });

  it('says the local time for each person, and whether it’s night', () => {
    expect(slackLocalTimes(slack([{ id: 'U1', name: 'Sam', tz: 'America/Los_Angeles' }, { id: 'U2', name: 'Lee', tz: 'Africa/Cairo' }])))
      .toEqual([{ id: 'U1', name: 'Sam', tz: 'America/Los_Angeles', time: '3:12 AM', night: true }, { id: 'U2', name: 'Lee', tz: 'Africa/Cairo', time: '1:12 PM', night: false }]);
    expect(slackLocalTimes(slack([{ id: 'U1', name: 'Sam', tz: 'Not/AZone' }]))).toEqual([]);
  });

  it('matches the condition only when Reno knows a time zone', () => {
    const rule = { match: 'all' as const, rules: [{ field: 'their_night' as const, op: 'is' as const }] };
    const daytime = { match: 'all' as const, rules: [{ field: 'their_night' as const, op: 'is_not' as const }] };
    expect(evaluateCondition(rule, workflowFacts({ item: slack([{ id: 'U1', name: 'Sam', tz: 'America/Los_Angeles' }]), quiet: false }))).toBe(true);
    expect(evaluateCondition(rule, workflowFacts({ item: slack([{ id: 'U2', name: 'Lee', tz: 'Africa/Cairo' }]), quiet: false }))).toBe(false);
    expect(evaluateCondition(daytime, workflowFacts({ item: slack([{ id: 'U2', name: 'Lee', tz: 'Africa/Cairo' }]), quiet: false }))).toBe(true);
    // No time zone yet (Slack not connected, or not looked up): neither night nor day.
    expect(evaluateCondition(rule, workflowFacts({ item: slack([]), quiet: false }))).toBe(false);
    expect(evaluateCondition(daytime, workflowFacts({ item: slack([]), quiet: false }))).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { claimEvidence, previewOf, rowPreview, rowStatus, rowTitle } from '../apps/web/src/features/inbox/lib/row-status';
import { claimNotes, type Action } from '../packages/core/index';

const action = (fields: Partial<Action> = {}): Action => ({
  id: 'a', sessionId: 's', at: 0, app: 'github', type: 'comment', title: 'a', destination: '', tool: 'x', result: 'ok', refs: {}, ...fields,
});
const labels = (item: Action) => rowStatus(item).map(({ label }) => label);

describe('what a row shows', () => {
  it('says nothing for an everyday action, a claim that matches or one with no claims', () => {
    expect(labels(action())).toEqual([]);
    expect(labels(action({ claimState: 'true', claimCount: 1 }))).toEqual([]);
    expect(labels(action({ claimNote: claimNotes.none }))).toEqual([]);
    expect(labels(action({ claimState: 'cant_tell', claimCount: 1 }))).toEqual([]);
  });

  it('lists every problem, most serious first', () => {
    // Amber for what needs you; red only for a change that deletes data.
    expect(rowStatus(action({ result: 'error', workflowFlag: { workflowId: 'w', name: 'Sensitive channel', at: 1 } })))
      .toEqual([{ label: 'Failed', tone: 'warn' }, { label: 'Flagged', tone: 'warn' }]);
    expect(rowStatus(action({ app: 'slack', claimState: 'false', sentryOutcome: { events: 3 } as Action['sentryOutcome'] })))
      .toEqual([{ label: 'Didn’t match', tone: 'warn', claim: true }, { label: 'New events', tone: 'warn' }]);
    expect(rowStatus(action({ app: 'database', refs: { destructive: true, environment: 'production' } }))).toEqual([{ label: 'Deletes data', tone: 'bad' }]);
    expect(labels(action({ app: 'database', refs: { environment: 'production' } }))).toEqual(['Production']);
    expect(labels(action({ claimState: 'partly' }))).toEqual(['Partly matches']);
  });

  it('shows an undone action as undone, and one being checked as checking', () => {
    expect(labels(action({ undone: { at: 1 }, claimState: 'false' }))).toEqual(['Undone']);
    expect(labels(action({ claimNote: claimNotes.checking }))).toEqual(['Checking']);
  });

  it('shows a claim that didn’t match and resolved since as quiet history, never in red', () => {
    expect(rowStatus(action({ claimState: 'false', claimResolved: { at: 2, reason: 'true_now' } }))).toEqual([{ label: 'Resolved', tone: 'mute' }]);
    expect(rowStatus(action({ claimState: 'broke_later', claimResolved: { at: 2, reason: 'holding_again' } }))).toEqual([{ label: 'Resolved', tone: 'mute' }]);
    // Another problem still shows first; the resolved claim stays quiet after it.
    expect(rowStatus(action({ result: 'error', claimState: 'false', claimResolved: { at: 2, reason: 'message_gone' } })))
      .toEqual([{ label: 'Failed', tone: 'warn' }, { label: 'Resolved', tone: 'mute' }]);
    expect(labels(action({ claimState: 'broke_later' }))).toEqual(['No longer holds']);
  });

  it('drops a flag once the item is reviewed', () => {
    expect(labels(action({ reviewed: true, workflowFlag: { workflowId: 'w', name: 'Sensitive channel', at: 1 } }))).toEqual([]);
  });
});

describe('a row’s title and preview', () => {
  it('says where it happened after what was done, unless the title already says it', () => {
    expect(rowTitle(action({ title: 'Commented on a pull request', refs: { repo: 'acme/web', pr: 24 } }))).toBe('Commented on a pull request · #24');
    expect(rowTitle(action({ title: 'Opened #24', refs: { pr: 24 } }))).toBe('Opened #24');
    expect(rowTitle(action({ app: 'linear', title: 'Commented on an issue', refs: { issue: 'eng-12' } }))).toBe('Commented on an issue · ENG-12');
    expect(rowTitle(action({ app: 'slack', type: 'message', title: 'Sent a message in C0123ABCD', destination: 'C0123ABCD',
      slackNames: { channel: '#releases', people: [] } }))).toBe('Sent a Slack message · #releases');
    expect(rowTitle(action({ app: 'slack', type: 'message', title: 'Sent a message in D0123ABCD', destination: 'D0123ABCD', refs: { channel: 'D0123ABCD' } })))
      .toBe('Sent a Slack message · Direct message');
  });

  it('never shows a raw Slack ID or a shell command, and says links the way people do', () => {
    const slack = action({ app: 'slack', type: 'message', destination: 'C0123ABCD', content: '' });
    expect(previewOf(slack)).toBeUndefined();
    expect(previewOf(action({ app: 'github', type: 'push', tool: 'Bash', content: 'git push origin fix-login', destination: 'acme/web' }))).toBe('acme/web');
    expect(previewOf(action({ content: 'Fixed in https://github.com/acme/web/pull/24 and https://linear.app/acme/issue/ENG-12/login-fails' })))
      .toBe('Fixed in acme/web#24 and ENG-12');
    // A comment posted through the shell (gh pr comment) is still what the agent wrote.
    expect(previewOf(action({ type: 'add_issue_comment', tool: 'Bash', content: 'Looks good to me.' }))).toBe('Looks good to me.');
    // A row whose title already says #27 names the repository underneath, not "PR #27" again.
    const deleted = action({ type: 'delete_comment', title: 'Deleted a comment', destination: 'PR #27', refs: { repo: 'acme/web', pr: 27 } });
    expect(rowTitle(deleted)).toBe('Deleted a comment · #27');
    expect(rowPreview(deleted)).toBe('acme/web');
    expect(previewOf(deleted)).toBe('PR #27');
  });
});

describe('the evidence behind a claim chip', () => {
  const check = (state: 'fails' | 'holds', note?: string, evidence = [] as { label: string; value: string }[]) =>
    ({ name: 'pr.merged' as const, args: { repo: 'acme/api', pr: 142 }, state, note, evidence: evidence.map((row) => ({ ...row, at: 1 })) });

  it('puts statements that didn’t hold first, with the failing checks’ reasons', () => {
    const evidence = claimEvidence([
      { id: 's1', quote: 'Tests pass', meaning: 'CI is green', state: 'partly', checks: [check('fails', undefined, [{ label: 'CI', value: 'Failed: lint' }])] },
      { id: 's2', quote: '#142 is merged', meaning: 'PR merged', state: 'false', checks: [check('fails', '#142 is open, not merged.'), check('holds')] },
      { id: 's3', quote: 'Deployed', meaning: 'Live', state: 'true', checks: [check('holds')] },
    ]);
    expect(evidence).toEqual([
      { id: 's2', quote: '#142 is merged', reasons: ['#142 is open, not merged.'] },
      { id: 's1', quote: 'Tests pass', reasons: ['CI: Failed: lint'] },
    ]);
  });

  it('falls back to what the statement means when no check failed', () => {
    expect(claimEvidence([{ id: 's', quote: 'Shipped', meaning: 'It is live in production', state: 'cant_tell', checks: [] }]))
      .toEqual([{ id: 's', quote: 'Shipped', reasons: ['It is live in production'] }]);
  });
});

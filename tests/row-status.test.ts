import { describe, expect, it } from 'vitest';
import { claimEvidence, rowStatus } from '../apps/web/src/features/inbox/lib/row-status';
import { claimNotes, type Action } from '../packages/core/index';

const action = (fields: Partial<Action> = {}): Action => ({
  id: 'a', sessionId: 's', at: 0, app: 'github', type: 'comment', title: 'a', destination: '', tool: 'x', result: 'ok', refs: {}, ...fields,
});
const labels = (item: Action) => rowStatus(item).map(({ label }) => label);

describe('what a row shows', () => {
  it('says nothing for an everyday action, a verified claim or one with no claims', () => {
    expect(labels(action())).toEqual([]);
    expect(labels(action({ claimState: 'true', claimCount: 1 }))).toEqual([]);
    expect(labels(action({ claimNote: claimNotes.none }))).toEqual([]);
    expect(labels(action({ claimState: 'cant_tell', claimCount: 1 }))).toEqual([]);
  });

  it('lists every problem, most serious first', () => {
    expect(rowStatus(action({ result: 'error', workflowFlag: { workflowId: 'w', name: 'Sensitive channel', at: 1 } })))
      .toEqual([{ label: 'Failed', tone: 'bad' }, { label: 'Flagged', tone: 'warn' }]);
    expect(rowStatus(action({ app: 'slack', claimState: 'false', sentryOutcome: { events: 3 } as Action['sentryOutcome'] })))
      .toEqual([{ label: 'Not true', tone: 'bad', claim: true }, { label: 'New events', tone: 'warn' }]);
    expect(labels(action({ app: 'database', refs: { destructive: true, environment: 'production' } }))).toEqual(['Destructive']);
    expect(labels(action({ app: 'database', refs: { environment: 'production' } }))).toEqual(['Production']);
    expect(labels(action({ claimState: 'partly' }))).toEqual(['Partly verified']);
  });

  it('shows an undone action as undone, and one being checked as checking', () => {
    expect(labels(action({ undone: { at: 1 }, claimState: 'false' }))).toEqual(['Undone']);
    expect(labels(action({ claimNote: claimNotes.checking }))).toEqual(['Checking']);
  });

  it('drops a flag once the item is reviewed', () => {
    expect(labels(action({ reviewed: true, workflowFlag: { workflowId: 'w', name: 'Sensitive channel', at: 1 } }))).toEqual([]);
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

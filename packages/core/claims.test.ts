import { describe, expect, it } from 'vitest';
import {
  applyResult, claimCheckOffer, claimResolution, claimSource, claimStateLabels, combine, correction, editRemoved, groundStatements, heldAgain, heldNowText, itemResolved,
  judgeAsOf, judgeNow, openClaimAlarm, resolvedText, resolvedUpdate, sentAt, shareSignature, textReferences, worstClaimState, type ClaimCheck, type ClaimContext,
} from './claims';
import { flagReasons } from './notifications';
import type { Action } from './index';

const slack = `@Jordan all three are up:
#308 is merged. See https://github.com/acme/web/pull/308. Your round 7 note is pinned in https://github.com/acme/web/pull/309
Export carries the list's order total (ENG-1387): https://github.com/acme/web/pull/310
Report reads orders_paid and orders_refunded (ENG-1388): https://github.com/acme/web/pull/311
@Sam Rivera #310 and #311 are on you for review. #311 adds the split to the report footer, so the wording needs a look from Mike before it merges.`;
const repo = 'acme/web';
const context: ClaimContext = { text: slack, prs: [], issues: [], sentryIssues: [] };
const statement = (quote: string, checks: unknown[], extra: object = {}) => ({ quote, meaning: quote, confidence: 0.9, checks, ...extra });

describe('claim grounding', () => {
  it('reads references from text', () => {
    const refs = textReferences(slack);
    expect(refs.prs.map(({ pr }) => pr)).toEqual([308, 309, 310, 311]);
    expect(refs.issues).toEqual(expect.arrayContaining(['ENG-1387', 'ENG-1388']));
    expect(refs.numbers).toEqual(expect.arrayContaining([308, 310, 311]));
  });

  it('checks every statement about state in the worked example, and lists the rest as not checked', () => {
    const result = groundStatements([
      statement('all three are up', [309, 310, 311].map((pr) => ({ name: 'pr.open', pr }))),
      statement('#308 is merged', [{ name: 'pr.merged', pr: 308 }]),
      statement('Report reads orders_paid and orders_refunded (ENG-1388)', [
        { name: 'pr.links_issue', pr: 311, issue: 'ENG-1388' },
        { name: 'pr.diff_contains', pr: 311, terms: ['orders_paid', 'orders_refunded'] },
      ]),
      statement('#310 and #311 are on you for review', [310, 311].map((pr) => ({ name: 'pr.review_requested', pr, person: 'Sam Rivera' }))),
      statement('#311 adds the split to the report footer', [{ name: 'unsupported', what: 'what the diff changes in the footer' }]),
    ], context);
    expect(result).toHaveLength(5);
    // The message links to the same PR number.
    expect(result[1].checks[0]).toMatchObject({ name: 'pr.merged', args: { repo, pr: 308 }, state: 'pending' });
    // What a change contains isn't a claim about state: listed, never checked.
    expect(result[2].checks).toEqual([
      expect.objectContaining({ name: 'unsupported', args: { what: 'which issue the pull request is tied to' }, state: 'unavailable', unavailable: 'unsupported', done: true }),
      expect.objectContaining({ name: 'unsupported', args: { what: 'what the pull request changes' } }),
    ]);
    expect(result[3].checks[0].args).toMatchObject({ person: 'Sam Rivera', pr: 310 });
    expect(result[4].checks[0]).toMatchObject({ state: 'unavailable', unavailable: 'unsupported', done: true });
  });

  it.each([
    ['a quote that is not in the text', statement('#312 is merged', [{ name: 'pr.merged', pr: 312 }])],
    ['a PR number that is not in the text', statement('#308 is merged', [{ name: 'pr.merged', pr: 999 }])],
    ['a person who is not named', statement('#310 and #311 are on you for review', [{ name: 'pr.review_requested', pr: 310, person: 'Alice' }])],
    ['an issue that is not named', statement('Export carries the list\'s order total (ENG-1387)', [{ name: 'issue.done', issue: 'ENG-9999' }])],
    ['an unknown check', statement('#308 is merged', [{ name: 'shell.run', pr: 308 }])],
    ['low confidence', statement('#308 is merged', [{ name: 'pr.merged', pr: 308 }], { confidence: 0.4 })],
  ])('drops %s', (_, raw) => expect(groundStatements([raw], context)).toEqual([]));

  it('requires evidence for the repository of the same PR number', () => {
    const quote = '#2175 is merged';
    const raw = [statement(quote, [{ name: 'pr.merged', pr: 2175, repo: 'acme/frontend' }])];
    const base = { ...context, text: quote + '. See https://github.com/acme/frontend/pull/317 as well.', repo: 'acme/frontend' };
    expect(groundStatements(raw, base)[0].checks[0]).toMatchObject({ state: 'unavailable', unavailable: 'not_linked' });
    const mobile = { repo: 'acme/mobile', pr: 2175 };
    expect(groundStatements(raw, { ...base, relatedPrs: [mobile] })[0].checks[0]).toMatchObject({ state: 'pending', args: mobile });
    expect(groundStatements(raw, { ...base, relatedPrs: [mobile, { repo: 'acme/billing', pr: 2175 }] })[0].checks[0])
      .toMatchObject({ state: 'unavailable', unavailable: 'not_linked' });
    expect(groundStatements(raw, { ...base, text: quote + '. See acme/mobile#2175.' })[0].checks[0]).toMatchObject({ state: 'pending', args: mobile });
    expect(groundStatements(raw, { ...base, text: 'The PR #2175 is merged. See acme/mobile#2175.' })[0].checks[0])
      .toMatchObject({ state: 'pending', args: mobile });
  });

  it('offers to recheck an older missing-PR merge result without suggesting a correction', () => {
    const check: ClaimCheck = { name: 'pr.merged', args: { repo: 'acme/frontend', pr: 2175 }, state: 'fails',
      note: '#2175 doesn’t exist in acme/frontend.', evidence: [], runs: 1, done: true };
    expect(correction([check])).toBeUndefined();
    expect(claimCheckOffer({ claimCount: 1 }, [check])).toMatchObject({ label: 'Check again' });
  });

  it('keeps a statement with nothing to check as not checkable', () => {
    expect(groundStatements([statement('all three are up', [])], context)).toEqual([{ quote: 'all three are up', meaning: 'all three are up', checks: [] }]);
  });

  it('marks PR checks without a PR as not linked', () => {
    const text = 'Fixed the login crash.';
    const [result] = groundStatements([statement('Fixed the login crash', [{ name: 'pr.ci_passed' }])], { text, prs: [], issues: [], sentryIssues: [] });
    expect(result.checks[0]).toMatchObject({ state: 'unavailable', unavailable: 'not_linked' });
  });

  it('links an unnamed PR from the session and attaches it to the Sentry watch', () => {
    const text = 'Fixed the checkout crash (CHECKOUT-12).';
    const [result] = groundStatements([statement('Fixed the checkout crash (CHECKOUT-12)', [
      { name: 'pr.ci_passed', pr: 42 }, { name: 'sentry.quiet', issue: 'CHECKOUT-12' },
    ])], { text, repo: 'acme/web', prs: [{ repo: 'acme/web', pr: 42 }], ownPr: { repo: 'acme/web', pr: 42 }, issues: [], sentryIssues: [] });
    expect(result.checks[0]).toMatchObject({ name: 'pr.ci_passed', args: { repo: 'acme/web', pr: 42, linkedBy: 'session' } });
    expect(result.checks[1]).toMatchObject({ name: 'sentry.quiet', args: { issue: 'CHECKOUT-12', repo: 'acme/web', pr: 42 } });
    expect(groundStatements([statement('Fixed the checkout crash (CHECKOUT-12)', [{ name: 'pr.ci_passed', pr: 41 }])],
      { text, repo: 'acme/web', prs: [{ repo: 'acme/web', pr: 41 }], ownPr: { repo: 'acme/web', pr: 42 }, issues: [], sentryIssues: [] })).toEqual([]);
  });

  it('rejects a Sentry issue the text and session never mention', () => {
    const text = 'Fixed the crash in #42.';
    expect(groundStatements([statement('Fixed the crash', [{ name: 'sentry.quiet', issue: '4242' }])],
      { text, repo: 'acme/web', prs: [], issues: [], sentryIssues: [] })).toEqual([]);
  });

  it('caps statements and drops repeated quotes', () => {
    const many = Array.from({ length: 30 }, () => statement('#308 is merged', [{ name: 'pr.merged', pr: 308 }]));
    expect(groundStatements(many, context)).toHaveLength(1);
  });
});

describe('what a statement says', () => {
  const web = { repo: 'acme/web', pr: 42 };
  const ground = (text: string, raw: unknown[], extra: Partial<ClaimContext> = {}) =>
    groundStatements(raw, { text, prs: [web], issues: [], sentryIssues: [], repo: 'acme/web', ...extra });

  it('checks only claims, and shows a local result as not checkable', () => {
    const text = 'Will deploy after review. Tests pass locally. #42 is merged. Needs Mike to look before #42 merges. The gap is ENG-41.';
    const result = ground(text, [
      statement('Will deploy after review', [{ name: 'unsupported', what: 'a deploy' }], { kind: 'plan' }),
      statement('Tests pass locally', [], { kind: 'local' }),
      statement('#42 is merged', [{ name: 'pr.merged', pr: 42 }], { kind: 'claim' }),
      statement('Needs Mike to look before #42 merges', [{ name: 'pr.merged', pr: 42 }], { kind: 'condition' }),
      statement('The gap is ENG-41', [{ name: 'issue.done', issue: 'ENG-41' }], { kind: 'reference' }),
    ]);
    expect(result.map(({ quote }) => quote)).toEqual(['Tests pass locally', '#42 is merged']);
    expect(result[0].checks[0]).toMatchObject({ name: 'unsupported', state: 'unavailable' });
    expect(result[1].checks[0]).toMatchObject({ state: 'pending', args: web });
  });

  it('links a short repository name, marked so a failure never ends False', () => {
    const raw = (quote: string) => [statement(quote, [{ name: 'pr.merged', pr: 43, repo: 'mobile' }])];
    expect(ground('mobile PR #43 is merged.', raw('mobile PR #43 is merged'))[0].checks[0])
      .toMatchObject({ state: 'pending', args: { repo: 'acme/mobile', pr: 43, linkedBy: 'name' } });
    expect(ground('mobile #43 is merged.', raw('mobile #43 is merged'), { repos: ['acme-labs/mobile'] })[0].checks[0])
      .toMatchObject({ state: 'pending', args: { repo: 'acme-labs/mobile', linkedBy: 'name' } });
    expect(ground('mobile #43 is merged.', raw('mobile #43 is merged'))[0].checks[0]).toMatchObject({ unavailable: 'not_linked' });
    expect(ground('Merged #43.', [statement('Merged #43', [{ name: 'pr.merged', pr: 43 }])])[0].checks[0]).toMatchObject({ unavailable: 'not_linked' });
  });

  it('never takes a pull request number from the session alone', () => {
    const text = 'Step 2 is up for review.';
    const raw = [statement('Step 2 is up for review', [{ name: 'pr.open', pr: 41 }])];
    expect(ground(text, raw, { prs: [{ repo: 'acme/web', pr: 41 }] })).toEqual([]);
    expect(ground(text, [statement('Step 2 is up for review', [{ name: 'pr.open' }])], { ownPr: web })[0].checks[0])
      .toMatchObject({ args: { ...web, linkedBy: 'session' } });
  });

  it.each([
    ['a draft', '#42 is a draft.', [{ name: 'pr.draft', pr: 42 }], web],
    ['an open pull request', '#42 is up for review.', [{ name: 'pr.open', pr: 42 }], web],
    ['an issue state the statement names', 'ENG-40 is in review.', [{ name: 'issue.state', issue: 'ENG-40', state: 'in review' }], { issue: 'ENG-40', state: 'in review' }],
  ])('keeps %s', (_, text, checks, args) => {
    const quote = text.slice(0, -1);
    expect(ground(text, [statement(quote, checks)])[0].checks[0]).toMatchObject({ state: 'pending', args });
  });

  it.each([
    ['a file count', '12 files changed in #42.', [{ name: 'pr.files_count', pr: 42, count: 12 }], 'how many files the pull request changes'],
    ['a commit and file', 'README.md is updated in a1b2c3d.', [{ name: 'commit.touches', commit: 'a1b2c3d', path: 'README.md' }], 'what a commit changed'],
    ['a commit merged into the pull request', 'Staging is merged into #42 (9f8e7d6c5).', [{ name: 'branch.contains', pr: 42, base: '9f8e7d6c5' }], 'what a branch includes'],
    ['where the agent posted', 'I posted the summary on ENG-40.', [{ name: 'reno.posted', where: 'ENG-40', app: 'linear' }], 'where the agent posted'],
    ['code on a branch', 'CheckoutForm.tsx:125 asks for status=active on staging.', [{ name: 'repo.file_contains', path: 'CheckoutForm.tsx', ref: 'staging', terms: ['status=active'] }],
      'what the code on a branch says'],
  ])('lists %s as not checked, whatever the model returns', (_, text, checks, what) => {
    const [result] = ground(text, [statement(text.slice(0, -1), checks)]);
    expect(result.checks).toEqual([expect.objectContaining({ name: 'unsupported', args: { what }, state: 'unavailable', unavailable: 'unsupported', done: true })]);
  });

  it('never checks that a pull request exists: naming it says nothing about its state', () => {
    const text = 'Tests added for each (#42).';
    const [result] = ground(text, [statement('Tests added for each (#42)', [{ name: 'pr.exists', pr: 42 }])]);
    expect(result.checks).toEqual([]);
    // Nor that it's open, unless the quote says so.
    expect(ground(text, [statement('Tests added for each (#42)', [{ name: 'pr.open', pr: 42 }])])).toEqual([]);
    expect(ground('#42 is up.', [statement('#42 is up', [{ name: 'pr.exists', pr: 42 }, { name: 'pr.open', pr: 42 }])])[0].checks)
      .toEqual([expect.objectContaining({ name: 'pr.open', state: 'pending' })]);
  });
});

const check = (fields: Partial<ClaimCheck> = {}): ClaimCheck =>
  ({ name: 'pr.merged', args: { repo, pr: 1 }, state: 'pending', evidence: [], runs: 0, done: false, ...fields });
const minute = 60_000;
const hour = 60 * minute;

describe('check runs', () => {
  it('confirms a failure on the next run before it counts', () => {
    const first = applyResult(check(), { state: 'fails', evidence: [] }, 0, 2 * minute);
    expect(first.check).toMatchObject({ state: 'pending', strike: true, done: false, firstLookAt: 2 * minute });
    expect(first.nextAt).toBe(3 * minute);
    const second = applyResult(first.check, { state: 'fails', evidence: [] }, 0, 3 * minute);
    expect(second).toMatchObject({ check: { state: 'fails', done: false, later: { runs: 0 }, firstLookAt: 2 * minute }, nextAt: 60 * minute });
  });

  it('clears a strike when the next run holds', () => {
    const first = applyResult(check(), { state: 'fails', evidence: [] }, 0, 2 * minute);
    expect(applyResult(first.check, { state: 'holds', evidence: [] }, 0, 10 * minute).check).toMatchObject({ state: 'holds', strike: false, done: true });
  });

  it('times out a check that never settles', () => {
    let current = check({ name: 'pr.ci_passed' });
    for (let run = 0; run < 9; run += 1) current = applyResult(current, { state: 'pending', evidence: [] }, 0, run * minute).check;
    expect(current).toMatchObject({ state: 'unavailable', unavailable: 'timeout', done: true });
  });

  it('keeps watching an issue after it holds, catches a reopen, and watches for it to hold again', () => {
    let result = applyResult(check({ name: 'issue.done', args: { issue: 'ENG-12' } }), { state: 'holds', evidence: [] }, 0, 2 * minute);
    expect(result).toMatchObject({ check: { state: 'holds', done: false }, nextAt: 3 * minute });
    result = applyResult(result.check, { state: 'fails', evidence: [] }, 0, 10 * minute);
    expect(result.check).toMatchObject({ state: 'holds', strike: true, done: false });
    result = applyResult(result.check, { state: 'fails', evidence: [] }, 0, 24 * hour);
    // Stopped holding: watched again from now, not from the message.
    expect(result).toMatchObject({ check: { state: 'fails', done: false, later: { runs: 0, from: 24 * hour } }, nextAt: 25 * hour });
    expect(combine([result.check], { state: 'true', verified: true }).state).toBe('broke_later');
    const done = { label: 'Issue', value: 'ENG-12 is Done', at: 25 * hour };
    result = applyResult(result.check, { state: 'holds', evidence: [done], since: 24.5 * hour }, 0, 25 * hour);
    expect(result.check).toMatchObject({ done: true, later: { runs: 1, heldAt: 25 * hour, since: 24.5 * hour, from: 24 * hour } });
    expect(claimResolution({ state: 'broke_later', checks: [result.check] })).toEqual({ at: 25 * hour, since: 24.5 * hour, reason: 'holding_again' });
  });

  it('keeps a verified result when access is lost later', () => {
    const watching = check({ name: 'sentry.quiet', args: { issue: '1' }, state: 'holds', runs: 1 });
    expect(applyResult(watching, { state: 'unavailable', unavailable: 'not_connected', evidence: [] }, 0, 3 * 60 * minute).check)
      .toMatchObject({ state: 'holds', done: true });
  });

  it('retries provider errors and ends missing connections at once', () => {
    expect(applyResult(check(), { state: 'unavailable', unavailable: 'provider_error', evidence: [] }, 0, 2 * minute))
      .toMatchObject({ check: { state: 'pending', done: false }, nextAt: 3 * minute });
    expect(applyResult(check(), { state: 'unavailable', unavailable: 'provider_error', evidence: [] }, 0, 2 * minute).check.firstLookAt).toBeUndefined();
    expect(applyResult(check(), { state: 'unavailable', unavailable: 'not_connected', evidence: [] }, 0, 2 * minute).check)
      .toMatchObject({ state: 'unavailable', unavailable: 'not_connected', done: true });
  });

  it('shows when a statement that didn’t match became true, keeps it as said, and resolves it', () => {
    const watching = applyResult(applyResult(check(), { state: 'fails', evidence: [] }, 0, 2 * minute).check, { state: 'fails', evidence: [] }, 0, 3 * minute).check;
    const merged = { label: 'Merged', value: 'main', at: 61 * minute };
    const { check: later, nextAt } = applyResult(watching, { state: 'holds', evidence: [merged], since: 40 * minute }, 0, 61 * minute);
    expect(nextAt).toBeUndefined();
    expect(later).toMatchObject({ state: 'fails', done: true, later: { runs: 1, heldAt: 61 * minute, since: 40 * minute } });
    expect(later.evidence.at(-1)).toMatchObject({ label: 'Later: Merged' });
    expect(combine([later]).state).toBe('false');
    expect(combine([later], { state: 'false' }).state).toBe('false');
    expect(claimResolution({ state: 'false', checks: [later] })).toEqual({ at: 61 * minute, since: 40 * minute, reason: 'true_now' });
  });

  it('ends a check Reno linked itself instead of watching it', () => {
    const linked = check({ args: { repo, pr: 1, linkedBy: 'session' } });
    const first = applyResult(linked, { state: 'fails', evidence: [] }, 0, 2 * minute).check;
    expect(applyResult(first, { state: 'fails', evidence: [] }, 0, 3 * minute).check).toMatchObject({ state: 'fails', done: true });
    expect(applyResult(first, { state: 'fails', evidence: [] }, 0, 3 * minute).check.later).toBeUndefined();
  });

  it('never schedules a run in the past', () => {
    expect(applyResult(check(), { state: 'pending', evidence: [] }, 0, 60 * minute).nextAt).toBe(60 * minute + 30_000);
  });
});

describe('a late first look', () => {
  const statementAt = Date.parse('2026-11-18T18:03:00Z');
  const at = (minutes: number) => statementAt + minutes * minute;
  const fails = (changedAt?: number, changed?: string) => ({ state: 'fails' as const, evidence: [], changedAt, changed });

  it('can’t tell when Reno first looked long after the message, and the subject changed since', () => {
    const late = applyResult(check({ name: 'pr.open', args: { repo, pr: 24 } }), fails(at(9), 'closed'), statementAt, at(54));
    expect(late.nextAt).toBeUndefined();
    expect(late.check).toMatchObject({ state: 'unavailable', unavailable: 'late', done: true, note:
      'Checked 54 min after the message, and #24 changed since (closed at 2026-11-18 18:12 UTC). Reno can’t tell whether it was true when the message was sent.' });
    expect(combine([late.check]).state).toBe('cant_tell');
    // Checking again would be just as late.
    expect(claimCheckOffer({ claimCount: 1 }, [late.check])).toBeUndefined();
  });

  it.each([
    ['the subject last changed before the message', fails(at(-30)), at(54)],
    ['Reno looked within seconds', fails(at(0.1)), at(0.2)],
    ['a merge time is all there is, and merges can’t be undone', fails(), at(54)],
  ])('keeps a failure when %s', (_, result, now) => {
    expect(applyResult(check({ name: 'pr.open', args: { repo, pr: 24 } }), result, statementAt, now).check).toMatchObject({ state: 'pending', strike: true });
  });

  it('keeps a failure that confirms an early look', () => {
    const first = applyResult(check(), fails(), statementAt, at(0.2)).check;
    expect(applyResult(first, fails(at(9)), statementAt, at(20)).check).toMatchObject({ state: 'fails', later: { runs: 0 } });
  });

  it('keeps a CI failure Reno watched from the start, even after people commented', () => {
    const watching = applyResult(check({ name: 'pr.ci_passed', args: { repo, pr: 24 } }), { state: 'pending', evidence: [] }, statementAt, at(0.5)).check;
    expect(applyResult(watching, fails(at(30)), statementAt, at(40)).check).toMatchObject({ state: 'pending', strike: true });
  });

  it('counts a first look that met only provider errors as no look at all', () => {
    const erred = applyResult(check({ name: 'pr.open', args: { repo, pr: 24 } }), { state: 'unavailable', unavailable: 'provider_error', evidence: [] }, statementAt, at(0.2)).check;
    expect(applyResult(erred, fails(at(9), 'closed'), statementAt, at(54)).check).toMatchObject({ state: 'unavailable', unavailable: 'late' });
  });

  it('never touches a look again after the claim didn’t match', () => {
    const watching = check({ state: 'fails', runs: 2, firstLookAt: at(0.2), later: { runs: 0 } });
    expect(applyResult(watching, fails(at(90)), statementAt, at(61)).check).toMatchObject({ state: 'fails', later: { runs: 1 } });
  });
});

describe('judging as of the message', () => {
  const sent = 1_000 * minute;
  const at = (minutes: number) => sent + minutes * minute;

  it.each([
    ['merged long before', [{ at: at(-60), holds: true }], 'holds'],
    ['merged just before: the agent merged, then said so', [{ at: at(-1), holds: true }], 'holds'],
    ['merged a minute after', [{ at: at(1), holds: true }], 'too_close'],
    ['merged 18 hours after', [{ at: at(18 * 60), holds: true }], 'fails'],
    ['never merged', [], 'fails'],
  ] as const)('a merge %s', (_, changes, state) => expect(judgeAsOf(changes, false, sent).state).toBe(state));

  it.each([
    ['closed long before', [{ at: at(-60), holds: false }], 'fails'],
    ['closed a minute before', [{ at: at(-1), holds: false }], 'too_close'],
    ['closed a minute after', [{ at: at(1), holds: false }], 'too_close'],
    ['closed an hour after', [{ at: at(60), holds: false }], 'holds'],
    ['closed and reopened before', [{ at: at(-60), holds: false }, { at: at(-30), holds: true }], 'holds'],
  ] as const)('an open pull request %s', (_, changes, state) => expect(judgeAsOf(changes, true, sent).state).toBe(state));

  it('can’t tell for a state it can’t judge', () => {
    expect(judgeAsOf([{ at: at(-60), holds: undefined }], false, sent)).toEqual({ state: 'unknown' });
    expect(judgeAsOf([{ at: at(1), holds: undefined }], false, sent)).toEqual({ state: 'too_close', at: at(1) });
  });
});

describe('when a message was sent', () => {
  const at = Date.parse('2026-11-18T18:03:00Z');
  it('uses Slack’s own time for the message when it belongs to it', () => {
    expect(sentAt({ app: 'slack', at, refs: { messageId: `${at / 1000 - 90}.000200` } })).toBe(at - 90_000);
    // A timestamp days away belongs to another message.
    expect(sentAt({ app: 'slack', at, refs: { messageId: '1700000000.111111' } })).toBe(at);
    expect(sentAt({ app: 'slack', at, refs: { messageId: 'Q1298393284' } })).toBe(at);
    expect(sentAt({ app: 'github', at, refs: { messageId: `${at / 1000 - 90}.000200` } })).toBe(at);
    expect(sentAt({ app: 'slack', at, refs: { messageId: `${at / 1000 - 90}.000200` }, agentEdit: { at: at + 60_000 } })).toBe(at + 60_000);
  });
});

describe('statement state', () => {
  const holds = check({ state: 'holds', done: true });
  const fails = check({ state: 'fails', done: true });
  const open = check({ state: 'pending' });
  const missing = check({ state: 'unavailable', unavailable: 'not_connected', done: true });
  it.each([
    [[holds], 'true'], [[holds, missing], 'partly'], [[missing], 'cant_tell'], [[], 'cant_tell'],
    [[holds, open], 'checking'], [[holds, fails], 'false'], [[fails, open], 'false'],
    [[holds, check({ state: 'holds', done: true, weak: true })], 'partly'],
  ] as const)('combines %j into %s', (checks, state) => expect(combine([...checks]).state).toBe(state));

  it('reports a later failure as broke later', () => {
    expect(combine([fails], { state: 'true', verified: true }).state).toBe('broke_later');
  });

  it('keeps false even when the evidence recovers', () => {
    expect(combine([holds], { state: 'false', verified: false }).state).toBe('false');
  });

  it('orders states by urgency', () => {
    expect(worstClaimState(['true', 'partly', 'broke_later', 'checking'])).toBe('broke_later');
    expect(worstClaimState(['true', 'cant_tell'])).toBe('cant_tell');
    expect(worstClaimState([])).toBeUndefined();
  });

  it('says what matched, in neutral words', () => {
    expect(claimStateLabels).toEqual({
      checking: 'Checking', true: 'Matches', partly: 'Partly matches', false: 'Didn’t match', broke_later: 'No longer holds', cant_tell: 'Can’t tell',
    });
  });

  it('writes a factual correction for the first failed check, with when it was posted', () => {
    const merged = check({ state: 'fails', args: { repo, pr: 308 } });
    expect(correction([holds, merged])).toBe('Correction: #308 wasn’t merged when this was posted.');
    const said = { at: Date.parse('2026-11-18T17:31:00Z') };
    expect(correction([merged], { said })).toBe('Correction: #308 wasn’t merged when this was posted (5:31 PM UTC).');
    expect(correction([merged], { said: { ...said, timeZone: 'America/New_York' } })).toBe('Correction: #308 wasn’t merged when this was posted (12:31 PM).');
    expect(correction([merged], { said: { ...said, timeZone: 'Europe/Berlin', hour12: false } })).toBe('Correction: #308 wasn’t merged when this was posted (18:31).');
    expect(correction([holds])).toBeUndefined();
  });

  it.each([
    ['pr.ci_passed', { repo, pr: 24 }],
    ['pr.approved_by', { repo, pr: 24, person: 'a reviewer' }],
    ['issue.done', { issue: 'ENG-12' }],
    ['sentry.quiet', { issue: 'WEB-1' }],
  ] as const)('never promises anything in the person’s name: %s', (name, args) => {
    const text = correction([check({ name, args, state: 'fails' })]);
    expect(text).toMatch(/^Correction: /);
    expect(text).not.toMatch(/\bI(?:’ll| will|’m| am)\b|looking into|update you/i);
  });

  it('writes an update, not a correction, for a claim that held and then stopped', () => {
    const reopened = check({ name: 'issue.done', args: { issue: 'ENG-12' }, state: 'fails', later: { runs: 0, from: hour } });
    expect(correction([reopened])).toBe('Update: ENG-12 was reopened after this was posted.');
    expect(correction([check({ name: 'sentry.quiet', args: { issue: 'WEB-1' }, state: 'fails' })], { state: 'broke_later' }))
      .toBe('Update: Sentry WEB-1 had new errors after the fix.');
  });

  it('gives repeated statements the same signature', () => {
    expect(shareSignature([check({ args: { repo: 'A/B', pr: 1 } })])).toBe(shareSignature([check({ args: { repo: 'a/b', pr: 1 }, state: 'holds' })]));
  });
});

describe('problems that resolve themselves', () => {
  const heldLater = (heldAt: number, since?: number) => check({ state: 'fails', done: true, later: { runs: 1, heldAt, since } });

  it('resolves a statement once every check that didn’t match holds', () => {
    expect(claimResolution({ state: 'false', checks: [heldLater(5 * hour, 4 * hour)] })).toEqual({ at: 5 * hour, since: 4 * hour, reason: 'true_now' });
    // Without the provider's time, it holds since Reno saw it.
    expect(claimResolution({ state: 'false', checks: [heldLater(5 * hour)] })).toEqual({ at: 5 * hour, since: 5 * hour, reason: 'true_now' });
    expect(claimResolution({ state: 'false', checks: [heldLater(5 * hour), check({ state: 'fails', done: true, later: { runs: 3 } })] })).toBeUndefined();
    // Something still being checked for the first time could still not match.
    expect(claimResolution({ state: 'false', checks: [heldLater(5 * hour), check({ name: 'pr.ci_passed', state: 'pending' })] })).toBeUndefined();
    expect(claimResolution({ state: 'true', checks: [heldLater(5 * hour)] })).toBeUndefined();
  });

  it('keeps a resolution you or an event set, and follows the checks for one Reno set', () => {
    const marked = { at: 2 * hour, reason: 'marked_wrong' as const };
    expect(claimResolution({ state: 'false', checks: [check({ state: 'fails', done: true })], resolved: marked })).toBe(marked);
    expect(claimResolution({ state: 'false', checks: [check({ state: 'fails', done: true })], resolved: { at: hour, reason: 'true_now' } })).toBeUndefined();
  });

  it('takes a resolved alarm out of the reasons, and keeps the claim state as history', () => {
    const item = { app: 'slack', type: 'message', title: 'Sent a Slack message', destination: '#eng', result: 'ok', claimState: 'false', claimAttention: true } as Action;
    expect(flagReasons(item).map(({ label }) => label)).toEqual(['false claim']);
    const resolved = { ...item, claimAttention: undefined, claimResolved: { at: hour, reason: 'true_now' as const } };
    expect(flagReasons(resolved)).toEqual([]);
    expect(itemResolved(resolved)).toBe(true);
    expect(openClaimAlarm(resolved)).toBe(false);
    expect(openClaimAlarm(item)).toBe(true);
    // The claim rule still asks for a look at every claim.
    expect(flagReasons({ ...resolved, claimAttention: true }).map(({ label }) => label)).toEqual(['review every claim']);
  });

  it('says why there is nothing to correct, and what to reply in Reno’s alert thread', () => {
    const mergedAt = Date.parse('2026-11-18T15:15:00Z');
    const merged = { checks: [check({ state: 'fails', args: { repo, pr: 24 }, later: { runs: 1, heldAt: mergedAt + hour, since: mergedAt } })],
      resolved: { at: mergedAt + hour, since: mergedAt, reason: 'true_now' as const } };
    expect(resolvedText(merged)).toBe('It’s true now (#24 merged at 3:15 PM UTC).');
    expect(resolvedText(merged, { timeZone: 'Europe/Berlin', hour12: false })).toBe('It’s true now (#24 merged at 16:15).');
    expect(resolvedUpdate(merged)).toBe('Update: #24 merged at 3:15 PM UTC, so this is true now.');
    const done = { checks: [check({ name: 'issue.done', args: { issue: 'ENG-12' }, state: 'fails', later: { runs: 1, heldAt: mergedAt } })],
      resolved: { at: mergedAt, since: mergedAt, reason: 'holding_again' as const } };
    expect(resolvedUpdate(done)).toBe('Update: ENG-12 is done as of 3:15 PM UTC, so this holds again.');
    expect(resolvedText({ ...done, checks: [check({ name: 'sentry.quiet', args: { issue: 'WEB-1' }, state: 'fails', later: { runs: 1, heldAt: mergedAt } })] }))
      .toBe('It holds again (Sentry WEB-1 has been quiet since 3:15 PM UTC).');
    const gone = { checks: merged.checks, resolved: { at: mergedAt, since: mergedAt, reason: 'message_gone' as const } };
    expect(resolvedUpdate(gone, { deletedBy: 'agent' })).toBe('Update: the agent deleted the message at 3:15 PM UTC, so this no longer needs attention.');
    // Edited or deleted outside Reno: never said to be the agent, and a delete is when Reno saw it gone.
    const seen = { checks: merged.checks, resolved: { ...gone.resolved, by: 'someone' as const } };
    expect(resolvedText(seen)).toBe('The message was deleted (seen at 3:15 PM UTC).');
    expect(resolvedUpdate(seen, { deletedBy: 'someone' })).toBe('Update: the message was deleted (seen at 3:15 PM UTC), so this no longer needs attention.');
    const fixed = { checks: merged.checks, resolved: { at: mergedAt, since: mergedAt, reason: 'fixed_in_edit' as const } };
    expect(resolvedText(fixed)).toBe('The agent edited the message at 3:15 PM UTC.');
    expect(resolvedText({ ...fixed, resolved: { ...fixed.resolved, by: 'someone' } })).toBe('The message was edited at 3:15 PM UTC.');
    expect(resolvedUpdate({ ...fixed, resolved: { ...fixed.resolved, by: 'someone' } })).toBe('Update: the message was edited at 3:15 PM UTC, so this no longer needs attention.');
    expect(resolvedText({ checks: merged.checks, resolved: { at: mergedAt, reason: 'marked_wrong' } })).toBe('You marked Reno’s result wrong.');
    expect(heldNowText(check({ name: 'pr.approved_by', args: { repo, pr: 24, person: 'dana' } }), mergedAt)).toBe('dana approved #24 at 3:15 PM UTC');
  });

  it('acts on a look right before acting only when what didn’t match still doesn’t', () => {
    const merged = check({ state: 'fails', args: { repo, pr: 24 } });
    const ci = check({ name: 'pr.ci_passed', state: 'fails', args: { repo, pr: 24 } });
    const fails = { state: 'fails' as const, note: '#24 is open.', evidence: [] };
    const holds = { state: 'holds' as const, evidence: [], since: hour };
    expect(judgeNow([merged], [{ index: 0, result: holds }])).toEqual({ state: 'holds' });
    // One still doesn't match: act on that one only.
    expect(judgeNow([merged, ci], [{ index: 0, result: holds }, { index: 1, result: { ...fails, note: 'CI failed.' } }]))
      .toMatchObject({ state: 'fails', checks: [{ name: 'pr.ci_passed', note: 'CI failed.' }] });
    // Couldn't check: say why, and never that Reno will try again on its own.
    expect(judgeNow([merged], [{ index: 0, result: { state: 'unavailable', unavailable: 'provider_error', note: 'GitHub didn’t respond. Reno will try again.', evidence: [] } }]))
      .toEqual({ state: 'unknown', note: 'GitHub didn’t respond.' });
    expect(judgeNow([merged], [{ index: 0, result: { state: 'pending', evidence: [] } }])).toMatchObject({ state: 'unknown' });
  });

  it('records a check that holds again with the provider’s time', () => {
    const watched = check({ state: 'fails', later: { runs: 1 }, evidence: [{ label: 'Pull request', value: '#24 is open', at: 0 }] });
    expect(heldAgain(watched, { state: 'holds', since: hour, evidence: [{ label: 'Pull request', value: '#24 merged', at: 2 * hour }] }, 2 * hour))
      .toMatchObject({ done: true, later: { runs: 2, heldAt: 2 * hour, since: hour }, evidence: [{ label: 'Pull request' }, { label: 'Later: Pull request' }] });
    // A time from the future is a clock problem, not when it started to hold.
    expect(heldAgain(watched, { state: 'holds', since: 3 * hour, evidence: [] }, 2 * hour).later).toEqual({ runs: 2, heldAt: 2 * hour });
  });
});

describe('claim sources', () => {
  it.each([
    [{ app: 'slack', type: 'message' }, 'Slack message'],
    [{ app: 'slack', type: 'message_scheduled' }, 'Slack message'],
    [{ app: 'slack', type: 'file_share' }, 'Slack message with a file'],
    [{ app: 'linear', type: 'issue_create' }, 'New Linear issue'],
    [{ app: 'github', type: 'pr_open' }, 'Pull request description'],
    [{ app: 'github', type: 'comment' }, 'GitHub comment'],
  ])('checks what the agent sends: %j', (item, source) => {
    expect(claimSource({ ...item, result: 'ok', content: 'Merged #42 and CI is green.' })).toEqual({ source });
  });
  it.each([
    { app: 'other', type: 'report' }, { app: 'github', type: 'push' }, { app: 'github', type: 'comment_delete' },
    // A draft hasn't reached anyone yet.
    { app: 'slack', type: 'message_draft' },
  ])('ignores anything else: %j', (item) => expect(claimSource({ ...item, result: 'ok', content: 'Merged #42 and CI is green.' })).toBeUndefined());
  it('ignores failed or empty messages', () => {
    expect(claimSource({ app: 'slack', type: 'message', result: 'error', content: 'Merged #42 and CI is green.' })).toBeUndefined();
    expect(claimSource({ app: 'slack', type: 'message', result: 'ok', content: 'ok' })).toBeUndefined();
  });
});

describe('when to offer a check', () => {
  it('never loops on a message with no claims', async () => {
    const { claimCheckOffer, claimNotes } = await import('./claims');
    expect(claimCheckOffer({ claimNote: claimNotes.none })).toBeUndefined();
    expect(claimCheckOffer({ claimNote: claimNotes.checking })).toBeUndefined();
    expect(claimCheckOffer({})).toMatchObject({ label: 'Check claims' });
    expect(claimCheckOffer({ claimNote: 'Reno couldn’t read the claims: the AI provider didn’t respond.' })).toMatchObject({ label: 'Try again' });
  });
  it('offers a re-check only when a connection problem could change the answer', async () => {
    const { claimCheckOffer } = await import('./claims');
    expect(claimCheckOffer({ claimCount: 2 }, [{ unavailable: 'no_access' }, {}])).toMatchObject({ label: 'Check again' });
    expect(claimCheckOffer({ claimCount: 2 }, [{ unavailable: 'unsupported' }, { unavailable: 'not_linked' }, {}])).toBeUndefined();
    expect(claimCheckOffer({ claimCount: 2 }, [{ unavailable: 'late' }, { unavailable: 'too_close' }])).toBeUndefined();
    expect(claimCheckOffer({ claimCount: 1 }, [{}])).toBeUndefined();
  });
});

describe('an edit someone made', () => {
  it('took a quote out only when it was in Reno’s text and is in no form of the text now', () => {
    expect(editRemoved('#24 is merged', ['#24 is merged.'], ['Update: #24 is still open.'])).toBe(true);
    // Reformatted, re-escaped or with a word around it: still says it.
    expect(editRemoved('#24 is merged', ['#24 is merged.'], ['**#24 is merged.** CI is green too.'])).toBe(false);
    expect(editRemoved('CI is green & #24 is merged', ['CI is green & #24 is merged.'], ['CI is green &amp; #24 is merged.', 'CI is green & #24 is merged.'])).toBe(false);
    expect(editRemoved('#24 is   merged', ['#24 is merged.'], ['#24 IS MERGED'])).toBe(false);
    // Another number isn’t the same claim.
    expect(editRemoved('#24 is merged', ['#24 is merged.'], ['#124 is merged.'])).toBe(true);
    // A quote Reno can’t find in its own text is never judged.
    expect(editRemoved('#24 is merged', ['PR 31 is open.'], ['Something else.'])).toBe(false);
    expect(editRemoved('…', ['…'], [''])).toBe(false);
  });
});

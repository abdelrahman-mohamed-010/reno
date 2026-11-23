import { describe, expect, it } from 'vitest';
import {
  applyResult, claimCheckOffer, claimSource, combine, correction, groundStatements, shareSignature, textReferences, worstClaimState,
  type ClaimCheck, type ClaimContext,
} from './claims';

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

  it('checks every statement in the worked example', () => {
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
    expect(result[2].checks.map(({ name }) => name)).toEqual(['pr.links_issue', 'pr.diff_contains']);
    expect(result[3].checks[0].args).toMatchObject({ person: 'Sam Rivera', pr: 310 });
    expect(result[4].checks[0]).toMatchObject({ state: 'unavailable', unavailable: 'unsupported', done: true });
  });

  it.each([
    ['a quote that is not in the text', statement('#312 is merged', [{ name: 'pr.merged', pr: 312 }])],
    ['a PR number that is not in the text', statement('#308 is merged', [{ name: 'pr.merged', pr: 999 }])],
    ['a person who is not named', statement('#310 and #311 are on you for review', [{ name: 'pr.review_requested', pr: 310, person: 'Alice' }])],
    ['an issue that is not named', statement('Export carries the list\'s order total (ENG-1387)', [{ name: 'pr.links_issue', pr: 310, issue: 'ENG-9999' }])],
    ['a term that is not in the text', statement('Report reads orders_paid', [{ name: 'pr.diff_contains', pr: 311, terms: ['secret_field'] }])],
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
    ['a file count the message gives', '12 files changed in #42.', [{ name: 'pr.files_count', pr: 42, count: 12 }], { ...web, count: 12 }],
    ['a draft', '#42 is a draft.', [{ name: 'pr.draft', pr: 42 }], web],
    ['an issue state the statement names', 'ENG-40 is in review.', [{ name: 'issue.state', issue: 'ENG-40', state: 'in review' }], { issue: 'ENG-40', state: 'in review' }],
    ['a commit and file the message names', 'README.md is updated in a1b2c3d.', [{ name: 'commit.touches', commit: 'a1b2c3d', path: 'README.md' }],
      { repo: 'acme/web', commit: 'a1b2c3d', path: 'README.md' }],
    ['a commit merged into the pull request', 'Staging is merged into #42 (9f8e7d6c5).', [{ name: 'branch.contains', pr: 42, base: '9f8e7d6c5' }], { ...web, base: '9f8e7d6c5' }],
    ['where the agent posted', 'I posted the summary on ENG-40.', [{ name: 'reno.posted', where: 'ENG-40', app: 'linear' }], { where: 'ENG-40', app: 'linear' }],
  ])('keeps %s', (_, text, checks, args) => {
    const quote = text.slice(0, -1);
    expect(ground(text, [statement(quote, checks)])[0].checks[0]).toMatchObject({ state: 'pending', args });
  });

  it.each([
    ['a file count the message never gives', '12 files changed in #42.', [{ name: 'pr.files_count', pr: 42, count: 13 }]],
    ['an issue state the statement never names', 'ENG-40 is in review.', [{ name: 'issue.state', issue: 'ENG-40', state: 'done' }]],
    ['a commit that is not in the text', 'README.md is updated.', [{ name: 'commit.touches', commit: 'a1b2c3d', path: 'README.md' }]],
    ['a place the agent never named', 'I posted the summary on ENG-40.', [{ name: 'reno.posted', where: 'ENG-41' }]],
  ])('drops %s', (_, text, checks) => expect(ground(text, [statement(text.slice(0, -1), checks)])).toEqual([]));

  it('reads code on a branch with the literal terms the message wrote', () => {
    const text = 'CheckoutForm.tsx:125 asks for status=active on staging.';
    const [result] = ground(text, [statement(text.slice(0, -1), [
      { name: 'repo.file_contains', path: 'CheckoutForm.tsx:125', ref: 'staging', terms: ['status=active', 'status=paused'] },
    ])]);
    expect(result.checks[0]).toMatchObject({ state: 'pending', args: { repo: 'acme/web', path: 'CheckoutForm.tsx', ref: 'staging', terms: ['status=active'] } });
  });
});

const check = (fields: Partial<ClaimCheck> = {}): ClaimCheck =>
  ({ name: 'pr.merged', args: { repo, pr: 1 }, state: 'pending', evidence: [], runs: 0, done: false, ...fields });
const minute = 60_000;

describe('check runs', () => {
  it('confirms a failure on the next run before it counts', () => {
    const first = applyResult(check(), { state: 'fails', evidence: [] }, 0, 2 * minute);
    expect(first.check).toMatchObject({ state: 'pending', strike: true, done: false });
    expect(first.nextAt).toBe(3 * minute);
    const second = applyResult(first.check, { state: 'fails', evidence: [] }, 0, 3 * minute);
    expect(second).toMatchObject({ check: { state: 'fails', done: false, later: { runs: 0 } }, nextAt: 60 * minute });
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

  it('keeps watching an issue after it holds, and catches a reopen', () => {
    let result = applyResult(check({ name: 'issue.done', args: { issue: 'ENG-1' } }), { state: 'holds', evidence: [] }, 0, 2 * minute);
    expect(result).toMatchObject({ check: { state: 'holds', done: false }, nextAt: 3 * minute });
    result = applyResult(result.check, { state: 'fails', evidence: [] }, 0, 10 * minute);
    expect(result.check).toMatchObject({ state: 'holds', strike: true, done: false });
    result = applyResult(result.check, { state: 'fails', evidence: [] }, 0, 24 * 60 * minute);
    expect(result.check).toMatchObject({ state: 'fails', done: true });
  });

  it('keeps a verified result when access is lost later', () => {
    const watching = check({ name: 'sentry.quiet', args: { issue: '1' }, state: 'holds', runs: 1 });
    expect(applyResult(watching, { state: 'unavailable', unavailable: 'not_connected', evidence: [] }, 0, 3 * 60 * minute).check)
      .toMatchObject({ state: 'holds', done: true });
  });

  it('retries provider errors and ends missing connections at once', () => {
    expect(applyResult(check(), { state: 'unavailable', unavailable: 'provider_error', evidence: [] }, 0, 2 * minute))
      .toMatchObject({ check: { state: 'pending', done: false }, nextAt: 3 * minute });
    expect(applyResult(check(), { state: 'unavailable', unavailable: 'not_connected', evidence: [] }, 0, 2 * minute).check)
      .toMatchObject({ state: 'unavailable', unavailable: 'not_connected', done: true });
  });

  it('shows when a False statement became true, and keeps it False', () => {
    const watching = applyResult(applyResult(check(), { state: 'fails', evidence: [] }, 0, 2 * minute).check, { state: 'fails', evidence: [] }, 0, 3 * minute).check;
    const merged = { label: 'Merged', value: 'main', at: 61 * minute };
    const { check: later, nextAt } = applyResult(watching, { state: 'holds', evidence: [merged] }, 0, 61 * minute);
    expect(nextAt).toBeUndefined();
    expect(later).toMatchObject({ state: 'fails', done: true, later: { runs: 1, heldAt: 61 * minute } });
    expect(later.evidence.at(-1)).toMatchObject({ label: 'Later: Merged' });
    expect(combine([later]).state).toBe('false');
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

  it('writes a correction for the first failed check', () => {
    expect(correction([holds, check({ state: 'fails', args: { repo, pr: 308 } })])).toBe('Correction: #308 isn’t merged yet. I’ll update you when it is.');
    expect(correction([holds])).toBeUndefined();
  });

  it('gives repeated statements the same signature', () => {
    expect(shareSignature([check({ args: { repo: 'A/B', pr: 1 } })])).toBe(shareSignature([check({ args: { repo: 'a/b', pr: 1 }, state: 'holds' })]));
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

describe('diff search terms', () => {
  it('keeps only code identifiers, so a different way of writing a value never raises a false alarm', async () => {
    const { codeIdentifiers } = await import('./claims');
    expect(codeIdentifiers('order_total=sql')).toEqual(['order_total']);
    expect(codeIdentifiers('orders_refunded')).toEqual(['orders_refunded']);
    expect(codeIdentifiers('ReportFooter')).toEqual(['ReportFooter']);
    expect(codeIdentifiers('ONBOARDING_PILOT_COMPANY_IDS=all')).toEqual(['ONBOARDING_PILOT_COMPANY_IDS']);
    expect(codeIdentifiers('the export')).toEqual([]);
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
    expect(claimCheckOffer({ claimCount: 1 }, [{}])).toBeUndefined();
  });
});

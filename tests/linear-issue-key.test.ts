import { describe, expect, it } from 'vitest';
import { commentLocation, commentTarget, linearCommentLocation, linearIssueKeyFromUrl } from '../packages/core/comments';
import { undoPlan } from '../packages/core/undo';
import type { Refs } from '../packages/core/capture-schema';

describe('Linear issue keys from a link', () => {
  it.each([
    ['https://linear.app/acme/issue/ENG-12/checkout-retries-only-run-for-saved-carts', 'ENG-12'],
    ['https://linear.app/acme/issue/eng-12', 'ENG-12'],
    ['https://linear.app/acme/issue/ENG-12/', 'ENG-12'],
    ['https://linear.app/acme/issue/ENG-12/fix-login?view=board', 'ENG-12'],
    ['https://linear.app/acme/issue/ENG-12/fix-login#comment-bab2bab2', 'ENG-12'],
    ['https://linear.app/acme/issue/A1-7', 'A1-7'],
  ])('reads the key from %s', (url, key) => expect(linearIssueKeyFromUrl(url)).toBe(key));

  it.each([
    undefined, '', 'ENG-12', 'http://linear.app/acme/issue/ENG-12', 'https://linear.app.example.com/acme/issue/ENG-12',
    'https://linear.app:8443/acme/issue/ENG-12', 'https://linear.app/acme/issue/1ENG-12', 'https://linear.app/acme/issue/ENG-12/a/b',
    'https://linear.app/acme/project/checkout-0123456789ab', 'https://linear.app/acme/review/fix-login-0123456789ab',
    'https://github.com/acme/web/issues/12',
  ])('reads no key from %s', (url) => expect(linearIssueKeyFromUrl(url)).toBeUndefined());

  it('still reads comment links exactly as before', () => {
    const url = 'https://linear.app/acme/issue/ENG-12/fix-login?ref=fixture#comment-bab2bab2';
    expect(linearCommentLocation(url)).toEqual({
      url: 'https://linear.app/acme/issue/ENG-12/fix-login#comment-bab2bab2', parentUrl: 'https://linear.app/acme/issue/ENG-12/fix-login',
      issue: 'ENG-12', id: 'bab2bab2',
    });
    expect(linearCommentLocation('https://linear.app/acme/issue/ENG-12/fix-login#activity')).toEqual({
      url: 'https://linear.app/acme/issue/ENG-12/fix-login', parentUrl: 'https://linear.app/acme/issue/ENG-12/fix-login', issue: 'ENG-12', id: undefined,
    });
    expect(commentLocation({ app: 'linear', refs: { url } })).toEqual({
      url: 'https://linear.app/acme/issue/ENG-12/fix-login#comment-bab2bab2', parentUrl: 'https://linear.app/acme/issue/ENG-12/fix-login',
      direct: true, id: 'bab2bab2',
    });
    expect(commentTarget({ app: 'linear', refs: { url } })).toEqual({ app: 'linear', id: undefined, hash: 'bab2bab2', issue: 'ENG-12' });
  });
});

describe('Undo for a Linear issue the agent created', () => {
  const created = (refs: Refs) => undoPlan({ app: 'linear', type: 'issue_create', result: 'ok', destination: 'Checkout retries', refs });

  it('finds an issue stored before the collector read keys from links', () => {
    expect(created({ created: true, url: 'https://linear.app/acme/issue/ENG-12/checkout-retries' })).toEqual({
      ok: true, provider: 'linear', kind: 'linear_issue', label: 'Delete issue', done: 'Moved to Linear’s trash', issue: 'ENG-12',
      confirm: 'Move ENG-12 to Linear’s trash? You can restore it from the trash in Linear.',
    });
  });

  it('prefers the key Reno captured, and refuses when it has neither', () => {
    expect(created({ issue: 'eng-1463', url: 'https://linear.app/acme/issue/ENG-12/x' })).toMatchObject({ ok: true, issue: 'ENG-1463' });
    expect(created({ issue: '7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f', url: 'https://linear.app/acme/issue/ENG-12/x' })).toMatchObject({ ok: true, issue: 'ENG-12' });
    expect(created({})).toEqual({ ok: false, reason: 'Reno didn’t capture the new issue’s ID. Delete it in Linear.' });
    expect(created({ url: 'https://linear.app/acme/project/checkout-0123456789ab' })).toMatchObject({ ok: false });
  });

  it('leaves comment Undo as it was', () => {
    expect(undoPlan({ app: 'linear', type: 'save_comment', result: 'ok', destination: 'ENG-12',
      refs: { issue: 'ENG-12', url: 'https://linear.app/acme/issue/ENG-12/fix-login#comment-bab2bab2' } }))
      .toMatchObject({ ok: true, kind: 'linear_comment', confirm: expect.stringContaining('on ENG-12') });
    expect(undoPlan({ app: 'linear', type: 'save_comment', result: 'ok', destination: 'ENG-12',
      refs: { url: 'https://linear.app/acme/issue/ENG-12/fix-login' } })).toMatchObject({ ok: false });
  });
});

import { describe, expect, it } from 'vitest';
import {
  applyRedactionRules, clean, compileRedactionRule, maxRedactionPatternLength, redact, validateRedactionRule,
  type RedactionRule,
} from './index';

describe('a workspace’s own secret formats', () => {
  it('accepts a prefix or exact text, and refuses what would hide ordinary words or can’t be a key', () => {
    expect(validateRedactionRule({ pattern: 'abc', mode: 'prefix' })).toContain('at least 4');
    expect(validateRedactionRule({ pattern: 'x'.repeat(maxRedactionPatternLength + 1), mode: 'exact' })).toContain('or fewer');
    expect(validateRedactionRule({ pattern: 'acme_', mode: 'prefix', label: 'a'.repeat(61) })).toContain('60 characters');
    expect(validateRedactionRule({ pattern: 'acme live', mode: 'exact' })).toContain('spaces');
    // Regular expressions were dropped: a bad one could hang capture.
    expect(validateRedactionRule({ pattern: '(a+)+', mode: 'regex' as never })).toContain('Starts with or Exact');

    expect(validateRedactionRule({ pattern: 'acme_live_', mode: 'prefix', label: 'Acme key' })).toBeNull();
    expect(validateRedactionRule({ pattern: 'internal.acme.corp', mode: 'exact' })).toBeNull();
  });

  it('hides a prefix with the token after it, and exact text in any case, as plain text (no pattern syntax)', () => {
    const rules: RedactionRule[] = [
      { pattern: 'acme_live_', mode: 'prefix' },
      { pattern: 'internal.acme.corp', mode: 'exact' },
      { pattern: 'a+b.', mode: 'exact' },
    ];
    const input = 'Called https://INTERNAL.ACME.CORP/api with acme_live_9xK2_pQ8-1 and a+b. but not aab!';
    expect(applyRedactionRules(input, rules)).toBe('Called https://[redacted]/api with [redacted] and [redacted] but not aab!');
  });

  it('runs in linear time on long hostile input', () => {
    const rules: RedactionRule[] = [{ pattern: 'aaaa', mode: 'prefix' }, { pattern: 'aaaab', mode: 'exact' }];
    const started = performance.now();
    applyRedactionRules('a'.repeat(200_000), rules);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it('works with redact() and clean(), next to the built-in formats', () => {
    const rules: RedactionRule[] = [{ pattern: 'acme_sec_', mode: 'prefix' }];
    const redacted = redact('Auth: Bearer supersecretvalue12345 and custom acme_sec_8811aaBB', rules);
    expect(redacted).not.toContain('supersecretvalue12345');
    expect(redacted).not.toContain('acme_sec_8811aaBB');

    const cleaned = clean({ note: 'Sent acme_sec_hello123', nested: ['keep', 'acme_sec_xyz'] }, rules);
    expect(cleaned).toEqual({ note: 'Sent [redacted]', nested: ['keep', '[redacted]'] });
  });

  it('skips a rule it can’t use instead of throwing', () => {
    expect(compileRedactionRule({ pattern: 'ab', mode: 'prefix' })).toBeNull();
    expect(applyRedactionRules('safe text', [{ pattern: 'ab', mode: 'prefix' }])).toBe('safe text');
  });
});

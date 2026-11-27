import { describe, expect, it } from 'vitest';
import { findSecrets, postedSecret, redact, secretText } from './index';

// Made-up keys in each service's format. None of them is real.
const base62 = (length: number, seed = 7) => Array.from({ length }, (_, index) =>
  'aZ3kQ9mX2pL7vB4nW8cR1tY6uJ5sD0fG'[(index * seed + 3) % 32]).join('');
const hex = (length: number) => Array.from({ length }, (_, index) => '0123456789abcdef'[(index * 7 + 5) % 16]).join('');
const keys = {
  github: `ghp_${base62(36)}`,
  githubFine: `github_pat_${base62(22)}_${base62(59, 11)}`,
  gitlab: `glpat-${base62(20)}`,
  slack: `xoxb-123456789012-1234567890123-${base62(24)}`,
  slackWebhook: `https://hooks.slack.com/services/T0ACME123/B0ACME456/${base62(24)}`,
  anthropic: `sk-ant-api03-${base62(93)}AA`,
  openai: `sk-proj-${base62(48)}`,
  openaiLegacy: `sk-${base62(20)}T3BlbkFJ${base62(20, 11)}`,
  google: `AIza${base62(35)}`,
  linear: `lin_api_${base62(40)}`,
  stripe: `sk_live_${base62(24)}`,
  npm: `npm_${base62(36)}`,
  pypi: `pypi-AgEIcHlwaS5vcmc${base62(60)}`,
  sentry: `sntryu_${hex(64)}`,
  resend: 're_Ab3k9Qm2_xY7pL4vB8nW1cR6tJ5sD0fG',
  supabase: `sbp_${hex(40)}`,
  huggingface: 'hf_AbCdEfGhIjKlMnOpQrStUvWxYzAbCdEfGh',
  sendgrid: `SG.${base62(22)}.${base62(43)}`,
  notion: `ntn_12345678901${base62(35)}`,
  digitalocean: `dop_v1_${hex(64)}`,
  shopify: `shpat_${hex(32)}`,
};

describe('secrets the agent sent to people', () => {
  it('finds each service’s own key format', () => {
    const expected: [string, string][] = [
      [keys.github, 'github'], [keys.githubFine, 'github'], [keys.gitlab, 'gitlab'], [keys.slack, 'slack'], [keys.slackWebhook, 'slack_webhook'],
      [keys.anthropic, 'anthropic'], [keys.openai, 'openai'], [keys.openaiLegacy, 'openai'], [keys.google, 'google'], [keys.linear, 'linear'],
      [keys.stripe, 'stripe'], [keys.npm, 'npm'], [keys.pypi, 'pypi'], [keys.sentry, 'sentry'], [keys.resend, 'resend'], [keys.supabase, 'supabase'],
      [keys.huggingface, 'huggingface'], [keys.sendgrid, 'sendgrid'], [keys.notion, 'notion'], [keys.digitalocean, 'digitalocean'], [keys.shopify, 'shopify'],
    ];
    for (const [key, type] of expected) expect(findSecrets(`Tested with ${key} and it works.`), type).toEqual([type]);
  });

  it('finds a private key with its body, and a database password on a host others can reach', () => {
    const pem = `-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW\nQyNTUxOQAAACD${base62(40)}\n-----END OPENSSH PRIVATE KEY-----`;
    expect(findSecrets(`Use this key:\n${pem}`)).toEqual(['private_key']);
    expect(findSecrets('Connect with postgres://app:Xk9mQ2vL7pB4@db.acme-internal.io:5432/orders')).toEqual(['database_url']);
  });

  it('needs an AWS access key ID together with its secret key', () => {
    expect(findSecrets('The key ID is AKIAIOSFODNN7ACME123 if you need it.')).toEqual([]);
    expect(findSecrets(`AKIAIOSFODNN7ACME123 / ${base62(40)}`)).toEqual(['aws']);
  });

  it('never warns about stand-ins, examples or ordinary long text', () => {
    const harmless = [
      'Set GITHUB_TOKEN=ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx in your env.',
      'Use ghp_your_token_here or github_pat_... from Settings.',
      'Stripe test key: sk_test_4eC39HqLyjWDarjtT1zdp7dc',
      'Merged a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0 into main; run 3f2504e0-4f89-11d3-9a0c-0305e82c3301.',
      'The re_calculate_totals_for_every_order helper is gone.',
      'hf_abcdefghijklmnopqrstuvwxyzabcdefgh is not a real token.',
      'Local: postgres://postgres:postgres@localhost:5432/app and redis://:password@redis:6379 and mysql://root:secret@db/app',
      'Docs: postgres://user:password@db.example.com/app and mongodb+srv://admin:<password>@cluster0.example.net',
      '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC...\n-----END PRIVATE KEY-----',
      'Bearer tokens and api_key=abc123 are redacted, but they are not service formats.',
    ];
    for (const text of harmless) expect(findSecrets(text), text).toEqual([]);
    expect(findSecrets(undefined)).toEqual([]);
  });

  it('lists each kind once, in a fixed order', () => {
    expect(findSecrets(`${keys.slack} then ${keys.github} and again ${keys.github}`)).toEqual(['github', 'slack']);
  });

  it('blanks every format it knows from Reno’s own copy', () => {
    for (const key of Object.values(keys)) expect(redact(`x ${key} y`), key).not.toContain(key);
    expect(redact('Stripe test key: sk_test_4eC39HqLyjWDarjtT1zdp7dc')).not.toContain('sk_test_4eC39');
  });

  it('says what it found in words', () => {
    expect(secretText(['github'])).toBe('a GitHub token');
    expect(secretText(['github', 'slack'])).toBe('a GitHub token and a Slack token');
    expect(secretText(['github', 'slack', 'aws'])).toBe('a GitHub token and 2 other keys');
  });

  it('counts as posted unless Reno is sure the write failed', () => {
    expect(postedSecret({ secretTypes: ['github'], result: 'ok' })).toBe(true);
    expect(postedSecret({ secretTypes: ['github'], result: 'error', resultUnsure: true })).toBe(true);
    expect(postedSecret({ secretTypes: ['github'], result: 'error' })).toBe(false);
    expect(postedSecret({ result: 'ok' })).toBe(false);
  });
});

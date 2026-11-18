import { describe, expect, it } from 'vitest';
import { envFile, missingSecrets, siteUrl } from '../scripts/secrets';

describe('first-deploy secrets', () => {
  it('creates everything a fresh deployment needs', () => {
    const created = missingSecrets(new Set(), 'https://reno.example.com');
    expect(Object.keys(created).sort()).toEqual(['JWKS', 'JWT_PRIVATE_KEY', 'RENO_ENCRYPTION_KEY', 'SITE_URL']);
    expect(created.JWT_PRIVATE_KEY).toMatch(/^-----BEGIN PRIVATE KEY----- .+ -----END PRIVATE KEY-----$/);
    expect(JSON.parse(created.JWKS).keys[0]).toMatchObject({ use: 'sig', kty: 'RSA' });
    expect(created.RENO_ENCRYPTION_KEY).toMatch(/^[0-9a-f]{64}$/);
  });

  it('never replaces a secret that is already set', () => {
    expect(missingSecrets(new Set(['JWT_PRIVATE_KEY', 'JWKS', 'RENO_ENCRYPTION_KEY', 'SITE_URL']), 'https://new.example.com')).toEqual({});
    expect(Object.keys(missingSecrets(new Set(['RENO_ENCRYPTION_KEY'])))).toEqual(['JWT_PRIVATE_KEY', 'JWKS']);
  });

  it('refuses half a signing key pair instead of guessing', () => {
    expect(() => missingSecrets(new Set(['JWKS']))).toThrow('JWKS is set on Convex but JWT_PRIVATE_KEY isn’t');
  });

  it('leaves SITE_URL for the owner when the public URL isn’t known', () => {
    expect(missingSecrets(new Set())).not.toHaveProperty('SITE_URL');
  });

  it('writes values Convex reads back exactly', () => {
    expect(envFile({ A: '{"keys":[]}', B: 'x y' })).toBe(`A='{"keys":[]}'\nB='x y'`);
  });
});

describe('the public URL', () => {
  it('uses RENO_SITE_URL, then Vercel’s production domain, never a preview URL', () => {
    expect(siteUrl({ RENO_SITE_URL: 'https://reno.example.com/' })).toBe('https://reno.example.com');
    expect(siteUrl({ VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'reno-abc.vercel.app' })).toBe('https://reno-abc.vercel.app');
    expect(siteUrl({ VERCEL_ENV: 'preview', VERCEL_PROJECT_PRODUCTION_URL: 'reno-abc.vercel.app' })).toBeUndefined();
  });
});

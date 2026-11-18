// The server secrets Reno creates for itself. Shared by `pnpm dev` (local) and `pnpm deploy:convex` (hosted).
import { generateKeyPairSync, randomBytes } from 'node:crypto';

/** A Convex Auth signing key pair, in the format Convex Auth's own setup produces. */
export function authKeys() {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const privateKey = String(pair.privateKey.export({ type: 'pkcs8', format: 'pem' })).trim().replaceAll('\n', ' ');
  const jwks = JSON.stringify({ keys: [{ use: 'sig', ...pair.publicKey.export({ format: 'jwk' }) }] });
  return { JWT_PRIVATE_KEY: privateKey, JWKS: jwks };
}

export const encryptionKey = () => randomBytes(32).toString('hex');

/** A .env file body. Values are single-quoted, as `convex env set --from-file` expects for JSON and PEM values. */
export const envFile = (values: Record<string, string>) => Object.entries(values).map(([name, value]) => `${name}='${value}'`).join('\n');

/**
 * The secrets a deployment is missing. Never replaces one that is set: a new encryption key would make every
 * stored integration token unreadable, and a new signing key would sign everyone out.
 */
export function missingSecrets(existing: ReadonlySet<string>, siteUrl?: string): Record<string, string> {
  const missing: Record<string, string> = {};
  const hasPrivate = existing.has('JWT_PRIVATE_KEY');
  if (hasPrivate !== existing.has('JWKS')) {
    throw new Error(`${hasPrivate ? 'JWT_PRIVATE_KEY' : 'JWKS'} is set on Convex but ${hasPrivate ? 'JWKS' : 'JWT_PRIVATE_KEY'} isn’t. They are a pair: set both, or remove both and deploy again to create a new pair.`);
  }
  if (!hasPrivate) Object.assign(missing, authKeys());
  if (!existing.has('RENO_ENCRYPTION_KEY')) missing.RENO_ENCRYPTION_KEY = encryptionKey();
  if (!existing.has('SITE_URL') && siteUrl) missing.SITE_URL = siteUrl;
  return missing;
}

/** The public URL of this build. RENO_SITE_URL wins; otherwise Vercel's production domain. */
export function siteUrl(env: NodeJS.ProcessEnv) {
  if (env.RENO_SITE_URL) return env.RENO_SITE_URL.replace(/\/+$/, '');
  if (env.VERCEL_ENV === 'production' && env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`;
  return undefined;
}

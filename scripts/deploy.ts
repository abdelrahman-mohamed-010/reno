// Deploys Reno to your own Convex deployment and builds the web app against it. Vercel runs this as the build
// command; it works the same from a terminal or any CI. The only input is CONVEX_DEPLOY_KEY (or a self-hosted
// Convex URL and admin key). On the first production deploy it creates the secrets Reno needs; after that it
// leaves them alone.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { envFile, missingSecrets, siteUrl } from './secrets';
import { aiHelp, hasAi } from './ai-setup';

const convexCli = resolve('node_modules/convex/bin/main.js');
const key = process.env.CONVEX_DEPLOY_KEY ?? '';

function convex(args: string[], output: 'pipe' | 'inherit' = 'inherit') {
  const result = spawnSync(process.execPath, [convexCli, ...args], { stdio: ['ignore', output, 'inherit'], encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`convex ${args.slice(0, 2).join(' ')} failed.`);
  return result.stdout ?? '';
}

function bootstrap() {
  const existing = new Set(convex(['env', 'list', '--names-only'], 'pipe').split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
  const url = siteUrl(process.env);
  const missing = missingSecrets(existing, url);
  // An explicit RENO_SITE_URL (a custom domain, for example) also updates an existing SITE_URL.
  if (process.env.RENO_SITE_URL && existing.has('SITE_URL') && url) convex(['env', 'set', 'SITE_URL', '--', url]);
  if (!hasAi(existing)) console.log(`Reno: no AI is set on your Convex deployment, so claim checks and Ask Reno stay off. ${aiHelp}`);
  const names = Object.keys(missing);
  if (!names.length) return console.log('Reno: server secrets are already set.');
  const folder = mkdtempSync(join(tmpdir(), 'reno-env-'));
  try {
    const file = join(folder, 'secrets.env');
    writeFileSync(file, envFile(missing), { mode: 0o600 });
    // Without --force, Convex refuses to change a value that is already set, so nothing existing is overwritten.
    convex(['env', 'set', '--from-file', file]);
  } finally { rmSync(folder, { recursive: true, force: true }); }
  console.log(`Reno: created ${names.join(', ')} on your Convex deployment.`);
  if (!url && !existing.has('SITE_URL')) console.log('Reno: set SITE_URL on Convex to your app’s public URL (or RENO_SITE_URL here) so sign-in links and alerts point to it.');
}

try {
  if (!key && !process.env.CONVEX_SELF_HOSTED_URL) {
    throw new Error('Set CONVEX_DEPLOY_KEY (Convex dashboard → your project → Settings → URL & Deploy Key). See docs/self-hosting.md.');
  }
  // Preview deployments are created by the deploy itself, so they get their secrets from the project's default
  // environment variables in the Convex dashboard instead.
  if (key.startsWith('preview:')) console.log('Reno: preview deploy. Secrets come from your Convex project’s default environment variables.');
  else bootstrap();
  convex(['deploy', '--cmd', 'pnpm build', '--cmd-url-env-var-name', 'VITE_CONVEX_URL']);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

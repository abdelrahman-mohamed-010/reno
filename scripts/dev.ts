import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { ConvexHttpClient } from 'convex/browser';
import { createServer } from 'vite';
import { api } from '../convex/_generated/api';
import { authKeys, encryptionKey, envFile } from './secrets';
import { aiHelp, askForAi, hasAi } from './ai-setup';

const convexCli = resolve('node_modules/convex/bin/main.js');
const env = { ...process.env, CONVEX_AGENT_MODE: 'anonymous' };
const readEnv = (path: string) => existsSync(path) ? parseEnv(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')) : {};
const root = readEnv('.env.local');
const port = Number(process.env.RENO_PORT ?? 5173);
const reuse = process.argv.includes('--reuse');
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

if ((root.CONVEX_DEPLOYMENT && !root.CONVEX_DEPLOYMENT.startsWith('anonymous:')) ||
  process.env.CONVEX_DEPLOY_KEY || root.CONVEX_DEPLOY_KEY || process.env.CONVEX_SELF_HOSTED_URL || root.CONVEX_SELF_HOSTED_URL) {
  throw new Error('pnpm dev expects an anonymous local Convex deployment. Use a separate workspace for cloud development.');
}

function run(args: string[]) {
  return new Promise<void>((done, reject) => {
    const child = spawn(process.execPath, [convexCli, ...args], { env, stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('exit', (code) => code === 0 ? done() : reject(new Error(`Convex ${args[0]} failed (${code}).`)));
  });
}

const backend = reuse ? null : spawn(process.execPath, [convexCli, 'dev', '--typecheck', 'disable'], {
  env, stdio: 'inherit', windowsHide: true,
});
let backendExited = false;
backend?.on('exit', () => { backendExited = true; });
process.on('exit', () => backend?.kill());

function output(args: string[]) {
  return new Promise<string>((done, reject) => {
    const child = spawn(process.execPath, [convexCli, ...args], { env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let text = '';
    child.stdout.on('data', (chunk: Buffer) => { text += chunk.toString(); });
    child.once('error', reject);
    child.once('exit', (code) => code === 0 ? done(text) : reject(new Error(`Convex ${args[0]} failed (${code}).`)));
  });
}

/**
 * Asks once, in a terminal, which AI reads claims and runs Ask Reno, unless one is set. Skipping is remembered, so
 * later starts don't ask again; delete .reno/ai-skipped to be asked again.
 */
async function offerAi() {
  const skipped = resolve('.reno/ai-skipped');
  if (existsSync(skipped) || !process.stdin.isTTY || !process.stdout.isTTY) return;
  const existing = new Set((await output(['env', 'list', '--names-only'])).split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
  if (hasAi(existing)) return;
  const settings = await askForAi();
  if (!settings) {
    writeFileSync(skipped, '');
    console.log(`Reno: no AI set, so claim checks and Ask Reno stay off. ${aiHelp}`);
    return;
  }
  const file = resolve(`.reno/convex-ai-${process.pid}.env`);
  writeFileSync(file, envFile(settings), { mode: 0o600, flag: 'wx' });
  try { await run(['env', 'set', '--force', '--from-file', file]); }
  finally { unlinkSync(file); }
  console.log('Reno: AI saved. Turn claim checks on in Settings → Capture and claims.');
}

async function waitUntilReady() {
  for (let attempt = 0; attempt < 75; attempt += 1) {
    const { VITE_CONVEX_URL: value } = readEnv('.env.local');
    if (value && /^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/.test(value)) {
      try {
        await new ConvexHttpClient(value, { logger: false }).query(api.system.config.config, {});
        return value;
      } catch { /* Backend can start listening before its functions are ready. */ }
    }
    if (backendExited) throw new Error('The local Convex backend stopped while starting.');
    await sleep(1000);
  }
  throw new Error('The local Convex backend did not become ready.');
}

try {
  const convexUrl = await waitUntilReady();
  mkdirSync('.reno', { recursive: true, mode: 0o700 });
  const keysPath = resolve('.reno/auth.env');
  if (!existsSync(keysPath)) {
    writeFileSync(keysPath, `${envFile({ ...authKeys(), RENO_ENCRYPTION_KEY: encryptionKey() })}\n`, { mode: 0o600, flag: 'wx' });
  }
  const origin = `http://127.0.0.1:${port}`;
  const privateEnv = resolve(`.reno/convex-${process.pid}.env`);
  const values = {
    ...readEnv(keysPath),
    SITE_URL: origin,
  };
  writeFileSync(privateEnv, envFile(values), { mode: 0o600, flag: 'wx' });
  try { await run(['env', 'set', '--force', '--from-file', privateEnv]); }
  finally { unlinkSync(privateEnv); }
  await offerAi();
  process.env.VITE_CONVEX_URL = convexUrl;
  const web = await createServer({
    configFile: resolve('apps/web/vite.config.ts'),
    server: { host: '127.0.0.1', port, strictPort: true },
  });
  await web.listen();
  web.printUrls();
  async function shutdown() { await web.close(); backend?.kill(); process.exit(0); }
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Reno could not start.');
  backend?.kill();
  process.exitCode = 1;
}

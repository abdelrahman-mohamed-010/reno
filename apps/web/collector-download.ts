import { mkdir, mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { create } from 'tar';
import type { Plugin } from 'vite';
import manifest from '../../packages/cli/package.json';
import { collectorBin, collectorTarball } from '../../packages/cli/distribution';

const scriptPath = '/collector/agent-review.mjs';

async function bundleCollector() {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../../packages/cli/cli.ts', import.meta.url))],
    bundle: true, platform: 'node', mainFields: ['module', 'main'], format: 'esm', target: 'node22', write: false,
  });
  return outputFiles[0].contents;
}

async function packCollector(script: Uint8Array) {
  const root = await mkdtemp(join(tmpdir(), 'reno-package-'));
  const directory = join(root, 'package');
  const entry = join(directory, 'agent-review.mjs');
  const metadata = join(directory, 'package.json');
  try {
    await mkdir(directory);
    await writeFile(entry, script, { mode: 0o755 });
    await writeFile(metadata, JSON.stringify({
      name: manifest.name, version: manifest.version, description: manifest.description,
      type: manifest.type, license: manifest.license, engines: manifest.engines,
      bin: { [collectorBin]: './agent-review.mjs' },
    }));
    const chunks: Buffer[] = [];
    for await (const chunk of create({ gzip: true, cwd: root, portable: true, mtime: new Date(0) }, ['package'])) {
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  } finally {
    await unlink(entry).catch(() => {});
    await unlink(metadata).catch(() => {});
    await rmdir(directory).catch(() => {});
    await rmdir(root).catch(() => {});
  }
}

export function collectorDownload(): Plugin {
  return {
    name: 'reno-collector-download',
    async generateBundle() {
      const script = await bundleCollector();
      this.emitFile({ type: 'asset', fileName: scriptPath.slice(1), source: script });
      this.emitFile({ type: 'asset', fileName: collectorTarball.slice(1), source: await packCollector(script) });
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = request.url?.split('?')[0];
        if (request.method !== 'GET' || (path !== collectorTarball && path !== scriptPath)) return next();
        void (async () => {
          const script = await bundleCollector();
          const archive = path === collectorTarball;
          const contents = archive ? await packCollector(script) : Buffer.from(script);
          response.setHeader('Content-Type', archive ? 'application/gzip' : 'application/octet-stream');
          response.setHeader('Cache-Control', 'no-store');
          response.setHeader('Content-Disposition', `attachment; filename="${path.split('/').at(-1)}"`);
          response.end(contents);
        })().catch(next);
      });
    },
  };
}

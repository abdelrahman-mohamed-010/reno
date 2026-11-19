import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Same alias as the web app, so tests can import app logic that uses @reno/core.
  resolve: { alias: { '@reno/core': fileURLToPath(new URL('./packages/core/index.ts', import.meta.url)) } },
  test: { include: ['packages/**/*.test.ts', 'tests/**/*.test.ts'] },
});

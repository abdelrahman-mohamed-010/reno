import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The web app's aliases, so tests can import app logic that uses @reno/core or @/.
  resolve: { alias: {
    '@reno/core': fileURLToPath(new URL('./packages/core/index.ts', import.meta.url)),
    '@': fileURLToPath(new URL('./apps/web/src', import.meta.url)),
  } },
  test: { include: ['packages/**/*.test.ts', 'tests/**/*.test.ts'] },
});

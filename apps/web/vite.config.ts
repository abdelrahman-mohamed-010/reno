import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { collectorDownload } from './collector-download';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  envDir: fileURLToPath(new URL('../..', import.meta.url)),
  plugins: [react(), tailwindcss(), collectorDownload()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/\/node_modules\/(?:react|react-dom|scheduler)\//.test(id)) return 'react';
        },
      },
    },
  },
  resolve: {
    // Exact matches: '@reno/ui' would otherwise also catch '@reno/ui/canvas', the editor's separate entry point.
    alias: [
      { find: /^@reno\/ui\/canvas$/, replacement: fileURLToPath(new URL('../../packages/ui/canvas.tsx', import.meta.url)) },
      { find: /^@reno\/ui$/, replacement: fileURLToPath(new URL('../../packages/ui/index.tsx', import.meta.url)) },
      { find: /^@reno\/core$/, replacement: fileURLToPath(new URL('../../packages/core/index.ts', import.meta.url)) },
      { find: /^@\//, replacement: `${fileURLToPath(new URL('./src', import.meta.url))}/` },
    ],
  },
});

import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 45_000,
  use: {
    ...devices['Desktop Chrome'],
    baseURL: 'http://127.0.0.1:5173',
    ...(process.env.RENO_TEST_CHANNEL ? { channel: process.env.RENO_TEST_CHANNEL } : {}),
    trace: 'retain-on-failure',
  },
  webServer: {
    command: 'pnpm dev',
    url: 'http://127.0.0.1:5173/',
    reuseExistingServer: true,
    timeout: 120_000,
  },
});

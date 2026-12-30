import { defineConfig, devices } from '@playwright/test';
import { PANEL_URL } from './tests/e2e/settings.ts';

export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: '*.spec.ts',
  timeout: 300_000,
  expect: { timeout: 30_000 },
  // One stack, one browser: the journey publishes real containers.
  workers: 1,
  reporter: 'list',
  use: { ...devices['Pixel 7'], baseURL: PANEL_URL, locale: 'pt-BR' },
  webServer: {
    command: 'tsx tests/e2e/stack.ts',
    url: PANEL_URL,
    timeout: 400_000,
    reuseExistingServer: false,
    stdout: 'pipe',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 120_000 },
  },
});

import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  use: {
    baseURL: 'http://localhost:4321',
    channel: 'msedge',
    headless: true,
    acceptDownloads: true,
  },
});

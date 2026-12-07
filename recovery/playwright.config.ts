import { defineConfig } from '@playwright/test';

// The built file opened from disk (file://) in the installed Google Chrome,
// against the local network of contracts/scripts/local-network.sh.
export default defineConfig({
  testDir: 'e2e',
  timeout: 600_000,
  reporter: 'list',
  workers: 1,
  use: { channel: 'chrome', headless: true, actionTimeout: 30_000, screenshot: 'only-on-failure', trace: 'retain-on-failure' },
});

import { defineConfig } from '@playwright/test';

// The built file opened from disk (file://) in the installed Google Chrome,
// against the local network of contracts/scripts/local-network.sh. The
// browser's language is English, or Chinese with MANATEE_LANG=zh.
export default defineConfig({
  testDir: 'e2e',
  timeout: 600_000,
  reporter: 'list',
  workers: 1,
  use: { channel: 'chrome', headless: true, locale: process.env['MANATEE_LANG'] === 'zh' ? 'zh-CN' : 'en-US', actionTimeout: 30_000, screenshot: 'only-on-failure', trace: 'retain-on-failure' },
});

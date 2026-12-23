import { existsSync, readdirSync } from 'node:fs';
import { defineConfig } from '@playwright/test';
import { mockWallet } from './playwright.config.ts';

// Pictures of every dev-picker state, to see what a change of style or
// markup did on screen. Take them before and after, then compare:
//
//   PICTURES=/tmp/before npm run pictures:take
//   PICTURES=/tmp/after npm run pictures:take
//   npm run pictures:compare -- /tmp/before /tmp/after /tmp/differences
//
// English unless PICTURES_LANG=zhHans. `-- -g home/` takes only some of them.
// The comparison works on any two directories of PNGs with the same names.
const directory = process.env.PICTURES;
if (!directory) throw new Error('Name the directory for the pictures: PICTURES=/tmp/before npm run pictures:take');
// Pictures left from an earlier run would pass for this one's. Workers load this file too, once there are some.
if (process.env.TEST_WORKER_INDEX === undefined && existsSync(directory) && readdirSync(directory).length > 0) throw new Error(`${directory} is not empty`);

export default defineConfig({
  testDir: 'e2e',
  testMatch: 'pictures.ts',
  fullyParallel: true,
  timeout: 60_000,
  reporter: 'dot',
  workers: 7,
  use: {
    channel: 'chrome',
    headless: true,
    // The manatee and the bubbles stand still: a moving layer's edges are drawn differently from run to run.
    contextOptions: { reducedMotion: 'reduce' },
    // So are gradients and round corners when the GPU draws them, or when only a part of the page is drawn again.
    launchOptions: { args: ['--disable-gpu', '--disable-partial-raster'] },
  },
  metadata: { directory, lang: process.env.PICTURES_LANG ?? 'en' },
  webServer: mockWallet,
});

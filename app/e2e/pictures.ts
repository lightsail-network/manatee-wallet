// A picture of every state of the dev picker, at phone and desktop width, the
// same on every run (see playwright.pictures.config.mjs).

import { test } from '@playwright/test';
import { open, SIZES, STATES } from './states';

for (const id of STATES) {
  for (const viewport of Object.values(SIZES)) {
    test(`${id} ${viewport.width}`, async ({ page }, { config }) => {
      await page.setViewportSize(viewport);
      await open(page, id, config.metadata.lang);
      // A window as tall as the page, so a bar fixed to its bottom covers nothing.
      const height = await page.evaluate(() => document.documentElement.scrollHeight);
      await page.setViewportSize({ width: viewport.width, height: Math.max(viewport.height, height) });
      await page.screenshot({ path: `${config.metadata.directory}/${id}.${viewport.width}.png`, animations: 'disabled', caret: 'hide' });
    });
  }
}

// A picture of every state of the dev picker, at phone and desktop width, the
// same on every run (see playwright.pictures.config.mjs). Time stands still in
// the page and moves only when told to, so a progress step is always caught at
// the same moment, however busy the machine is.

import { test, type Page } from '@playwright/test';
import { findDevEntry, isOwnDocument } from '../src/screens/dev/entries';
import { arrived, BASE, SIZES, STATES } from './states';

const START = Date.parse('2026-01-01T12:00:00Z');
/** The page's time moves this much at once. */
const STEP_MS = 100;
/**
 * A screen is ready once nothing on it changed for this long: more than the
 * mock takes over a passkey or a step (1.5 s), less than over a transaction
 * (2.6 s).
 */
const QUIET_MS = 1700;
/** States that rest longer than that on their way: taken at this moment instead. */
const TAKEN_AT_MS: Record<string, number> = {
  'add-another-device/adding': 5000,
  'authorization-popup/operations-the-site-did-not-answer': 18_000,
  'review-swap/price-moved': 5000,
};

declare global {
  interface Window {
    changes: number;
  }
}

/** All in before a screen shows: a text box takes its height from the font it has at that moment. */
async function loadFonts(page: Page) {
  await page.evaluate(() => Promise.allSettled([...document.fonts].map((font) => font.load())));
}

async function open(page: Page, id: string, lang: string) {
  let [asked, loaded] = [0, 0];
  page.on('request', () => (asked += 1));
  page.on('requestfinished', () => (loaded += 1));
  page.on('requestfailed', () => (loaded += 1));

  // Time runs until the picker is up, then jumps to START and stops there.
  await page.clock.install({ time: START - 60_000 });
  await page.addInitScript(() => {
    // Only a QR code in several parts repeats anything, in a random order: it stays at one part.
    Math.random = () => 0.5;
    window.setInterval = (() => 0) as typeof window.setInterval;
    window.changes = 0;
    new MutationObserver((records) => (window.changes += records.length)).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  });

  await page.goto(`${BASE}/dev?lang=${lang}`);
  const link = page.getByTitle(id, { exact: true });
  await link.waitFor();
  await loadFonts(page);
  await page.clock.pauseAt(START);
  await link.dispatchEvent('click');
  if (isOwnDocument(findDevEntry(id)?.path ?? '')) {
    await page.waitForURL('**/connect**');
    await loadFonts(page);
  }

  const takenAt = TAKEN_AT_MS[id];
  let changes = 0;
  for (let at = 0, quiet = 0; takenAt === undefined ? quiet < QUIET_MS : at < takenAt; at += STEP_MS) {
    const before = changes;
    await page.clock.runFor(STEP_MS);
    // What this set off (files, drawing) takes real time: the page's own waits until it is done.
    let seen;
    do {
      seen = changes + loaded;
      await page.waitForTimeout(20);
      changes = await page.evaluate(() => window.changes);
    } while (loaded < asked || changes + loaded !== seen);
    quiet = changes === before && (await page.evaluate(arrived)) ? quiet + STEP_MS : 0;
  }
}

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

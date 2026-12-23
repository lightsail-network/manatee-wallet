// The states of the dev picker, and the way into each, for the tests and the
// pictures of them.

import type { Page } from '@playwright/test';
import { DEV_GROUPS, devEntryId, findDevEntry, isOwnDocument } from '../src/screens/dev/entries';

export const BASE = 'http://localhost:5174';
export const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 800 } } as const;

export const STATES = DEV_GROUPS.flatMap((g) => g.screens.flatMap((s) => s.states.map((e) => devEntryId(s.name, e.label))));

/** In the page: off the dev page, and the screen's title (or a dialog) is up, past any loading. */
function arrived(): boolean {
  return !location.pathname.startsWith('/dev') && document.querySelector('[data-page-title], [role="dialog"]') !== null;
}

const START = Date.parse('2026-01-01T12:00:00Z');
/** The page's time moves this much at once. */
const STEP_MS = 100;
/**
 * A screen is ready once nothing on it changed for this long: more than the
 * mock takes over a passkey or a step (1.5 s), less than over a transaction
 * (2.6 s).
 */
const QUIET_MS = 1700;
/** States that rest longer than that on their way: stopped at this moment instead. */
const STOP_AT_MS: Record<string, number> = {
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

/**
 * Opens a state and stops on the screen it names. Time stands still in the
 * page and moves only when told to, so a progress step is always caught at the
 * same moment, however busy the machine is, and nothing moves on afterwards.
 */
export async function open(page: Page, id: string, lang: string) {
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

  const stopAt = STOP_AT_MS[id];
  let changes = 0;
  for (let at = 0, quiet = 0; stopAt === undefined ? quiet < QUIET_MS : at < stopAt; at += STEP_MS) {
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

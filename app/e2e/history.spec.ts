// Chrome on iOS puts its own history.pushState and replaceState in the page:
// they run what a page keeps with an entry through JSON.stringify, and throw
// when that fails, which a BigInt makes it do. The router then loads the next
// page afresh, and the session, held in memory only, is gone.
// https://github.com/chromium/chromium/blob/main/ios/web/navigation/resources/navigation.ts

import { expect, test } from '@playwright/test';
import { BASE } from './states';

test.use({ actionTimeout: 10_000 });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    for (const method of ['pushState', 'replaceState'] as const) {
      const original = history[method];
      History.prototype[method] = function (this: History, state: unknown, title: string, url?: string | URL | null) {
        try {
          JSON.stringify(state);
        } catch {
          throw Object.assign(Object.create(null), { name: 'DataCloneError', code: 25 });
        }
        original.call(this, state, title, url);
      };
    }
  });
});

for (const { name, entry, act } of [
  { name: 'a higher amount to keep', entry: 'relay-account/relay-account', act: 'keep' },
  { name: 'a fee the fee balance cannot pay', entry: 'review-send/relay-account-too-low', act: 'fee' },
] as const) {
  test(`${name} goes on to the top-up page with the session in Chrome on iOS`, async ({ page }) => {
    await page.goto(`${BASE}/dev?lang=en&go=${entry}`);
    if (act === 'keep') {
      await page.getByRole('button', { name: /^Amount to keep/ }).click();
      await page.getByRole('radio', { name: '10 XLM' }).check();
      await page.getByRole('button', { name: 'Save' }).click();
    } else {
      await page.getByRole('link', { name: 'Top up fee balance' }).click();
    }
    await expect(page.getByRole('heading', { name: 'Top up fee balance' })).toBeVisible();
    await expect(page.getByText(act === 'keep' ? 'To keep 10 XLM.' : /^For a network fee of about/)).toBeVisible();
  });
}

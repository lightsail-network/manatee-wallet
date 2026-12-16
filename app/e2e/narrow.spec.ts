// The authorisation page in a window narrower than the one a site opens
// (420 wide): no value reaches past its card. Runs against the development
// build on :5174 (see playwright.config.ts).

import { expect, test } from '@playwright/test';

const BASE = 'http://localhost:5174';

for (const state of ['call', 'nested', 'swap', 'bait', 'flood', 'token-muxed', 'token-unlisted']) {
  test(`${state} fits a narrow window`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 720 });
    await page.goto(`${BASE}/connect?state=${state}`);
    await expect(page.getByRole('button', { name: /passkey|通行密钥/ })).toBeVisible();
    for (const fold of await page.locator('.calltoggle').all()) await fold.click();
    for (const width of [360, 320]) {
      await page.setViewportSize({ width, height: 720 });
      const past = await page.evaluate(() =>
        [...document.querySelectorAll('.callcard')].flatMap((card) => {
          const edge = card.getBoundingClientRect().right - parseFloat(getComputedStyle(card).paddingRight) + 1;
          return [...card.querySelectorAll('.group, .num, .fn, .ty, .qty, .tag, .on')].filter((e) => e.getBoundingClientRect().right > edge).map((e) => `${e.className}: ${e.textContent}`);
        }),
      );
      expect(past, `${width} wide`).toEqual([]);
    }
  });
}

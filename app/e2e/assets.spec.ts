// Home's held assets in a real browser: the fold opens with an animation,
// at once with reduced motion, and its rows are out of reach while closed.
// Runs against the development build on :5174 (see playwright.config.ts).

import { expect, test } from '@playwright/test';

const BASE = 'http://localhost:5174';

test('the fold opens with an animation, at once with reduced motion, and hides its rows while closed', async ({ page }) => {
  await page.goto(`${BASE}/dev?go=home/nine-other-assets-folded`);
  const toggle = page.getByRole('button', { name: '6 more' });
  await toggle.waitFor();
  const fold = page.locator('.fold');
  const duration = () => fold.evaluate((el) => getComputedStyle(el).transitionDuration);
  expect(await duration()).toBe('0.32s');
  // Closed: the folded rows are neither visible nor in the tab order.
  const blnd = page.getByRole('link', { name: /BLND/ });
  await expect(blnd).toBeHidden();
  expect(await fold.evaluate((el) => el.hasAttribute('inert'))).toBe(true);

  await toggle.click();
  await expect(page.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true');
  await expect(blnd).toBeVisible();
  expect(await fold.evaluate((el) => el.hasAttribute('inert'))).toBe(false);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await duration()).toBe('0s');
  expect(await page.locator('.fold-toggle .down').evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s');
});

test('a row opens Send with its asset', async ({ page }) => {
  await page.goto(`${BASE}/dev?go=home/three-other-assets`);
  await page.getByRole('link', { name: /^USDC/ }).click();
  await expect(page.getByRole('heading', { name: 'Send USDC' })).toBeVisible();
  await expect(page.locator('#avail')).toContainText('250.00 USDC');
});

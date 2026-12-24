/**
 * The page's language: the browser's (Chinese for a Chinese browser), never
 * stored; switched from the intro's header or Settings → General through the
 * language list, which redraws the screen and keeps what was typed.
 */
import { type Page, expect, test } from '@playwright/test';
import { generateRecoveryCode } from '@manatee/core';
import { shorten } from '../src/logic.ts';
import { TEXT } from '../src/text.ts';
import { PAGE, XLM, createWallet, enterWords, newExchange } from './kit.ts';

const { en, zhHans } = TEXT;

/** Nothing kept in the browser for this page. */
const stored = (page: Page) => page.evaluate(() => localStorage.length + sessionStorage.length + document.cookie.length);

/** Picks `name` in the language list opened from `opener`; the list closes. */
async function choose(page: Page, opener: ReturnType<Page['getByRole']>, name: string): Promise<void> {
  await opener.click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toBeVisible();
  await sheet.getByRole('radio', { name }).check();
  await expect(sheet).toBeHidden();
}

test.describe('a Chinese browser', () => {
  test.use({ locale: 'zh-CN' });

  test('opens in Chinese', async ({ page }) => {
    await page.goto(PAGE);
    await expect(page.getByRole('heading', { name: zhHans.introTitle })).toBeVisible();
    await expect(page.getByRole('button', { name: zhHans.haveCard })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-Hans');
    await expect(page).toHaveTitle(zhHans.pageTitle);
    await expect(page.getByRole('button', { name: '简体中文' })).toHaveAttribute('aria-haspopup', 'dialog');
  });
});

test.describe('an English browser', () => {
  test.use({ locale: 'en-US' });

  test('switches on the intro through the language list, and stores nothing', async ({ page }) => {
    await page.goto(PAGE);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page).toHaveTitle(en.pageTitle);

    // The list: each language in its own words, the current one chosen; Escape and a tap outside close it.
    const opener = page.getByRole('button', { name: 'English' });
    await opener.click();
    const sheet = page.getByRole('dialog', { name: en.language });
    await expect(sheet.getByRole('radio')).toHaveCount(Object.keys(TEXT).length);
    await expect(sheet.getByRole('radio', { name: 'English' })).toBeChecked();
    await expect(sheet.getByRole('radio', { name: '简体中文' })).not.toBeChecked();
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(opener).toBeFocused();
    await opener.click();
    await page.mouse.click(195, 20);
    await expect(sheet).toBeHidden();

    await choose(page, opener, '简体中文');
    await expect(page.getByRole('heading', { name: zhHans.introTitle })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-Hans');
    await expect(page).toHaveTitle(zhHans.pageTitle);
    await expect(page.getByRole('button', { name: '简体中文' })).toBeFocused();
    await choose(page, page.getByRole('button', { name: '简体中文' }), 'English');
    await expect(page.getByRole('heading', { name: en.introTitle })).toBeVisible();
    await choose(page, page.getByRole('button', { name: 'English' }), '简体中文');

    // Not remembered: the page opens in the browser's language again.
    expect(await stored(page)).toBe(0);
    await page.reload();
    await expect(page.getByRole('heading', { name: en.introTitle })).toBeVisible();
  });

  test('keeps the typed words, the network and the RPC across a switch', async ({ page }) => {
    const words = generateRecoveryCode();
    await page.goto(PAGE);
    await page.getByRole('button', { name: en.haveCard }).click();
    // The words page has no switch.
    await expect(page.getByRole('button', { name: 'English' })).toHaveCount(0);
    await page.getByRole('radio', { name: en.testnet }).click();
    await page.getByRole('button', { name: new RegExp(`^${en.rpcServer}`) }).click();
    await page.getByLabel(en.rpcUrl).fill('https://rpc.example.org');
    await page.getByRole('textbox', { name: en.word(1), exact: true }).fill(words);
    await page.getByRole('link', { name: en.back }).click();

    await choose(page, page.getByRole('button', { name: 'English' }), '简体中文');
    await page.getByRole('button', { name: zhHans.haveCard }).click();
    await expect(page.getByRole('heading', { name: zhHans.wordsTitle })).toBeVisible();
    const typed = await page.locator('.word-boxes input').evaluateAll((inputs) => (inputs as HTMLInputElement[]).map((i) => i.value));
    expect(typed.join(' ')).toBe(words);
    await expect(page.getByRole('radio', { name: zhHans.testnet })).toBeChecked();
    await expect(page.getByLabel(zhHans.rpcUrl)).toHaveValue('https://rpc.example.org');
    expect(await stored(page)).toBe(0);
  });

  test('switches in Settings → General and stays in the wallet', async ({ page }) => {
    const w = await createWallet(await newExchange(), 20n * XLM);
    await enterWords(page, w.words);
    await expect(page.getByRole('button', { name: en.moveAssets })).toBeVisible();
    // The wallet page has no switch.
    await expect(page.getByRole('button', { name: 'English' })).toHaveCount(0);
    await page.getByRole('link', { name: en.passkeysAndSettings }).click();

    const row = page.getByRole('button', { name: en.language });
    await expect(row).toHaveAttribute('aria-haspopup', 'dialog');
    await choose(page, row, '简体中文');
    await expect(page.getByRole('heading', { name: zhHans.settings, level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: zhHans.general })).toBeVisible();
    await expect(page.getByRole('button', { name: zhHans.language })).toBeFocused();
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-Hans');

    // Still in the same wallet, now in Chinese.
    await page.getByRole('link', { name: zhHans.wallet }).click();
    await expect(page.getByRole('button', { name: zhHans.moveAssets })).toBeVisible();
    await expect(page.locator('.addr-copy code')).toHaveText(shorten(w.account));
    await page.getByRole('link', { name: zhHans.passkeysAndSettings }).click();
    await choose(page, page.getByRole('button', { name: zhHans.language }), 'English');
    await expect(page.getByRole('heading', { name: en.settings, level: 1 })).toBeVisible();
  });
});

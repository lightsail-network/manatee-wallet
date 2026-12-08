/** Screenshots of the main screens at phone and desktop width, in both languages (written to dist/screenshots). */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { XLM, createWallet, networkFileFor, newExchange } from './kit.ts';

const PAGE = pathToFileURL(join(import.meta.dirname, '../dist/manatee-recovery.html')).href;
const OUT = join(import.meta.dirname, '../dist/screenshots');

let wallet: Awaited<ReturnType<typeof createWallet>> | null = null;

for (const locale of ['en-US', 'zh-CN'] as const) {
  for (const width of [390, 1280]) {
    test(`screens ${locale} ${width}`, async ({ browser }) => {
      wallet ??= await createWallet(await newExchange(), 12n * XLM);
      const context = await browser.newContext({ locale, viewport: { width, height: 900 } });
      const page = await context.newPage();
      const zh = locale === 'zh-CN';
      const tag = `${zh ? 'zh' : 'en'}-${width}`;
      const shot = (name: string) => page.screenshot({ path: join(OUT, `${name}-${tag}.png`), fullPage: true });
      await page.goto(PAGE);
      await page.getByRole('radio', { name: zh ? '其他' : 'Other' }).click();
      await page.locator('#network-file').setInputFiles(networkFileFor(mkdtempSync(join(tmpdir(), 'recovery-'))));
      await shot('1-network');
      await page.getByRole('button', { name: zh ? '继续' : 'Continue' }).click();
      await page.getByLabel(zh ? '恢复码' : 'Recovery code').fill(wallet.words);
      await shot('2-words');
      await page.getByRole('button', { name: zh ? '继续' : 'Continue' }).click();
      await expect(page.locator('.addr')).toHaveText(wallet.account);
      await shot('3-wallet');
      await page.getByRole('button', { name: zh ? '转出资产' : 'Move assets' }).click();
      await page.getByLabel(zh ? '转到' : 'To').fill(wallet.plan.feeAccount);
      await page.getByLabel(zh ? '金额' : 'Amount').fill('1');
      await page.getByRole('button', { name: zh ? '继续' : 'Continue' }).click();
      await expect(page.getByRole('heading', { name: zh ? '确认' : 'Check and confirm' })).toBeVisible();
      await shot('4-confirm');
      await page.getByRole('button', { name: zh ? '返回' : 'Back' }).click();
      await page.getByRole('button', { name: zh ? '更换恢复码' : 'Replace the recovery code' }).click();
      await shot('5-new-code');
      await context.close();
    });
  }
}

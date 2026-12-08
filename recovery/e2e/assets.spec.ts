/**
 * Moving everything out with the recovery code takes every listed asset the
 * wallet holds, not only XLM: here XLM and the local network's TEST, in one
 * transaction to a contract. An account without a trustline for TEST gets
 * the XLM only, and the summary says TEST stays.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk/base';
import { readTokenBalance } from '@manatee/chain';
import { formatAmount } from '../src/logic.ts';
import { XLM, cfg, createAccount, createWallet, mintTestAsset, networkFileFor, newExchange, testAsset } from './kit.ts';

const PAGE = pathToFileURL(join(import.meta.dirname, '../dist/manatee-recovery.html')).href;

test('moves XLM and every listed asset held, in one transaction, and leaves what an account cannot hold', async ({ page }) => {
  if (testAsset === null) throw new Error('no test asset on this network');
  const ex = await newExchange();
  const w = await createWallet(ex, 6n * XLM);
  await mintTestAsset(w.account, 40n * XLM);
  const other = await createWallet(ex, 1n * XLM);
  const noTrustline = Keypair.random().publicKey();
  await createAccount(ex, noTrustline, 2n * XLM);

  await page.goto(PAGE);
  await page.getByRole('radio', { name: 'Other' }).click();
  await page.locator('#network-file').setInputFiles(networkFileFor(mkdtempSync(join(tmpdir(), 'recovery-'))));
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Recovery code').fill(w.words);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Your wallet' })).toBeVisible();
  // Both, one line each.
  // (The wallet holds the 6 XLM and what its fee account moved in at creation.)
  const xlm = await readTokenBalance(cfg, cfg.nativeToken, w.account);
  const xlmText = formatAmount(xlm, 7);
  await expect(page.locator('.kv .line')).toHaveText([`${xlmText} XLM`, '40 TEST']);

  const moveEverything = async (to: string) => {
    await page.getByRole('button', { name: 'Move assets' }).click();
    await page.getByLabel('To').fill(to);
    await page.getByRole('button', { name: 'Everything' }).click();
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByRole('heading', { name: 'Check and confirm' })).toBeVisible({ timeout: 60_000 });
  };

  // An account without a trustline for TEST: XLM goes, TEST stays, and the summary says so.
  await moveEverything(noTrustline);
  await expect(page.locator('.kv dt')).toContainText(['What', 'XLM', 'To']);
  await expect(page.locator('.kv dt', { hasText: 'TEST' })).toHaveCount(0);
  await expect(page.locator('.notice')).toContainText('TEST cannot go to this account and stays in the wallet.');
  await page.getByRole('button', { name: 'Back' }).click();

  // A contract: both, in one transaction.
  await moveEverything(other.account);
  await expect(page.locator('.kv dt')).toContainText(['What', 'XLM', 'TEST', 'To']);
  await expect(page.locator('.kv dd').nth(1)).toHaveText(xlmText);
  await expect(page.locator('.kv dd').nth(2)).toHaveText('40');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('.hash')).toHaveCount(1);
  expect(await readTokenBalance(cfg, testAsset.contract, w.account)).toBe(0n);
  expect(await readTokenBalance(cfg, cfg.nativeToken, w.account)).toBe(0n);
  expect(await readTokenBalance(cfg, testAsset.contract, other.account)).toBe(40n * XLM);
});

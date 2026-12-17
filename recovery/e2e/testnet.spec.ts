/**
 * The built file's own testnet entry, on the public testnet. Opt-in only:
 *
 *   npm run test:browser:testnet
 *
 * which sets MANATEE_TESTNET_RUN=1, MANATEE_ALLOW_TESTNET=1 and the testnet
 * network file (default $TMPDIR/manatee-testnet/network.json) used by the
 * Node side to create the wallet. The page itself uses only its built-in
 * Testnet choice and the RPC URL typed in.
 */
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk/base';
import { NETWORK_PASSPHRASE } from '@manatee/core';

const RUN = process.env['MANATEE_TESTNET_RUN'] === '1';
test.skip(!RUN, 'public testnet: run with npm run test:browser:testnet');

const PAGE = pathToFileURL(join(import.meta.dirname, '../dist/manatee-recovery.html')).href;

test('recovers a testnet wallet with the built-in Testnet choice', async ({ page }) => {
  test.setTimeout(900_000);
  // Imported here so that the network guard in kit.ts runs only when asked for.
  const { XLM, cfg, createWallet, network, newExchange } = await import('./kit.ts');
  const { readTokenBalance } = await import('@manatee/chain');
  expect(network.networkPassphrase).toBe(NETWORK_PASSPHRASE.testnet);
  const balance = (a: string) => readTokenBalance(cfg, cfg.nativeToken, a);

  const ex = await newExchange();
  const w = await createWallet(ex, 12n * XLM);
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto(PAGE);
  await page.getByRole('button', { name: 'I have my recovery card' }).click();
  await page.getByRole('radio', { name: 'Testnet' }).click();
  await page.getByRole('button', { name: /^RPC server/ }).click();
  await page.getByLabel('RPC URL').fill(network.rpcUrl);
  await page.getByRole('textbox', { name: 'Word 1', exact: true }).fill(w.words);

  const started = Date.now();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('button', { name: 'Move assets' })).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('.network-name')).toHaveText('Recovery · Testnet');
  const found = Date.now();

  const to = Keypair.random().publicKey();
  await page.getByRole('button', { name: 'Move assets' }).click();
  await page.getByLabel('To', { exact: true }).fill(to);
  await page.getByLabel('Amount').fill('5');
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByRole('heading', { name: 'You are moving' })).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('.kv')).toContainText('Fees paid byRelay account');
  const confirmAt = Date.now();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 300_000 });
  const moved = Date.now();
  expect(await balance(to)).toBe(5n * XLM);
  await expect(page.locator('.hashes a')).toHaveAttribute('href', /^https:\/\/stellar\.expert\/explorer\/testnet\/tx\/[0-9a-f]{64}$/);
  console.log(`testnet timings: found ${(found - started) / 1000}s, to review ${(confirmAt - found) / 1000}s (includes typing), confirm to confirmed ${(moved - confirmAt) / 1000}s, total ${(moved - started) / 1000}s`);

  await page.getByRole('button', { name: 'Back to the wallet' }).click();
  await page.getByRole('button', { name: 'Leave' }).click();
  await expect(page.getByRole('heading', { name: 'Cleared' })).toBeVisible();
  const storage = await page.evaluate(async () => ({
    local: localStorage.length,
    session: sessionStorage.length,
    cookies: document.cookie,
    dbs: (await indexedDB.databases()).length,
  }));
  expect(storage).toEqual({ local: 0, session: 0, cookies: '', dbs: 0 });
  // The browser writes the RPC URL in its normal form (a bare host gets a trailing slash).
  const rpc = new URL(network.rpcUrl).href;
  expect(requests.filter((u) => u !== PAGE && u !== rpc)).toEqual([]);
  console.log(`testnet: ${requests.filter((u) => u === rpc).length} requests, all to ${rpc}`);
  expect(errors).toEqual([]);
});

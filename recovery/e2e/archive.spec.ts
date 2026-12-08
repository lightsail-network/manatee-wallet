/**
 * The recovery tool's worst case on the archive network (contracts/scripts/archive-network.sh):
 * wallets left idle until their instance and recovery rule and signer entries
 * are archived, then recovered from 24 words in the page opened from disk,
 * with each of the three ways to pay. (The XLM balance, the index record and
 * rule 0 are extended by contracts and cannot be archived on a test network:
 * see packages/chain/test/archive.)
 *
 *   MANATEE_NETWORK_FILE=$TMPDIR/manatee-archive/network.json npx playwright test e2e/archive.spec.ts
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type Page, expect, test } from '@playwright/test';
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk/base';
import {
  prepareSweepFeeAccount,
  readContract,
  readTokenBalance,
  readWalletAccount,
  simulateReadDetailed,
  softwareFeePayer,
} from '@manatee/chain';
import { scvBytes } from '@manatee/core';
import { XLM, cfg, confirm, createAccount, createWallet, network, networkFileFor, newExchange } from './kit.ts';

test.skip(!process.env['MANATEE_NETWORK_FILE'], 'needs the archive network: set MANATEE_NETWORK_FILE');

const PAGE = pathToFileURL(join(import.meta.dirname, '../dist/manatee-recovery.html')).href;
const balance = (a: string) => readTokenBalance(cfg, cfg.nativeToken, a);
type Wallet = Awaited<ReturnType<typeof createWallet>>;

async function archived(w: Wallet): Promise<boolean> {
  const [instance, index, account] = await Promise.all([
    readContract(cfg, w.account),
    simulateReadDetailed(cfg, cfg.contracts.recoveryIndex, 'get', [scvBytes(w.keys.lookup.publicKey)]),
    readWalletAccount(cfg, w.account),
  ]);
  void index;
  return instance.state === 'archived' && account.state === 'archived' && account.value.archivedEntries.length >= 3;
}

async function openWallet(page: Page, w: Wallet) {
  await page.goto(PAGE);
  await page.getByRole('radio', { name: 'Other' }).click();
  await page.locator('#network-file').setInputFiles(networkFileFor(mkdtempSync(join(tmpdir(), 'recovery-'))));
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Recovery code').fill(w.words);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.locator('.addr')).toHaveText(w.account);
}

async function moveEverything(page: Page, to: string) {
  await page.getByRole('button', { name: 'Move assets' }).click();
  await page.getByLabel('To').fill(to);
  await page.getByRole('button', { name: 'Everything' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
}

test('recovers wallets whose entries are archived, paying each of the three ways', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  const ex = await newExchange();
  const wallets = [await createWallet(ex, 15n * XLM), await createWallet(ex, 15n * XLM), await createWallet(ex, 15n * XLM)];
  // The second wallet's fee account is emptied first, so the backup signer's own account must pay.
  const w2 = wallets[1]!;
  const sweepPayer = softwareFeePayer(w2.plan.feeAccount, w2.keys.backupFeeSigner.secretKey);
  await confirm(await prepareSweepFeeAccount(cfg, { feePayer: sweepPayer, destination: ex.keypair.publicKey() }), sweepPayer);
  await expect.poll(async () => (await Promise.all(wallets.map(archived))).every(Boolean), { timeout: 240_000, intervals: [3000] }).toBe(true);

  // 1. Paid by the wallet's fee account.
  const w1 = wallets[0]!;
  const to1 = Keypair.random().publicKey();
  const all1 = await balance(w1.account);
  await openWallet(page, w1);
  await moveEverything(page, to1);
  await expect(page.getByRole('heading', { name: 'Check and confirm' })).toBeVisible();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 120_000 });
  expect(await balance(to1)).toBe(all1);
  expect(await balance(w1.account)).toBe(0n);
  await page.getByRole('button', { name: 'Done' }).click();

  // 2. Paid by the backup signer's own account, funded while the page waits.
  const to2 = Keypair.random().publicKey();
  const all2 = await balance(w2.account);
  await openWallet(page, w2);
  await moveEverything(page, to2);
  await expect(page.getByRole('heading', { name: 'Send a few XLM to this address' })).toBeVisible();
  await createAccount(ex, w2.backupAddress, 3n * XLM);
  await expect(page.getByRole('heading', { name: 'Check and confirm' })).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 120_000 });
  expect(await balance(to2)).toBe(all2);
  await page.getByRole('button', { name: 'Done' }).click();

  // 3. Exported, signed and submitted elsewhere.
  const w3 = wallets[2]!;
  const to3 = Keypair.random().publicKey();
  const all3 = await balance(w3.account);
  await openWallet(page, w3);
  await moveEverything(page, to3);
  await page.getByRole('button', { name: 'Export for someone else to sign' }).click();
  await page.getByLabel('Account that signs and pays (G…)').fill(ex.keypair.publicKey());
  await page.getByRole('button', { name: 'Continue' }).click();
  const tx = TransactionBuilder.fromXDR(await page.getByLabel('Transaction').inputValue(), cfg.networkPassphrase);
  tx.sign(ex.keypair);
  const sent = await cfg.rpc.sendTransaction(tx.toEnvelope().toXDR('base64'));
  expect(sent.status).toBe('PENDING');
  await expect.poll(async () => (await cfg.rpc.getTransaction(sent.hash)).status, { timeout: 60_000 }).toBe('SUCCESS');
  expect(await balance(to3)).toBe(all3);

  expect(requests.filter((u) => u !== PAGE && u !== network.rpcUrl)).toEqual([]);
  expect(errors).toEqual([]);
});

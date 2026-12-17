/**
 * The recovery tool's worst case on the archive network (contracts/scripts/archive-network.sh):
 * wallets left idle until their instance and recovery rule and signer entries
 * are archived, then recovered from 24 words in the page opened from disk:
 * all their XLM moved out, paid by the Relay account, or (where an older
 * tool merged the Relay account away) by the backup signer's own account,
 * funded while the page waits. (The XLM balance, the index record and rule
 * 0 are extended by contracts and cannot be archived on a test network: see
 * packages/chain/test/archive.)
 *
 *   MANATEE_NETWORK_FILE=$TMPDIR/manatee-archive/network.json npx playwright test e2e/archive.spec.ts
 */
import { type Page, expect, test } from '@playwright/test';
import { Keypair, Operation } from '@stellar/stellar-sdk/base';
import { prepareClassic, readContract, readTokenBalance, readWalletAccount, softwareFeePayer } from '@manatee/chain';
import { PAGE, XLM, cfg, confirm, createAccount, createWallet, enterWords, network, newExchange } from './kit.ts';

test.skip(!process.env['MANATEE_NETWORK_FILE'], 'needs the archive network: set MANATEE_NETWORK_FILE');

const balance = (a: string) => readTokenBalance(cfg, cfg.nativeToken, a);
type Wallet = Awaited<ReturnType<typeof createWallet>>;

async function archived(w: Wallet): Promise<boolean> {
  const [instance, account] = await Promise.all([readContract(cfg, w.account), readWalletAccount(cfg, w.account)]);
  return instance.state === 'archived' && account.state === 'archived' && account.value.archivedEntries.length >= 3;
}

/** All of the wallet's XLM to `to`, up to the confirmation. */
async function moveAll(page: Page, w: Wallet, to: string) {
  await enterWords(page, w.words);
  await page.getByRole('button', { name: 'Move assets' }).click();
  await page.getByLabel('To', { exact: true }).fill(to);
  await page.getByRole('button', { name: 'Max' }).click();
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByRole('heading', { name: 'You are moving' })).toBeVisible();
}

test('recovers wallets whose entries are archived, paid by the Relay account or the backup signer', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  const ex = await newExchange();
  const wallets = [await createWallet(ex, 15n * XLM), await createWallet(ex, 15n * XLM)];
  // The second wallet's Relay account is merged away first (as an older tool could), so the backup signer's own account must pay.
  const w2 = wallets[1]!;
  const mergePayer = softwareFeePayer(w2.plan.feeAccount, w2.keys.backupFeeSigner.secretKey);
  const merge = Operation.accountMerge({ destination: ex.keypair.publicKey() });
  await confirm(await prepareClassic(cfg, { feePayer: mergePayer, operations: [merge], label: 'merge' }), mergePayer);
  await expect.poll(async () => (await Promise.all(wallets.map(archived))).every(Boolean), { timeout: 240_000, intervals: [3000] }).toBe(true);

  // 1. Paid by the Relay account.
  const w1 = wallets[0]!;
  const to1 = Keypair.random().publicKey();
  const all1 = await balance(w1.account);
  await moveAll(page, w1, to1);
  await expect(page.locator('.kv')).toContainText('Fees paid byRelay account');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 120_000 });
  expect(await balance(to1)).toBe(all1);
  expect(await balance(w1.account)).toBe(0n);
  await page.getByRole('button', { name: 'Back to the wallet' }).click();
  await page.getByRole('button', { name: 'Leave' }).click();

  // 2. No Relay account: XLM to the backup signer's own address, on the same page; it goes on by itself.
  const to2 = Keypair.random().publicKey();
  const all2 = await balance(w2.account);
  await moveAll(page, w2, to2);
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Top up the Relay account' })).toBeVisible();
  await expect(page.locator('.fee-addr .addr-text')).toHaveText(w2.backupAddress);
  await createAccount(ex, w2.backupAddress, 3n * XLM);
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 120_000 });
  expect(await balance(to2)).toBe(all2);

  expect(requests.filter((u) => u !== PAGE && u !== network.rpcUrl)).toEqual([]);
  expect(errors).toEqual([]);
});

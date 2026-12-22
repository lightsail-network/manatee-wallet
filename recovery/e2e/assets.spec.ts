/**
 * Assets other than XLM, one at a time: the local network's listed TEST
 * asset, refused before anything is signed when the account cannot receive
 * it; a token by its contract, marked unverified; and what is in the Relay
 * account, moved into the wallet only when the person asks, its trustline
 * left as it is.
 */
import { expect, test } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk/base';
import { type ListedAsset, DEFAULT_FEE_RULES, feeAccountStatus, paymentOp, prepareClassic, readBalances, readClassicAccount, readTokenBalance } from '@manatee/chain';
import { showAmount, shorten } from '../src/logic.ts';
import { XLM, cfg, confirm, createAccount, createWallet, enterWords, mintTestAsset, newExchange, relayTakesTestAsset, testAsset } from './kit.ts';

test('moves one listed asset, and refuses an account that cannot receive it', async ({ page }) => {
  if (testAsset === null) throw new Error('no test asset on this network');
  const ex = await newExchange();
  const w = await createWallet(ex, 6n * XLM);
  await mintTestAsset(w.account, 40n * XLM);
  const other = await createWallet(ex, 1n * XLM);
  const noTrustline = Keypair.random().publicKey();
  await createAccount(ex, noTrustline, 2n * XLM);

  await enterWords(page, w.words);
  await expect(page.locator('.holdings .holding')).toHaveText([/TEST.*40\.00/]);
  // Its row opens Move with it chosen.
  await page.locator('.holdings .holding').first().click();
  await expect(page.getByRole('radio', { name: 'TEST' })).toHaveAttribute('aria-checked', 'true');

  // An account without a trustline for TEST: said under the asset, and Review cannot be pressed.
  await page.getByLabel('To', { exact: true }).fill(noTrustline);
  await expect(page.getByText('This account cannot receive TEST.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review' })).toBeDisabled();
  // XLM it can receive.
  await page.getByRole('radio', { name: 'XLM' }).click();
  await expect(page.getByText('This account cannot receive TEST.')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Review' })).toBeEnabled();

  // To a contract: all of it, with Max.
  await page.getByRole('radio', { name: 'TEST' }).click();
  await page.getByLabel('To', { exact: true }).fill(other.account);
  await page.getByRole('button', { name: 'Max' }).click();
  await expect(page.getByLabel('Amount')).toHaveValue('40');
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.locator('.going')).toHaveText('40.00TEST');
  await expect(page.getByText('Make sure this contract can handle this token, or it may be lost.')).toBeVisible();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 120_000 });
  expect(await readTokenBalance(cfg, testAsset.contract, w.account)).toBe(0n);
  expect(await readTokenBalance(cfg, testAsset.contract, other.account)).toBe(40n * XLM);
});

test('moves a token by its contract, marked unverified', async ({ page }) => {
  if (testAsset === null) throw new Error('no test asset on this network');
  const ex = await newExchange();
  const w = await createWallet(ex, 6n * XLM);
  await mintTestAsset(w.account, 12n * XLM);
  const other = await createWallet(ex, 1n * XLM);

  await enterWords(page, w.words);
  await page.getByRole('button', { name: 'Move assets' }).click();
  await page.getByLabel('To', { exact: true }).fill(other.account);
  await page.getByRole('radio', { name: 'Other token' }).click();
  // Not a token: the wallet's own contract.
  await page.getByLabel('Token contract').fill(w.account);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('This is not a token contract.')).toBeVisible();
  await page.getByLabel('Token contract').fill(testAsset.contract);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.locator('.token-read')).toContainText('UnverifiedTEST');
  await expect(page.locator('.token-read .bal')).toHaveText('12.00');
  await page.getByLabel('Amount').fill('5');
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.locator('.going')).toHaveText('5.00TEST');
  await expect(page.locator('.token-kv')).toHaveText(`Token contract${shorten(testAsset.contract)}`);
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 120_000 });
  expect(await readTokenBalance(cfg, testAsset.contract, other.account)).toBe(5n * XLM);
});

test('what is in the Relay account goes into the wallet only when asked, its trustline left', async ({ page }) => {
  if (testAsset === null) throw new Error('no test asset on this network');
  const ex = await newExchange();
  const w = await createWallet(ex, 6n * XLM);
  await relayTakesTestAsset(w);
  await mintTestAsset(w.plan.feeAccount, 250n * XLM);
  await confirm(await prepareClassic(cfg, { feePayer: ex.payer, operations: [paymentOp(w.plan.feeAccount, 10n * XLM)], label: 'to relay' }), ex.payer);
  const relay = await readClassicAccount(cfg, w.plan.feeAccount);
  if (relay.state !== 'live') throw new Error('no Relay account');
  const excess = feeAccountStatus(cfg, relay.value).excess;
  const walletXlm = await readTokenBalance(cfg, cfg.nativeToken, w.account);

  await enterWords(page, w.words);
  // One notice for both, the asset first.
  await expect(page.locator('.notice.relay-first')).toHaveCount(1);
  await expect(page.getByText(`250.00 TEST and ${showAmount(excess, 7)} XLM are in the Relay account`)).toBeVisible();
  // Nothing moves on its own.
  await page.waitForTimeout(3000);
  const lines = () => readBalances(cfg, { holder: w.account, tokens: [], account: w.plan.feeAccount, accountAssets: [{ ...testAsset, domain: '', order: 1, icon: null } as ListedAsset] });
  expect((await lines()).lines.get(testAsset.contract)?.balance).toBe(250n * XLM);

  await page.getByRole('link', { name: 'Passkeys and settings' }).click();
  await page.getByRole('link', { name: 'Relay account' }).click();
  await expect(page.locator('.fee-bal')).toHaveText('2.00 XLM');
  await expect(page.locator('.in-relay .asset-name b')).toHaveText(['TEST', 'XLM']);
  await expect(page.locator('.in-relay .bal')).toHaveText(['250.00', showAmount(excess, 7)]);
  await page.getByRole('button', { name: 'Move into the wallet' }).click();
  await expect(page.locator('.going li')).toHaveText(['250.00TEST', `${showAmount(excess, 7)}XLM`]);
  await expect(page.locator('.kv')).toHaveText('Fee fromRelay accountNetwork feeabout 0.01 XLM each');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('.hashes li')).toHaveCount(2);

  // In the wallet; the trustline is still there, empty; the Relay account keeps its fee balance.
  expect(await readTokenBalance(cfg, testAsset.contract, w.account)).toBe(250n * XLM);
  expect(await readTokenBalance(cfg, cfg.nativeToken, w.account)).toBeGreaterThan(walletXlm + excess - XLM / 10n);
  const after = await lines();
  expect(after.lines.get(testAsset.contract)?.balance).toBe(0n);
  // What it keeps: 2 XLM, and what the network refunded of the fees it was charged at most.
  const kept = after.account?.state === 'live' ? feeAccountStatus(cfg, after.account.value).spendable : 0n;
  expect(kept).toBeGreaterThanOrEqual(DEFAULT_FEE_RULES.keepSpendable);
  expect(kept).toBeLessThan(DEFAULT_FEE_RULES.keepSpendable + DEFAULT_FEE_RULES.moveThreshold);
  await page.getByRole('button', { name: 'Back to the wallet' }).click();
  await expect(page.getByText(/is in the Relay account/)).toHaveCount(0);
});

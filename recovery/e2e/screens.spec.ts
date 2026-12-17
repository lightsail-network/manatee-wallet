/**
 * Every screen of the tool, reached the way a person reaches it, at phone
 * (390 × 844) and desktop (1280 × 800) width, written to
 * dist/screenshots (or MANATEE_SHOTS) as <screen>-<width>.png. Wallets are
 * created on the local network just before.
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Page, expect, test } from '@playwright/test';
import { feeAccountStatus, findWalletByRecoveryCode, paymentOp, prepareAddPasskey, prepareClassic, readClassicAccount, recoveryAuthorization } from '@manatee/chain';
import { decodeContractAddress, deriveFeeKeyPair, generateRecoveryCode, secureRandomBytes } from '@manatee/core';
import { SoftAuthenticator } from '@manatee/core/testing';
import { Keypair } from '@stellar/stellar-sdk/base';
import { PAGE, XLM, addRequest, cfg, confirm, createAccount, createWallet, enterWords, issueAsset, mint, mintTestAsset, network, newExchange, pairingCode, relayTakesTestAsset, testAsset } from './kit.ts';

const OUT = process.env['MANATEE_SHOTS'] ?? join(import.meta.dirname, '../dist/screenshots');
mkdirSync(OUT, { recursive: true });

/** The screen as it is now, at both widths; the page is left at phone width. */
async function shot(page: Page, name: string): Promise<void> {
  for (const [width, height] of [
    [390, 844],
    [1280, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(OUT, `${name}-${width}.png`), fullPage: true, animations: 'disabled', caret: 'hide' });
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

/** Holds the page's RPC requests of `method` until `hold` settles. */
const holdRpc = (page: Page, method: string, hold: Promise<void>) =>
  page.route(network.rpcUrl, async (route) => {
    if ((route.request().postDataJSON() as { method?: string }).method === method) await hold;
    await route.continue();
  });

test.use({ viewport: { width: 390, height: 844 } });

test('the intro, served and from a file', async ({ page }) => {
  const html = readFileSync(new URL(PAGE));
  await page.route('https://recovery.manateewallet.com/**', (route) => route.fulfill({ body: html, contentType: 'text/html' }));
  await page.goto('https://recovery.manateewallet.com/');
  await expect(page.getByText('recovery.manateewallet.com', { exact: true })).toBeVisible();
  await shot(page, 'intro');
  await page.goto(PAGE);
  await expect(page.getByText('You opened a downloaded copy')).toBeVisible();
  await shot(page, 'intro-file');
});

test('the words', async ({ page }) => {
  const words = generateRecoveryCode();
  await page.goto(PAGE);
  await page.getByRole('button', { name: 'I have my recovery card' }).click();
  await shot(page, 'words');
  await page.getByRole('button', { name: /^RPC server/ }).click();
  await shot(page, 'words-rpc');
  await page.getByRole('button', { name: /^RPC server/ }).click();
  await page.getByRole('radio', { name: 'Testnet' }).click();
  await shot(page, 'words-testnet');
  await page.getByRole('radio', { name: 'Mainnet' }).click();
  await page.getByRole('textbox', { name: 'Word 1', exact: true }).fill(words);
  await shot(page, 'words-filled');
  const seventh = page.getByRole('textbox', { name: 'Word 7', exact: true });
  await seventh.fill('bacom');
  await seventh.blur();
  await expect(page.getByText('Word 7 is not in the word list.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();
  await shot(page, 'words-bad');
});

test('looking, and a code not in the index', async ({ page }) => {
  let release = () => {};
  await holdRpc(page, 'simulateTransaction', new Promise<void>((r) => (release = r)));
  await enterWords(page, generateRecoveryCode());
  await expect(page.getByText('Looking for your wallet')).toBeVisible();
  await shot(page, 'looking');
  release();
  await expect(page.getByRole('heading', { name: 'Wallet address' })).toBeVisible();
  await shot(page, 'not-in-index');
});

test('the wallet, settings, passkeys and moving assets', async ({ page }) => {
  if (testAsset === null) throw new Error('no test asset on this network');
  const ex = await newExchange();
  const w = await createWallet(ex, 1284n * XLM);
  await mintTestAsset(w.account, 250n * XLM);
  await enterWords(page, w.words);
  await expect(page.getByRole('button', { name: 'Move assets' })).toBeVisible();
  await shot(page, 'wallet');

  await page.getByRole('link', { name: 'Passkeys and settings' }).click();
  await shot(page, 'settings');
  await page.getByRole('link', { name: 'Relay account' }).click();
  await shot(page, 'relay');
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('link', { name: 'RPC server' }).click();
  await shot(page, 'rpc');
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Remove' }).first().click();
  await shot(page, 'remove');
  await page.getByRole('button', { name: 'Remove' }).click();
  await shot(page, 'confirm-remove');
  await page.getByRole('link', { name: 'Cancel' }).click();

  // Adding a passkey: the pairing code, then a request made on the wallet's site (here: localhost).
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  await shot(page, 'add');
  const pairingText = await pairingCode(page);
  await page.getByRole('button', { name: 'Next' }).click();
  await shot(page, 'add-request');
  await page.getByLabel('Request').fill(addRequest(w.account, pairingText).request);
  await page.getByRole('button', { name: 'Check request' }).click();
  await shot(page, 'confirm-add');
  await page.getByRole('link', { name: 'Cancel' }).click();

  // Moving: XLM, the listed asset, one an account cannot receive, another token.
  await page.getByRole('button', { name: 'Move assets' }).click();
  const to = Keypair.random().publicKey();
  await createAccount(ex, to, 2n * XLM);
  await page.getByLabel('To', { exact: true }).fill(to);
  await page.getByLabel('Amount').fill('200');
  await shot(page, 'move');
  await page.getByRole('radio', { name: testAsset.code }).click();
  await page.getByRole('button', { name: 'Max' }).click();
  await expect(page.getByText(`This account cannot receive ${testAsset.code}.`)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Review' })).toBeDisabled();
  await shot(page, 'move-blocked');
  await page.getByLabel('To', { exact: true }).fill(w.plan.feeAccount);
  await expect(page.getByText(`This account cannot receive ${testAsset.code}.`)).toBeVisible();
  await page.getByLabel('To', { exact: true }).fill(testAsset.issuer);
  await expect(page.getByText(`This account cannot receive ${testAsset.code}.`)).toBeHidden();
  await shot(page, 'move-asset');
  await page.getByRole('radio', { name: 'Other token' }).click();
  await shot(page, 'move-other');
  await page.getByLabel('Token contract').fill(w.account);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('This is not a token contract.')).toBeVisible();
  await shot(page, 'move-other-bad');
  await page.getByLabel('Token contract').fill(testAsset.contract);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Unverified')).toBeVisible();
  await page.getByLabel('Amount').fill('5');
  await shot(page, 'move-other-read');
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByRole('heading', { name: 'You are moving' })).toBeVisible();
  await shot(page, 'confirm-other');
  await page.getByRole('link', { name: 'Back' }).click();
  await page.getByRole('radio', { name: 'XLM' }).click();
  await page.getByLabel('To', { exact: true }).fill(to);
  await page.getByLabel('Amount').fill('200');
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByRole('heading', { name: 'You are moving' })).toBeVisible();
  await shot(page, 'confirm');

  // Working (held at the network), then done.
  let release = () => {};
  await holdRpc(page, 'sendTransaction', new Promise<void>((r) => (release = r)));
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Working' })).toBeVisible();
  await shot(page, 'working');
  release();
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 120_000 });
  await shot(page, 'done');
  await page.unrouteAll({ behavior: 'wait' });

  // Failed: the network cannot be reached while the transaction is built.
  await page.getByRole('button', { name: 'Back to the wallet' }).click();
  await page.getByRole('button', { name: 'Move assets' }).click();
  await page.getByLabel('To', { exact: true }).fill(to);
  await page.getByLabel('Amount').fill('1');
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByRole('heading', { name: 'You are moving' })).toBeVisible();
  await page.route(network.rpcUrl, (route) => route.abort());
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'It did not go through' })).toBeVisible();
  await shot(page, 'failed');
  await page.unrouteAll({ behavior: 'wait' });
  await page.getByRole('button', { name: 'Back' }).click();
  await page.getByRole('link', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Leave' }).click();
  await shot(page, 'cleared');
});

test('the Relay account: what is in it, an update it needs, and fees it cannot pay', async ({ page }) => {
  if (testAsset === null) throw new Error('no test asset on this network');
  const ex = await newExchange();
  const w = await createWallet(ex, 1284n * XLM);
  await mintTestAsset(w.account, 18_400n * XLM);
  await relayTakesTestAsset(w);
  await mintTestAsset(w.plan.feeAccount, 250n * XLM);
  await enterWords(page, w.words);
  await expect(page.getByText(`250.00 ${testAsset.code} is in the Relay account`)).toBeVisible();
  await shot(page, 'wallet-relay-assets');
  await page.getByRole('link', { name: 'Passkeys and settings' }).click();
  await page.getByRole('link', { name: 'Relay account' }).click();
  await shot(page, 'relay-assets');
  await page.getByRole('button', { name: 'Move into the wallet' }).click();
  await shot(page, 'confirm-into');
  await page.getByRole('link', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Leave' }).click();

  // A passkey added without its fee key on the Relay account; then the Relay account spends what it can.
  const found = await findWalletByRecoveryCode(cfg, w.words);
  if (found.state !== 'found') throw new Error('not found');
  const authenticator = new SoftAuthenticator({ secretKey: secureRandomBytes(32), credentialId: secureRandomBytes(16) });
  const fee = deriveFeeKeyPair(secureRandomBytes(32), decodeContractAddress(w.account));
  const passkey = { publicKey: authenticator.key, feePublicKey: fee.publicKey, credentialId: authenticator.credentialId };
  await confirm((await prepareAddPasskey(cfg, { feePayer: w.feePayer, authorization: recoveryAuthorization(found), name: 'manatee#02', passkey })).record, w.feePayer);
  const relay = await readClassicAccount(cfg, w.plan.feeAccount);
  if (relay.state !== 'live') throw new Error('no Relay account');
  await confirm(await prepareClassic(cfg, { feePayer: w.feePayer, operations: [paymentOp(ex.keypair.publicKey(), relay.value.spendable - 100_000n)], label: 'spend' }), w.feePayer);

  await page.getByRole('button', { name: 'Start again' }).click();
  await enterWords(page, w.words, { goto: false });
  await expect(page.getByText('Update the Relay account')).toBeVisible();
  await shot(page, 'wallet-relay');
  await page.getByRole('link', { name: 'Passkeys and settings' }).click();
  await page.getByRole('link', { name: 'Relay account' }).click();
  await shot(page, 'relay-needs');
  await page.getByRole('button', { name: 'Update' }).click();
  await shot(page, 'relay-update');
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByRole('heading', { name: 'You are updating' })).toBeVisible();
  await shot(page, 'confirm-update');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Top up the Relay account' })).toBeVisible();
  await shot(page, 'fees');
});

test('several things in the Relay account: one notice, one confirmation', async ({ page }) => {
  if (testAsset === null) throw new Error('no test asset on this network');
  const ex = await newExchange();
  const w = await createWallet(ex, 1284n * XLM);
  await mintTestAsset(w.account, 18_400n * XLM);
  // The test asset and 3 XLM above the fee balance.
  await relayTakesTestAsset(w);
  await mintTestAsset(w.plan.feeAccount, 250n * XLM);
  const topUpTo = async (excess: bigint) => {
    const relay = await readClassicAccount(cfg, w.plan.feeAccount);
    if (relay.state !== 'live') throw new Error('no Relay account');
    const send = feeAccountStatus(relay.value).keep + excess - relay.value.balance;
    await confirm(await prepareClassic(cfg, { feePayer: ex.payer, operations: [paymentOp(w.plan.feeAccount, send)], label: 'to relay' }), ex.payer);
  };
  await topUpTo(3n * XLM);
  await enterWords(page, w.words);
  await expect(page.getByText('250.00 TEST and 3.00 XLM are in the Relay account')).toBeVisible();
  await shot(page, 'wallet-relay-two');
  await page.getByRole('button', { name: 'Leave' }).click();

  // Two more listed assets (with the coins of AQUA and EURC), in the Relay account too.
  const aqua = await issueAsset('AQUA', 'AQUA.png');
  const eurc = await issueAsset('EURC', 'EURC.png');
  for (const [asset, amount] of [[aqua, 18n], [eurc, 40n]] as const) {
    await relayTakesTestAsset(w, asset);
    await mint(asset, w.plan.feeAccount, amount * XLM);
  }
  await topUpTo(3n * XLM);
  await page.getByRole('button', { name: 'Start again' }).click();
  await enterWords(page, w.words, { goto: false, assets: [aqua, eurc] });
  await expect(page.getByText('250.00 TEST, 18.00 AQUA and 2 more are in the Relay account')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Move into the wallet' })).toHaveCount(1);
  await shot(page, 'wallet-relay-many');
  await page.getByRole('link', { name: 'Passkeys and settings' }).click();
  await page.getByRole('link', { name: 'Relay account' }).click();
  await expect(page.locator('.in-relay .asset-name b')).toHaveText(['TEST', 'AQUA', 'EURC', 'XLM']);
  await shot(page, 'relay-many');
  await page.getByRole('button', { name: 'Move into the wallet' }).click();
  await expect(page.locator('.kv')).toContainText('about 0.01 XLM each');
  await shot(page, 'confirm-into-many');
});

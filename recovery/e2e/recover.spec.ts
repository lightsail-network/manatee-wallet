/**
 * The built file, opened from disk, recovers a wallet that this test created
 * on the local network just before: found from the words alone, XLM moved
 * out (paid by the Relay account), a passkey added from a new device's
 * request, the first passkey removed. The page talks to nothing but the RPC
 * and leaves nothing in storage.
 */
import { expect, test } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk/base';
import { checkPasskeyRule, readClassicAccount, readTokenBalance, readWalletAccount } from '@manatee/chain';
import { shorten } from '../src/logic.ts';
import { PAGE, XLM, addRequest, cfg, createWallet, loadNetworkFile, network, newExchange, pairingCode } from './kit.ts';

const balance = (a: string) => readTokenBalance(cfg, cfg.nativeToken, a);
const hex = (k: Uint8Array) => Buffer.from(k).toString('hex');

test('recovers a wallet from 24 words, from a page opened from disk', async ({ page }) => {
  const ex = await newExchange();
  const w = await createWallet(ex, 20n * XLM);
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  // Opened from a file: where a copy should come from, and no download.
  await page.goto(PAGE);
  await expect(page.getByText('You opened a downloaded copy')).toBeVisible();
  await expect(page.getByText('Download this page')).toHaveCount(0);
  await page.getByRole('button', { name: 'I have my recovery card' }).click();

  // A local network file; the words pasted, in capitals with extra spaces, into a box in the middle: they fill all 24.
  await loadNetworkFile(page);
  await expect(page.getByLabel('RPC URL')).toHaveValue(network.rpcUrl);
  await page.getByRole('textbox', { name: 'Word 9', exact: true }).fill(w.words.toUpperCase().replace(/ /g, '   '));
  await expect(page.getByRole('textbox', { name: 'Word 24', exact: true })).toHaveValue(w.words.split(' ')[23]!.toUpperCase());
  await page.getByRole('button', { name: 'Continue' }).click();

  // The wallet: found through the index.
  await expect(page.locator('.addr-copy code')).toHaveText(shorten(w.account));
  await expect(page.getByRole('button', { name: 'Move assets' })).toBeVisible();

  // XLM out, paid by the Relay account.
  const dest = Keypair.random().publicKey();
  await page.getByRole('button', { name: 'Move assets' }).click();
  await page.getByLabel('To', { exact: true }).fill(dest);
  await page.getByLabel('Amount').fill('0.5');
  await page.getByRole('button', { name: 'Review' }).click();
  // Below 1 XLM a new account cannot be created: said before anything is signed.
  await expect(page.getByText('A new account needs at least 1 XLM.')).toBeVisible();
  await page.getByLabel('Amount').fill('2');
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByRole('heading', { name: 'You are moving' })).toBeVisible();
  await expect(page.locator('.going')).toHaveText('2.00XLM');
  await expect(page.locator('.to .addr-text')).toHaveText(dest);
  await expect(page.locator('.kv')).toHaveText('Fees paid byRelay accountNetwork feeabout 0.01 XLM');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('.hashes li')).toHaveCount(1);
  await expect(page.locator('.hashes li').first()).toHaveAttribute('title', /^[0-9a-f]{64}$/);
  expect(await balance(dest)).toBe(2n * XLM);
  await page.getByRole('button', { name: 'Back to the wallet' }).click();

  // A passkey added from Settings, from a request made on the wallet's site (here: localhost).
  await page.getByRole('link', { name: 'Passkeys and settings' }).click();
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  const made = addRequest(w.account, await pairingCode(page));
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByLabel('Request').fill(made.request);
  await page.getByRole('button', { name: 'Check request' }).click();
  await expect(page.locator('.going')).toHaveText('manatee#02P-256 + ML-DSA-87');
  // Adding pays rent that is not known in advance: only who pays is said.
  await expect(page.locator('.kv')).toHaveText('Fees paid byRelay account');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 120_000 });
  // Two transactions: its fee key onto the Relay account, then its rule, hardened with the hash its request carries.
  await expect(page.locator('.hashes li')).toHaveCount(2);
  expect(await checkPasskeyRule(cfg, { account: w.account, passkey: made.passkey, hardeningKeyHash: made.hardeningKeyHash })).toMatchObject({ state: 'ok' });
  const relay = await readClassicAccount(cfg, w.plan.feeAccount);
  expect(relay.state === 'live' && relay.value.signers.map((x) => hex(x.publicKey))).toContain(hex(made.passkey.feePublicKey));
  await page.getByRole('button', { name: 'Back to the wallet' }).click();

  // The first passkey removed from Settings.
  await page.getByRole('link', { name: 'Passkeys and settings' }).click();
  await expect(page.locator('.card .name')).toHaveText(['manatee#01', 'manatee#02']);
  await page.getByRole('button', { name: 'Remove' }).first().click();
  await expect(page.getByRole('heading', { name: 'Remove manatee#01?' })).toBeVisible();
  await page.getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('.going')).toHaveText('manatee#01P-256');
  await expect(page.locator('.kv')).toHaveText('Fees paid byRelay account');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 120_000 });
  const after = await readWalletAccount(cfg, w.account);
  expect(after.state === 'live' && after.value.view.passkeys.map((p) => p.rule.name)).toEqual(['manatee#02']);
  await page.getByRole('button', { name: 'Back to the wallet' }).click();
  await page.getByRole('link', { name: 'Passkeys and settings' }).click();
  await expect(page.locator('.card .name')).toHaveText(['manatee#02']);
  await page.getByRole('link', { name: 'Wallet' }).click();

  // Leaving: cleared, nothing stored, nothing asked of anyone but the RPC.
  await page.getByRole('button', { name: 'Leave' }).click();
  await expect(page.getByRole('heading', { name: 'Cleared' })).toBeVisible();
  const storage = await page.evaluate(async () => ({
    local: localStorage.length,
    session: sessionStorage.length,
    cookies: document.cookie,
    dbs: (await indexedDB.databases()).length,
    caches: 'caches' in globalThis ? (await caches.keys()).length : 0,
    text: document.body.innerText,
  }));
  expect(storage).toMatchObject({ local: 0, session: 0, cookies: '', dbs: 0, caches: 0 });
  expect(storage.text.toLowerCase()).not.toContain(w.words.split(' ').slice(0, 2).join(' '));
  await page.getByRole('button', { name: 'Start again' }).click();
  await page.getByRole('button', { name: 'I have my recovery card' }).click();
  for (const n of [1, 9, 24]) await expect(page.getByRole('textbox', { name: `Word ${n}`, exact: true })).toHaveValue('');
  expect(requests.filter((u) => u !== PAGE && u !== network.rpcUrl)).toEqual([]);
  expect(errors).toEqual([]);
});

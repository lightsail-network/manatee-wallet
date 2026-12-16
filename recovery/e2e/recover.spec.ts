/**
 * The built file, opened from disk, recovers a wallet that this test created
 * on the local network just before: found from the words alone, XLM moved
 * out with each of the three ways to pay, the fee account emptied, a passkey
 * removed, the recovery code replaced. The page talks to nothing but the RPC
 * and leaves nothing in storage.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from '@playwright/test';
import { TransactionBuilder } from '@stellar/stellar-sdk/base';
import { checkPasskeyRule, findWalletByRecoveryCode, lookupRecoveryIndex, readClassicAccount, readTokenBalance, readWalletAccount } from '@manatee/chain';
import { Keypair } from '@stellar/stellar-sdk/base';
import { addRequestChallenge, buildAddRequest, decodeContractAddress, deriveFeeKeyPair, deriveHardeningKeyPair, mlDsaPublicKeyHash, parsePairingCode, secureRandomBytes } from '@manatee/core';
import { SoftAuthenticator } from '@manatee/core/testing';
import { XLM, cfg, createAccount, createWallet, network, networkFileFor, newExchange } from './kit.ts';

const PAGE = pathToFileURL(join(import.meta.dirname, '../dist/manatee-recovery.html')).href;
const balance = (a: string) => readTokenBalance(cfg, cfg.nativeToken, a);

test('recovers a wallet from 24 words, from a page opened from disk', async ({ page }) => {
  const ex = await newExchange();
  const w = await createWallet(ex, 20n * XLM);
  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  await page.goto(PAGE);
  // Network: a local network file.
  await page.getByRole('radio', { name: 'Other' }).click();
  await page.locator('#network-file').setInputFiles(networkFileFor(mkdtempSync(join(tmpdir(), 'recovery-'))));
  await expect(page.getByLabel('RPC URL')).toHaveValue(network.rpcUrl);
  await page.getByRole('button', { name: 'Continue' }).click();

  // Words: found through the index.
  await page.getByLabel('Recovery code').fill(w.words.toUpperCase().replace(/ /g, '   '));
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Your wallet' })).toBeVisible();
  await expect(page.locator('.addr')).toHaveText(w.account);
  await expect(page.locator('.keys')).toContainText('manatee#01');
  await expect(page.locator('.keys')).toContainText('Recovery code');

  const moveXlm = async (to: string, amount: string) => {
    await page.getByRole('button', { name: 'Move assets' }).click();
    await page.getByLabel('To').fill(to);
    await page.getByLabel('Amount').fill(amount);
    await page.getByRole('button', { name: 'Continue' }).click();
  };
  const confirmAndFinish = async () => {
    await expect(page.getByRole('heading', { name: 'Check and confirm' })).toBeVisible();
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 120_000 });
    await expect(page.locator('.hash').first()).toHaveText(/^[0-9a-f]{64}$/);
  };

  // 1. Paid by the wallet's fee account.
  const dest = Keypair.random().publicKey();
  await moveXlm(dest, '2');
  await expect(page.locator('.kv')).toContainText(w.plan.feeAccount.slice(0, 6));
  await confirmAndFinish();
  expect(await balance(dest)).toBe(2n * XLM);
  await page.getByRole('button', { name: 'Back to the wallet' }).click();

  // A passkey added from an add request made on the wallet's site (here: localhost).
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  const pairing = parsePairingCode((await page.locator('.addr').textContent()) ?? '');
  const authenticator = new SoftAuthenticator({ secretKey: secureRandomBytes(32), credentialId: secureRandomBytes(16), rpId: 'localhost', origin: 'http://localhost' });
  const newPrf = secureRandomBytes(32);
  const newFee = deriveFeeKeyPair(newPrf, decodeContractAddress(w.account));
  const hardeningKeyHash = mlDsaPublicKeyHash(deriveHardeningKeyPair(newPrf, decodeContractAddress(w.account)).publicKey);
  const newPasskey = { publicKey: authenticator.key, hardeningKeyHash, feePublicKey: newFee.publicKey, credentialId: authenticator.credentialId };
  await page.getByLabel('Add request').fill(buildAddRequest(newPasskey, authenticator.assert(addRequestChallenge(pairing, newPasskey))));
  await page.getByRole('button', { name: 'Continue' }).click();
  await confirmAndFinish();
  const added = await readWalletAccount(cfg, w.account);
  expect(added.state === 'live' && added.value.view.passkeys.map((p) => p.rule.name)).toEqual(['manatee#01', 'manatee#02']);
  // Hardened, with the hash the request carries.
  expect(await checkPasskeyRule(cfg, { account: w.account, passkey: newPasskey, hardeningKeyHash })).toMatchObject({ state: 'ok' });
  const feeNow = await readClassicAccount(cfg, w.plan.feeAccount);
  expect(feeNow.state === 'live' && feeNow.value.signers.map((x) => x.publicKey)).toContainEqual(newFee.publicKey);
  await page.getByRole('button', { name: 'Back to the wallet' }).click();

  // The fee account emptied into an existing account.
  await page.getByRole('button', { name: 'Take back the Relay account' }).click();
  await page.getByLabel('To').fill(ex.keypair.publicKey());
  await page.getByRole('button', { name: 'Continue' }).click();
  await confirmAndFinish();
  expect((await readClassicAccount(cfg, w.plan.feeAccount)).state).toBe('missing');
  await page.getByRole('button', { name: 'Back to the wallet' }).click();

  // 2. No fee account left: send a few XLM to the backup signer's own address; the page goes on.
  await moveXlm(dest, '1');
  await expect(page.getByRole('heading', { name: 'Send a few XLM to this address' })).toBeVisible();
  await expect(page.locator('.addr')).toHaveText(w.backupAddress);
  await createAccount(ex, w.backupAddress, 3n * XLM);
  await confirmAndFinish();
  expect(await balance(dest)).toBe(3n * XLM);
  await page.getByRole('button', { name: 'Back to the wallet' }).click();

  // 3. Exported, signed and submitted elsewhere.
  await moveXlm(dest, '1.5');
  await page.getByRole('button', { name: 'Export for someone else to sign' }).click();
  await page.getByLabel('Account that signs and pays (G…)').fill(ex.keypair.publicKey());
  await page.getByRole('button', { name: 'Continue' }).click();
  const envelope = await page.getByLabel('Transaction').inputValue();
  const tx = TransactionBuilder.fromXDR(envelope, cfg.networkPassphrase);
  tx.sign(ex.keypair);
  const sent = await cfg.rpc.sendTransaction(tx.toEnvelope().toXDR('base64'));
  expect(sent.status).toBe('PENDING');
  await expect.poll(async () => (await cfg.rpc.getTransaction(sent.hash)).status, { timeout: 60_000 }).toBe('SUCCESS');
  expect(await balance(dest)).toBe(45_000_000n);
  await page.getByRole('button', { name: 'Back to the wallet' }).click();

  // A passkey removed.
  await page.getByRole('button', { name: 'Remove a passkey' }).click();
  await page.getByRole('button', { name: /manatee#01/ }).click();
  await confirmAndFinish();
  const after = await readWalletAccount(cfg, w.account);
  expect(after.state === 'live' && after.value.view.passkeys.map((p) => p.rule.name)).toEqual(['manatee#02']);
  await page.getByRole('button', { name: 'Back to the wallet' }).click();

  // The recovery code replaced: new words shown, typed back, then sent.
  await page.getByRole('button', { name: 'Replace the recovery code' }).click();
  const newWords = (await page.locator('ol.words li').allTextContents()).join(' ');
  expect(newWords.split(' ')).toHaveLength(24);
  await page.getByRole('button', { name: 'I wrote them down' }).click();
  await page.getByLabel('Recovery code').fill(newWords);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Check and confirm' })).toBeVisible();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 180_000 });
  expect((await findWalletByRecoveryCode(cfg, newWords)).state).toBe('found');
  expect((await findWalletByRecoveryCode(cfg, w.words)).state).toBe('revoked');
  expect(await lookupRecoveryIndex(cfg, w.keys.lookup.publicKey)).toBe(w.account);

  // Done: cleared, nothing stored, nothing asked of anyone but the RPC.
  await page.getByRole('button', { name: 'Done' }).click();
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
  for (const word of newWords.split(' ').slice(0, 3)) expect(storage.text).not.toContain(word);
  expect(requests.filter((u) => u !== PAGE && u !== network.rpcUrl)).toEqual([]);
  expect(errors).toEqual([]);
});

/**
 * The page in a browser: a retry goes on from where it failed, switching the
 * language keeps what was typed, leaving clears the words, and the fee
 * account's signers can be put right (after a few XLM sent to it). And the
 * recovery code's ML-DSA public key is in no request the page sends before
 * the code signs a real transaction.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type Page, expect, test } from '@playwright/test';
import {
  checkPasskeyRule,
  findWalletByRecoveryCode,
  paymentOp,
  prepareAddPasskey,
  prepareClassic,
  readClassicAccount,
  recoveryAuthorization,
} from '@manatee/chain';
import {
  PRF_INPUT,
  addRequestChallenge,
  buildAddRequest,
  decodeContractAddress,
  deriveFeeKeyPair,
  deriveRecoveryKeys,
  parsePairingCode,
  recoveryCodeToSeed64,
  secureRandomBytes,
} from '@manatee/core';
import { SoftAuthenticator, SoftMlDsaAuthenticator } from '@manatee/core/testing';
import { XLM, cfg, confirm, createAccount, createWallet, network, networkFileFor, newExchange } from './kit.ts';

const PAGE = pathToFileURL(join(import.meta.dirname, '../dist/manatee-recovery.html')).href;

async function chooseLocalNetwork(page: Page) {
  await page.goto(PAGE);
  await page.getByRole('radio', { name: 'Other' }).click();
  await page.locator('#network-file').setInputFiles(networkFileFor(mkdtempSync(join(tmpdir(), 'recovery-'))));
}

test('a retry after a network failure goes on to the next screen', async ({ page }) => {
  await chooseLocalNetwork(page);
  let failed = false;
  await page.route(network.rpcUrl, (route) => {
    if (!failed) {
      failed = true;
      return route.abort();
    }
    return route.continue();
  });
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'It did not go through' })).toBeVisible();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { name: 'Recovery code' })).toBeVisible();
});

test('switching the language keeps what was typed; leaving clears it', async ({ page }) => {
  await chooseLocalNetwork(page);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Recovery code').fill('abandon ability able');
  await page.getByRole('button', { name: '中文' }).click();
  await expect(page.getByLabel('恢复码')).toHaveValue('abandon ability able');
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  await expect(page.getByRole('heading', { name: '已清除' })).toBeVisible();
  expect(await page.locator('body').innerText()).not.toContain('abandon');
});

test('leaving clears new words shown on the page; the fee account signers are put right', async ({ page }) => {
  const ex = await newExchange();
  const w = await createWallet(ex, 10n * XLM);
  // A passkey added without its fee signer (as when the fee account could not pay).
  const found = await findWalletByRecoveryCode(cfg, w.words);
  if (found.state !== 'found') throw new Error('not found');
  const authenticator = new SoftAuthenticator({ secretKey: secureRandomBytes(32), credentialId: secureRandomBytes(16) });
  const newFee = deriveFeeKeyPair(secureRandomBytes(32), decodeContractAddress(w.account));
  const passkey = { publicKey: authenticator.key, feePublicKey: newFee.publicKey, credentialId: authenticator.credentialId };
  await confirm((await prepareAddPasskey(cfg, { feePayer: w.feePayer, authorization: recoveryAuthorization(found), name: 'manatee#02', passkey })).record, w.feePayer);
  // The fee account spends almost all it can.
  const fee = await readClassicAccount(cfg, w.plan.feeAccount);
  if (fee.state !== 'live') throw new Error('no fee account');
  await confirm(await prepareClassic(cfg, { feePayer: w.feePayer, operations: [paymentOp(ex.keypair.publicKey(), fee.value.spendable - 100_000n)], label: 'spend' }), w.feePayer);

  await chooseLocalNetwork(page);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Recovery code').fill(w.words);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Your wallet' })).toBeVisible();

  // New words on screen, then the page is left: they are gone from it.
  await page.getByRole('button', { name: 'Replace the recovery code' }).click();
  const shown = await page.locator('ol.words li').allTextContents();
  expect(shown).toHaveLength(24);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  await expect(page.locator('ol.words li')).toHaveCount(0);
  await page.getByRole('button', { name: 'Start again' }).click();
  await page.getByLabel('Recovery code').fill(w.words);
  await page.getByRole('button', { name: 'Continue' }).click();

  // Design 2: the fee account is too low to pay; the page asks for a few XLM there, then goes on.
  await page.getByRole('button', { name: 'Update the Relay account' }).click();
  await expect(page.getByRole('heading', { name: 'Send a few XLM to the Relay account' })).toBeVisible();
  await expect(page.locator('.addr')).toHaveText(w.plan.feeAccount);
  await confirm(await prepareClassic(cfg, { feePayer: ex.payer, operations: [paymentOp(w.plan.feeAccount, XLM)], label: 'top up' }), ex.payer);
  await expect(page.getByRole('heading', { name: 'Check and confirm' })).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 120_000 });
  const after = await readClassicAccount(cfg, w.plan.feeAccount);
  expect(after.state === 'live' && after.value.signers.map((s) => Buffer.from(s.publicKey).toString('hex'))).toContain(Buffer.from(newFee.publicKey).toString('hex'));
});

/** Whether a JSON-RPC body carries `key` in any string value, as hex or inside base64 bytes. */
function carries(body: string, key: Uint8Array): boolean {
  const hex = Buffer.from(key).toString('hex');
  const strings: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === 'string') strings.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(JSON.parse(body));
  return strings.some((s) => s.toLowerCase().includes(hex) || Buffer.from(s, 'base64').includes(Buffer.from(key)));
}

interface Rpc {
  readonly method: string;
  readonly params?: { readonly transaction?: string };
}

test("the recovery code's public key reaches the RPC only in a transaction it signs", async ({ page }) => {
  const ex = await newExchange();
  const w = await createWallet(ex, 10n * XLM);
  const bodies: string[] = [];
  page.on('request', (r) => {
    const body = r.postData();
    if (body !== null) bodies.push(body);
  });
  const oldKey = w.keys.signing.publicKey;
  const sent = (key: Uint8Array) => bodies.filter((b) => carries(b, key)).map((b) => JSON.parse(b) as Rpc);
  /** Every request with `key` sends a transaction (or simulates it) that has `op` and is signed by the key. */
  const onlyIn = (key: Uint8Array, op: string) => {
    const requests = sent(key);
    expect(requests.length).toBeGreaterThan(0);
    for (const r of requests) {
      expect(['simulateTransaction', 'sendTransaction']).toContain(r.method);
      expect(Buffer.from(r.params?.transaction ?? '', 'base64').includes(Buffer.from(op))).toBe(true);
    }
  };
  const finish = async () => {
    await page.getByRole('button', { name: 'Confirm' }).click();
    await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 180_000 });
  };

  // Finding the wallet from the words and reading it.
  await chooseLocalNetwork(page);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Recovery code').fill(w.words);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Your wallet' })).toBeVisible();
  expect(bodies.length).toBeGreaterThan(0);
  expect(sent(oldKey)).toEqual([]);

  // The fee account tasks: signed by the backup key only.
  await page.getByRole('button', { name: 'Update the Relay account' }).click();
  await finish();
  await page.getByRole('button', { name: 'Back to the wallet' }).click();
  await page.getByRole('button', { name: 'Take back the Relay account' }).click();
  await page.getByLabel('To').fill(ex.keypair.publicKey());
  await page.getByRole('button', { name: 'Continue' }).click();
  await finish();
  expect((await readClassicAccount(cfg, w.plan.feeAccount)).state).toBe('missing');
  await page.getByRole('button', { name: 'Back to the wallet' }).click();
  await expect(page.getByRole('heading', { name: 'Your wallet' })).toBeVisible();
  expect(sent(oldKey)).toEqual([]);

  // Replacing the code, paid from the backup signer's own account. The old code's key goes out in the
  // batch it signs (adding the new code); the new code's key only in the removal of the old one it signs.
  await page.getByRole('button', { name: 'Replace the recovery code' }).click();
  const newWords = (await page.locator('ol.words li').allTextContents()).join(' ');
  await page.getByRole('button', { name: 'I wrote them down' }).click();
  await page.getByLabel('Recovery code').fill(newWords);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Send a few XLM to this address' })).toBeVisible();
  await createAccount(ex, w.backupAddress, 3n * XLM);
  await expect(page.getByRole('heading', { name: 'Check and confirm' })).toBeVisible({ timeout: 60_000 });
  await finish();
  const newKey = deriveRecoveryKeys(recoveryCodeToSeed64(newWords)).signing.publicKey;
  onlyIn(oldKey, 'AddRule');
  onlyIn(newKey, 'RemoveRule');
  // And in that order: the new key is first sent after the old code's batch went out.
  const firstNew = bodies.findIndex((b) => carries(b, newKey));
  const old = bodies.flatMap((b, i) => (carries(b, oldKey) ? [i] : []));
  expect(Math.max(...old)).toBeLessThan(firstNew);
});

test('a wallet of ML-DSA passkeys: shown as such, and the recovery code adds one from a version 2 request', async ({ page }) => {
  const ex = await newExchange();
  const w = await createWallet(ex, 10n * XLM, { mlDsa: 'ML-DSA-87' });
  await chooseLocalNetwork(page);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Recovery code').fill(w.words);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Your wallet' })).toBeVisible();
  await expect(page.locator('.list.keys')).toContainText('Passkey, ML-DSA-87');

  // A new device's ML-DSA-65 passkey, made on the wallet's site (here: localhost), sends its request.
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  const pairing = parsePairingCode((await page.locator('.addr').textContent()) ?? '');
  const a = new SoftMlDsaAuthenticator({ seed: secureRandomBytes(32), credentialId: secureRandomBytes(16), param: 'ML-DSA-65', rpId: 'localhost', origin: 'http://localhost' });
  const fee = deriveFeeKeyPair(a.prf(PRF_INPUT), decodeContractAddress(w.account));
  const passkey = { publicKey: a.key, feePublicKey: fee.publicKey, credentialId: a.credentialId };
  const request = buildAddRequest(passkey, a.assert(addRequestChallenge(pairing, passkey)));
  expect(request.startsWith('MANATEE-ADD-2.')).toBe(true);
  await page.getByLabel('Add request').fill(request);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 180_000 });
  // Its key was registered with its rule, and both read back as computed.
  expect(await checkPasskeyRule(cfg, { account: w.account, passkey })).toEqual({ state: 'ok', ruleId: 2 });
  const fees = await readClassicAccount(cfg, w.plan.feeAccount);
  expect(fees.state === 'live' && fees.value.signers.map((s) => Buffer.from(s.publicKey).toString('hex'))).toContain(Buffer.from(fee.publicKey).toString('hex'));
  await page.getByRole('button', { name: 'Back to the wallet' }).click();
  await expect(page.locator('.list.keys')).toContainText('Passkey, ML-DSA-65');
});

test('replacing the code with the fee account: the new backup signer joins before the old code goes, the old one leaves last', async ({ page }) => {
  const ex = await newExchange();
  const w = await createWallet(ex, 10n * XLM);
  await chooseLocalNetwork(page);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Recovery code').fill(w.words);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Replace the recovery code' }).click();
  const newWords = (await page.locator('ol.words li').allTextContents()).join(' ');
  await page.getByRole('button', { name: 'I wrote them down' }).click();
  await page.getByLabel('Recovery code').fill(newWords);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 180_000 });
  // Four transactions: add the code, the new backup signer, remove the old code, the old backup signer off.
  await expect(page.locator('.hashes li')).toHaveCount(4);
  const hex = (k: Uint8Array) => Buffer.from(k).toString('hex');
  const fee = await readClassicAccount(cfg, w.plan.feeAccount);
  if (fee.state !== 'live') throw new Error('no fee account');
  const signers = fee.value.signers.map((s) => hex(s.publicKey));
  expect(signers).toContain(hex(deriveRecoveryKeys(recoveryCodeToSeed64(newWords)).backupFeeSigner.publicKey));
  expect(signers).not.toContain(hex(w.keys.backupFeeSigner.publicKey));
});

/**
 * The page in a browser: the served page downloads itself, a retry goes on
 * from where it failed, an unknown word is marked, leaving clears the words,
 * the Relay account's signers are put right after a few XLM sent to it, a
 * wallet of ML-DSA passkeys adds another; and the recovery code's ML-DSA
 * public key is in no request the page sends before the code signs a real
 * transaction.
 */
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk/base';
import { checkPasskeyRule, findWalletByRecoveryCode, paymentOp, prepareAddPasskey, prepareClassic, readClassicAccount, recoveryAuthorization } from '@manatee/chain';
import { decodeContractAddress, deriveFeeKeyPair, generateRecoveryCode, secureRandomBytes } from '@manatee/core';
import { SoftAuthenticator } from '@manatee/core/testing';
import { PAGE, XLM, addRequest, cfg, confirm, createWallet, enterWords, loadNetworkFile, network, newExchange, pairingCode } from './kit.ts';

const hex = (k: Uint8Array) => Buffer.from(k).toString('hex');

test('served from a site, it says which address to check and downloads itself byte for byte', async ({ page }) => {
  const html = readFileSync(new URL(PAGE));
  const server = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(html)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    await expect(page.getByText('Check the address bar')).toBeVisible();
    await expect(page.getByText('recovery.manateewallet.com', { exact: true })).toBeVisible();
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByText('Download this page').click()]);
    expect(download.suggestedFilename()).toBe('manatee-recovery.html');
    expect(readFileSync(await download.path()).equals(html)).toBe(true);
  } finally {
    server.close();
  }
});

test('a retry after a network failure goes on to the next screen', async ({ page }) => {
  let failed = false;
  await page.route(network.rpcUrl, (route) => {
    if (!failed) {
      failed = true;
      return route.abort();
    }
    return route.continue();
  });
  await enterWords(page, generateRecoveryCode());
  await expect(page.getByText('Could not reach the network.')).toBeVisible();
  await page.getByRole('button', { name: 'Try again' }).click();
  // A code no wallet registered: the address is asked for.
  await expect(page.getByRole('heading', { name: 'Wallet address' })).toBeVisible();
});

test('an unknown word marks its box; leaving clears the words', async ({ page }) => {
  const words = generateRecoveryCode().split(' ');
  await page.goto(PAGE);
  await page.getByRole('button', { name: 'I have my recovery code' }).click();
  await page.getByRole('textbox', { name: 'Word 1', exact: true }).fill([...words.slice(0, 2), 'bacom', ...words.slice(3)].join(' '));
  await page.getByRole('textbox', { name: 'Word 24', exact: true }).blur();
  await expect(page.getByText('Word 3 is not in the word list. Check its spelling.')).toBeVisible();
  await expect(page.locator('.word-boxes li.bad')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();
  const third = page.getByRole('textbox', { name: 'Word 3', exact: true });
  await third.fill(words[2]!);
  await expect(page.locator('.word-boxes li.bad')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Continue' })).toBeEnabled();
  // Too few words: said on Continue.
  await page.getByRole('textbox', { name: 'Word 24', exact: true }).fill('');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Enter all 24 words.')).toBeVisible();

  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true })));
  await expect(page.getByRole('heading', { name: 'Cleared' })).toBeVisible();
  expect(await page.locator('body').innerText()).not.toContain(`${words[0]} `);
  await page.getByRole('button', { name: 'Start again' }).click();
  await page.getByRole('button', { name: 'I have my recovery code' }).click();
  await expect(page.getByRole('textbox', { name: 'Word 1', exact: true })).toHaveValue('');
});

test('the Relay account signers are put right, after a few XLM sent to it', async ({ page }) => {
  const ex = await newExchange();
  const w = await createWallet(ex, 10n * XLM);
  // A passkey added without its fee key on the Relay account (as when the Relay account could not pay).
  const found = await findWalletByRecoveryCode(cfg, w.words);
  if (found.state !== 'found') throw new Error('not found');
  const authenticator = new SoftAuthenticator({ secretKey: secureRandomBytes(32), credentialId: secureRandomBytes(16) });
  const newFee = deriveFeeKeyPair(secureRandomBytes(32), decodeContractAddress(w.account));
  const passkey = { publicKey: authenticator.key, feePublicKey: newFee.publicKey, credentialId: authenticator.credentialId };
  await confirm((await prepareAddPasskey(cfg, { feePayer: w.feePayer, authorization: recoveryAuthorization(found), name: 'manatee#02', passkey })).record, w.feePayer);
  // The Relay account spends almost all it can.
  const fee = await readClassicAccount(cfg, w.plan.feeAccount);
  if (fee.state !== 'live') throw new Error('no Relay account');
  await confirm(await prepareClassic(cfg, { feePayer: w.feePayer, operations: [paymentOp(ex.keypair.publicKey(), fee.value.spendable - 100_000n)], label: 'spend' }), w.feePayer);

  await enterWords(page, w.words);
  await expect(page.getByText('Until then, the new passkey cannot pay fees.')).toBeVisible();
  await page.getByRole('button', { name: 'Update' }).click();
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.locator('.kv')).toHaveText('Fee fromRelay account');
  await page.getByRole('button', { name: 'Confirm' }).click();
  // Too little to pay: XLM to the Relay account, then it goes on by itself.
  await expect(page.getByRole('heading', { name: 'Top up the Relay account' })).toBeVisible();
  await expect(page.locator('.fee-addr .addr-text')).toHaveText(w.plan.feeAccount);
  await confirm(await prepareClassic(cfg, { feePayer: ex.payer, operations: [paymentOp(w.plan.feeAccount, XLM)], label: 'top up' }), ex.payer);
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 120_000 });
  const after = await readClassicAccount(cfg, w.plan.feeAccount);
  expect(after.state === 'live' && after.value.signers.map((s) => hex(s.publicKey))).toContain(hex(newFee.publicKey));
  await page.getByRole('button', { name: 'Back to the wallet' }).click();
  await expect(page.getByText('Update the Relay account')).toHaveCount(0);
});

/** Whether a JSON-RPC body carries `key` in any string value, as hex or inside base64 bytes. */
function carries(body: string, key: Uint8Array): boolean {
  const strings: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === 'string') strings.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(JSON.parse(body));
  return strings.some((s) => s.toLowerCase().includes(hex(key)) || Buffer.from(s, 'base64').includes(Buffer.from(key)));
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
  const key = w.keys.signing.publicKey;
  const sent = () => bodies.filter((b) => carries(b, key)).map((b) => JSON.parse(b) as Rpc);

  // Finding the wallet from the words, reading it, its settings and its Relay account.
  await enterWords(page, w.words);
  await page.getByRole('link', { name: 'Passkeys and settings' }).click();
  await page.getByRole('link', { name: 'Relay account' }).click();
  await expect(page.locator('.fee-bal')).toBeVisible();
  expect(bodies.length).toBeGreaterThan(0);
  expect(sent()).toEqual([]);

  // Moving XLM: the key goes out only in the transfer it signs.
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('link', { name: 'Wallet' }).click();
  await page.getByRole('button', { name: 'Move assets' }).click();
  await page.getByLabel('To', { exact: true }).fill(Keypair.random().publicKey());
  await page.getByLabel('Amount').fill('1');
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByRole('heading', { name: 'You are moving' })).toBeVisible();
  expect(sent()).toEqual([]);
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 120_000 });
  const requests = sent();
  expect(requests.length).toBeGreaterThan(0);
  for (const r of requests) {
    expect(['simulateTransaction', 'sendTransaction']).toContain(r.method);
    expect(Buffer.from(r.params?.transaction ?? '', 'base64').includes(Buffer.from('transfer'))).toBe(true);
  }
});

test('a wallet of ML-DSA passkeys: shown as such, and the recovery code adds one from a request', async ({ page }) => {
  const ex = await newExchange();
  const w = await createWallet(ex, 10n * XLM, { mlDsa: 'ML-DSA-87' });
  await page.goto(PAGE);
  await page.getByRole('button', { name: 'I have my recovery code' }).click();
  await loadNetworkFile(page);
  await page.getByRole('textbox', { name: 'Word 1', exact: true }).fill(w.words);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('link', { name: 'Passkeys and settings' }).click();
  await expect(page.locator('.card')).toHaveText(['manatee#01ML-DSA-87Post-quantumRemove']);

  // A new device's ML-DSA-65 passkey, made on the wallet's site (here: localhost), sends its request.
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  const made = addRequest(w.account, await pairingCode(page), { mlDsa: 'ML-DSA-65' });
  expect(made.request.startsWith('MANATEE-ADD-1.')).toBe(true);
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByLabel('Request').fill(made.request);
  await page.getByRole('button', { name: 'Check request' }).click();
  await expect(page.locator('.going')).toHaveText('manatee#02ML-DSA-65');
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { name: 'Done' })).toBeVisible({ timeout: 180_000 });
  // Its key was registered with its rule, and both read back as computed.
  expect(await checkPasskeyRule(cfg, { account: w.account, passkey: made.passkey })).toEqual({ state: 'ok', ruleId: 2 });
  const fees = await readClassicAccount(cfg, w.plan.feeAccount);
  expect(fees.state === 'live' && fees.value.signers.map((s) => hex(s.publicKey))).toContain(hex(made.passkey.feePublicKey));
  await page.getByRole('button', { name: 'Back to the wallet' }).click();
  await page.getByRole('link', { name: 'Passkeys and settings' }).click();
  await expect(page.locator('.card .alg')).toHaveText(['ML-DSA-87', 'ML-DSA-65']);
  // The same request cannot be used twice.
  await page.getByRole('button', { name: 'Add a passkey' }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByLabel('Request').fill(made.request);
  await page.getByRole('button', { name: 'Check request' }).click();
  await expect(page.getByText('This request is not valid.')).toBeVisible();
});

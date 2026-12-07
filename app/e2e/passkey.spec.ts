// The passkey code in a real browser: Chrome with a virtual authenticator
// (CDP WebAuthn domain) that has resident keys, user verification and PRF.
// Creates a passkey, asserts twice with PRF, checks everything with
// @manatee/core and derives the fee key, then reads the user handle back
// from a discoverable assertion.

import { expect, test, type CDPSession, type Page } from '@playwright/test';
import {
  base64Decode,
  buildUserId,
  bytesToHex,
  checkAssertion,
  deriveFeeKeyPair,
  derSignatureToCompact,
  encodeAccountAddress,
  hexToBytes,
  parseUserId,
  passkeyPublicKey,
  type PasskeyPublicKey,
  verifyPasskeyAssertion,
  verifyPasskeySignature,
} from '@manatee/core';

const RP_ID = 'localhost';
const CONTRACT_ID = Uint8Array.from({ length: 32 }, (_, i) => 0xa0 + (i % 16));

type Hex = Record<string, string | boolean | null>;
type HarnessResult = { ok: true; value: Hex } | { ok: false; reason: string; problem?: string; message?: string };

async function addAuthenticator(page: Page, options: { hasPrf: boolean }): Promise<{ client: CDPSession; authenticatorId: string }> {
  const client = await page.context().newCDPSession(page);
  await client.send('WebAuthn.enable', { enableUI: false });
  const { authenticatorId } = await client.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf: options.hasPrf,
    },
  });
  return { client, authenticatorId };
}

async function openHarness(page: Page): Promise<void> {
  await page.goto('/e2e/passkey/index.html');
  await page.waitForSelector('body[data-ready="true"]');
}

const challenge = (fill: number) => bytesToHex(new Uint8Array(32).fill(fill));

function str(value: Hex, key: string): string {
  const v = value[key];
  if (typeof v !== 'string') throw new Error(`${key} missing: ${JSON.stringify(value)}`);
  return v;
}

test('create, assert twice with the same PRF output, verify, derive the fee key, read the user handle', async ({ page }) => {
  const { client, authenticatorId } = await addAuthenticator(page, { hasPrf: true });
  await openHarness(page);

  const capabilities = await page.evaluate(() => window.passkeyHarness.capabilities());
  console.log('capabilities', JSON.stringify(capabilities));

  const userId = buildUserId(CONTRACT_ID, new Uint8Array(8).fill(7));
  const created = (await page.evaluate(([u, c]) => window.passkeyHarness.create(u, c), [bytesToHex(userId), challenge(1)] as const)) as HarnessResult;
  console.log('create', JSON.stringify(created.ok ? { ...created.value, clientDataJSON: '…', authenticatorData: '…' } : created));
  expect(created.ok).toBe(true);
  if (!created.ok) return;
  const publicKey = hexToBytes(str(created.value, 'publicKey'));
  const credentialId = str(created.value, 'credentialId');
  expect(publicKey).toHaveLength(65);
  expect(str(created.value, 'algorithm')).toBe('P-256');

  // What the authenticator holds: a resident credential with our user.id.
  const { credentials } = await client.send('WebAuthn.getCredentials', { authenticatorId });
  expect(credentials).toHaveLength(1);
  expect(credentials[0]?.isResidentCredential).toBe(true);
  expect(bytesToHex(base64Decode(credentials[0]?.userHandle ?? ''))).toBe(bytesToHex(userId));

  const results: Hex[] = [];
  for (const fill of [2, 3]) {
    const got = (await page.evaluate(([c, id]) => window.passkeyHarness.get(c, id), [challenge(fill), credentialId] as const)) as HarnessResult;
    console.log('get', JSON.stringify(got.ok ? { prf: got.value.prf, userHandle: got.value.userHandle } : got));
    expect(got.ok).toBe(true);
    if (!got.ok) return;
    const authenticatorData = hexToBytes(str(got.value, 'authenticatorData'));
    const clientDataJSON = hexToBytes(str(got.value, 'clientDataJSON'));
    const signature = hexToBytes(str(got.value, 'signature'));
    const check = checkAssertion({ authenticatorData, clientDataJSON, challenge: hexToBytes(challenge(fill)), origin: new URL(page.url()).origin, rpId: RP_ID });
    expect(check.problems).toEqual([]);
    expect(verifyPasskeySignature(publicKey, authenticatorData, clientDataJSON, derSignatureToCompact(signature))).toBe(true);
    results.push(got.value);
  }

  const prf1 = str(results[0] ?? {}, 'prf');
  const prf2 = str(results[1] ?? {}, 'prf');
  expect(prf1).toHaveLength(64);
  expect(prf2).toBe(prf1);
  if (typeof created.value.prf === 'string') expect(created.value.prf).toBe(prf1);

  const fee1 = encodeAccountAddress(deriveFeeKeyPair(hexToBytes(prf1), CONTRACT_ID).publicKey);
  const fee2 = encodeAccountAddress(deriveFeeKeyPair(hexToBytes(prf2), CONTRACT_ID).publicKey);
  console.log('fee account', fee1);
  expect(fee2).toBe(fee1);

  // Discoverable: no credential ID given; the user handle says which wallet.
  const discovered = (await page.evaluate((c) => window.passkeyHarness.get(c), challenge(4))) as HarnessResult;
  expect(discovered.ok).toBe(true);
  if (!discovered.ok) return;
  expect(str(discovered.value, 'credentialId')).toBe(credentialId);
  expect(parseUserId(hexToBytes(str(discovered.value, 'userHandle'))).contractId).toEqual(CONTRACT_ID);
  expect(str(discovered.value, 'prf')).toBe(prf1);
});

test('offered ML-DSA-87, -65 and -44 before ES256, Chrome’s virtual authenticator makes a passkey it can use', async ({ page }) => {
  await addAuthenticator(page, { hasPrf: true });
  await openHarness(page);
  const userId = buildUserId(CONTRACT_ID, new Uint8Array(8).fill(9));
  const created = (await page.evaluate(([u, c]) => window.passkeyHarness.createOfferingMlDsa(u, c), [bytesToHex(userId), challenge(4)] as const)) as HarnessResult;
  expect(created.ok).toBe(true);
  if (!created.ok) return;
  const algorithm = str(created.value, 'algorithm');
  // Whichever it picked, the wallet read its key: say which, since it decides whether ML-DSA is tested in a browser.
  console.log(`offered ML-DSA and ES256, the virtual authenticator made a ${algorithm} passkey`);
  expect(['P-256', 'ML-DSA-87', 'ML-DSA-65', 'ML-DSA-44']).toContain(algorithm);
  const got = (await page.evaluate(([c, id]) => window.passkeyHarness.get(c, id), [challenge(5), str(created.value, 'credentialId')] as const)) as HarnessResult;
  expect(got.ok).toBe(true);
  if (!got.ok) return;
  // Its assertion verifies with the key the wallet read, as the network's verifier will check it.
  const key = passkeyPublicKey(algorithm as PasskeyPublicKey['algorithm'], hexToBytes(str(created.value, 'publicKey')));
  const assertion = { authenticatorData: hexToBytes(str(got.value, 'authenticatorData')), clientDataJSON: hexToBytes(str(got.value, 'clientDataJSON')), signature: hexToBytes(str(got.value, 'signature')) };
  expect(verifyPasskeyAssertion(key, assertion)).toBe(true);
});

test('an authenticator without PRF is reported as such, not as cancelled', async ({ page }) => {
  await addAuthenticator(page, { hasPrf: false });
  await openHarness(page);
  const userId = buildUserId(CONTRACT_ID);
  const created = (await page.evaluate(([u, c]) => window.passkeyHarness.create(u, c), [bytesToHex(userId), challenge(1)] as const)) as HarnessResult;
  console.log('create without PRF', JSON.stringify(created.ok ? { prfEnabled: created.value.prfEnabled, prf: created.value.prf, discoverable: created.value.discoverable } : created));
  expect(created.ok).toBe(true);
  const got = (await page.evaluate((c) => window.passkeyHarness.get(c), challenge(2))) as HarnessResult;
  expect(got).toEqual({ ok: false, reason: 'prf-unavailable' });
});

test('no passkey to choose ends as cancelled', async ({ page }) => {
  await addAuthenticator(page, { hasPrf: true });
  await openHarness(page);
  const got = (await page.evaluate((c) => window.passkeyHarness.get(c, 'aabbcc'), challenge(2))) as HarnessResult;
  expect(got).toEqual({ ok: false, reason: 'cancelled' });
});

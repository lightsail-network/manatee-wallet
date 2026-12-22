// The recovery code's ML-DSA public key reaches the RPC only inside a real
// transaction the code signs. Through the wallet app: creation, setup and a
// replacement of the code send neither the old code's key nor the new one's.
// Every request body is searched for the keys' bytes (in hex, or inside any
// base64 value), in the style of packages/chain/test/e2e/privacy.test.ts.

import { base64Decode, base64Encode, bytesToHex, deriveRecoveryKeys, recoveryCodeToSeed64 } from '@manatee/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CountingPasskeys, Device, Exchange, XLM, typedBack, toActivate } from './kit';

const bodies: string[] = [];
const realFetch = globalThis.fetch;

let exchange: Exchange;
beforeAll(async () => {
  exchange = await Exchange.open();
  // Every request anything here sends, the wallet's RPC client included, is recorded.
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    if (typeof init?.body === 'string') bodies.push(init.body);
    return realFetch(input, init);
  });
});

afterAll(() => {
  vi.restoreAllMocks();
});

function indexOfBytes(hay: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/** Whether a request body carries `key`: in any string value, as hex or as base64 bytes. */
function carries(body: string, key: Uint8Array): boolean {
  const hex = bytesToHex(key);
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return body.toLowerCase().includes(hex);
  }
  const strings: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === 'string') strings.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(parsed);
  return strings.some((s) => {
    if (s.toLowerCase().includes(hex)) return true;
    try {
      return indexOfBytes(base64Decode(s), key) >= 0;
    } catch {
      return false;
    }
  });
}

const publicKeyOf = (words: readonly string[]) => deriveRecoveryKeys(recoveryCodeToSeed64(words.join(' '))).signing.publicKey;

describe("the recovery code's public key stays in the browser", () => {
  it('through creation, setup and a replacement in the app', async () => {
    const passkeys = new CountingPasskeys('privacy');
    const device = new Device(passkeys);

    // Creation and setup.
    expect(await device.tap((s) => s.createPasskey())).toEqual({ ok: true });
    expect(await device.service.confirmNewPasskey()).toEqual({ ok: true });
    const words = await device.service.getRecoveryCode();
    expect(await device.service.checkRecoveryCode(await typedBack(device.service, words))).toEqual({ ok: true });
    const { feeAccount } = await device.service.getActivation();
    await exchange.pay(feeAccount, toActivate(20n * XLM), true);
    await device.service.getActivation();
    expect(await device.service.runSetup(() => undefined)).toEqual({ ok: true });

    // A replacement of the code, finished with its rule read back.
    const fresh = await device.service.newRecoveryCode();
    const approved = await device.confirm({ kind: 'replace-recovery-code' }, (s) => s.approveNewRecoveryCode());
    if (!approved.ok) throw new Error('not approved');
    expect(await device.run(approved.value)).toEqual({ ok: true });

    expect(bodies.length).toBeGreaterThan(20);
    const old = publicKeyOf(words);
    const replacement = publicKeyOf(fresh);
    expect(old).toHaveLength(2592);
    expect(bodies.filter((b) => carries(b, old))).toEqual([]);
    expect(bodies.filter((b) => carries(b, replacement))).toEqual([]);
    // The search works: a body carrying the key in base64 is found.
    expect(carries(JSON.stringify({ x: base64Encode(old) }), old)).toBe(true);
  });
});

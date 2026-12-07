/**
 * Cross-checks against @stellar/stellar-sdk 17 (development only), which has
 * the current XDR: ADDRESS_V2 credentials, the WithAddress payload preimage,
 * muxed contract addresses and the `M…`/`W…` strkeys. Also the conversions
 * the app uses between our bytes and the SDK's objects.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Address, StrKey, buildAuthorizationEntryPreimage, xdr } from '@stellar/stellar-sdk';
import {
  type AuthEntry,
  NETWORK_PASSPHRASE,
  base64Encode,
  decodeAuthEntry,
  decodeScVal,
  encodeAuthEntry,
  encodeScVal,
  entrySignaturePayload,
  networkId,
  scAddressFromStrKey,
  scAddressToStrKey,
} from '../src/index.ts';
import { randomAddress, randomInvocation, randomScVal, rng } from './support/random.ts';

const sha256 = (b: Uint8Array) => new Uint8Array(createHash('sha256').update(b).digest());

describe('@stellar/stellar-sdk 17', () => {
  it('reads and writes our SCVal bytes, protocol 30 additions included', () => {
    const r = rng(11, true);
    let muxedContracts = 0;
    let tags = 0;
    for (let i = 0; i < 2000; i++) {
      const v = randomScVal(r);
      const bytes = encodeScVal(v);
      if (v.type === 'address' && v.value.type === 'muxedContract') muxedContracts++;
      if (v.type === 'executableTag') tags++;
      const back = xdr.ScVal.fromXDR(bytes).toXDR();
      expect(back).toEqual(bytes);
      expect(encodeScVal(decodeScVal(back))).toEqual(bytes);
    }
    expect(muxedContracts).toBeGreaterThan(5);
    expect(tags).toBeGreaterThan(5);
  });

  it('reads and writes our authorisation entries, ADDRESS_V2 included, and agrees on the payload', () => {
    const r = rng(12, true);
    const counts = { address: 0, addressV2: 0 };
    for (let i = 0; i < 300; i++) {
      const type = r.int(2) ? 'address' : 'addressV2';
      counts[type]++;
      const exp = r.int(2 ** 32);
      const entry: AuthEntry = {
        credentials: {
          type,
          address: randomAddress(r),
          nonce: r.big(64) - (1n << 63n),
          signatureExpirationLedger: exp,
          signature: randomScVal(r, 1),
        },
        rootInvocation: randomInvocation(r),
      };
      const bytes = encodeAuthEntry(entry);
      const sdkEntry = xdr.SorobanAuthorizationEntry.fromXDR(bytes);
      expect(sdkEntry.credentials.type).toBe(
        type === 'address' ? 'sorobanCredentialsAddress' : 'sorobanCredentialsAddressV2',
      );
      expect(sdkEntry.toXDR()).toEqual(bytes);
      expect(encodeAuthEntry(decodeAuthEntry(sdkEntry.toXDR()))).toEqual(bytes);
      const preimage = buildAuthorizationEntryPreimage(sdkEntry, exp, NETWORK_PASSPHRASE.testnet);
      expect(entrySignaturePayload(networkId(NETWORK_PASSPHRASE.testnet), entry)).toEqual(
        sha256(preimage.toXDR()),
      );
    }
    expect(counts.address).toBeGreaterThan(100);
    expect(counts.addressV2).toBeGreaterThan(100);
  });

  it('refuses ADDRESS_WITH_DELEGATES, which the SDK can encode', () => {
    const r = rng(13);
    const v2 = encodeAuthEntry({
      credentials: {
        type: 'addressV2',
        address: randomAddress(r),
        nonce: 1n,
        signatureExpirationLedger: 2,
        signature: { type: 'void' },
      },
      rootInvocation: randomInvocation(r),
    });
    const withDelegates = v2.slice();
    // ADDRESS_WITH_DELEGATES (3): the same credentials followed by an empty delegates array.
    withDelegates[3] = 3;
    const sdkEntry = xdr.SorobanAuthorizationEntry.fromXDR(
      new Uint8Array([
        ...withDelegates.subarray(0, 4),
        ...v2.subarray(4, v2.length - encodeInvocationLength(v2)),
        0,
        0,
        0,
        0,
        ...v2.subarray(v2.length - encodeInvocationLength(v2)),
      ]),
    );
    expect(sdkEntry.credentials.type).toBe('sorobanCredentialsAddressWithDelegates');
    expect(() => decodeAuthEntry(sdkEntry.toXDR())).toThrow(/ADDRESS_WITH_DELEGATES/);
  });

  it('agrees on M… and W… strkeys and their SCAddress', () => {
    const r = rng(14);
    for (let i = 0; i < 100; i++) {
      const key = r.bytes(32);
      const id = r.big(64);
      const idBytes = new Uint8Array(8);
      new DataView(idBytes.buffer).setBigUint64(0, id);
      const m = scAddressToStrKey({ type: 'muxedAccount', id, publicKey: key });
      const w = scAddressToStrKey({ type: 'muxedContract', id, contractId: key });
      expect(m).toBe(StrKey.encodeMed25519PublicKey(new Uint8Array([...key, ...idBytes])));
      expect(w).toBe(StrKey.encodeMuxedContract(new Uint8Array([...key, ...idBytes])));
      expect(m).toHaveLength(69);
      expect(w).toHaveLength(69);
      for (const a of [m, w]) {
        expect(encodeScVal({ type: 'address', value: scAddressFromStrKey(a) })).toEqual(
          xdr.ScVal.scvAddress(Address.fromString(a).toScAddress()).toXDR(),
        );
      }
    }
  });
});

describe('converting to and from SDK objects', () => {
  it('goes through XDR bytes or base64 in both directions', () => {
    const r = rng(15, true);
    const entry: AuthEntry = {
      credentials: {
        type: 'addressV2',
        address: randomAddress(r),
        nonce: 7n,
        signatureExpirationLedger: 9,
        signature: { type: 'void' },
      },
      rootInvocation: randomInvocation(r),
    };
    // ours → SDK
    const sdkEntry = xdr.SorobanAuthorizationEntry.fromXDR(encodeAuthEntry(entry));
    const sdkFromBase64 = xdr.SorobanAuthorizationEntry.fromXDR(
      base64Encode(encodeAuthEntry(entry)),
      'base64',
    );
    expect(sdkFromBase64.toXDR()).toEqual(sdkEntry.toXDR());
    // SDK → ours
    expect(encodeAuthEntry(decodeAuthEntry(sdkEntry.toXDR()))).toEqual(encodeAuthEntry(entry));
    expect(sdkEntry.toXDR('base64')).toBe(base64Encode(encodeAuthEntry(entry)));
    // ScVal and addresses
    const v = randomScVal(r);
    expect(xdr.ScVal.fromXDR(encodeScVal(v)).toXDR()).toEqual(encodeScVal(v));
    const a = 'WADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOAAAAAAAAAABAJKFY';
    expect(Address.fromString(scAddressToStrKey(scAddressFromStrKey(a))).toString()).toBe(a);
  });
});

/** Length of the invocation tail of an entry with void signature (for splicing in a delegates array). */
function encodeInvocationLength(entryBytes: Uint8Array): number {
  const e = decodeAuthEntry(entryBytes);
  return (
    encodeAuthEntry({ credentials: { type: 'sourceAccount' }, rootInvocation: e.rootInvocation }).length - 4
  );
}

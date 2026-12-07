/**
 * The hand-written XDR codec against @stellar/stellar-base: random values
 * encoded by one are decoded and re-encoded by the other, byte for byte.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Address, StrKey, xdr } from '@stellar/stellar-base';
import {
  type AuthEntry,
  type AuthorizedInvocation,
  type ScVal,
  ManateeError,
  NETWORK_PASSPHRASE,
  base64Decode,
  base64Encode,
  compareScVal,
  countInvocations,
  decodeAuthEntry,
  decodeScVal,
  encodeAuthEntry,
  encodeScVal,
  invocationsInPreOrder,
  networkId,
  scAddressToStrKey,
  scvMap,
  scvString,
  scvSymbol,
  scvU32,
  signaturePayload,
  entrySignaturePayload,
} from '../src/index.ts';

import { randomAddress, randomInvocation, randomScVal, rng } from './support/random.ts';

describe('SCVal codec', () => {
  it('round-trips random values through @stellar/stellar-base', () => {
    const r = rng(1);
    for (let i = 0; i < 2000; i++) {
      const v = randomScVal(r);
      const bytes = encodeScVal(v);
      const sdk = xdr.ScVal.fromXDR(Buffer.from(bytes));
      expect(new Uint8Array(sdk.toXDR())).toEqual(bytes);
      expect(encodeScVal(decodeScVal(new Uint8Array(sdk.toXDR())))).toEqual(bytes);
    }
  });

  it('decodes into the same model it encodes', () => {
    const r = rng(2);
    for (let i = 0; i < 300; i++) {
      const v = randomScVal(r);
      expect(encodeScVal(decodeScVal(encodeScVal(v)))).toEqual(encodeScVal(v));
    }
  });

  it('rejects malformed XDR', () => {
    const u32 = encodeScVal(scvU32(5));
    const bad = (bytes: Uint8Array) => expect(() => decodeScVal(bytes)).toThrow(ManateeError);
    bad(u32.subarray(0, 7)); // truncated
    bad(new Uint8Array([...u32, 0, 0, 0, 0])); // trailing
    bad(new Uint8Array([0, 0, 0, 99, 0, 0, 0, 0])); // unknown type
    bad(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 2])); // bool 2
    bad(new Uint8Array([0, 0, 0, 13, 0, 0, 0, 1, 7, 1, 0, 0])); // non-zero padding
    bad(new Uint8Array([0, 0, 0, 15, 0, 0, 0, 1, 0x2d, 0, 0, 0])); // symbol "-"
    bad(new Uint8Array([0, 0, 0, 16, 0, 0, 0, 1, 0xff, 0xff, 0xff, 0xff])); // vec longer than input
  });

  it('formats every address kind as its strkey', () => {
    const k = new Uint8Array(32).fill(7);
    expect(scAddressToStrKey({ type: 'account', publicKey: k })).toBe(
      StrKey.encodeEd25519PublicKey(Buffer.from(k)),
    );
    expect(scAddressToStrKey({ type: 'contract', contractId: k })).toBe(
      StrKey.encodeContract(Buffer.from(k)),
    );
    for (const a of [
      { type: 'muxedAccount', id: 12345678901234n, publicKey: k },
      { type: 'claimableBalance', balanceId: k },
      { type: 'liquidityPool', poolId: k },
    ] as const) {
      const sc = xdr.ScAddress.fromXDR(Buffer.from(encodeScVal({ type: 'address', value: a }).subarray(4)));
      expect(scAddressToStrKey(a)).toBe(Address.fromScAddress(sc).toString());
    }
  });
});

describe('SCVal order', () => {
  it('orders types first, then contents', () => {
    const sorted = [
      { type: 'symbol', value: 'b' },
      { type: 'u32', value: 3 },
      { type: 'symbol', value: 'a' },
      { type: 'symbol', value: 'ab' },
      { type: 'bool', value: true },
      { type: 'bytes', value: new Uint8Array([1]) },
      { type: 'bytes', value: new Uint8Array([0, 9]) },
      { type: 'u32', value: 1 },
    ] as const satisfies readonly ScVal[];
    const out = [...sorted].sort(compareScVal).map((v) => encodeScVal(v));
    expect(out).toEqual(
      [
        { type: 'bool', value: true },
        { type: 'u32', value: 1 },
        { type: 'u32', value: 3 },
        { type: 'bytes', value: new Uint8Array([0, 9]) },
        { type: 'bytes', value: new Uint8Array([1]) },
        { type: 'symbol', value: 'a' },
        { type: 'symbol', value: 'ab' },
        { type: 'symbol', value: 'b' },
      ].map((v) => encodeScVal(v as ScVal)),
    );
  });

  it('sorts map keys and rejects duplicates', () => {
    const m = scvMap([
      { key: scvSymbol('signers'), val: scvU32(1) },
      { key: scvSymbol('context_rule_ids'), val: scvU32(2) },
    ]);
    expect(m.type === 'map' && m.value?.map((e) => (e.key.type === 'symbol' ? e.key.value : ''))).toEqual([
      'context_rule_ids',
      'signers',
    ]);
    expect(() =>
      scvMap([
        { key: scvString('a'), val: scvU32(1) },
        { key: scvString('a'), val: scvU32(2) },
      ]),
    ).toThrow(ManateeError);
  });
});

describe('authorisation entries', () => {
  it('round-trip random entries through @stellar/stellar-base', () => {
    const r = rng(3);
    for (let i = 0; i < 300; i++) {
      const entry: AuthEntry = {
        credentials: r.int(4)
          ? {
              type: 'address',
              address: randomAddress(r),
              nonce: r.big(64) - (1n << 63n),
              signatureExpirationLedger: r.int(2 ** 32),
              signature: randomScVal(r, 1),
            }
          : { type: 'sourceAccount' },
        rootInvocation: randomInvocation(r),
      };
      const bytes = encodeAuthEntry(entry);
      const sdk = xdr.SorobanAuthorizationEntry.fromXDR(Buffer.from(bytes));
      expect(new Uint8Array(sdk.toXDR())).toEqual(bytes);
      expect(encodeAuthEntry(decodeAuthEntry(bytes))).toEqual(bytes);
    }
  });

  it('computes the signature payload as the SDK does', () => {
    const r = rng(4);
    for (let i = 0; i < 50; i++) {
      const invocation = randomInvocation(r);
      const nonce = r.big(64) - (1n << 63n);
      const exp = r.int(2 ** 32);
      const sdkInvocation = xdr.SorobanAuthorizedInvocation.fromXDR(
        Buffer.from(
          encodeAuthEntry({ credentials: { type: 'sourceAccount' }, rootInvocation: invocation }).subarray(4),
        ),
      );
      const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
        new xdr.HashIdPreimageSorobanAuthorization({
          networkId: Buffer.from(networkId(NETWORK_PASSPHRASE.testnet)),
          nonce: xdr.Int64.fromString(nonce.toString()),
          signatureExpirationLedger: exp,
          invocation: sdkInvocation,
        }),
      );
      expect(
        signaturePayload({
          networkId: networkId(NETWORK_PASSPHRASE.testnet),
          nonce,
          signatureExpirationLedger: exp,
          invocation,
        }),
      ).toEqual(new Uint8Array(createHash('sha256').update(preimage.toXDR()).digest()));
    }
  });

  it('counts invocations in pre-order', () => {
    const leaf = (n: string): AuthorizedInvocation => ({
      function: {
        type: 'contractFn',
        contract: { type: 'contract', contractId: new Uint8Array(32) },
        functionName: n,
        args: [],
      },
      subInvocations: [],
    });
    const tree: AuthorizedInvocation = {
      ...leaf('a'),
      subInvocations: [{ ...leaf('b'), subInvocations: [leaf('c')] }, leaf('d')],
    };
    expect(countInvocations(tree)).toBe(4);
    expect(
      invocationsInPreOrder(tree).map((i) =>
        i.function.type === 'contractFn' ? i.function.functionName : '',
      ),
    ).toEqual(['a', 'b', 'c', 'd']);
  });

  it('reads and writes ADDRESS_V2 credentials (the same struct under tag 2)', () => {
    const r = rng(6);
    for (let i = 0; i < 50; i++) {
      const credentials = {
        address: randomAddress(r),
        nonce: r.big(64) - (1n << 63n),
        signatureExpirationLedger: r.int(2 ** 32),
        signature: randomScVal(r, 1),
      };
      const rootInvocation = randomInvocation(r);
      const v1 = encodeAuthEntry({ credentials: { type: 'address', ...credentials }, rootInvocation });
      const v2 = encodeAuthEntry({ credentials: { type: 'addressV2', ...credentials }, rootInvocation });
      expect(v2.subarray(0, 4)).toEqual(new Uint8Array([0, 0, 0, 2]));
      expect(v2.subarray(4)).toEqual(v1.subarray(4));
      const back = decodeAuthEntry(v2);
      expect(back.credentials.type).toBe('addressV2');
      expect(encodeAuthEntry(back)).toEqual(v2);
    }
  });

  it('computes the ADDRESS_V2 payload with the address before the invocation', () => {
    const r = rng(7);
    for (let i = 0; i < 20; i++) {
      const invocation = randomInvocation(r);
      const address = randomAddress(r);
      const nonce = r.big(64) - (1n << 63n);
      const exp = r.int(2 ** 32);
      const nid = networkId(NETWORK_PASSPHRASE.testnet);
      const inv = encodeAuthEntry({
        credentials: { type: 'sourceAccount' },
        rootInvocation: invocation,
      }).subarray(4);
      const addr = encodeScVal({ type: 'address', value: address }).subarray(4);
      const i64 = new Uint8Array(8);
      new DataView(i64.buffer).setBigInt64(0, nonce);
      const u32 = (n: number) => new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
      const preimage = new Uint8Array([...u32(10), ...nid, ...i64, ...u32(exp), ...addr, ...inv]);
      const expected = new Uint8Array(createHash('sha256').update(preimage).digest());
      expect(
        signaturePayload({
          networkId: nid,
          nonce,
          signatureExpirationLedger: exp,
          invocation,
          withAddress: address,
        }),
      ).toEqual(expected);
      const v1 = new Uint8Array([...u32(9), ...nid, ...i64, ...u32(exp), ...inv]);
      expect(signaturePayload({ networkId: nid, nonce, signatureExpirationLedger: exp, invocation })).toEqual(
        new Uint8Array(createHash('sha256').update(v1).digest()),
      );
      expect(
        entrySignaturePayload(nid, {
          credentials: {
            type: 'addressV2',
            address,
            nonce,
            signatureExpirationLedger: exp,
            signature: { type: 'void' },
          },
          rootInvocation: invocation,
        }),
      ).toEqual(expected);
    }
  });

  it('refuses credentials it does not know', () => {
    const entry = encodeAuthEntry({
      credentials: { type: 'sourceAccount' },
      rootInvocation: randomInvocation(rng(5)),
    });
    for (const t of [3, 4]) {
      const bad = entry.slice();
      bad[3] = t;
      expect(() => decodeAuthEntry(bad)).toThrow(ManateeError);
    }
  });

  it('base64 round-trips', () => {
    const bytes = Uint8Array.from({ length: 50 }, (_, i) => i * 5);
    expect(base64Decode(base64Encode(bytes))).toEqual(bytes);
    expect(base64Encode(bytes)).toBe(Buffer.from(bytes).toString('base64'));
    expect(() => base64Decode('abc')).toThrow(ManateeError);
  });
});

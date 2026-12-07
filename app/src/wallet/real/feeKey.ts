// The fee key in memory for the session: a WebCrypto
// Ed25519 key that cannot be exported where the platform supports that,
// otherwise the bytes in this one closure. Never stored, never logged, never
// in an error message. The seed passed in is wiped before this returns.

import type { FeePayer } from '@manatee/chain';
import { ed25519KeyPairFromSeed, ed25519Sign, encodeAccountAddress, wipe } from '@manatee/core';

export interface FeeKey {
  readonly publicKey: Uint8Array;
  /** "webcrypto": a non-extractable CryptoKey; "closure": bytes held here. */
  readonly kind: 'webcrypto' | 'closure';
  /** Pays for `address` (the fee account) and signs with this key. */
  payer(address: string): FeePayer;
  /** Drops the key; signing afterwards throws. */
  forget(): void;
}

/** PKCS #8 header of a 32-byte Ed25519 private key (RFC 8410). */
const PKCS8_PREFIX = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);

export async function holdFeeKey(seed: Uint8Array): Promise<FeeKey> {
  const pair = ed25519KeyPairFromSeed(seed);
  const publicKey = pair.publicKey.slice();
  const pkcs8 = new Uint8Array(PKCS8_PREFIX.length + 32);
  pkcs8.set(PKCS8_PREFIX);
  pkcs8.set(seed, PKCS8_PREFIX.length);
  let cryptoKey: CryptoKey | null = null;
  try {
    cryptoKey = await globalThis.crypto.subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, false, ['sign']);
  } catch {
    cryptoKey = null;
  } finally {
    wipe(pkcs8);
  }
  if (cryptoKey !== null) {
    wipe(seed, pair.secretKey);
    let key: CryptoKey | null = cryptoKey;
    return {
      publicKey,
      kind: 'webcrypto',
      payer: (address) => ({
        address,
        signerPublicKey: publicKey,
        sign: async (hash) => {
          if (key === null) throw new Error('the fee key is no longer held');
          return new Uint8Array(await globalThis.crypto.subtle.sign({ name: 'Ed25519' }, key, new Uint8Array(hash)));
        },
      }),
      forget: () => {
        key = null;
      },
    };
  }
  // No Ed25519 in WebCrypto: the private key stays in this closure only.
  let secret: Uint8Array | null = pair.secretKey;
  wipe(seed);
  return {
    publicKey,
    kind: 'closure',
    payer: (address) => ({
      address,
      signerPublicKey: publicKey,
      sign: async (hash) => {
        if (secret === null) throw new Error('the fee key is no longer held');
        return ed25519Sign(secret, hash);
      },
    }),
    forget: () => {
      if (secret !== null) wipe(secret);
      secret = null;
    },
  };
}

/** The G… address of a fee key: the fee account when it is the first passkey's. */
export function feeKeyAddress(key: FeeKey): string {
  return encodeAccountAddress(key.publicKey);
}

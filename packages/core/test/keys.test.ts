import { createPrivateKey, createPublicKey, hkdfSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { Keypair } from '@stellar/stellar-base';
import {
  ManateeError,
  ML_DSA_SIZES,
  bytesToHex,
  deriveBackupFeeSignerKeyPair,
  deriveBackupFeeSignerSeed,
  deriveFeeKeyPair,
  deriveFeeSeed,
  deriveHardeningKeyPair,
  deriveHardeningSeed,
  deriveLookupKeyPair,
  deriveLookupSeed,
  deriveRecoveryKeys,
  deriveRecoverySigningKeyPair,
  deriveRecoverySigningSeed,
  ed25519KeyPairFromSeed,
  ed25519PublicKeyToAddress,
  ed25519Sign,
  ed25519Verify,
  feeInfo,
  hardeningInfo,
  hexToBytes,
  hkdfSeed,
  mlDsaKeyPairFromSeed,
  mlDsaParamOfPublicKey,
  mlDsaPublicKeyHash,
  mlDsaSignAuthDigest,
  mlDsaVerifyAuthDigest,
  wipe,
} from '../src/index.ts';

const seed64 = Uint8Array.from({ length: 64 }, (_, i) => i);
const prf = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);
const contractId = new Uint8Array(32).fill(0x5a);
const ascii = (s: string) => new TextEncoder().encode(s);

function nodeHkdf(ikm: Uint8Array, info: Uint8Array): Uint8Array {
  return new Uint8Array(hkdfSync('sha512', ikm, new Uint8Array(0), info, 32));
}

/** Ed25519 public key through node:crypto (OpenSSL), from a raw 32-byte seed. */
function nodeEd25519PublicKey(seed: Uint8Array): Uint8Array {
  const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]);
  const spki = createPublicKey(createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' })).export({
    format: 'der',
    type: 'spki',
  });
  return new Uint8Array(spki.subarray(-32));
}

describe('HKDF seeds', () => {
  it('match node:crypto HKDF-SHA-512 with an empty salt', () => {
    expect(deriveRecoverySigningSeed(seed64)).toEqual(
      nodeHkdf(seed64, ascii('manatee-wallet/recovery/ml-dsa-87/v1')),
    );
    expect(deriveLookupSeed(seed64)).toEqual(
      nodeHkdf(seed64, ascii('manatee-wallet/recovery/index-ed25519/v1')),
    );
    expect(deriveBackupFeeSignerSeed(seed64)).toEqual(
      nodeHkdf(seed64, ascii('manatee-wallet/recovery/fee-signer-ed25519/v1')),
    );
    expect(deriveHardeningSeed(prf, contractId)).toEqual(
      nodeHkdf(prf, new Uint8Array([...ascii('manatee-wallet/hardening/ml-dsa-87/v1'), ...contractId])),
    );
    expect(deriveFeeSeed(prf, contractId)).toEqual(
      nodeHkdf(prf, new Uint8Array([...ascii('manatee-wallet/fee/ed25519/v1'), ...contractId, 0])),
    );
  });

  it('treat an empty salt like 64 zero bytes (RFC 5869 default)', () => {
    const zeros = new Uint8Array(hkdfSync('sha512', seed64, new Uint8Array(64), ascii('x'), 32));
    expect(hkdfSeed(seed64, ascii('x'))).toEqual(zeros);
  });

  it('build the info strings with the contract id and index', () => {
    expect(hardeningInfo(contractId)).toHaveLength(37 + 32);
    const info = feeInfo(contractId, 3);
    expect(info).toHaveLength(29 + 32 + 1);
    expect(info[info.length - 1]).toBe(3);
    expect(deriveFeeSeed(prf, contractId)).toEqual(deriveFeeSeed(prf, contractId, 0));
    expect(deriveFeeSeed(prf, contractId, 1)).not.toEqual(deriveFeeSeed(prf, contractId, 0));
  });

  it('separate every key', () => {
    const all = [
      deriveRecoverySigningSeed(seed64),
      deriveLookupSeed(seed64),
      deriveBackupFeeSignerSeed(seed64),
      deriveHardeningSeed(prf, contractId),
      deriveFeeSeed(prf, contractId),
      deriveFeeSeed(prf, new Uint8Array(32)),
    ].map(bytesToHex);
    expect(new Set(all).size).toBe(all.length);
  });

  it('reject wrong input lengths', () => {
    expect(() => deriveLookupSeed(new Uint8Array(32))).toThrow(ManateeError);
    expect(() => deriveRecoverySigningKeyPair(new Uint8Array(63))).toThrow(ManateeError);
    expect(() => deriveFeeSeed(new Uint8Array(31), contractId)).toThrow(ManateeError);
    expect(() => deriveHardeningSeed(prf, new Uint8Array(33))).toThrow(ManateeError);
    expect(() => feeInfo(contractId, 256)).toThrow(RangeError);
    expect(() => feeInfo(contractId, -1)).toThrow(RangeError);
    expect(() => feeInfo(contractId, 0.5)).toThrow(RangeError);
  });
});

describe('Ed25519', () => {
  it('matches node:crypto and the Stellar SDK for the derived keys', () => {
    for (const pair of [
      deriveLookupKeyPair(seed64),
      deriveBackupFeeSignerKeyPair(seed64),
      deriveFeeKeyPair(prf, contractId),
    ]) {
      expect(pair.publicKey).toEqual(nodeEd25519PublicKey(pair.secretKey));
      const kp = Keypair.fromRawEd25519Seed(Buffer.from(pair.secretKey));
      expect(ed25519PublicKeyToAddress(pair.publicKey)).toBe(kp.publicKey());
    }
  });

  it('returns the HKDF seed as the secret key', () => {
    expect(deriveLookupKeyPair(seed64).secretKey).toEqual(deriveLookupSeed(seed64));
    expect(deriveFeeKeyPair(prf, contractId).secretKey).toEqual(deriveFeeSeed(prf, contractId));
  });

  it('signs and verifies', () => {
    const { publicKey, secretKey } = ed25519KeyPairFromSeed(new Uint8Array(32).fill(9));
    const sig = ed25519Sign(secretKey, ascii('hello'));
    expect(sig).toHaveLength(64);
    expect(ed25519Verify(sig, ascii('hello'), publicKey)).toBe(true);
    expect(ed25519Verify(sig, ascii('hellO'), publicKey)).toBe(false);
    expect(ed25519Verify(sig.subarray(1), ascii('hello'), publicKey)).toBe(false);
    expect(ed25519Verify(sig, ascii('hello'), publicKey.subarray(1))).toBe(false);
    const kp = Keypair.fromRawEd25519Seed(Buffer.from(secretKey));
    expect(kp.verify(Buffer.from('hello'), Buffer.from(sig))).toBe(true);
  });

  it('copies the seed and rejects other lengths', () => {
    const seed = new Uint8Array(32).fill(1);
    const pair = ed25519KeyPairFromSeed(seed);
    wipe(seed);
    expect(pair.secretKey).toEqual(new Uint8Array(32).fill(1));
    expect(() => ed25519KeyPairFromSeed(new Uint8Array(64))).toThrow(ManateeError);
    expect(() => ed25519Sign(new Uint8Array(64), ascii('x'))).toThrow(ManateeError);
  });
});

describe('ML-DSA', () => {
  const acvp = JSON.parse(
    readFileSync(new URL('./fixtures/acvp-ml-dsa-87-keygen.json', import.meta.url), 'utf8'),
  ) as {
    cases: { tcId: number; seed_hex: string; pk_sha256_hex: string; sk_sha256_hex: string }[];
  };

  it('ML-DSA-87 key generation matches the NIST ACVP KeyGen_internal vectors', () => {
    expect(acvp.cases.length).toBe(25);
    for (const c of acvp.cases) {
      const { publicKey, secretKey } = mlDsaKeyPairFromSeed(hexToBytes(c.seed_hex));
      expect(bytesToHex(sha256(publicKey)), `tcId ${c.tcId}`).toBe(c.pk_sha256_hex);
      expect(bytesToHex(sha256(secretKey)), `tcId ${c.tcId}`).toBe(c.sk_sha256_hex);
    }
  });

  it('derives ML-DSA-87 keys with the right sizes', () => {
    const keys = deriveRecoveryKeys(seed64);
    expect(keys.signing.param).toBe('ML-DSA-87');
    expect(keys.signing.publicKey).toHaveLength(2592);
    expect(keys.signing.secretKey).toHaveLength(4896);
    expect(keys.signing).toEqual(mlDsaKeyPairFromSeed(deriveRecoverySigningSeed(seed64)));
    expect(keys.lookup).toEqual(deriveLookupKeyPair(seed64));
    expect(keys.backupFeeSigner).toEqual(deriveBackupFeeSignerKeyPair(seed64));
    const hardening = deriveHardeningKeyPair(prf, contractId);
    expect(hardening).toEqual(mlDsaKeyPairFromSeed(deriveHardeningSeed(prf, contractId)));
  });

  it('identifies parameter sets by public key length', () => {
    for (const p of ['ML-DSA-44', 'ML-DSA-65', 'ML-DSA-87'] as const) {
      const pair = mlDsaKeyPairFromSeed(new Uint8Array(32), p);
      expect(pair.publicKey).toHaveLength(ML_DSA_SIZES[p].publicKey);
      expect(pair.secretKey).toHaveLength(ML_DSA_SIZES[p].secretKey);
      expect(mlDsaParamOfPublicKey(pair.publicKey)).toBe(p);
      expect(mlDsaPublicKeyHash(pair.publicKey)).toEqual(sha256(pair.publicKey));
    }
    expect(() => mlDsaParamOfPublicKey(new Uint8Array(2591))).toThrow(ManateeError);
    expect(() => mlDsaPublicKeyHash(new Uint8Array(32))).toThrow(ManateeError);
    expect(() => mlDsaKeyPairFromSeed(new Uint8Array(31))).toThrow(ManateeError);
  });

  it('signs a 32-byte digest with the wallet context', async () => {
    const { ml_dsa87 } = await import('@noble/post-quantum/ml-dsa.js');
    const { publicKey, secretKey } = deriveRecoverySigningKeyPair(seed64);
    const digest = sha256(ascii('digest'));
    const hedged = mlDsaSignAuthDigest(secretKey, digest);
    expect(hedged).toHaveLength(4627);
    expect(mlDsaVerifyAuthDigest(hedged, digest, publicKey)).toBe(true);
    expect(mlDsaSignAuthDigest(secretKey, digest)).not.toEqual(hedged);
    const det = mlDsaSignAuthDigest(secretKey, digest, { deterministic: true });
    expect(mlDsaSignAuthDigest(secretKey, digest, { deterministic: true })).toEqual(det);
    expect(mlDsaVerifyAuthDigest(det, digest, publicKey)).toBe(true);
    // The context is bound: without it, or with another one, verification fails.
    expect(ml_dsa87.verify(det, digest, publicKey)).toBe(false);
    expect(ml_dsa87.verify(det, digest, publicKey, { context: ascii('manatee-wallet/v1') })).toBe(true);
    expect(ml_dsa87.verify(det, digest, publicKey, { context: ascii('manatee-wallet/v2') })).toBe(false);
  });

  it('rejects malformed signing input and fails verification closed', () => {
    const { publicKey, secretKey } = mlDsaKeyPairFromSeed(new Uint8Array(32).fill(3));
    const digest = new Uint8Array(32);
    expect(() => mlDsaSignAuthDigest(secretKey, new Uint8Array(33))).toThrow(ManateeError);
    expect(() => mlDsaSignAuthDigest(new Uint8Array(100), digest)).toThrow(ManateeError);
    const sig = mlDsaSignAuthDigest(secretKey, digest);
    expect(mlDsaVerifyAuthDigest(sig, new Uint8Array(31), publicKey)).toBe(false);
    expect(mlDsaVerifyAuthDigest(sig.subarray(1), digest, publicKey)).toBe(false);
    expect(mlDsaVerifyAuthDigest(sig, digest, publicKey.subarray(1))).toBe(false);
    const flipped = sig.slice();
    flipped[10]! ^= 1;
    expect(mlDsaVerifyAuthDigest(flipped, digest, publicKey)).toBe(false);
  });
});

describe('wipe', () => {
  it('zeroes every buffer given', () => {
    const a = new Uint8Array([1, 2, 3]);
    const b = new Uint8Array([4]);
    wipe(a, undefined, b);
    expect(a).toEqual(new Uint8Array(3));
    expect(b).toEqual(new Uint8Array(1));
  });
});

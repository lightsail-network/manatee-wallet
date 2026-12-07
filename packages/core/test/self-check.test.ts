import { describe, expect, it } from 'vitest';
import { deriveRecoveryKeys, generateRecoveryCode, mlDsaKeyPairFromSeed, recoveryCodeToSeed64, selfCheckRecoveryCode, selfCheckRecoveryKeys } from '../src/index.ts';

describe('recovery code self-check', () => {
  it('passes for the keys of the words, locally', () => {
    expect(selfCheckRecoveryCode(generateRecoveryCode())).toBe(true);
  });

  it('fails when a public key does not belong to its secret key', () => {
    const keys = deriveRecoveryKeys(recoveryCodeToSeed64(generateRecoveryCode()));
    const other = mlDsaKeyPairFromSeed(new Uint8Array(32).fill(1));
    expect(selfCheckRecoveryKeys({ ...keys, signing: { ...keys.signing, publicKey: other.publicKey } })).toBe(false);
    expect(selfCheckRecoveryKeys({ ...keys, lookup: { ...keys.lookup, publicKey: keys.backupFeeSigner.publicKey } })).toBe(false);
  });
});

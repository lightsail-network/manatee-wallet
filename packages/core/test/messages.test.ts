import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { Address, Keypair, nativeToScVal, xdr } from '@stellar/stellar-base';
import {
  ManateeError,
  NETWORK_PASSPHRASE,
  constructorArgsHash,
  contractIdFromDeployer,
  deployMessage,
  deployPreimage,
  deployedAccountAddress,
  deployedAccountContractId,
  ed25519KeyPairFromSeed,
  ed25519Verify,
  encodeAccountAddress,
  encodeContractAddress,
  generateEphemeralKeyPair,
  recoveryIndexMessage,
  recoveryIndexPreimage,
  signDeploy,
  signRecoveryIndexRegistration,
} from '../src/index.ts';

const fill = (b: number) => new Uint8Array(32).fill(b);
const u8 = (b: Buffer) => new Uint8Array(b);
const ascii = (s: string) => new TextEncoder().encode(s);

const indexContract = encodeContractAddress(fill(1));
const account = encodeContractAddress(fill(2));
const deployer = encodeContractAddress(fill(3));

describe('recovery index registration', () => {
  it('hashes prefix, index contract and account as ScVal XDR', () => {
    const expected = new Uint8Array([
      ...ascii('manatee-wallet/recovery-index/v1'),
      ...u8(Address.fromString(indexContract).toScVal().toXDR()),
      ...u8(Address.fromString(account).toScVal().toXDR()),
    ]);
    expect(recoveryIndexPreimage(indexContract, account)).toEqual(expected);
    expect(recoveryIndexMessage(indexContract, account)).toEqual(sha256(expected));
  });

  it('signs with the lookup key, verifiable by the Stellar SDK', () => {
    const lookupSeed = fill(0x77);
    const reg = signRecoveryIndexRegistration(lookupSeed, indexContract, account);
    expect(lookupSeed).toEqual(fill(0x77)); // caller's buffer untouched
    expect(reg.lookupPublicKey).toEqual(ed25519KeyPairFromSeed(lookupSeed).publicKey);
    expect(reg.signature).toHaveLength(64);
    expect(ed25519Verify(reg.signature, reg.message, reg.lookupPublicKey)).toBe(true);
    const kp = Keypair.fromRawEd25519Seed(Buffer.from(lookupSeed));
    expect(kp.verify(Buffer.from(reg.message), Buffer.from(reg.signature))).toBe(true);
    // Bound to both addresses.
    expect(
      ed25519Verify(reg.signature, recoveryIndexMessage(indexContract, deployer), reg.lookupPublicKey),
    ).toBe(false);
    expect(ed25519Verify(reg.signature, recoveryIndexMessage(deployer, account), reg.lookupPublicKey)).toBe(
      false,
    );
  });

  it('accepts a G account but requires a C index contract', () => {
    const g = encodeAccountAddress(fill(4));
    expect(recoveryIndexPreimage(indexContract, g)).toHaveLength(32 + 40 + 44);
    expect(() => recoveryIndexPreimage(g, account)).toThrow(ManateeError);
    expect(() => recoveryIndexPreimage(indexContract, 'GABC')).toThrow(ManateeError);
  });
});

describe('deployer', () => {
  const ephemeral = ed25519KeyPairFromSeed(fill(0x42));
  const wasmHash = fill(0xaa);
  const args = [
    nativeToScVal(1, { type: 'u32' }),
    Address.fromString(account).toScVal(),
    nativeToScVal(Buffer.from('cafe', 'hex')),
  ];
  const params = {
    deployer,
    ephemeralPublicKey: ephemeral.publicKey,
    wasmHash,
    constructorArgs: args.map((a) => u8(a.toXDR())),
  };

  it('hashes the constructor arguments as one ScVal vec', () => {
    expect(constructorArgsHash(params.constructorArgs)).toEqual(sha256(u8(xdr.ScVal.scvVec(args).toXDR())));
  });

  it('builds the preimage and message', () => {
    const expected = new Uint8Array([
      ...ascii('manatee-wallet/deploy/v1'),
      ...u8(Address.fromString(deployer).toScVal().toXDR()),
      ...ephemeral.publicKey,
      ...wasmHash,
      ...sha256(u8(xdr.ScVal.scvVec(args).toXDR())),
    ]);
    expect(deployPreimage(params)).toEqual(expected);
    expect(deployMessage(params)).toEqual(sha256(expected));
  });

  it('signs with the ephemeral key', () => {
    const signature = signDeploy(ephemeral.secretKey, params);
    expect(ed25519Verify(signature, deployMessage(params), ephemeral.publicKey)).toBe(true);
    expect(signDeploy(ephemeral.secretKey, params)).toEqual(signature); // RFC 8032 is deterministic
    expect(ephemeral.secretKey).toEqual(fill(0x42));
    const other = { ...params, wasmHash: fill(0xab) };
    expect(ed25519Verify(signature, deployMessage(other), ephemeral.publicKey)).toBe(false);
    expect(() => signDeploy(fill(0x43), params)).toThrow(RangeError);
  });

  it('validates inputs', () => {
    expect(() => deployPreimage({ ...params, deployer: encodeAccountAddress(fill(3)) })).toThrow(
      ManateeError,
    );
    expect(() => deployPreimage({ ...params, wasmHash: new Uint8Array(31) })).toThrow(ManateeError);
    expect(() => deployPreimage({ ...params, ephemeralPublicKey: new Uint8Array(33) })).toThrow(ManateeError);
    expect(() => deployPreimage({ ...params, constructorArgs: [new Uint8Array(5)] })).toThrow(ManateeError);
  });

  it('predicts the account address from network, deployer and ephemeral key', () => {
    for (const passphrase of Object.values(NETWORK_PASSPHRASE)) {
      const id = deployedAccountContractId(passphrase, deployer, ephemeral.publicKey);
      expect(id).toEqual(contractIdFromDeployer(passphrase, deployer, ephemeral.publicKey));
      expect(deployedAccountAddress(passphrase, deployer, ephemeral.publicKey)).toBe(
        encodeContractAddress(id),
      );
    }
    expect(deployedAccountContractId(NETWORK_PASSPHRASE.mainnet, deployer, ephemeral.publicKey)).not.toEqual(
      deployedAccountContractId(NETWORK_PASSPHRASE.testnet, deployer, ephemeral.publicKey),
    );
  });

  it('generates fresh ephemeral keys', () => {
    const a = generateEphemeralKeyPair();
    const b = generateEphemeralKeyPair();
    expect(a.publicKey).toHaveLength(32);
    expect(a.secretKey).toHaveLength(32);
    expect(a.publicKey).not.toEqual(b.publicKey);
    expect(ed25519KeyPairFromSeed(a.secretKey)).toEqual(a);
  });
});

/**
 * The committed vectors are exactly what the generator produces, and every
 * value in them is reproduced from the inputs in the files through the public API.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  ManateeError,
  bytesToHex,
  buildMlDsaKeyData,
  buildPasskeyKeyData,
  buildUserId,
  checkRecoveryCode,
  constructorArgsHash,
  deployMessage,
  deployPreimage,
  deployedAccountAddress,
  deployedAccountContractId,
  deriveBackupFeeSignerKeyPair,
  deriveBackupFeeSignerSeed,
  deriveFeeKeyPair,
  deriveFeeSeed,
  deriveHardeningKeyPair,
  deriveHardeningSeed,
  deriveLookupKeyPair,
  deriveLookupSeed,
  deriveRecoverySigningKeyPair,
  deriveRecoverySigningSeed,
  ed25519KeyPairFromSeed,
  encodeAccountAddress,
  encodeContractAddress,
  feeInfo,
  hardeningInfo,
  hexToBytes,
  mlDsaKeyPairFromSeed,
  mlDsaSignAuthDigest,
  mlDsaVerifyAuthDigest,
  parseMlDsaKeyData,
  parsePasskeyKeyData,
  parseUserId,
  recoveryCodeToEntropy,
  recoveryCodeToSeed64,
  recoveryIndexMessage,
  recoveryIndexPreimage,
  scValAddressXdr,
  scValVecXdr,
  signDeploy,
  signRecoveryIndexRegistration,
} from '../src/index.ts';
import { buildVectors, serialiseVectors } from '../scripts/vectors.ts';

const dir = new URL('../../../spec/vectors/', import.meta.url);
const read = (name: string): string => readFileSync(new URL(name, dir), 'utf8');

// --- the shape of the vector files ---
interface MlKey {
  info?: string;
  info_hex?: string;
  seed_hex: string;
  public_key_hex: string;
  public_key_sha256_hex: string;
  secret_key_sha256_hex: string;
  key_data_hex?: string;
}
interface EdKey {
  info?: string;
  info_hex?: string;
  index?: number;
  seed_hex: string;
  public_key_hex: string;
  address?: string;
}
interface Common {
  format: string;
  format_version: number;
  description: string;
}
interface RecoveryFile extends Common {
  cases: {
    comment: string;
    input: string;
    normalised: string;
    entropy_hex: string;
    seed64_hex: string;
    recovery_signing_key: MlKey;
    lookup_key: EdKey;
    backup_fee_signer: EdKey;
    recovery_key_data: { fee_account_public_key_hex: string; key_data_hex: string };
  }[];
  invalid: {
    comment: string;
    input: string;
    normalised: string;
    word_count: number;
    unknown_word_positions: number[];
    problems: string[];
  }[];
}
interface PasskeyFile extends Common {
  cases: {
    prf_hex: string;
    contract_id_hex: string;
    contract_address: string;
    hardening_key: MlKey & { info_hex: string; key_data_hex: string };
    fee_key: EdKey & { index: number; info_hex: string; address: string };
  }[];
}
interface Invalid {
  reason: string;
  key_data_hex: string;
}
interface EncodingsFile extends Common {
  user_id: {
    valid: { contract_id_hex: string; random_hex: string; user_id_hex: string }[];
    invalid: { reason: string; user_id_hex: string }[];
  };
  p256_key_data: {
    valid: {
      public_key_hex: string;
      fee_public_key_hex: string;
      credential_id_hex: string;
      key_data_hex: string;
    }[];
    invalid: Invalid[];
  };
  ml_dsa_key_data: { invalid: Invalid[] };
}
interface MessagesFile extends Common {
  ml_dsa_signature: {
    context: string;
    public_key_sha256_hex: string;
    message_hex: string;
    signature_hex: string;
  };
  recovery_index: {
    lookup_secret_seed_hex: string;
    lookup_public_key_hex: string;
    index_contract: string;
    account: string;
    index_contract_scval_xdr_hex: string;
    account_scval_xdr_hex: string;
    preimage_hex: string;
    message_hex: string;
    signature_hex: string;
  }[];
  deploy: {
    ephemeral_secret_seed_hex: string;
    ephemeral_public_key_hex: string;
    deployer: string;
    deployer_scval_xdr_hex: string;
    wasm_hash_hex: string;
    constructor_args: { type: string; value: string; xdr_hex: string }[];
    constructor_args_vec_xdr_hex: string;
    constructor_args_hash_hex: string;
    preimage_hex: string;
    message_hex: string;
    signature_hex: string;
    salt_hex: string;
    account: Record<string, { network_passphrase: string; contract_id_hex: string; address: string }>;
  }[];
}
const load = <T>(name: string): T => JSON.parse(read(name)) as T;
const h = hexToBytes;
const hex = bytesToHex;

describe('spec/vectors', () => {
  it('are up to date with the generator (run `npm run vectors` after a deliberate change)', () => {
    for (const [name, content] of Object.entries(buildVectors())) {
      expect(read(name), name).toBe(serialiseVectors(content));
    }
  }, 60_000);

  it('are ASCII-only, self-describing JSON', () => {
    for (const name of [
      'recovery-code.json',
      'passkey.json',
      'encodings.json',
      'messages.json',
      'contracts.json',
      'pairing.json',
    ]) {
      const text = read(name);
      expect(/^[\x20-\x7e\n]*$/.test(text), name).toBe(true);
      const json = load<Common>(name);
      expect(json.format).toBe('manatee-wallet-test-vectors');
      expect(json.format_version).toBe(1);
      expect(typeof json.description).toBe('string');
    }
  });
});

describe('recovery-code.json', () => {
  const v = load<RecoveryFile>('recovery-code.json');

  it('has at least three valid cases including abandon…art', () => {
    expect(v.cases.length).toBeGreaterThanOrEqual(3);
    expect(v.cases[0]?.normalised).toBe(`${'abandon '.repeat(23)}art`);
  });

  it.each(v.cases.map((c, i) => [i, c] as const))('case %i reproduces', (_i, c) => {
    const check = checkRecoveryCode(c.input);
    expect(check.valid).toBe(true);
    expect(check.normalised).toBe(c.normalised);
    expect(hex(recoveryCodeToEntropy(c.input))).toBe(c.entropy_hex);
    const seed64 = recoveryCodeToSeed64(c.input);
    expect(hex(seed64)).toBe(c.seed64_hex);

    const s = c.recovery_signing_key;
    expect(hex(deriveRecoverySigningSeed(seed64))).toBe(s.seed_hex);
    const signing = deriveRecoverySigningKeyPair(seed64);
    expect(hex(signing.publicKey)).toBe(s.public_key_hex);
    expect(hex(sha256(signing.publicKey))).toBe(s.public_key_sha256_hex);
    expect(hex(sha256(signing.secretKey))).toBe(s.secret_key_sha256_hex);
    expect(mlDsaKeyPairFromSeed(h(s.seed_hex)).publicKey).toEqual(signing.publicKey);

    expect(hex(deriveLookupSeed(seed64))).toBe(c.lookup_key.seed_hex);
    expect(hex(deriveLookupKeyPair(seed64).publicKey)).toBe(c.lookup_key.public_key_hex);

    expect(hex(deriveBackupFeeSignerSeed(seed64))).toBe(c.backup_fee_signer.seed_hex);
    const backup = deriveBackupFeeSignerKeyPair(seed64);
    expect(hex(backup.publicKey)).toBe(c.backup_fee_signer.public_key_hex);
    expect(encodeAccountAddress(backup.publicKey)).toBe(c.backup_fee_signer.address);

    const kd = c.recovery_key_data;
    const keyData = buildMlDsaKeyData({
      role: 'recovery',
      publicKey: signing.publicKey,
      backupFeeSignerPublicKey: backup.publicKey,
      feeAccountPublicKey: h(kd.fee_account_public_key_hex),
    });
    expect(hex(keyData)).toBe(kd.key_data_hex);
    const parsed = parseMlDsaKeyData(keyData);
    expect(parsed.role).toBe('recovery');
    expect(hex(parsed.publicKeyHash)).toBe(s.public_key_sha256_hex);
  });

  it.each(v.invalid.map((c) => [c.comment, c] as const))('invalid: %s', (_name, c) => {
    const check = checkRecoveryCode(c.input);
    expect(check.valid).toBe(false);
    expect(check.normalised).toBe(c.normalised);
    expect(check.wordCount).toBe(c.word_count);
    expect(check.unknownWords.map((w) => w.position)).toEqual(c.unknown_word_positions);
    expect(check.problems).toEqual(c.problems);
    expect(() => recoveryCodeToSeed64(c.input)).toThrow(ManateeError);
  });
});

describe('passkey.json', () => {
  const v = load<PasskeyFile>('passkey.json');

  it.each(v.cases.map((c, i) => [i, c] as const))('case %i reproduces', (_i, c) => {
    const prf = h(c.prf_hex);
    const contractId = h(c.contract_id_hex);
    expect(encodeContractAddress(contractId)).toBe(c.contract_address);

    const hk = c.hardening_key;
    expect(hex(hardeningInfo(contractId))).toBe(hk.info_hex);
    expect(hex(deriveHardeningSeed(prf, contractId))).toBe(hk.seed_hex);
    const hardening = deriveHardeningKeyPair(prf, contractId);
    expect(hex(hardening.publicKey)).toBe(hk.public_key_hex);
    expect(hex(sha256(hardening.publicKey))).toBe(hk.public_key_sha256_hex);
    expect(hex(sha256(hardening.secretKey))).toBe(hk.secret_key_sha256_hex);
    const keyData = buildMlDsaKeyData({ role: 'hardening', publicKey: hardening.publicKey });
    expect(hex(keyData)).toBe(hk.key_data_hex);
    expect(parseMlDsaKeyData(keyData)).toMatchObject({ role: 'hardening', param: 'ML-DSA-87' });

    const fk = c.fee_key;
    expect(fk.index).toBe(0);
    expect(hex(feeInfo(contractId, fk.index))).toBe(fk.info_hex);
    expect(hex(deriveFeeSeed(prf, contractId))).toBe(fk.seed_hex);
    const fee = deriveFeeKeyPair(prf, contractId);
    expect(hex(fee.publicKey)).toBe(fk.public_key_hex);
    expect(encodeAccountAddress(fee.publicKey)).toBe(fk.address);
  });
});

describe('encodings.json', () => {
  const v = load<EncodingsFile>('encodings.json');

  it('user.id', () => {
    for (const c of v.user_id.valid) {
      const id = buildUserId(h(c.contract_id_hex), h(c.random_hex));
      expect(hex(id)).toBe(c.user_id_hex);
      const parsed = parseUserId(h(c.user_id_hex));
      expect(hex(parsed.contractId)).toBe(c.contract_id_hex);
      expect(hex(parsed.random)).toBe(c.random_hex);
    }
    for (const c of v.user_id.invalid)
      expect(() => parseUserId(h(c.user_id_hex)), c.reason).toThrow(ManateeError);
  });

  it('P-256 key_data', () => {
    for (const c of v.p256_key_data.valid) {
      const fields = {
        publicKey: h(c.public_key_hex),
        feePublicKey: h(c.fee_public_key_hex),
        credentialId: h(c.credential_id_hex),
      };
      expect(hex(buildPasskeyKeyData({ ...fields, publicKey: { algorithm: 'P-256', bytes: fields.publicKey } }))).toBe(c.key_data_hex);
      expect(parsePasskeyKeyData(h(c.key_data_hex))).toEqual({ algorithm: 'P-256', ...fields });
    }
    expect(Math.max(...v.p256_key_data.valid.map((c) => c.key_data_hex.length / 2))).toBe(256);
    for (const c of v.p256_key_data.invalid)
      expect(() => parsePasskeyKeyData(h(c.key_data_hex)), c.reason).toThrow(ManateeError);
  });

  it('ML-DSA key_data', () => {
    for (const c of v.ml_dsa_key_data.invalid)
      expect(() => parseMlDsaKeyData(h(c.key_data_hex)), c.reason).toThrow(ManateeError);
  });
});

describe('messages.json', () => {
  const v = load<MessagesFile>('messages.json');
  const recovery = load<RecoveryFile>('recovery-code.json');

  it('ML-DSA signature (section 6)', () => {
    const c = v.ml_dsa_signature;
    expect(c.context).toBe('manatee-wallet/v1');
    const { publicKey, secretKey } = mlDsaKeyPairFromSeed(
      h(recovery.cases[0]!.recovery_signing_key.seed_hex),
    );
    expect(hex(sha256(publicKey))).toBe(c.public_key_sha256_hex);
    expect(hex(mlDsaSignAuthDigest(secretKey, h(c.message_hex), { deterministic: true }))).toBe(
      c.signature_hex,
    );
    expect(mlDsaVerifyAuthDigest(h(c.signature_hex), h(c.message_hex), publicKey)).toBe(true);
  });

  it.each(v.recovery_index.map((c, i) => [i, c] as const))('recovery index %i (section 7)', (_i, c) => {
    expect(hex(scValAddressXdr(c.index_contract))).toBe(c.index_contract_scval_xdr_hex);
    expect(hex(scValAddressXdr(c.account))).toBe(c.account_scval_xdr_hex);
    expect(hex(recoveryIndexPreimage(c.index_contract, c.account))).toBe(c.preimage_hex);
    expect(hex(recoveryIndexMessage(c.index_contract, c.account))).toBe(c.message_hex);
    const reg = signRecoveryIndexRegistration(h(c.lookup_secret_seed_hex), c.index_contract, c.account);
    expect(hex(reg.lookupPublicKey)).toBe(c.lookup_public_key_hex);
    expect(hex(reg.signature)).toBe(c.signature_hex);
  });

  it('recovery index case 1 uses the lookup key of recovery-code.json case 1', () => {
    expect(v.recovery_index[0]!.lookup_secret_seed_hex).toBe(recovery.cases[0]!.lookup_key.seed_hex);
  });

  it.each(v.deploy.map((c, i) => [i, c] as const))('deploy %i (section 8)', (_i, c) => {
    const seed = h(c.ephemeral_secret_seed_hex);
    const ephemeral = ed25519KeyPairFromSeed(seed);
    expect(hex(ephemeral.publicKey)).toBe(c.ephemeral_public_key_hex);
    const args = c.constructor_args.map((a) => h(a.xdr_hex));
    const params = {
      deployer: c.deployer,
      ephemeralPublicKey: ephemeral.publicKey,
      wasmHash: h(c.wasm_hash_hex),
      constructorArgs: args,
    };
    expect(hex(scValAddressXdr(c.deployer))).toBe(c.deployer_scval_xdr_hex);
    expect(hex(scValVecXdr(args))).toBe(c.constructor_args_vec_xdr_hex);
    expect(hex(constructorArgsHash(args))).toBe(c.constructor_args_hash_hex);
    expect(hex(deployPreimage(params))).toBe(c.preimage_hex);
    expect(hex(deployMessage(params))).toBe(c.message_hex);
    expect(hex(signDeploy(seed, params))).toBe(c.signature_hex);
    expect(c.salt_hex).toBe(c.ephemeral_public_key_hex);
    for (const net of Object.values(c.account)) {
      expect(hex(deployedAccountContractId(net.network_passphrase, c.deployer, ephemeral.publicKey))).toBe(
        net.contract_id_hex,
      );
      expect(deployedAccountAddress(net.network_passphrase, c.deployer, ephemeral.publicKey)).toBe(
        net.address,
      );
    }
  });
});

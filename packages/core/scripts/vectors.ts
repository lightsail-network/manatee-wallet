/**
 * Builds the test vectors in spec/vectors/. Used by generate-vectors.ts (to
 * write them) and by the tests (to check the committed files are current).
 *
 * Every fixed input is written out here. Constructor arguments are encoded
 * with @stellar/stellar-base so that the vectors do not depend on this
 * package for anything but the spec's own formats.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { p256 } from '@noble/curves/nist.js';
import { Address, xdr } from '@stellar/stellar-base';
import {
  INFO,
  ML_DSA_CONTEXT,
  NETWORK_PASSPHRASE,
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
  mlDsaSignAuthDigest,
  recoveryCodeToEntropy,
  recoveryCodeToSeed64,
  recoveryIndexMessage,
  recoveryIndexPreimage,
  scValAddressXdr,
  scValVecXdr,
  signDeploy,
  signRecoveryIndexRegistration,
} from '../src/index.ts';
import { contractsVectors } from './contracts-vectors.ts';
import { pairingVectors } from './pairing-vectors.ts';
import { mlDsaPasskeyVectors } from './mldsa-passkey-vectors.ts';

const hex = bytesToHex;
const h = (s: string): Uint8Array => hexToBytes(s);
const range = (start: number, n: number): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => (start + i) & 0xff);
const fill = (byte: number, n = 32): Uint8Array => new Uint8Array(n).fill(byte);

export const COMMON = {
  format: 'manatee-wallet-test-vectors',
  format_version: 1,
  spec: 'spec/formats.md, draft v1',
  generator: 'packages/core/scripts/generate-vectors.ts',
  conventions:
    'Byte strings are lower-case hex without 0x, in fields ending in _hex. Text fields are the exact strings (non-ASCII written as JSON \\u escapes). Addresses are Stellar strkeys. Section numbers refer to spec/formats.md.',
} as const;

// ---------------------------------------------------------------- inputs

const RECOVERY_INPUTS = [
  {
    comment: 'All-zero entropy: the standard BIP-39 test mnemonic abandon x23 + art.',
    input: `${'abandon '.repeat(23)}art`,
  },
  {
    comment:
      'Entropy 7f x32 (standard BIP-39 vector). Mixed case, leading/trailing and repeated white space, tab, newline, U+3000 IDEOGRAPHIC SPACE, U+00A0 NO-BREAK SPACE.',
    input:
      '  Legal　WINNER thank\tyear  wave\nSausage worth useful　　legal winner THANK year wave sausage worth useful legal winner thank year wave sausage worth Title \n',
  },
  {
    comment:
      'Entropy 80 x32 (standard BIP-39 vector). Full-width Latin letters (NFKD maps them to ASCII), U+3000 between words, U+0085 NEXT LINE (Unicode White_Space) and U+2003 EM SPACE.',
    input:
      'Ｌｅｔｔｅｒ　advice cage absurd amount doctor acoustic avoid\u0085letter advice cage absurd amount doctor acoustic avoid letter advice cage absurd amount doctor acoustic ｂｌｅｓｓ',
  },
  {
    comment: 'Entropy 68a79eac… (standard BIP-39 vector), plain input.',
    input:
      'hamster diagram private dutch cause delay private meat slide toddler razor book happy fancy gospel tennis maple dilemma loan word shrug inflict delay length',
  },
] as const;

const INVALID_RECOVERY_INPUTS = [
  { comment: '24 known words, bad checksum.', input: 'abandon '.repeat(23) + 'abandon' },
  { comment: '23 words.', input: `${'abandon '.repeat(22)}art` },
  { comment: '25 words.', input: `${'abandon '.repeat(23)}art art` },
  {
    comment: 'Unknown words at positions 5 and 12 (a typo and a non-word).',
    input: `${'abandon '.repeat(4)}abandonn ${'abandon '.repeat(6)}xyz ${'abandon '.repeat(11)}art`,
  },
  {
    comment:
      'Words joined by U+200B ZERO WIDTH SPACE, which is not white space: one unknown word, wrong count.',
    input: `abandon​abandon ${'abandon '.repeat(21)}art`,
  },
  {
    comment: 'U+FEFF is not Unicode White_Space either: unknown word at position 1.',
    input: `﻿abandon ${'abandon '.repeat(22)}art`,
  },
  { comment: 'Empty input.', input: '' },
] as const;

/** The fee account used in the recovery key_data examples: the fee key of passkey case 1. */
const PRF_CASES = [
  {
    comment: 'PRF 00..1f, contract id 20..3f.',
    prf: range(0x00, 32),
    contractId: range(0x20, 32),
  },
  {
    comment: 'PRF ff x32, contract id 01 x32.',
    prf: fill(0xff),
    contractId: fill(0x01),
  },
  {
    comment: 'Same PRF as case 1 with a different contract id: every key changes.',
    prf: range(0x00, 32),
    contractId: range(0x21, 32),
  },
] as const;

const INDEX_CONTRACT = encodeContractAddress(fill(0x11));
const DEPLOYER_CONTRACT = encodeContractAddress(fill(0x22));
const WASM_HASH = range(0xa0, 32);
const EPHEMERAL_SEEDS = [fill(0x42), range(0x60, 32)] as const;
const P256_SECRET = fill(0x07);
const USER_ID_RANDOM = h('0102030405060708');
const SIGNED_DIGEST = sha256(new TextEncoder().encode('manatee-wallet test authorisation digest'));

// ---------------------------------------------------------------- builders

function feeAccountPublicKey(): Uint8Array {
  const c = PRF_CASES[0];
  return deriveFeeKeyPair(c.prf, c.contractId).publicKey;
}

function recoveryVectors() {
  const feeAccountPk = feeAccountPublicKey();
  const cases = RECOVERY_INPUTS.map(({ comment, input }) => {
    const check = checkRecoveryCode(input);
    if (!check.valid) throw new Error(`vector input is not valid: ${comment}`);
    const seed64 = recoveryCodeToSeed64(input);
    const signing = deriveRecoverySigningKeyPair(seed64);
    const lookup = deriveLookupKeyPair(seed64);
    const backup = deriveBackupFeeSignerKeyPair(seed64);
    return {
      comment,
      input,
      normalised: check.normalised,
      entropy_hex: hex(recoveryCodeToEntropy(input)),
      seed64_hex: hex(seed64),
      recovery_signing_key: {
        info: INFO.recoverySigning,
        seed_hex: hex(deriveRecoverySigningSeed(seed64)),
        algorithm: 'ML-DSA-87',
        public_key_hex: hex(signing.publicKey),
        public_key_sha256_hex: hex(sha256(signing.publicKey)),
        secret_key_sha256_hex: hex(sha256(signing.secretKey)),
      },
      lookup_key: {
        info: INFO.lookup,
        seed_hex: hex(deriveLookupSeed(seed64)),
        public_key_hex: hex(lookup.publicKey),
      },
      backup_fee_signer: {
        info: INFO.backupFeeSigner,
        seed_hex: hex(deriveBackupFeeSignerSeed(seed64)),
        public_key_hex: hex(backup.publicKey),
        address: encodeAccountAddress(backup.publicKey),
      },
      recovery_key_data: {
        comment:
          'Section 5, raw ML-DSA key, role recovery. fee_account_public_key is an input (the fee key of passkey case 1).',
        fee_account_public_key_hex: hex(feeAccountPk),
        key_data_hex: hex(
          buildMlDsaKeyData({
            role: 'recovery',
            publicKey: signing.publicKey,
            backupFeeSignerPublicKey: backup.publicKey,
            feeAccountPublicKey: feeAccountPk,
          }),
        ),
      },
    };
  });
  const invalid = INVALID_RECOVERY_INPUTS.map(({ comment, input }) => {
    const check = checkRecoveryCode(input);
    if (check.valid) throw new Error(`invalid vector is valid: ${comment}`);
    return {
      comment,
      input,
      normalised: check.normalised,
      word_count: check.wordCount,
      unknown_word_positions: check.unknownWords.map((w) => w.position),
      problems: check.problems,
    };
  });
  return {
    ...COMMON,
    description:
      'Sections 1 and 2: recovery code normalisation, seed64 and the three keys derived from it. problems is checked in this order: word-count, unknown-words, then checksum only if both passed. unknown_word_positions count from 1.',
    cases,
    invalid,
  };
}

function passkeyVectors() {
  return {
    ...COMMON,
    description:
      'Section 3: keys derived from a passkey PRF output and the wallet contract id. The fee key index is 0x00. Also the hardening key_data (section 5).',
    cases: PRF_CASES.map(({ comment, prf, contractId }) => {
      const hardening = deriveHardeningKeyPair(prf, contractId);
      const fee = deriveFeeKeyPair(prf, contractId);
      return {
        comment,
        prf_hex: hex(prf),
        contract_id_hex: hex(contractId),
        contract_address: encodeContractAddress(contractId),
        hardening_key: {
          info_hex: hex(hardeningInfo(contractId)),
          seed_hex: hex(deriveHardeningSeed(prf, contractId)),
          algorithm: 'ML-DSA-87',
          public_key_hex: hex(hardening.publicKey),
          public_key_sha256_hex: hex(sha256(hardening.publicKey)),
          secret_key_sha256_hex: hex(sha256(hardening.secretKey)),
          key_data_hex: hex(buildMlDsaKeyData({ role: 'hardening', publicKey: hardening.publicKey })),
        },
        fee_key: {
          index: 0,
          info_hex: hex(feeInfo(contractId, 0)),
          seed_hex: hex(deriveFeeSeed(prf, contractId, 0)),
          public_key_hex: hex(fee.publicKey),
          address: encodeAccountAddress(fee.publicKey),
        },
      };
    }),
  };
}

function encodingVectors() {
  const p256Pk = p256.getPublicKey(P256_SECRET, false);
  const feePk = feeAccountPublicKey();
  const credentialIds = [
    { comment: 'Shortest credential id (1 byte).', id: h('ab') },
    { comment: 'Typical 16-byte credential id.', id: range(0xc0, 16) },
    { comment: 'Longest credential id (159 bytes): key_data is exactly 256 bytes.', id: range(0x00, 159) },
  ];
  const contractId = PRF_CASES[0].contractId;
  const userId = buildUserId(contractId, USER_ID_RANDOM);
  const hardeningKeyData = h(passkeyVectors().cases[0]!.hardening_key.key_data_hex);
  const recoveryKeyData = h(recoveryVectors().cases[0]!.recovery_key_data.key_data_hex);
  const mutate = (bytes: Uint8Array, at: number, value: number): string => {
    const copy = bytes.slice();
    copy[at] = value;
    return hex(copy);
  };
  return {
    ...COMMON,
    description:
      'Sections 4 and 5: passkey user.id and signer key_data. Each invalid entry must be rejected by a parser; reason names the check that fails.',
    user_id: {
      valid: [
        {
          contract_id_hex: hex(contractId),
          random_hex: hex(USER_ID_RANDOM),
          user_id_hex: hex(userId),
        },
      ],
      invalid: [
        { reason: 'length 40', user_id_hex: hex(userId.subarray(0, 40)) },
        { reason: 'length 42', user_id_hex: hex(new Uint8Array([...userId, 0])) },
        { reason: 'unknown layout version 0x02', user_id_hex: mutate(userId, 0, 0x02) },
        { reason: 'unknown layout version 0x00', user_id_hex: mutate(userId, 0, 0x00) },
      ],
    },
    p256_key_data: {
      comment:
        'public_key is P-256 with secret scalar 07 x32 (uncompressed SEC1); fee_public_key is the fee key of passkey case 1.',
      valid: credentialIds.map(({ comment, id }) => ({
        comment,
        public_key_hex: hex(p256Pk),
        fee_public_key_hex: hex(feePk),
        credential_id_hex: hex(id),
        key_data_hex: hex(buildPasskeyKeyData({ publicKey: { algorithm: 'P-256', bytes: p256Pk }, feePublicKey: feePk, credentialId: id })),
      })),
      invalid: [
        {
          reason: 'credential id 160 bytes (key_data 257 bytes)',
          key_data_hex: hex(new Uint8Array([...p256Pk, ...feePk, ...range(0, 160)])),
        },
        {
          reason: 'empty credential id (key_data 97 bytes)',
          key_data_hex: hex(new Uint8Array([...p256Pk, ...feePk])),
        },
        {
          reason: 'public key not uncompressed (prefix 0x02)',
          key_data_hex: mutate(new Uint8Array([...p256Pk, ...feePk, 0xab]), 0, 0x02),
        },
        {
          reason: 'public key not on the curve (last byte of y changed)',
          key_data_hex: mutate(new Uint8Array([...p256Pk, ...feePk, 0xab]), 64, (p256Pk[64] ?? 0) ^ 1),
        },
      ],
    },
    ml_dsa_key_data: {
      comment:
        'Valid examples are in recovery-code.json (recovery_key_data) and passkey.json (hardening_key.key_data_hex). param bytes: 0x2c ML-DSA-44, 0x41 ML-DSA-65, 0x57 ML-DSA-87. role bytes: 0x01 recovery, 0x02 hardening.',
      invalid: [
        { reason: 'unknown layout version 0x02', key_data_hex: mutate(hardeningKeyData, 32, 0x02) },
        { reason: 'unknown param byte 0x58', key_data_hex: mutate(hardeningKeyData, 33, 0x58) },
        { reason: 'unknown role byte 0x03', key_data_hex: mutate(hardeningKeyData, 34, 0x03) },
        {
          reason: 'hardening with extra bytes (36 bytes)',
          key_data_hex: hex(new Uint8Array([...hardeningKeyData, 0])),
        },
        { reason: 'recovery without extra (35 bytes)', key_data_hex: mutate(hardeningKeyData, 34, 0x01) },
        {
          reason: 'recovery with short extra (98 bytes)',
          key_data_hex: hex(recoveryKeyData.subarray(0, 98)),
        },
        { reason: 'shorter than the header (34 bytes)', key_data_hex: hex(hardeningKeyData.subarray(0, 34)) },
      ],
    },
  };
}

function scArg(type: string, value: string, scVal: xdr.ScVal) {
  return { type, value, xdr_hex: scVal.toXDR('hex') };
}

function messageVectors() {
  const recovery = RECOVERY_INPUTS.slice(0, 2).map(({ input }) => recoveryCodeToSeed64(input));
  const accounts = [
    {
      comment: 'Account is the contract of passkey case 1.',
      account: encodeContractAddress(PRF_CASES[0].contractId),
      seed64: recovery[0]!,
    },
    {
      comment: 'Account is a G address (not used in practice; pins the XDR of an account address).',
      account: encodeAccountAddress(fill(0x33)),
      seed64: recovery[1]!,
    },
  ];
  const recoveryIndex = accounts.map(({ comment, account, seed64 }) => {
    const lookupSeed = deriveLookupSeed(seed64);
    const reg = signRecoveryIndexRegistration(lookupSeed, INDEX_CONTRACT, account);
    return {
      comment,
      lookup_secret_seed_hex: hex(lookupSeed),
      lookup_public_key_hex: hex(reg.lookupPublicKey),
      index_contract: INDEX_CONTRACT,
      account,
      index_contract_scval_xdr_hex: hex(scValAddressXdr(INDEX_CONTRACT)),
      account_scval_xdr_hex: hex(scValAddressXdr(account)),
      preimage_hex: hex(recoveryIndexPreimage(INDEX_CONTRACT, account)),
      message_hex: hex(recoveryIndexMessage(INDEX_CONTRACT, account)),
      signature_hex: hex(reg.signature),
    };
  });

  const argSets = [
    { comment: 'No constructor arguments (empty vec).', args: [] as ReturnType<typeof scArg>[] },
    {
      comment: 'Example arguments of several types (the real constructor is defined in contracts/).',
      args: [
        scArg('address', INDEX_CONTRACT, Address.fromString(INDEX_CONTRACT).toScVal()),
        scArg('u32', '1', xdr.ScVal.scvU32(1)),
        scArg('bytes', 'deadbeef', xdr.ScVal.scvBytes(Buffer.from('deadbeef', 'hex'))),
        scArg('string', 'manatee#01', xdr.ScVal.scvString('manatee#01')),
        scArg('symbol', 'recovery', xdr.ScVal.scvSymbol('recovery')),
        scArg('vec', '[u32 2, u32 3]', xdr.ScVal.scvVec([xdr.ScVal.scvU32(2), xdr.ScVal.scvU32(3)])),
      ],
    },
  ];
  const deploy = EPHEMERAL_SEEDS.map((seed, i) => {
    const ephemeral = ed25519KeyPairFromSeed(seed);
    const { comment, args } = argSets[i]!;
    const argsXdr = args.map((a) => h(a.xdr_hex));
    const params = {
      deployer: DEPLOYER_CONTRACT,
      ephemeralPublicKey: ephemeral.publicKey,
      wasmHash: WASM_HASH,
      constructorArgs: argsXdr,
    };
    return {
      comment,
      ephemeral_secret_seed_hex: hex(seed),
      ephemeral_public_key_hex: hex(ephemeral.publicKey),
      deployer: DEPLOYER_CONTRACT,
      deployer_scval_xdr_hex: hex(scValAddressXdr(DEPLOYER_CONTRACT)),
      wasm_hash_hex: hex(WASM_HASH),
      constructor_args: args,
      constructor_args_vec_xdr_hex: hex(scValVecXdr(argsXdr)),
      constructor_args_hash_hex: hex(constructorArgsHash(argsXdr)),
      preimage_hex: hex(deployPreimage(params)),
      message_hex: hex(deployMessage(params)),
      signature_hex: hex(signDeploy(seed, params)),
      salt_hex: hex(ephemeral.publicKey),
      account: Object.fromEntries(
        (['testnet', 'mainnet'] as const).map((net) => [
          net,
          {
            network_passphrase: NETWORK_PASSPHRASE[net],
            contract_id_hex: hex(
              deployedAccountContractId(NETWORK_PASSPHRASE[net], DEPLOYER_CONTRACT, ephemeral.publicKey),
            ),
            address: deployedAccountAddress(NETWORK_PASSPHRASE[net], DEPLOYER_CONTRACT, ephemeral.publicKey),
          },
        ]),
      ),
    };
  });

  const signing = deriveRecoverySigningKeyPair(recovery[0]!);
  const mlDsaSignature = {
    comment:
      'Section 6: pure ML-DSA-87 (FIPS 204 Algorithm 2, ML-DSA.Sign) with the deterministic variant (rnd = 32 zero bytes). The wallet signs hedged; a hedged signature differs but verifies the same. Key: recovery signing key of recovery-code.json case 1.',
    algorithm: 'ML-DSA-87',
    context: ML_DSA_CONTEXT,
    public_key_sha256_hex: hex(sha256(signing.publicKey)),
    message_hex: hex(SIGNED_DIGEST),
    signature_hex: hex(mlDsaSignAuthDigest(signing.secretKey, SIGNED_DIGEST, { deterministic: true })),
  };

  return {
    ...COMMON,
    description:
      'Sections 6, 7 and 8: an ML-DSA signature with the wallet context, recovery index registration, and account creation through the deployer (message, signature, and the resulting account address per network). Ed25519 signatures are deterministic (RFC 8032).',
    ml_dsa_signature: mlDsaSignature,
    recovery_index: recoveryIndex,
    deploy,
  };
}

/** File name (in spec/vectors/) to content. */
export function buildVectors(): Record<string, unknown> {
  return {
    'recovery-code.json': recoveryVectors(),
    'passkey.json': passkeyVectors(),
    'encodings.json': encodingVectors(),
    'messages.json': messageVectors(),
    'pairing.json': pairingVectors(COMMON),
    'contracts.json': contractsVectors(COMMON, [
      checkRecoveryCode(RECOVERY_INPUTS[0].input).normalised,
      checkRecoveryCode(RECOVERY_INPUTS[1].input).normalised,
    ]),
    'ml-dsa-passkey.json': mlDsaPasskeyVectors(COMMON, checkRecoveryCode(RECOVERY_INPUTS[0].input).normalised),
  };
}

/** Stable JSON: 2-space indent, non-ASCII as \u escapes, trailing newline. */
export function serialiseVectors(value: unknown): string {
  return `${JSON.stringify(value, null, 2).replace(
    /[\u007f-￿]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  )}\n`;
}

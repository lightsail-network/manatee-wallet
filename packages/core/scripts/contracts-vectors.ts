/**
 * spec/vectors/contracts.json: a wallet created and changed through the real
 * contracts, for the Rust integration tests to replay against the Wasm.
 *
 * The fixed world (network, contract addresses, keys) is the one the
 * coordinator specified; see spec/derivation.md, "contracts.json".
 */
import { sha256 } from '@noble/hashes/sha2.js';
import {
  type AuthEntry,
  type ContextRule,
  type MlDsaKeyPair,
  type Op,
  type ScVal,
  type SignerSignature,
  NETWORK_PASSPHRASE,
  accountView,
  base64Encode,
  batchArgs,
  bytesToHex,
  completeAuthEntry,
  constructorArgs,
  createWalletOps,
  deriveBackupFeeSignerKeyPair,
  deriveFeeKeyPair,
  deriveHardeningKeyPair,
  deriveHardeningSeed,
  deriveLookupKeyPair,
  deriveLookupSeed,
  deriveRecoverySigningKeyPair,
  ed25519KeyPairFromSeed,
  encodeAccountAddress,
  encodeAuthEntry,
  encodeContractAddress,
  encodeScVal,
  hardeningSigner,
  mlDsaAuthSigData,
  opsToScVal,
  passkeySigData,
  passkeySigner,
  prepareAuthEntry,
  protectionOnStep1Ops,
  protectionOnStep2Ops,
  recoveryCodeToSeed64,
  recoverySigner,
  replaceRecoveryOps,
  scAddressFromStrKey,
  scvU32,
  scvVec,
  scvVoid,
  signerToScVal,
  walletAddress,
  type WalletContracts,
} from '../src/index.ts';
import { SoftAuthenticator } from '../testing/soft-authenticator.ts';
import { opToJson, ruleToJson, type RuleJson } from './json-shapes.ts';

const hex = bytesToHex;
const fill = (byte: number, n = 32): Uint8Array => new Uint8Array(n).fill(byte);
const range = (start: number, n: number): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => (start + i) & 0xff);

// ------------------------------------------------------------------ the fixed world

export const WORLD = {
  networkPassphrase: NETWORK_PASSPHRASE.testnet,
  ledger: 100,
  signatureExpirationLedger: 1000,
  contracts: {
    recoveryIndex: encodeContractAddress(fill(0x11)),
    deployer: encodeContractAddress(fill(0x22)),
    mlDsaVerifier: encodeContractAddress(fill(0x33)),
    p256Verifier: encodeContractAddress(fill(0x44)),
  },
  passkeySecret: fill(0x07),
  credentialId: fill(0xc1, 20),
  prf: range(0x00, 32),
  ephemeralSeed: fill(0x42),
} as const;

const contracts: WalletContracts = {
  p256Verifier: WORLD.contracts.p256Verifier,
  mlDsaVerifier: WORLD.contracts.mlDsaVerifier,
  recoveryIndex: WORLD.contracts.recoveryIndex,
};

// ------------------------------------------------------------------ a model of the account's rules

/** Rule and signer ids as OpenZeppelin assigns them: increasing, never reused; a signer in several rules keeps one id. */
class AccountModel {
  private nextRuleId = 0;
  private nextSignerId = 0;
  private readonly signers = new Map<string, { id: number; count: number }>();
  readonly rules = new Map<number, ContextRule>();

  apply(op: Op): ScVal {
    switch (op.op) {
      case 'AddRule': {
        const signerIds = op.signers.map((s) => {
          const key = hex(encodeScVal(signerToScVal(s)));
          const entry = this.signers.get(key) ?? { id: this.nextSignerId++, count: 0 };
          entry.count += 1;
          this.signers.set(key, entry);
          return entry.id;
        });
        if (op.policies.length > 0) throw new Error('the model has no policies');
        const id = this.nextRuleId++;
        this.rules.set(id, {
          id,
          contextType: op.contextType,
          name: op.name,
          signers: op.signers,
          signerIds,
          policies: [],
          policyIds: [],
          validUntil: op.validUntil,
        });
        return scvU32(id);
      }
      case 'RemoveRule': {
        const rule = this.rules.get(op.ruleId);
        if (rule === undefined) throw new Error('no such rule');
        for (const s of rule.signers) {
          const key = hex(encodeScVal(signerToScVal(s)));
          const entry = this.signers.get(key);
          if (entry === undefined) throw new Error('signer not registered');
          entry.count -= 1;
          if (entry.count === 0) this.signers.delete(key);
        }
        this.rules.delete(op.ruleId);
        return scvVoid;
      }
      case 'Call':
        return scvVoid; // the only call here is the index's register, which returns nothing
      default:
        throw new Error(`the model does not run ${op.op}`);
    }
  }

  run(ops: readonly Op[]): ScVal {
    return scvVec(ops.map((op) => this.apply(op)));
  }

  snapshot(): RuleJson[] {
    const view = accountView([...this.rules.values()], {
      p256: contracts.p256Verifier,
      mlDsa: contracts.mlDsaVerifier,
    });
    return view.rules.map((r) => ruleToJson(r.rule, r.kind));
  }
}

// ------------------------------------------------------------------ keys

interface Keyring {
  account: string;
  contractId: Uint8Array;
  passkey: SoftAuthenticator;
  feePublicKey: Uint8Array;
  hardening: MlDsaKeyPair;
  hardeningSeed: Uint8Array;
  recovery: {
    input: string;
    signing: MlDsaKeyPair;
    lookupSeed: Uint8Array;
    lookupPublicKey: Uint8Array;
    backup: Uint8Array;
  }[];
}

function keyring(recoveryInputs: readonly [string, string]): Keyring {
  const ephemeral = ed25519KeyPairFromSeed(WORLD.ephemeralSeed);
  const account = walletAddress(WORLD.networkPassphrase, WORLD.contracts.deployer, ephemeral.publicKey);
  const contractId = scAddressFromStrKey(account);
  if (contractId.type !== 'contract') throw new Error('unreachable');
  const recovery = recoveryInputs.map((input) => {
    const seed64 = recoveryCodeToSeed64(input);
    return {
      input,
      signing: deriveRecoverySigningKeyPair(seed64),
      lookupSeed: deriveLookupSeed(seed64),
      lookupPublicKey: deriveLookupKeyPair(seed64).publicKey,
      backup: deriveBackupFeeSignerKeyPair(seed64).publicKey,
    };
  });
  return {
    account,
    contractId: contractId.contractId,
    passkey: new SoftAuthenticator({ secretKey: WORLD.passkeySecret, credentialId: WORLD.credentialId }),
    feePublicKey: deriveFeeKeyPair(WORLD.prf, contractId.contractId).publicKey,
    hardening: deriveHardeningKeyPair(WORLD.prf, contractId.contractId),
    hardeningSeed: deriveHardeningSeed(WORLD.prf, contractId.contractId),
    recovery,
  };
}

type Who = 'passkey' | 'hardening' | 'recovery-1' | 'recovery-2';

// ------------------------------------------------------------------ the vectors

/** `recoveryCodes`: the normalised codes of recovery-code.json cases 1 and 2. */
export function contractsVectors(common: Record<string, unknown>, recoveryCodes: readonly [string, string]) {
  const k = keyring(recoveryCodes);
  const passkeyPublic = {
    publicKey: { algorithm: 'P-256' as const, bytes: k.passkey.publicKey },
    feePublicKey: k.feePublicKey,
    credentialId: k.passkey.credentialId,
  };
  const recoveryPublic = (i: 0 | 1) => ({
    publicKey: k.recovery[i]!.signing.publicKey,
    backupFeeSignerPublicKey: k.recovery[i]!.backup,
    feeAccountPublicKey: k.feePublicKey,
  });

  const signerOf: Record<Who, () => ReturnType<typeof passkeySigner>> = {
    passkey: () => passkeySigner(contracts, passkeyPublic),
    hardening: () => hardeningSigner(contracts, sha256(k.hardening.publicKey)),
    'recovery-1': () => recoverySigner(contracts, recoveryPublic(0)),
    'recovery-2': () => recoverySigner(contracts, recoveryPublic(1)),
  };
  const sign = (who: Who, digest: Uint8Array): SignerSignature => {
    switch (who) {
      case 'passkey':
        return { signer: signerOf.passkey(), sigData: passkeySigData(k.passkey.assert(digest)) };
      case 'hardening':
        return {
          signer: signerOf.hardening(),
          sigData: mlDsaAuthSigData(k.hardening, digest, { deterministic: true }),
        };
      case 'recovery-1':
        return {
          signer: signerOf['recovery-1'](),
          sigData: mlDsaAuthSigData(k.recovery[0]!.signing, digest, { deterministic: true }),
        };
      case 'recovery-2':
        return {
          signer: signerOf['recovery-2'](),
          sigData: mlDsaAuthSigData(k.recovery[1]!.signing, digest, { deterministic: true }),
        };
    }
  };

  // ---- create
  const model = new AccountModel();
  const createOps = createWalletOps({
    contracts,
    account: k.account,
    passkey: passkeyPublic,
    recovery: recoveryPublic(0),
    lookupSecretKey: k.recovery[0]!.lookupSeed,
  });
  model.run(createOps);
  const ctorArgs = constructorArgs(createOps);
  const create = {
    account: k.account,
    account_contract_id_hex: hex(k.contractId),
    ops: createOps.map(opToJson),
    ops_xdr_hex: hex(encodeScVal(opsToScVal(createOps))),
    constructor_args_xdr_hex: hex(encodeScVal(scvVec(ctorArgs))),
    constructor_args_hash_hex: hex(sha256(encodeScVal(scvVec(ctorArgs)))),
    rules_after: model.snapshot(),
  };

  // ---- calls
  interface CallSpec {
    comment: string;
    keeper: number;
    ops: Op[];
    signers: Who[];
    expect: 'ok' | 'refused';
    /** Change the entry's nonce to this after signing. */
    tamperNonce?: bigint;
    /** The credential type the entry is signed with (default `address`). */
    credentialType?: 'address' | 'addressV2';
    /** Change the entry's credential type to this after signing. */
    relabelAs?: 'address' | 'addressV2';
  }
  const specs: CallSpec[] = [
    {
      comment: 'Empty batch through rule 0, signed by the passkey.',
      keeper: 0,
      ops: [],
      signers: ['passkey'],
      expect: 'ok',
    },
    {
      comment: 'Empty batch through rule 1, signed by the recovery code.',
      keeper: 1,
      ops: [],
      signers: ['recovery-1'],
      expect: 'ok',
    },
    {
      comment:
        'Protection on, step 1: add the two-signer rule (passkey and hardening key) as rule 2. Signed through rule 0 by the passkey.',
      keeper: 0,
      ops: protectionOnStep1Ops({
        contracts,
        name: 'manatee#01',
        passkey: passkeyPublic,
        hardeningKeyHash: sha256(k.hardening.publicKey),
      }),
      signers: ['passkey'],
      expect: 'ok',
    },
    {
      comment: 'Empty batch through rule 2, signed by the passkey and the hardening key.',
      keeper: 2,
      ops: [],
      signers: ['passkey', 'hardening'],
      expect: 'ok',
    },
    {
      comment: 'Protection on, step 2: remove rule 0. Signed through rule 2 by both.',
      keeper: 2,
      ops: protectionOnStep2Ops(0),
      signers: ['passkey', 'hardening'],
      expect: 'ok',
    },
    {
      comment:
        'Replace the recovery code: add the rule of recovery code 2 (rule 3), register its lookup key, remove rule 1. Signed through rule 2 by both.',
      keeper: 2,
      ops: replaceRecoveryOps({
        contracts,
        account: k.account,
        oldRuleId: 1,
        recovery: recoveryPublic(1),
        lookupSecretKey: k.recovery[1]!.lookupSeed,
      }),
      signers: ['passkey', 'hardening'],
      expect: 'ok',
    },
    {
      comment: 'Empty batch through rule 3, signed by recovery code 2.',
      keeper: 3,
      ops: [],
      signers: ['recovery-2'],
      expect: 'ok',
    },
    {
      comment:
        "Refused: empty batch through rule 2, signed by both, but the entry's nonce was changed from 8 to 1008 after signing.",
      keeper: 2,
      ops: [],
      signers: ['passkey', 'hardening'],
      expect: 'refused',
      tamperNonce: 1008n,
    },
    {
      comment: 'Refused: empty batch through rule 2, signed by the passkey alone.',
      keeper: 2,
      ops: [],
      signers: ['passkey'],
      expect: 'refused',
    },
    {
      comment: 'Refused: empty batch through rule 1, signed by the old recovery code (rule 1 is gone).',
      keeper: 1,
      ops: [],
      signers: ['recovery-1'],
      expect: 'refused',
    },
    {
      comment: 'Credentials ADDRESS_V2: empty batch through rule 3, signed by recovery code 2.',
      keeper: 3,
      ops: [],
      signers: ['recovery-2'],
      expect: 'ok',
      credentialType: 'addressV2',
    },
    {
      comment:
        'Credentials ADDRESS_V2: empty batch through rule 2, signed by the passkey and the hardening key.',
      keeper: 2,
      ops: [],
      signers: ['passkey', 'hardening'],
      expect: 'ok',
      credentialType: 'addressV2',
    },
    {
      comment:
        'Refused: empty batch through rule 2, signed by both with credentials ADDRESS (1), then relabelled as ADDRESS_V2 (2).',
      keeper: 2,
      ops: [],
      signers: ['passkey', 'hardening'],
      expect: 'refused',
      relabelAs: 'addressV2',
    },
  ];

  const calls = specs.map((spec, i) => {
    const nonce = BigInt(i + 1);
    const args = batchArgs(spec.ops, spec.keeper);
    const unsigned: AuthEntry = {
      credentials: {
        type: spec.credentialType ?? 'address',
        address: scAddressFromStrKey(k.account),
        nonce,
        signatureExpirationLedger: 0,
        signature: scvVoid,
      },
      rootInvocation: {
        function: {
          type: 'contractFn',
          contract: scAddressFromStrKey(k.account),
          functionName: 'batch',
          args,
        },
        subInvocations: [],
      },
    };
    const prepared = prepareAuthEntry(unsigned, {
      networkPassphrase: WORLD.networkPassphrase,
      account: k.account,
      signatureExpirationLedger: WORLD.signatureExpirationLedger,
      contextRuleIds: [spec.keeper],
      expectedInvocation: unsigned.rootInvocation,
    });
    let entry = completeAuthEntry(
      prepared,
      spec.signers.map((who) => sign(who, prepared.digest)),
    );
    const signedCredentials = entry.credentials;
    if (signedCredentials.type === 'sourceAccount') throw new Error('unreachable');
    if (spec.tamperNonce !== undefined) {
      entry = { ...entry, credentials: { ...signedCredentials, nonce: spec.tamperNonce } };
    }
    if (spec.relabelAs !== undefined) {
      entry = { ...entry, credentials: { ...signedCredentials, type: spec.relabelAs } };
    }
    const finalCredentials = entry.credentials;
    if (finalCredentials.type === 'sourceAccount') throw new Error('unreachable');
    const typeName = (t: 'address' | 'addressV2') => (t === 'address' ? 'address' : 'address_v2');
    const result = spec.expect === 'ok' ? model.run(spec.ops) : null;
    return {
      comment: spec.comment,
      contract: k.account,
      function: 'batch',
      keeper_rule_id: spec.keeper,
      ops: spec.ops.map(opToJson),
      args_xdr_hex: args.map((a) => hex(encodeScVal(a))),
      signed_by: spec.signers,
      credential_type: typeName(finalCredentials.type),
      signed_credential_type: typeName(signedCredentials.type),
      nonce: Number(finalCredentials.nonce),
      signed_nonce: Number(nonce),
      signature_expiration_ledger: WORLD.signatureExpirationLedger,
      context_rule_ids: [spec.keeper],
      signature_payload_hex: hex(prepared.signaturePayload),
      auth_digest_hex: hex(prepared.digest),
      auth_payload_xdr_hex: hex(encodeScVal(finalCredentials.signature)),
      auth_entry_xdr_base64: base64Encode(encodeAuthEntry(entry)),
      expect: spec.expect,
      ...(result === null ? {} : { result_xdr_hex: hex(encodeScVal(result)), rules_after: model.snapshot() }),
    };
  });

  return {
    ...common,
    description:
      "Section 9 to 11 interop: a wallet created through the deployer and changed with batch calls, for replay against the contracts' Wasm. Calls run in order on one ledger at sequence 100; each auth_entry_xdr_base64 is a complete signed SorobanAuthorizationEntry for the call. rules_after is the full rule list after a call that succeeds; a refused call changes nothing. ML-DSA signatures are deterministic (rnd = 0); P-256 signatures are RFC 6979 with s normalised to the lower half.",
    network_passphrase: WORLD.networkPassphrase,
    ledger: WORLD.ledger,
    contracts: {
      recovery_index: WORLD.contracts.recoveryIndex,
      deployer: WORLD.contracts.deployer,
      ml_dsa_verifier: WORLD.contracts.mlDsaVerifier,
      p256_verifier: WORLD.contracts.p256Verifier,
    },
    keys: {
      passkey: {
        p256_secret_scalar_hex: hex(WORLD.passkeySecret),
        public_key_hex: hex(k.passkey.publicKey),
        credential_id_hex: hex(k.passkey.credentialId),
        rp_id: k.passkey.rpId,
        origin: k.passkey.origin,
        flags: k.passkey.flags,
        prf_hex: hex(WORLD.prf),
        fee_public_key_hex: hex(k.feePublicKey),
        fee_address: encodeAccountAddress(k.feePublicKey),
        hardening_seed_hex: hex(k.hardeningSeed),
        hardening_public_key_sha256_hex: hex(sha256(k.hardening.publicKey)),
      },
      recovery_codes: k.recovery.map((r, i) => ({
        source: `recovery-code.json case ${i + 1}`,
        normalised: r.input,
        recovery_signing_public_key_sha256_hex: hex(sha256(r.signing.publicKey)),
        lookup_public_key_hex: hex(r.lookupPublicKey),
        backup_fee_signer_public_key_hex: hex(r.backup),
      })),
      ephemeral: {
        seed_hex: hex(WORLD.ephemeralSeed),
        public_key_hex: hex(ed25519KeyPairFromSeed(WORLD.ephemeralSeed).publicKey),
      },
    },
    create,
    calls,
  };
}

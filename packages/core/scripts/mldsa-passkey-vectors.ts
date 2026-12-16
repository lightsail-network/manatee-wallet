/**
 * spec/vectors/ml-dsa-passkey.json: passkeys whose own key is ML-DSA
 * (sections 5, 10, 11 and 14), and a wallet whose first passkey is one,
 * created through the deployer and changed with one batch, for the Rust
 * integration tests to replay against the Wasm.
 *
 * The world is contracts.json's (network, deployer, verifiers, index,
 * ephemeral key, recovery code 1), with the ML-DSA passkey verifier and the
 * key registry added. The passkeys are software ones: deterministic ML-DSA
 * (rnd = 0), empty context, over `authenticator_data || SHA-256(client_data)`.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import {
  type AuthEntry,
  type ContextRule,
  type MlDsaParam,
  type Op,
  type NewPasskey,
  type PasskeyPublicKeys,
  type ScVal,
  type WalletContracts,
  WALLET_SITE,
  addRequestChallenge,
  buildAddRequest,
  makePairingCode,
  ML_DSA_PARAM_BYTE,
  accountView,
  addPasskeyOps,
  base64Encode,
  batchArgs,
  buildPasskeyKeyData,
  bytesToHex,
  completeAuthEntry,
  constructorArgs,
  createWalletOps,
  deriveBackupFeeSignerKeyPair,
  deriveFeeKeyPair,
  deriveLookupSeed,
  deriveRecoverySigningKeyPair,
  ed25519KeyPairFromSeed,
  encodeAccountAddress,
  encodeAuthEntry,
  encodeContractAddress,
  encodeScVal,
  mlDsaPasskeySigData,
  opsToScVal,
  passkeySigner,
  prepareAuthEntry,
  recoveryCodeToSeed64,
  scAddressFromStrKey,
  scvBytes,
  scvU32,
  scvVec,
  scvVoid,
  signerToScVal,
  walletAddress,
} from '../src/index.ts';
import { SoftMlDsaAuthenticator } from '../testing/soft-authenticator.ts';
import { WORLD } from './contracts-vectors.ts';
import { opToJson, ruleToJson } from './json-shapes.ts';

const hex = bytesToHex;
const fill = (byte: number, n = 32): Uint8Array => new Uint8Array(n).fill(byte);
const range = (start: number, n: number): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (start + i) & 0xff);

const CONTRACTS = {
  ...WORLD.contracts,
  mlDsaPasskeyVerifier: encodeContractAddress(fill(0x66)),
  keyRegistry: encodeContractAddress(fill(0x77)),
};

const contracts: WalletContracts = {
  p256Verifier: CONTRACTS.p256Verifier,
  mlDsaVerifier: CONTRACTS.mlDsaVerifier,
  recoveryIndex: CONTRACTS.recoveryIndex,
  mlDsaPasskeyVerifier: CONTRACTS.mlDsaPasskeyVerifier,
  keyRegistry: CONTRACTS.keyRegistry,
};
const verifiers = { p256: contracts.p256Verifier, mlDsa: contracts.mlDsaVerifier, mlDsaPasskey: CONTRACTS.mlDsaPasskeyVerifier };

const passkeyOf = (param: MlDsaParam, seedByte: number, idByte: number) =>
  new SoftMlDsaAuthenticator({ seed: fill(seedByte), credentialId: fill(idByte, 20), param });

function keyJson(a: SoftMlDsaAuthenticator, prf: Uint8Array, contractId: Uint8Array) {
  const fee = deriveFeeKeyPair(prf, contractId).publicKey;
  return {
    param: a.param,
    param_byte: ML_DSA_PARAM_BYTE[a.param],
    public_key_hex: hex(a.publicKey),
    public_key_sha256_hex: hex(sha256(a.publicKey)),
    credential_id_hex: hex(a.credentialId),
    rp_id: a.rpId,
    origin: a.origin,
    flags: a.flags,
    prf_hex: hex(prf),
    fee_public_key_hex: hex(fee),
    fee_address: encodeAccountAddress(fee),
  };
}

export function mlDsaPasskeyVectors(common: Record<string, unknown>, recoveryInput: string): Record<string, unknown> {
  const ephemeral = ed25519KeyPairFromSeed(WORLD.ephemeralSeed);
  const account = walletAddress(WORLD.networkPassphrase, WORLD.contracts.deployer, ephemeral.publicKey);
  const id = scAddressFromStrKey(account);
  if (id.type !== 'contract') throw new Error('unreachable');
  const contractId = id.contractId;

  // The wallet's first passkey (ML-DSA-87) and the one it adds (ML-DSA-44).
  const first = passkeyOf('ML-DSA-87', 0x08, 0xd1);
  const firstPrf = range(0x40, 32);
  const second = passkeyOf('ML-DSA-44', 0x09, 0xd2);
  const secondPrf = range(0x60, 32);
  const publicKeys = (a: SoftMlDsaAuthenticator, prf: Uint8Array): PasskeyPublicKeys & NewPasskey => ({
    publicKey: a.key,
    feePublicKey: deriveFeeKeyPair(prf, contractId).publicKey,
    credentialId: a.credentialId,
  });

  // ---- key_data, one per parameter set
  const keyData = ([['ML-DSA-44', 0x0a], ['ML-DSA-65', 0x0b], ['ML-DSA-87', 0x08]] as const).map(([param, seedByte]) => {
    const a = passkeyOf(param, seedByte, 0xd1);
    const fee = deriveFeeKeyPair(firstPrf, contractId).publicKey;
    return {
      param,
      seed_hex: hex(fill(seedByte)),
      public_key_sha256_hex: hex(sha256(a.publicKey)),
      fee_public_key_hex: hex(fee),
      credential_id_hex: hex(a.credentialId),
      key_data_hex: hex(buildPasskeyKeyData({ publicKey: a.key, feePublicKey: fee, credentialId: a.credentialId })),
    };
  });
  const base = buildPasskeyKeyData(publicKeys(first, firstPrf));
  const edit = (f: (b: Uint8Array) => Uint8Array) => hex(f(base.slice()));
  const invalidKeyData = [
    { comment: 'Role 0x01 (a recovery code) on the passkey verifier.', key_data_hex: edit((b) => ((b[34] = 0x01), b)) },
    { comment: 'Unknown parameter set byte 0x58.', key_data_hex: edit((b) => ((b[33] = 0x58), b)) },
    { comment: 'Layout version 0x02.', key_data_hex: edit((b) => ((b[32] = 0x02), b)) },
    { comment: 'No credential id (67 bytes).', key_data_hex: hex(base.subarray(0, 67)) },
    { comment: 'Longer than 256 bytes (credential id of 190).', key_data_hex: hex(new Uint8Array([...base.subarray(0, 67), ...fill(0xd1, 190)])) },
  ];

  // ---- sig_data over a fixed digest
  const digest = range(0xa0, 32);
  const assertion = first.assert(digest);
  const sigData = {
    comment: 'The first passkey (ML-DSA-87) over the digest a0..bf: the challenge is its base64url.',
    digest_hex: hex(digest),
    authenticator_data_hex: hex(assertion.authenticatorData),
    client_data_json: new TextDecoder().decode(assertion.clientDataJSON),
    signature_hex: hex(assertion.signature),
    sig_data_xdr_hex: hex(mlDsaPasskeySigData({ publicKey: first.key, ...assertion })),
  };

  // ---- the wallet: created, then one batch
  const seed64 = recoveryCodeToSeed64(recoveryInput);
  const recoveryPublic = {
    publicKey: deriveRecoverySigningKeyPair(seed64).publicKey,
    backupFeeSignerPublicKey: deriveBackupFeeSignerKeyPair(seed64).publicKey,
    feeAccountPublicKey: deriveFeeKeyPair(firstPrf, contractId).publicKey,
  };
  const createOps = createWalletOps({
    contracts,
    account,
    passkey: publicKeys(first, firstPrf),
    recovery: recoveryPublic,
    lookupSecretKey: deriveLookupSeed(seed64),
  });

  const rules = new Map<number, ContextRule>();
  let nextRule = 0;
  let nextSigner = 0;
  const signerIds = new Map<string, number>();
  const run = (ops: readonly Op[]): ScVal =>
    scvVec(
      ops.map((op) => {
        if (op.op === 'Call') {
          // The registry returns the key's hash; the index's register returns nothing.
          if (op.contract === contracts.keyRegistry) return scvBytes(sha256((op.args[0] as { value: Uint8Array }).value));
          return scvVoid;
        }
        if (op.op !== 'AddRule') throw new Error('not modelled');
        const ruleId = nextRule++;
        const ids = op.signers.map((s) => {
          const k = hex(encodeScVal(signerToScVal(s)));
          if (!signerIds.has(k)) signerIds.set(k, nextSigner++);
          return signerIds.get(k) as number;
        });
        rules.set(ruleId, { id: ruleId, contextType: op.contextType, name: op.name, signers: op.signers, signerIds: ids, policies: [], policyIds: [], validUntil: op.validUntil });
        return scvU32(ruleId);
      }),
    );
  const snapshot = () => accountView([...rules.values()], verifiers).rules.map((r) => ruleToJson(r.rule, r.kind));
  run(createOps);
  const ctorArgs = constructorArgs(createOps);
  const create = {
    account,
    account_contract_id_hex: hex(contractId),
    ops: createOps.map(opToJson),
    ops_xdr_hex: hex(encodeScVal(opsToScVal(createOps))),
    constructor_args_xdr_hex: hex(encodeScVal(scvVec(ctorArgs))),
    constructor_args_hash_hex: hex(sha256(encodeScVal(scvVec(ctorArgs)))),
    registry_after: [{ hash_hex: hex(sha256(first.publicKey)), public_key_hex: hex(first.publicKey) }],
    rules_after: snapshot(),
  };

  const ops = addPasskeyOps({ contracts, name: 'manatee#02', passkey: publicKeys(second, secondPrf) });
  const args = batchArgs(ops, 0);
  const nonce = 1n;
  const unsigned: AuthEntry = {
    credentials: { type: 'address', address: scAddressFromStrKey(account), nonce, signatureExpirationLedger: 0, signature: scvVoid },
    rootInvocation: { function: { type: 'contractFn', contract: scAddressFromStrKey(account), functionName: 'batch', args }, subInvocations: [] },
  };
  const prepared = prepareAuthEntry(unsigned, {
    networkPassphrase: WORLD.networkPassphrase,
    account,
    signatureExpirationLedger: WORLD.signatureExpirationLedger,
    contextRuleIds: [0],
    expectedInvocation: unsigned.rootInvocation,
  });
  const signed = first.assert(prepared.digest);
  const entry = completeAuthEntry(prepared, [
    { signer: passkeySigner(contracts, publicKeys(first, firstPrf)), sigData: mlDsaPasskeySigData({ publicKey: first.key, ...signed }) },
  ]);
  if (entry.credentials.type === 'sourceAccount') throw new Error('unreachable');
  const result = run(ops);
  const call = {
    comment: 'Batch through rule 0, signed by the ML-DSA-87 passkey: register the ML-DSA-44 passkey\'s key, then add its rule (rule 2).',
    contract: account,
    function: 'batch',
    keeper_rule_id: 0,
    ops: ops.map(opToJson),
    args_xdr_hex: args.map((a) => hex(encodeScVal(a))),
    signed_by: ['passkey'],
    credential_type: 'address',
    nonce: Number(nonce),
    signature_expiration_ledger: WORLD.signatureExpirationLedger,
    context_rule_ids: [0],
    signature_payload_hex: hex(prepared.signaturePayload),
    auth_digest_hex: hex(prepared.digest),
    authenticator_data_hex: hex(signed.authenticatorData),
    client_data_json: new TextDecoder().decode(signed.clientDataJSON),
    signature_hex: hex(signed.signature),
    auth_payload_xdr_hex: hex(encodeScVal(entry.credentials.signature)),
    auth_entry_xdr_base64: base64Encode(encodeAuthEntry(entry)),
    expect: 'ok',
    result_xdr_hex: hex(encodeScVal(result)),
    registry_after: [first, second].map((a) => ({ hash_hex: hex(sha256(a.publicKey)), public_key_hex: hex(a.publicKey) })),
    rules_after: snapshot(),
  };

  // ---- an add request (section 14) for a third passkey, made on the testnet site
  const site = WALLET_SITE.testnet;
  const pairing = makePairingCode({ networkPassphrase: WORLD.networkPassphrase, contractId, nonce: range(0x50, 16) });
  const third = new SoftMlDsaAuthenticator({ seed: fill(0x0c), credentialId: fill(0xd3, 16), param: 'ML-DSA-65', rpId: site.rpId, origin: site.origin });
  const thirdPrf = range(0x80, 32);
  const thirdKeys = publicKeys(third, thirdPrf);
  const challenge = addRequestChallenge(pairing, thirdKeys);
  const addRequest = {
    comment: 'An ML-DSA-65 passkey made on the testnet site, for the pairing code below (nonce 50..5f). The request passes all five checks of section 14 for that pairing code, origin and RP ID.',
    origin: site.origin,
    rp_id: site.rpId,
    pairing_text: pairing.text,
    passkey: { ...keyJson(third, thirdPrf, contractId), seed_hex: hex(fill(0x0c)) },
    challenge_hex: hex(challenge),
    request: buildAddRequest(thirdKeys, third.assert(challenge)),
  };

  const passkeyJson = (a: SoftMlDsaAuthenticator, seedByte: number, prf: Uint8Array) => ({
    ...keyJson(a, prf, contractId),
    seed_hex: hex(fill(seedByte)),
  });

  return {
    ...common,
    description:
      "Sections 5, 10 and 11: passkeys whose own key is ML-DSA (COSE -48, -49, -50; RFC 9964). key_data per parameter set and refused layouts; one sig_data; and a wallet whose first passkey is ML-DSA-87, created through the deployer (the key registered in the constructor before its rule) and changed with one batch signed by that passkey, for replay against the contracts' Wasm on one ledger at sequence 100. The world is contracts.json's, with the ML-DSA passkey verifier and the key registry added. The passkeys sign deterministically (ML-DSA, rnd = 0) with an empty context over authenticator_data || SHA-256(client_data). registry_after lists the key registry's entries: persistent ['Key', hash] -> public key.",
    network_passphrase: WORLD.networkPassphrase,
    ledger: WORLD.ledger,
    contracts: {
      recovery_index: CONTRACTS.recoveryIndex,
      deployer: CONTRACTS.deployer,
      ml_dsa_verifier: CONTRACTS.mlDsaVerifier,
      p256_verifier: CONTRACTS.p256Verifier,
      ml_dsa_passkey_verifier: CONTRACTS.mlDsaPasskeyVerifier,
      key_registry: CONTRACTS.keyRegistry,
    },
    keys: {
      passkey: passkeyJson(first, 0x08, firstPrf),
      second_passkey: passkeyJson(second, 0x09, secondPrf),
      recovery_code: {
        source: 'recovery-code.json case 1',
        normalised: recoveryInput,
        recovery_signing_public_key_sha256_hex: hex(sha256(recoveryPublic.publicKey)),
        backup_fee_signer_public_key_hex: hex(recoveryPublic.backupFeeSignerPublicKey),
      },
      ephemeral: { seed_hex: hex(WORLD.ephemeralSeed), public_key_hex: hex(ephemeral.publicKey) },
    },
    key_data: { valid: keyData, invalid: invalidKeyData },
    sig_data: sigData,
    add_request: addRequest,
    create,
    calls: [call],
  };
}

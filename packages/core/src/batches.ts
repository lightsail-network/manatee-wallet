/**
 * The standard changes the wallet makes, as pure functions returning `Op`
 * lists (section 9), and the deployer call that creates a wallet (sections 8
 * and 11). Each comment names the keeper rule the batch is signed with.
 */
import { type Op, type Signer, constructorArgs } from './account.ts';
import { buildHardeningKeyData, buildMlDsaKeyData, buildPasskeyKeyData } from './key-data.ts';
import { type PasskeyPublicKey, passkeyPublicKey } from './passkey-key.ts';
import { deployMessage, deployedAccountContractId } from './deploy.ts';
import { ed25519KeyPairFromSeed, ed25519Sign } from './keys.ts';
import { signRecoveryIndexRegistration } from './recovery-index.ts';
import { encodeContractAddress } from './strkey.ts';
import { wipe } from './bytes.ts';
import { ManateeError } from './errors.ts';
import { type ScVal, encodeScVal, scvAddress, scvBytes, scvVec } from './xdr/scval.ts';

/** The contracts a wallet's operations name. */
export interface WalletContracts {
  readonly p256Verifier: string;
  readonly mlDsaVerifier: string;
  readonly recoveryIndex: string;
  /** Needed only for ML-DSA passkeys: their verifier, and the registry that keeps their keys. */
  readonly mlDsaPasskeyVerifier?: string;
  readonly keyRegistry?: string;
}

export interface PasskeyPublicKeys {
  /** The passkey's own key, with its algorithm: P-256 (65 bytes) or ML-DSA (the raw key). */
  readonly publicKey: PasskeyPublicKey;
  /** The fee key public key derived from this passkey (section 3). */
  readonly feePublicKey: Uint8Array;
  readonly credentialId: Uint8Array;
}

export interface RecoveryPublicKeys {
  /** The recovery signing key's ML-DSA-87 public key. */
  readonly publicKey: Uint8Array;
  readonly backupFeeSignerPublicKey: Uint8Array;
  /** The fee account: the fee key public key of the wallet's first passkey. */
  readonly feeAccountPublicKey: Uint8Array;
}

export const DEFAULT_RULE_NAMES = { firstPasskey: 'manatee#01', recovery: 'recovery' } as const;

/** `manatee#01`, `manatee#02`, … */
export function passkeyRuleName(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > 99) throw new RangeError('passkey number must be 1..99');
  return `manatee#${String(n).padStart(2, '0')}`;
}

// ------------------------------------------------------------------ signers and rules

function mlDsaPasskeyContracts(contracts: WalletContracts): { readonly verifier: string; readonly registry: string } {
  if (!contracts.mlDsaPasskeyVerifier || !contracts.keyRegistry) {
    throw new ManateeError('invalid-field', 'this network has no ML-DSA passkey verifier or key registry');
  }
  return { verifier: contracts.mlDsaPasskeyVerifier, registry: contracts.keyRegistry };
}

/** A passkey's signer, by its key's algorithm: on the P-256 passkey verifier, or on the ML-DSA passkey verifier. */
export function passkeySigner(contracts: WalletContracts, passkey: PasskeyPublicKeys): Signer {
  const verifier = passkey.publicKey.algorithm === 'P-256' ? contracts.p256Verifier : mlDsaPasskeyContracts(contracts).verifier;
  return { type: 'External', verifier, keyData: buildPasskeyKeyData(passkey) };
}

/**
 * `["Call", Address(registry), "register", [Bytes(public_key)]]` (section 11):
 * an ML-DSA passkey's key, kept under its hash. Goes before the rule's
 * `AddRule`, in the same batch or constructor.
 */
export function registerPasskeyKeyOp(params: { readonly contracts: WalletContracts; readonly publicKey: PasskeyPublicKey }): Op {
  if (params.publicKey.algorithm === 'P-256') throw new ManateeError('invalid-field', 'a P-256 key is kept in key_data, not in the registry');
  const key = passkeyPublicKey(params.publicKey.algorithm, params.publicKey.bytes);
  return { op: 'Call', contract: mlDsaPasskeyContracts(params.contracts).registry, fn: 'register', args: [scvBytes(key.bytes)] };
}

/** The registration first for an ML-DSA passkey, then the rule; the rule alone for P-256. */
function withRegistration(contracts: WalletContracts, passkey: PasskeyPublicKeys, rule: Op): Op[] {
  return passkey.publicKey.algorithm === 'P-256' ? [rule] : [registerPasskeyKeyOp({ contracts, publicKey: passkey.publicKey }), rule];
}

function refuseHardening(passkey: PasskeyPublicKeys): void {
  if (passkey.publicKey.algorithm !== 'P-256') {
    throw new ManateeError('invalid-field', 'an ML-DSA passkey is post-quantum already: it has no hardening key');
  }
}

/**
 * A P-256 passkey's hardening signer, from the SHA-256 of its hardening key
 * (`mlDsaPublicKeyHash`): `key_data` holds only the hash, so the hash is all
 * it takes, also where the key itself is not at hand (an add request).
 */
export function hardeningSigner(contracts: WalletContracts, hardeningKeyHash: Uint8Array): Signer {
  return { type: 'External', verifier: contracts.mlDsaVerifier, keyData: buildHardeningKeyData(hardeningKeyHash) };
}

export function recoverySigner(contracts: WalletContracts, recovery: RecoveryPublicKeys): Signer {
  return {
    type: 'External',
    verifier: contracts.mlDsaVerifier,
    keyData: buildMlDsaKeyData({
      role: 'recovery',
      publicKey: recovery.publicKey,
      backupFeeSignerPublicKey: recovery.backupFeeSignerPublicKey,
      feeAccountPublicKey: recovery.feeAccountPublicKey,
    }),
  };
}

const defaultRule = (name: string, signers: readonly Signer[]): Op => ({
  op: 'AddRule',
  contextType: { type: 'Default' },
  name,
  validUntil: null,
  signers,
  policies: [],
});

/**
 * A passkey rule; with `hardeningKeyHash` (the SHA-256 of its hardening
 * key), the two-signer rule with post-quantum protection (P-256 passkeys
 * only: refused for an ML-DSA one). An ML-DSA passkey's key must be
 * registered in the same batch, before this op (`registerPasskeyKeyOp`;
 * `addPasskeyOps` does both).
 */
export function addPasskeyRuleOp(params: {
  readonly contracts: WalletContracts;
  readonly name: string;
  readonly passkey: PasskeyPublicKeys;
  readonly hardeningKeyHash?: Uint8Array | undefined;
}): Op {
  const signers = [passkeySigner(params.contracts, params.passkey)];
  if (params.hardeningKeyHash !== undefined) {
    refuseHardening(params.passkey);
    signers.push(hardeningSigner(params.contracts, params.hardeningKeyHash));
  }
  return defaultRule(params.name, signers);
}

export function addRecoveryRuleOp(params: {
  readonly contracts: WalletContracts;
  readonly recovery: RecoveryPublicKeys;
  readonly name?: string;
}): Op {
  return defaultRule(params.name ?? DEFAULT_RULE_NAMES.recovery, [
    recoverySigner(params.contracts, params.recovery),
  ]);
}

/** `["Call", Address(index), "register", [lookup_key, Address(account), signature]]` (section 11). */
export function registerRecoveryOp(params: {
  readonly contracts: WalletContracts;
  readonly account: string;
  /** The lookup key's 32-byte secret key. Not kept. */
  readonly lookupSecretKey: Uint8Array;
}): Op {
  const reg = signRecoveryIndexRegistration(
    params.lookupSecretKey,
    params.contracts.recoveryIndex,
    params.account,
  );
  return {
    op: 'Call',
    contract: params.contracts.recoveryIndex,
    fn: 'register',
    args: [scvBytes(reg.lookupPublicKey), scvAddress(params.account), scvBytes(reg.signature)],
  };
}

// ------------------------------------------------------------------ standard batches

/**
 * A new wallet (constructor): rule 0 the passkey, rule 1 the recovery code,
 * then the index registration. An ML-DSA passkey's key registration comes
 * first (it adds no rule, so the ids stay 0 and 1). With `hardeningKeyHash`
 * (P-256 passkeys only), rule 0 is the two-signer rule: post-quantum
 * protection from the start.
 */
export function createWalletOps(params: {
  readonly contracts: WalletContracts;
  readonly account: string;
  readonly passkey: PasskeyPublicKeys;
  readonly recovery: RecoveryPublicKeys;
  readonly lookupSecretKey: Uint8Array;
  readonly passkeyName?: string;
  readonly hardeningKeyHash?: Uint8Array | undefined;
}): Op[] {
  return [
    ...withRegistration(
      params.contracts,
      params.passkey,
      addPasskeyRuleOp({
        contracts: params.contracts,
        name: params.passkeyName ?? DEFAULT_RULE_NAMES.firstPasskey,
        passkey: params.passkey,
        hardeningKeyHash: params.hardeningKeyHash,
      }),
    ),
    addRecoveryRuleOp({ contracts: params.contracts, recovery: params.recovery }),
    registerRecoveryOp(params),
  ];
}

/**
 * Add a passkey. Keeper: any rule that signs. For an ML-DSA passkey two ops,
 * the key's registration then the rule: the new rule's id is the result of
 * the `AddRule` op (`batchResults`), the last one. A P-256 passkey with
 * `hardeningKeyHash` gets the two-signer rule: from an add request
 * (section 14), `hardeningKeyHash` is the request's.
 */
export function addPasskeyOps(params: Parameters<typeof addPasskeyRuleOp>[0]): Op[] {
  return withRegistration(params.contracts, params.passkey, addPasskeyRuleOp(params));
}

/** Remove a rule. Keeper: another rule. */
export function removeRuleOps(ruleId: number): Op[] {
  return [{ op: 'RemoveRule', ruleId }];
}

/** Rename a rule. Keeper: any rule, including the renamed one. */
export function renameRuleOps(ruleId: number, name: string): Op[] {
  return [{ op: 'RenameRule', ruleId, name }];
}

/**
 * Replace the recovery code: add the new rule, register its lookup key, remove
 * the old rule. Keeper: a passkey rule (or the new code cannot sign yet).
 */
export function replaceRecoveryOps(params: {
  readonly contracts: WalletContracts;
  readonly account: string;
  readonly oldRuleId: number;
  readonly recovery: RecoveryPublicKeys;
  readonly lookupSecretKey: Uint8Array;
}): Op[] {
  return [
    addRecoveryRuleOp({ contracts: params.contracts, recovery: params.recovery }),
    registerRecoveryOp(params),
    { op: 'RemoveRule', ruleId: params.oldRuleId },
  ];
}

/** Protection on, step 1: add the two-signer rule. Keeper: the plain passkey rule. P-256 passkeys only. */
export function protectionOnStep1Ops(params: {
  readonly contracts: WalletContracts;
  readonly name: string;
  readonly passkey: PasskeyPublicKeys;
  readonly hardeningKeyHash: Uint8Array;
}): Op[] {
  refuseHardening(params.passkey);
  return [addPasskeyRuleOp(params)];
}

/** Protection on, step 2: remove the plain rule. Keeper: the new two-signer rule. */
export function protectionOnStep2Ops(plainRuleId: number): Op[] {
  return removeRuleOps(plainRuleId);
}

/** Protection off, step 1: add the plain rule. Keeper: the two-signer rule. P-256 passkeys only. */
export function protectionOffStep1Ops(params: {
  readonly contracts: WalletContracts;
  readonly name: string;
  readonly passkey: PasskeyPublicKeys;
}): Op[] {
  refuseHardening(params.passkey);
  return [addPasskeyRuleOp(params)];
}

/** Protection off, step 2: remove the two-signer rule. Keeper: the new plain rule. */
export function protectionOffStep2Ops(hardenedRuleId: number): Op[] {
  return removeRuleOps(hardenedRuleId);
}

// ------------------------------------------------------------------ deployer

export interface WalletDeployment {
  /** The account's address, known before it exists. */
  readonly address: string;
  readonly contractId: Uint8Array;
  readonly ephemeralPublicKey: Uint8Array;
  /** `constructor_args`: one element, the `Vec<Op>`. */
  readonly constructorArgs: readonly ScVal[];
  /** The section 8 message the ephemeral key signed. */
  readonly digest: Uint8Array;
  readonly signature: Uint8Array;
  /** The four arguments of `deploy(wasm_hash, ephemeral_key, constructor_args, signature)`. */
  readonly deployArgs: readonly ScVal[];
}

/** The address a wallet created with this ephemeral key will have. */
export function walletAddress(
  networkPassphrase: string,
  deployer: string,
  ephemeralPublicKey: Uint8Array,
): string {
  return encodeContractAddress(deployedAccountContractId(networkPassphrase, deployer, ephemeralPublicKey));
}

/**
 * The deployer call that creates a wallet running `ops`. Build `ops` for
 * `walletAddress(…)` first. The ephemeral secret key is not kept.
 */
export function walletDeployment(params: {
  readonly networkPassphrase: string;
  readonly deployer: string;
  readonly wasmHash: Uint8Array;
  readonly ephemeralSecretKey: Uint8Array;
  readonly ops: readonly Op[];
}): WalletDeployment {
  const { publicKey, secretKey } = ed25519KeyPairFromSeed(params.ephemeralSecretKey);
  try {
    const args = constructorArgs(params.ops);
    const digest = deployMessage({
      deployer: params.deployer,
      ephemeralPublicKey: publicKey,
      wasmHash: params.wasmHash,
      constructorArgs: args.map(encodeScVal),
    });
    const signature = ed25519Sign(secretKey, digest);
    const contractId = deployedAccountContractId(params.networkPassphrase, params.deployer, publicKey);
    return {
      address: encodeContractAddress(contractId),
      contractId,
      ephemeralPublicKey: publicKey,
      constructorArgs: args,
      digest,
      signature,
      deployArgs: [scvBytes(params.wasmHash), scvBytes(publicKey), scvVec(args), scvBytes(signature)],
    };
  } finally {
    wipe(secretKey);
  }
}

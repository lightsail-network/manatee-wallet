/**
 * Fresh keys and wallets for end-to-end tests: every test makes its own, so
 * tests do not depend on each other or on a clean network.
 */
import {
  type Ed25519KeyPair,
  type MlDsaKeyPair,
  type MlDsaParam,
  type PasskeyPublicKeys,
  PRF_INPUT,
  type Signer,
  decodeContractAddress,
  deriveFeeKeyPair,
  deriveLookupKeyPair,
  deriveRecoveryKeys,
  ed25519KeyPairFromSeed,
  encodeAccountAddress,
  generateRecoveryCode,
  passkeySigner as passkeySignerOf,
  recoveryCodeToSeed64,
  recoverySigner as recoverySignerOf,
  secureRandomBytes,
} from '@manatee/core';
import { SoftAuthenticator, SoftMlDsaAuthenticator } from '@manatee/core/testing';
import { Asset, Keypair, Operation } from '@stellar/stellar-sdk/base';
import {
  type AccountAuthorization,
  type AccountSigner,
  prepareAddBackupSigner,
  prepareContractCall,
  prepareMoveExcess,
  transferCall,
  type CreationPlan,
  type FeePayer,
  type Outcome,
  type TxRecord,
  creationAddress,
  passkeyAccountSigner,
  planWalletCreation,
  prepareClassic,
  prepareDeployment,
  recoveryCodeAccountSigner,
  softwareFeePayer,
  stroopsToAmount,
  submitRecord,
  verifyCreation,
  walletContracts,
} from '../../src/index.ts';
import { cfg, friendbot } from './env.ts';

export const XLM = 10_000_000n;

/** Submits and requires a confirmation. */
export async function confirm(record: TxRecord, feePayer?: FeePayer): Promise<Extract<Outcome, { status: 'confirmed' }>> {
  const { outcome } = await submitRecord(cfg, record, feePayer === undefined ? {} : { feePayer });
  if (outcome.status !== 'confirmed') throw new Error(`${record.label}: ${JSON.stringify(outcome, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
  return outcome;
}

let exchange: { keypair: Keypair; payer: FeePayer } | null = null;

/** A friendbot-funded account standing in for an exchange that sends XLM to new addresses. */
export async function theExchange() {
  if (exchange === null) {
    const keypair = Keypair.random();
    await friendbot(keypair.publicKey());
    exchange = { keypair, payer: softwareFeePayer(keypair.publicKey(), new Uint8Array(keypair.rawSecretKey())) };
  }
  return exchange;
}

/** Sends exactly `stroops` to `address`, creating the account if it does not exist. */
export async function sendFromExchange(address: string, stroops: bigint, create = true): Promise<void> {
  const ex = await theExchange();
  const amount = stroopsToAmount(stroops);
  const op = create
    ? Operation.createAccount({ destination: address, startingBalance: amount })
    : Operation.payment({ destination: address, asset: Asset.native(), amount });
  await confirm(await prepareClassic(cfg, { feePayer: ex.payer, operations: [op], label: 'exchange' }), ex.payer);
}

export interface RecoveryKit {
  readonly words: string;
  readonly signing: MlDsaKeyPair;
  readonly lookup: Ed25519KeyPair;
  readonly backup: Ed25519KeyPair;
}

export function newRecoveryCode(): RecoveryKit {
  const words = generateRecoveryCode();
  const keys = deriveRecoveryKeys(recoveryCodeToSeed64(words));
  return { words, signing: keys.signing, lookup: keys.lookup, backup: keys.backupFeeSigner };
}

export interface PasskeyKit {
  readonly authenticator: SoftAuthenticator | SoftMlDsaAuthenticator;
  readonly prf: Uint8Array;
  readonly fee: Ed25519KeyPair;
  readonly keys: PasskeyPublicKeys;
  readonly signer: Signer;
  readonly accountSigner: AccountSigner;
}

/** Which software passkey: P-256 (the default) or an ML-DSA one of this parameter set. */
export interface PasskeyOptions {
  readonly mlDsa?: MlDsaParam;
}

/** A new software passkey for `account`, with its PRF output (the authenticator's own) and fee key. */
export function newPasskey(account: string, options: PasskeyOptions = {}): PasskeyKit {
  const authenticator =
    options.mlDsa === undefined
      ? new SoftAuthenticator({ secretKey: secureRandomBytes(32), credentialId: secureRandomBytes(16) })
      : new SoftMlDsaAuthenticator({ seed: secureRandomBytes(32), credentialId: secureRandomBytes(16), param: options.mlDsa });
  const prf = authenticator.prf(PRF_INPUT);
  const fee = deriveFeeKeyPair(prf, decodeContractAddress(account));
  const keys: PasskeyPublicKeys = { publicKey: authenticator.key, feePublicKey: fee.publicKey, credentialId: authenticator.credentialId };
  const signer = passkeySignerOf(walletContracts(cfg), keys);
  return {
    authenticator,
    prf,
    fee,
    keys,
    signer,
    accountSigner: passkeyAccountSigner({ signer, publicKey: keys.publicKey, assert: async (c) => authenticator.assert(c) }),
  };
}

export interface TestWallet {
  readonly plan: CreationPlan;
  readonly account: string;
  readonly passkey: PasskeyKit;
  readonly recovery: RecoveryKit;
  readonly recoverySigner: Signer;
  readonly recoveryAccountSigner: AccountSigner;
  /** The first passkey's fee key paying for the fee account. */
  readonly feePayer: FeePayer;
}

/** Everything of creating a wallet before money arrives. */
export async function planTestWallet(options: { readonly recovery?: RecoveryKit } & PasskeyOptions = {}): Promise<TestWallet> {
  const ephemeral = ed25519KeyPairFromSeed(secureRandomBytes(32));
  const account = creationAddress(cfg, ephemeral.secretKey);
  const passkey = newPasskey(account, options.mlDsa === undefined ? {} : { mlDsa: options.mlDsa });
  const recovery = options.recovery ?? newRecoveryCode();
  const recoverySigner = recoverySignerOf(walletContracts(cfg), {
    publicKey: recovery.signing.publicKey,
    backupFeeSignerPublicKey: recovery.backup.publicKey,
    feeAccountPublicKey: passkey.fee.publicKey,
  });
  const recoveryAccountSigner = recoveryCodeAccountSigner(recoverySigner, recovery.signing);
  const plan = await planWalletCreation(cfg, {
    ephemeralSecretKey: ephemeral.secretKey,
    passkey: passkey.keys,
    recovery: {
      publicKey: recovery.signing.publicKey,
      backupFeeSignerPublicKey: recovery.backup.publicKey,
      lookupSecretKey: recovery.lookup.secretKey,
      lookupPublicKey: deriveLookupKeyPair(recoveryCodeToSeed64(recovery.words)).publicKey,
    },
    signPasskeyCheck: passkey.accountSigner,
  });
  return {
    plan,
    account,
    passkey,
    recovery,
    recoverySigner,
    recoveryAccountSigner,
    feePayer: softwareFeePayer(encodeAccountAddress(passkey.fee.publicKey), passkey.fee.secretKey),
  };
}

/** A wallet created through the deployer, funded with `stroops` (default 5 XLM). */
export async function createTestWallet(stroops = 5n * XLM, options: PasskeyOptions = {}): Promise<TestWallet> {
  const w = await planTestWallet(options);
  await sendFromExchange(w.plan.feeAccount, stroops);
  const deploy = await prepareDeployment(cfg, w.plan, w.feePayer);
  await confirm(deploy.record, w.feePayer);
  const state = await verifyCreation(cfg, w.plan);
  if (state.state !== 'created') throw new Error(`creation: ${state.state}`);
  return w;
}

/** Puts `stroops` of XLM into a wallet (a token transfer from the exchange). */
export async function fundWallet(account: string, stroops: bigint): Promise<void> {
  const ex = await theExchange();
  const prepared = await prepareContractCall(cfg, {
    feePayer: ex.payer,
    call: transferCall(cfg.nativeToken, ex.keypair.publicKey(), account, stroops),
    label: 'fund wallet',
  });
  await confirm(prepared.record, ex.payer);
}

/** The first passkey signing through rule 0, counting how often it was asked. */
export function passkeyAuthorization(w: TestWallet, ruleId = 0) {
  const counter = { calls: 0 };
  const authorization: AccountAuthorization = {
    account: w.account,
    ruleId,
    sign: async (request) => {
      counter.calls++;
      return w.passkey.accountSigner(request);
    },
  };
  return { authorization, counter };
}

/** A created wallet with its backup signer added and its excess moved in. */
export async function settledTestWallet(stroops = 5n * XLM, options: PasskeyOptions = {}): Promise<TestWallet> {
  const w = await createTestWallet(stroops, options);
  const backup = await prepareAddBackupSigner(cfg, w.plan, w.feePayer);
  if (backup) await confirm(backup, w.feePayer);
  const move = await prepareMoveExcess(cfg, { feePayer: w.feePayer, wallet: w.account });
  if (move) await confirm(move.record, w.feePayer);
  return w;
}

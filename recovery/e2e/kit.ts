/** Node side of the browser test: a wallet created on the local network just before the page recovers it. */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type ChainConfig,
  type FeePayer,
  type TxRecord,
  configFromNetworkFile,
  creationAddress,
  passkeyAccountSigner,
  planWalletCreation,
  prepareAddBackupSigner,
  prepareClassic,
  prepareContractCall,
  prepareDeployment,
  prepareMoveExcess,
  softwareFeePayer,
  stroopsToAmount,
  submitRecord,
  transferCall,
  verifyCreation,
  walletContracts,
} from '@manatee/chain';
import {
  type MlDsaParam,
  PRF_INPUT,
  decodeContractAddress,
  deriveFeeKeyPair,
  deriveRecoveryKeys,
  ed25519KeyPairFromSeed,
  encodeAccountAddress,
  generateRecoveryCode,
  passkeySigner,
  recoveryCodeToSeed64,
  secureRandomBytes,
} from '@manatee/core';
import { SoftAuthenticator, SoftMlDsaAuthenticator } from '@manatee/core/testing';
import { Keypair, Operation } from '@stellar/stellar-sdk/base';

export const XLM = 10_000_000n;
/** `MANATEE_NETWORK_FILE` selects another network file (the archive network's, for example). */
const FILE = process.env['MANATEE_NETWORK_FILE'] ?? join(import.meta.dirname, '../../app/local-network.json');
export const network = JSON.parse(readFileSync(FILE, 'utf8')) as Parameters<typeof configFromNetworkFile>[0] & { friendbotUrl: string };
// Local networks by default. The public testnet only when asked for by name
// (MANATEE_ALLOW_TESTNET=1), and never any other public network.
const isLocal = /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(network.rpcUrl);
const isTestnetOnRequest =
  process.env['MANATEE_ALLOW_TESTNET'] === '1' && network.networkPassphrase === 'Test SDF Network ; September 2015';
if (!isLocal && !isTestnetOnRequest) throw new Error(`refusing to run against ${network.rpcUrl}: local networks only`);
export const cfg: ChainConfig = configFromNetworkFile(network, { timeoutMs: 30_000 });

/** A copy of the network file for the page to load, with a wallet site for add requests. */
export function networkFileFor(dir: string): string {
  const path = join(dir, 'network.json');
  writeFileSync(path, JSON.stringify({ ...network, site: { rpId: 'localhost', origin: 'http://localhost' } }));
  return path;
}

export async function confirm(record: TxRecord, payer?: FeePayer): Promise<void> {
  const { outcome } = await submitRecord(cfg, record, payer ? { feePayer: payer } : {});
  if (outcome.status !== 'confirmed') throw new Error(`${record.label}: ${outcome.status}`);
}

export async function newExchange() {
  const keypair = Keypair.random();
  const r = await fetch(`${network.friendbotUrl}?addr=${keypair.publicKey()}`);
  if (!r.ok) throw new Error('friendbot');
  return { keypair, payer: softwareFeePayer(keypair.publicKey(), new Uint8Array(keypair.rawSecretKey())) };
}

export type Exchange = Awaited<ReturnType<typeof newExchange>>;

export async function createAccount(ex: Exchange, address: string, stroops: bigint): Promise<void> {
  await confirm(
    await prepareClassic(cfg, { feePayer: ex.payer, operations: [Operation.createAccount({ destination: address, startingBalance: stroopsToAmount(stroops) })], label: 'create' }),
    ex.payer,
  );
}

/**
 * A wallet created through the deployer, settled, and holding `walletXlm` in
 * the wallet. Its first passkey is P-256, or ML-DSA of `options.mlDsa`.
 */
export async function createWallet(ex: Exchange, walletXlm: bigint, options: { readonly mlDsa?: MlDsaParam } = {}) {
  const ephemeral = ed25519KeyPairFromSeed(secureRandomBytes(32));
  const account = creationAddress(cfg, ephemeral.secretKey);
  const authenticator =
    options.mlDsa === undefined
      ? new SoftAuthenticator({ secretKey: secureRandomBytes(32), credentialId: secureRandomBytes(16) })
      : new SoftMlDsaAuthenticator({ seed: secureRandomBytes(32), credentialId: secureRandomBytes(16), param: options.mlDsa });
  const prf = authenticator.prf(PRF_INPUT);
  const fee = deriveFeeKeyPair(prf, decodeContractAddress(account));
  const passkey = { publicKey: authenticator.key, feePublicKey: fee.publicKey, credentialId: authenticator.credentialId };
  const words = generateRecoveryCode();
  const keys = deriveRecoveryKeys(recoveryCodeToSeed64(words));
  const contracts = walletContracts(cfg);
  const plan = await planWalletCreation(cfg, {
    ephemeralSecretKey: ephemeral.secretKey,
    passkey,
    recovery: {
      publicKey: keys.signing.publicKey,
      backupFeeSignerPublicKey: keys.backupFeeSigner.publicKey,
      lookupSecretKey: keys.lookup.secretKey,
      lookupPublicKey: keys.lookup.publicKey,
    },
    signPasskeyCheck: passkeyAccountSigner({ signer: passkeySigner(contracts, passkey), publicKey: passkey.publicKey, assert: async (c) => authenticator.assert(c) }),
  });
  const payer = softwareFeePayer(encodeAccountAddress(fee.publicKey), fee.secretKey);
  await createAccount(ex, plan.feeAccount, 5n * XLM);
  await confirm((await prepareDeployment(cfg, plan, payer)).record, payer);
  if ((await verifyCreation(cfg, plan)).state !== 'created') throw new Error('not created');
  const backup = await prepareAddBackupSigner(cfg, plan, payer);
  if (backup) await confirm(backup, payer);
  const move = await prepareMoveExcess(cfg, { feePayer: payer, wallet: account });
  if (move) await confirm(move.record, payer);
  const fund = await prepareContractCall(cfg, { feePayer: ex.payer, call: transferCall(cfg.nativeToken, ex.keypair.publicKey(), account, walletXlm), label: 'fund' });
  await confirm(fund.record, ex.payer);
  return { account, words, plan, keys, feePayer: payer, backupAddress: encodeAccountAddress(keys.backupFeeSigner.publicKey) };
}

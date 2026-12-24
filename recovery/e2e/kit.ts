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
  changeTrustOp,
  prepareClassic,
  prepareContractCall,
  stellarAssetContract,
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
  addRequestChallenge,
  buildAddRequest,
  deriveHardeningKeyPair,
  mlDsaPublicKeyHash,
  parsePairingCode,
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
import { Asset, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk/base';
import { Server } from '@stellar/stellar-sdk/rpc';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import { TEXT } from '../src/text.ts';

/** The page's language in these tests: `MANATEE_LANG=zh` opens it in a Chinese browser (playwright.config.ts). */
export const t = TEXT[process.env['MANATEE_LANG'] === 'zh' ? 'zhHans' : 'en'];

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
export function networkFileFor(dir: string, more: readonly IssuedAsset[] = []): string {
  const path = join(dir, 'network.json');
  // The listed assets in the order given: the network's own first, then `more`.
  const assets = [...((network as { assets?: object[] }).assets ?? []), ...more].map((a, i) => ({ ...a, order: i + 1 }));
  writeFileSync(path, JSON.stringify({ ...network, assets, site: { rpId: 'localhost', origin: 'http://localhost' } }));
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

/** The local network's test asset (TEST), and its issuer: a transfer from the issuer mints. */
const file = network as unknown as { assets?: { code: string; issuer: string; contract: string }[]; fixtures?: { testAssetIssuerSecret?: string } };
export const testAsset = file.assets?.[0] ?? null;

export async function mintTestAsset(to: string, amount: bigint): Promise<void> {
  const secret = file.fixtures?.testAssetIssuerSecret;
  if (testAsset === null || secret === undefined) throw new Error('the network file has no test asset: run contracts/scripts/local-network.sh deploy');
  await mint({ ...testAsset, issuerKey: Keypair.fromSecret(secret) }, to, amount);
}

/** A transfer from the issuer mints. */
export async function mint(asset: { readonly contract: string; readonly issuerKey: Keypair }, to: string, amount: bigint): Promise<void> {
  const issuer = asset.issuerKey;
  const payer = softwareFeePayer(issuer.publicKey(), new Uint8Array(issuer.rawSecretKey()));
  const prepared = await prepareContractCall(cfg, { feePayer: payer, call: transferCall(asset.contract, issuer.publicKey(), to, amount), label: 'mint' });
  await confirm(prepared.record, payer);
}

/** A classic asset issued just now on the local network, its contract deployed: listed in a network file with `icon`. */
export interface IssuedAsset {
  readonly code: string;
  readonly issuer: string;
  readonly contract: string;
  readonly domain: string;
  readonly icon: string | null;
  readonly issuerKey: Keypair;
}

export async function issueAsset(code: string, icon: string | null): Promise<IssuedAsset> {
  const { keypair } = await newExchange();
  const server = new Server(network.rpcUrl, { allowHttp: true });
  const asset = new Asset(code, keypair.publicKey());
  const tx = new TransactionBuilder(await server.getAccount(keypair.publicKey()), { fee: '10000000', networkPassphrase: network.networkPassphrase })
    .addOperation(Operation.createStellarAssetContract({ asset }))
    .setTimeout(60)
    .build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(keypair);
  const sent = await server.sendTransaction(prepared);
  for (let i = 0; i < 60; i++) {
    const r = await server.getTransaction(sent.hash);
    if (r.status === 'SUCCESS') break;
    if (r.status === 'FAILED') throw new Error(`deploying ${code} failed`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  const issuer = keypair.publicKey();
  return { code, issuer, contract: stellarAssetContract({ code, issuer }, network.networkPassphrase), domain: 'localhost', icon, issuerKey: keypair };
}

/** The Relay account of `w` takes the test asset (its own key signs, as the wallet's would). */
export async function relayTakesTestAsset(w: Awaited<ReturnType<typeof createWallet>>, asset: { readonly code: string; readonly issuer: string } | null = testAsset): Promise<void> {
  if (asset === null) throw new Error('the network file has no test asset');
  await confirm(await prepareClassic(cfg, { feePayer: w.feePayer, operations: [changeTrustOp(asset)], label: 'trust' }), w.feePayer);
}

/** The built file, opened from disk. */
export const PAGE = pathToFileURL(join(import.meta.dirname, '../dist/manatee-recovery.html')).href;

/** From the intro to the wallet: this network's file loaded, the words typed into the first box. */
export async function enterWords(page: Page, words: string, options: { readonly goto?: boolean; readonly assets?: readonly IssuedAsset[] } = {}): Promise<void> {
  if (options.goto !== false) await page.goto(PAGE);
  await page.getByRole('button', { name: t.haveCard }).click();
  await loadNetworkFile(page, options.assets);
  await page.getByRole('textbox', { name: t.word(1), exact: true }).fill(words);
  await page.getByRole('button', { name: t.continue }).click();
}

/** Opens the RPC row on the words page and loads this network's file. */
export async function loadNetworkFile(page: Page, assets: readonly IssuedAsset[] = []): Promise<void> {
  const row = page.getByRole('button', { name: new RegExp(`^${t.rpcServer}`) });
  if ((await row.getAttribute('aria-expanded')) !== 'true') await row.click();
  const input = await page.locator('#network-file').elementHandle();
  if (input === null) throw new Error('no file input');
  await input.setInputFiles(networkFileFor(mkdtempSync(join(tmpdir(), 'recovery-')), assets));
  // A loaded file draws the page again. The message alone may be there from an earlier file.
  await page.waitForFunction((el) => !el.isConnected, input);
  await page.getByText(t.networkFileLoaded).waitFor();
}

/** The pairing code on the first page of Add a passkey (the text the QR code and the copy button carry). */
export async function pairingCode(page: Page): Promise<string> {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: t.copyPairing }).click();
  return page.evaluate(() => navigator.clipboard.readText());
}

/**
 * A new device's request, made on the wallet's site (here: localhost) for
 * the pairing code shown: a P-256 passkey with its hardening hash, or an
 * ML-DSA passkey of `mlDsa`. Returns the request and the passkey's keys.
 */
export function addRequest(account: string, pairingText: string, options: { readonly mlDsa?: MlDsaParam } = {}) {
  const pairing = parsePairingCode(pairingText);
  const site = { rpId: 'localhost', origin: 'http://localhost' };
  const contractId = decodeContractAddress(account);
  if (options.mlDsa !== undefined) {
    const a = new SoftMlDsaAuthenticator({ seed: secureRandomBytes(32), credentialId: secureRandomBytes(16), param: options.mlDsa, ...site });
    const fee = deriveFeeKeyPair(a.prf(PRF_INPUT), contractId);
    const passkey = { publicKey: a.key, feePublicKey: fee.publicKey, credentialId: a.credentialId };
    return { request: buildAddRequest(passkey, a.assert(addRequestChallenge(pairing, passkey))), passkey, hardeningKeyHash: undefined };
  }
  const a = new SoftAuthenticator({ secretKey: secureRandomBytes(32), credentialId: secureRandomBytes(16), ...site });
  const prf = secureRandomBytes(32);
  const fee = deriveFeeKeyPair(prf, contractId);
  const hardeningKeyHash = mlDsaPublicKeyHash(deriveHardeningKeyPair(prf, contractId).publicKey);
  const passkey = { publicKey: a.key, hardeningKeyHash, feePublicKey: fee.publicKey, credentialId: a.credentialId };
  return { request: buildAddRequest(passkey, a.assert(addRequestChallenge(pairing, passkey))), passkey, hardeningKeyHash };
}

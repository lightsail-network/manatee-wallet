/**
 * Networks the tool knows, and the settings a network file can load.
 *
 * The built-in networks' addresses are the wallet's own, from @manatee/chain's
 * table. A network file may lack some: the tool then says the network is not
 * available instead of failing. Nothing here is fetched; the tool must work
 * after our site is gone.
 */
import { type ChainConfig, DEFAULT_FEE_LIMITS, DEFAULT_FEE_RULES, DEPLOYMENTS, type FeeAccountRules, type FeeLimits, type ListedAsset, MAINNET_ASSETS, RpcClient, TESTNET_ASSETS, listedAssetsFromJson, nativeTokenAddress } from '@manatee/chain';
import { WALLET_SITE, decodeContractAddress, hexToBytes } from '@manatee/core';

export type NetworkChoice = 'mainnet' | 'testnet' | 'custom';

export interface NetworkSettings {
  readonly rpcUrl: string;
  readonly passphrase: string;
  readonly recoveryIndex: string | null;
  readonly mlDsaVerifier: string | null;
  readonly p256Verifier: string | null;
  /** For ML-DSA passkeys (RFC 9964): their verifier and the key registry. Optional: without them such passkeys are shown as custom rules. */
  readonly mlDsaPasskeyVerifier: string | null;
  readonly keyRegistry: string | null;
  /** Hex Wasm hashes of account code this tool knows. */
  readonly accountWasmHashes: readonly string[];
  /** The wallet site, for checking an add request. */
  readonly rpId: string | null;
  readonly origin: string | null;
  /** The assets the wallet lists besides XLM: what moving everything out takes along. */
  readonly assets: readonly ListedAsset[];
  /** The most a transaction may cost, and the Relay account's amounts: the wallet's own. */
  readonly feeLimits: FeeLimits;
  readonly feeRules: FeeAccountRules;
  /** About what one transaction costs, stroops, as the wallet estimates a payment. */
  readonly feeEstimate: bigint;
}

/** The wallet's amounts: every network's, also of one this tool does not know. */
const MONEY = { feeLimits: DEFAULT_FEE_LIMITS, feeRules: DEFAULT_FEE_RULES, feeEstimate: 100_000n } as const;

type Known = Omit<NetworkSettings, 'rpcUrl'>;

/** A network of the wallet's, as the tool needs it (the deployer is not needed here). */
function known(network: 'mainnet' | 'testnet', assets: readonly ListedAsset[]): Known {
  const { networkPassphrase, contracts } = DEPLOYMENTS[network];
  return {
    passphrase: networkPassphrase,
    recoveryIndex: contracts.recoveryIndex,
    mlDsaVerifier: contracts.mlDsaVerifier,
    p256Verifier: contracts.p256Verifier,
    mlDsaPasskeyVerifier: contracts.mlDsaPasskeyVerifier,
    keyRegistry: contracts.keyRegistry,
    accountWasmHashes: contracts.knownAccountWasmHashes,
    rpId: WALLET_SITE[network].rpId,
    origin: WALLET_SITE[network].origin,
    assets,
    ...MONEY,
  };
}

export const KNOWN_NETWORKS: Readonly<Record<'mainnet' | 'testnet', Known>> = {
  mainnet: known('mainnet', MAINNET_ASSETS),
  testnet: known('testnet', TESTNET_ASSETS),
};

/** The RPC the field starts with for each known network: the same ones the wallet uses. Anyone can type another. */
export const DEFAULT_RPC_URL: Readonly<Record<'mainnet' | 'testnet', string>> = {
  mainnet: DEPLOYMENTS.mainnet.rpcUrl,
  testnet: DEPLOYMENTS.testnet.rpcUrl,
};

export function knownSettings(network: 'mainnet' | 'testnet', rpcUrl: string): NetworkSettings {
  return { ...KNOWN_NETWORKS[network], rpcUrl };
}

/** The contracts a network lacks for recovery. Empty when the tool can work. */
export function missingContracts(s: NetworkSettings): string[] {
  const missing: string[] = [];
  if (!isContract(s.recoveryIndex)) missing.push('recoveryIndex');
  if (!isContract(s.mlDsaVerifier)) missing.push('mlDsaVerifier');
  if (!isContract(s.p256Verifier)) missing.push('p256Verifier');
  return missing;
}

function isContract(address: string | null): address is string {
  if (address === null) return false;
  try {
    decodeContractAddress(address);
    return true;
  } catch {
    return false;
  }
}

/**
 * The page's Content-Security-Policy allows HTTPS anywhere and plain HTTP to
 * this machine only. Anything else would be refused by the browser.
 */
export function isAllowedRpcUrl(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.username !== '' || u.password !== '') return false;
  if (u.protocol === 'https:') return true;
  return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/**
 * Settings from a network file (the shape of `app/local-network.json`), for
 * testing on a local network. Unknown fields are ignored; listed assets are
 * checked (each contract must be its asset's own).
 */
export function settingsFromNetworkFile(text: string): NetworkSettings {
  const j: unknown = JSON.parse(text);
  if (typeof j !== 'object' || j === null) throw new Error('not a network file');
  const o = j as Record<string, unknown>;
  const c = (typeof o['contracts'] === 'object' && o['contracts'] !== null ? o['contracts'] : {}) as Record<string, unknown>;
  const site = (typeof o['site'] === 'object' && o['site'] !== null ? o['site'] : {}) as Record<string, unknown>;
  const rpcUrl = str(o['rpcUrl']);
  const passphrase = str(o['networkPassphrase']);
  if (rpcUrl === null || passphrase === null) throw new Error('not a network file');
  const hash = str(c['accountWasmHash']);
  let assets: ListedAsset[];
  try {
    assets = listedAssetsFromJson(o['assets'], passphrase);
  } catch {
    throw new Error('not a network file');
  }
  return {
    rpcUrl,
    passphrase,
    recoveryIndex: str(c['recoveryIndex']),
    mlDsaVerifier: str(c['mlDsaVerifier']),
    p256Verifier: str(c['p256Verifier']),
    mlDsaPasskeyVerifier: str(c['mlDsaPasskeyVerifier']),
    keyRegistry: str(c['keyRegistry']),
    accountWasmHashes: hash === null ? [] : [hash],
    rpId: str(site['rpId']),
    origin: str(site['origin']),
    assets,
    ...MONEY,
  };
}

/** A `ChainConfig` for recovery. The deployer and its account code are not needed here. */
export function toChainConfig(s: NetworkSettings, timeoutMs = 30_000): ChainConfig {
  const hashes = s.accountWasmHashes.map((h) => hexToBytes(h));
  return {
    rpc: new RpcClient({ url: s.rpcUrl, timeoutMs }),
    networkPassphrase: s.passphrase,
    nativeToken: nativeTokenAddress(s.passphrase),
    contracts: {
      deployer: '',
      recoveryIndex: s.recoveryIndex ?? '',
      mlDsaVerifier: s.mlDsaVerifier ?? '',
      p256Verifier: s.p256Verifier ?? '',
      ...(s.mlDsaPasskeyVerifier ? { mlDsaPasskeyVerifier: s.mlDsaPasskeyVerifier } : {}),
      ...(s.keyRegistry ? { keyRegistry: s.keyRegistry } : {}),
    },
    accountWasmHash: hashes[0] ?? new Uint8Array(32),
    knownAccountWasmHashes: hashes,
    feeLimits: s.feeLimits,
    feeRules: s.feeRules,
  };
}

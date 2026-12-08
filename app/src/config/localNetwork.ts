import { listedAssetsFromJson, type ListedAsset } from '@manatee/chain';

/** The shape of app/local-network.json, written by the local network script. */
export interface LocalNetworkFile {
  rpcUrl: string;
  networkPassphrase: string;
  /** Funds test accounts on the local network. */
  friendbotUrl: string | null;
  /** The native XLM token contract on the local network. */
  nativeToken: string | null;
  /** The test asset the script issues; none in files written before it did. */
  assets: readonly ListedAsset[];
  contracts: {
    deployer: string;
    recoveryIndex: string;
    mlDsaVerifier: string;
    p256Verifier: string;
    accountWasmHash: string;
    /** The ML-DSA passkey contracts; missing in files written before they existed. */
    mlDsaPasskeyVerifier?: string;
    keyRegistry?: string;
  };
  /** Contracts deployed only for tests. */
  fixtures: {
    /** A threshold policy, for a rule the wallet shows as "custom". */
    thresholdPolicy: string | null;
  };
}

const CONTRACT_KEYS = ['deployer', 'recoveryIndex', 'mlDsaVerifier', 'p256Verifier', 'accountWasmHash'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  return typeof value === 'string' ? value : undefined;
}

/**
 * The file's contents when they have the expected shape, else null. The
 * required fields must be strings; friendbotUrl, nativeToken, assets and
 * fixtures may be missing, but not of another type. Every asset is checked
 * (its contract must be its own).
 */
export function parseLocalNetwork(value: unknown): LocalNetworkFile | null {
  if (!isRecord(value) || typeof value.rpcUrl !== 'string' || typeof value.networkPassphrase !== 'string') return null;
  const contracts = value.contracts;
  if (!isRecord(contracts)) return null;
  const out: Partial<LocalNetworkFile['contracts']> = {};
  for (const key of CONTRACT_KEYS) {
    const entry = contracts[key];
    if (typeof entry !== 'string') return null;
    out[key] = entry;
  }
  for (const key of ['mlDsaPasskeyVerifier', 'keyRegistry'] as const) {
    const entry = contracts[key];
    if (entry === undefined) continue;
    if (typeof entry !== 'string') return null;
    out[key] = entry;
  }
  const friendbotUrl = optionalString(value.friendbotUrl);
  const nativeToken = optionalString(value.nativeToken);
  const fixtures = value.fixtures === undefined ? {} : value.fixtures;
  if (friendbotUrl === undefined || nativeToken === undefined || !isRecord(fixtures)) return null;
  const thresholdPolicy = optionalString(fixtures.thresholdPolicy);
  if (thresholdPolicy === undefined) return null;
  let assets: ListedAsset[];
  try {
    assets = listedAssetsFromJson(value.assets, value.networkPassphrase);
  } catch {
    return null;
  }
  return {
    rpcUrl: value.rpcUrl,
    networkPassphrase: value.networkPassphrase,
    friendbotUrl,
    nativeToken,
    assets,
    contracts: out as LocalNetworkFile['contracts'],
    fixtures: { thresholdPolicy },
  };
}

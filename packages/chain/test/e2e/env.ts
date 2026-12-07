/** The local network of `contracts/scripts/local-network.sh`, and helpers to fund new keys on it. */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { type ChainConfig, type FetchLike, type NetworkFile, configFromNetworkFile } from '../../src/index.ts';

/** `MANATEE_NETWORK_FILE` selects another network file (the archive network's, for example). */
const FILE = process.env['MANATEE_NETWORK_FILE']
  ? pathToFileURL(process.env['MANATEE_NETWORK_FILE'])
  : new URL('../../../../app/local-network.json', import.meta.url);

export const network: NetworkFile & { friendbotUrl: string; fixtures: { thresholdPolicy: string } } = JSON.parse(
  readFileSync(FILE, 'utf8'),
);

// Local networks by default. The public testnet only when asked for by name,
// and never any other public network.
const isLocal = /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(network.rpcUrl);
const isTestnetOnRequest =
  process.env['MANATEE_ALLOW_TESTNET'] === '1' && network.networkPassphrase === 'Test SDF Network ; September 2015';
if (!isLocal && !isTestnetOnRequest) {
  throw new Error(`refusing to run end-to-end tests against ${network.rpcUrl}: local networks only`);
}

/** The body of every RPC request the tests' `cfg` sends, in order (privacy.test.ts reads it). */
export const requestLog: string[] = [];
const recordingFetch: FetchLike = (url, init) => {
  requestLog.push(init.body);
  return globalThis.fetch(url, init);
};

export const cfg: ChainConfig = configFromNetworkFile(network, { timeoutMs: 30_000, fetch: recordingFetch });

/** Creates and funds a classic account with friendbot (10 000 XLM). */
export async function friendbot(address: string): Promise<void> {
  const r = await fetch(`${network.friendbotUrl}?addr=${encodeURIComponent(address)}`);
  if (!r.ok) throw new Error(`friendbot ${r.status}: ${await r.text()}`);
}

// The popup protocol: plain JSON messages between the site and the wallet's
// /connect window, all tagged with PROTOCOL. See the README for the sequence.

import type { NetworkName, WalletError } from './types.js';

export const PROTOCOL = 'stellar-wallet-popup';
export const PROTOCOL_VERSION = 1;

export const SDK_NAME = '@lightsail-network/manatee-wallet-sdk';
export const SDK_VERSION = '0.2.0';

/** The wallet sites. Fixed here: a site cannot point the SDK anywhere else. */
export const WALLET_ORIGINS: Readonly<Record<NetworkName, string>> = {
  mainnet: 'https://app.manateewallet.com',
  testnet: 'https://testnet.manateewallet.com',
};

/**
 * The RPC `getOperationsStatus` asks: the one each wallet site uses itself
 * (packages/chain/src/networks.ts).
 */
export const RPC_URLS: Readonly<Record<NetworkName, string>> = {
  mainnet: 'https://rpc.lightsail.network',
  testnet: 'https://soroban-testnet.stellar.org',
};

export const NETWORKS: Readonly<Record<NetworkName, { network: string; networkPassphrase: string; label: string }>> = {
  mainnet: { network: 'PUBLIC', networkPassphrase: 'Public Global Stellar Network ; September 2015', label: 'Mainnet' },
  testnet: { network: 'TESTNET', networkPassphrase: 'Test SDF Network ; September 2015', label: 'Testnet' },
};

export const CONNECT_PATH = '/connect';
export const WINDOW_WIDTH = 420;
export const WINDOW_HEIGHT = 720;
/** No `ready` from the window within this long: the wallet is unreachable. */
export const READY_TIMEOUT_MS = 15_000;
/** How often the SDK looks whether the window was closed. */
export const CLOSED_POLL_MS = 400;
/**
 * After the window is seen closed, how long to wait for messages it sent just
 * before closing, which may still be queued behind the check.
 */
export const CLOSED_GRACE_MS = 300;
/** How long one request to the RPC may take. */
export const RPC_TIMEOUT_MS = 15_000;
/** The submitOperations records the SDK keeps per wallet site: past this many, those with a final status go; none older than this. */
export const MAX_OPERATIONS = 50;
export const OPERATIONS_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** The most hashes one submitOperations request may hand over: its envelope and the ones it replaced. */
export const MAX_HASHES = 16;
/** getTransactions, looking for the transaction that used an authorization: pages of this many, at most this many pages. */
export const TRANSACTIONS_PAGE = 200;
export const TRANSACTIONS_PAGES = 10;

export type Method = 'getAddress' | 'signAuthEntry' | 'submitOperations';

export interface RequestMessage {
  protocol: typeof PROTOCOL;
  type: 'request';
  v: typeof PROTOCOL_VERSION;
  id: string;
  method: Method;
  params: Record<string, unknown>;
  sdk: { name: string; version: string };
}

/** For a submitOperations request: the envelope handed over in `signed` is kept, and the wallet may send it. */
export interface AckMessage {
  protocol: typeof PROTOCOL;
  type: 'ack';
  id: string;
  txHash: string;
}

export interface CancelMessage {
  protocol: typeof PROTOCOL;
  type: 'cancel';
  id: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A message of this protocol, or null for anything else. Only the tag and the type are checked here. */
export function protocolMessage(data: unknown): (Record<string, unknown> & { type: string }) | null {
  if (!isRecord(data) || data.protocol !== PROTOCOL || typeof data.type !== 'string') return null;
  return data as Record<string, unknown> & { type: string };
}

const STRKEY = /^[GC][A-Z2-7]{55}$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const HASH = /^[0-9a-f]{64}$/;

export const isAddress = (value: unknown): value is string => typeof value === 'string' && STRKEY.test(value);
export const isBase64 = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && BASE64.test(value);
export const isHash = (value: unknown): value is string => typeof value === 'string' && HASH.test(value);
/** A ledger sequence number: a whole number above zero. */
export const isLedger = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 0xffffffff;
/** A submitOperations requestId: a string of 1 to 128 characters. */
export const isRequestId = (value: unknown): value is string => typeof value === 'string' && value.length >= 1 && value.length <= 128;

const word = (bytes: Uint8Array, at: number): number => ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;

/**
 * The bytes that identify an authorization inside any envelope that carries
 * it, as a binary string: the credentials' ScAddress, the nonce (8 bytes) and
 * the expiration ledger (4 bytes, big-endian), as they follow one another in
 * the entry's XDR. Taken from `nonceKey`, the base64 XDR of the nonce entry's
 * LedgerKey: CONTRACT_DATA (6), the ScAddress (36 bytes for a contract, 40
 * for an account), the key ScVal LEDGER_KEY_NONCE (21) and its nonce, then
 * the durability, TEMPORARY. Null for a key of any other shape.
 */
export function authorizationPattern(nonceKey: string, expirationLedger: number): string | null {
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(globalThis.atob(nonceKey), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  // 1 for a contract (its hash follows), 0 for an account (an ed25519 key, type 0, follows).
  const address = bytes.length === 56 ? 36 : bytes.length === 60 ? 40 : 0;
  if (address === 0 || word(bytes, 0) !== 6) return null;
  if (address === 36 ? word(bytes, 4) !== 1 : word(bytes, 4) !== 0 || word(bytes, 8) !== 0) return null;
  if (word(bytes, 4 + address) !== 21 || word(bytes, 16 + address) !== 0) return null;
  const pattern = [...bytes.subarray(4, 4 + address), ...bytes.subarray(8 + address, 16 + address)];
  pattern.push((expirationLedger >>> 24) & 255, (expirationLedger >>> 16) & 255, (expirationLedger >>> 8) & 255, expirationLedger & 255);
  return String.fromCharCode(...pattern);
}

/** The wallet's error as sent, keeping only the known fields; null when it is not an error. */
export function walletError(value: unknown): WalletError | null {
  if (!isRecord(value) || !Number.isInteger(value.code) || typeof value.message !== 'string') return null;
  const error: WalletError = { code: value.code as number, message: value.message };
  if (value.ext !== undefined) {
    if (!Array.isArray(value.ext) || !value.ext.every((e) => typeof e === 'string')) return null;
    error.ext = value.ext as string[];
  }
  if (value.reason !== undefined) {
    if (typeof value.reason !== 'string') return null;
    error.reason = value.reason;
  }
  return error;
}

/** A random hex string, for request ids and window names. */
export function randomId(bytes = 16): string {
  const buf = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

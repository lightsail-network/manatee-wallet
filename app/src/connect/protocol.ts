// The popup protocol between a site and the wallet's authorisation page
// (/connect): plain JSON messages with protocol "stellar-wallet-popup".
//
//   popup → site   ready     { versions, wallet }                     to "*"
//   site → popup   request   { v, id, method, params, sdk }
//   popup → site   event     { id, event: "signed", data }            to the site's origin (submitOperations)
//   site → popup   ack       { id, txHash }                           (submitOperations)
//   popup → site   response  { id, result } or { id, error }          to the site's origin
//   site → popup   cancel    { id }
//   popup → site   closing   {}                                       to the site's origin
//
// This module only reads and writes messages; it holds no state. Errors use
// SEP-43's codes (-1 to -4) plus -5 (not supported), and a stable `reason`.
// The page takes getAddress (answered with the wallet's address alone),
// signAuthEntry and submitOperations; any other method is refused at once (-5).
// submitOperations is answered with the request's requestId (`opts.requestId`)
// as soon as the network takes the transaction. The site never gets the
// envelope: before each one goes out it is told where to find the outcome
// (the hashes, the ledgers, the account's authorisation), and acknowledges
// that, so it can always look the outcome up.

import type { NetworkId } from '../config/networks';

export const PROTOCOL = 'stellar-wallet-popup';
/** Protocol versions this page speaks. */
export const VERSIONS: readonly number[] = [1];
export const WALLET = { name: 'Manatee Wallet', rdns: 'com.manateewallet', version: '1' } as const;

/** The longest request id taken. */
const MAX_ID = 128;

export type ErrorCode = -1 | -2 | -3 | -4 | -5;

/** Stable tokens for programs; never translated. */
export type Reason =
  | 'user-rejected'
  | 'unsupported-method'
  | 'unsupported-option'
  | 'network-mismatch'
  | 'address-mismatch'
  | 'invalid-xdr'
  | 'invalid-transaction'
  | 'foreign-authorization'
  | 'forbidden-invocation'
  | 'expiry-too-long'
  | 'expired'
  | 'fee-limit'
  | 'simulation-failed'
  | 'rpc-unavailable'
  | 'submission-failed'
  | 'account-not-ready'
  | 'insufficient-fee-balance'
  | 'timeout'
  | 'site-unreachable'
  | 'internal-error';

export interface ProtocolError {
  readonly code: ErrorCode;
  readonly message: string;
  readonly ext?: readonly string[];
  readonly reason: Reason;
}

/** The code each reason goes with. */
export const CODES: Readonly<Record<Reason, ErrorCode>> = {
  'user-rejected': -4,
  'unsupported-method': -5,
  'unsupported-option': -5,
  'network-mismatch': -3,
  'address-mismatch': -3,
  'invalid-xdr': -3,
  'invalid-transaction': -3,
  'foreign-authorization': -3,
  'forbidden-invocation': -3,
  'expiry-too-long': -3,
  expired: -3,
  'fee-limit': -3,
  'simulation-failed': -3,
  'rpc-unavailable': -2,
  'submission-failed': -2,
  'account-not-ready': -1,
  'insufficient-fee-balance': -1,
  timeout: -1,
  'site-unreachable': -1,
  'internal-error': -1,
};

const MESSAGES: Record<Reason, string> = {
  'user-rejected': 'The request was rejected.',
  'unsupported-method': 'Manatee Wallet does not support this method.',
  'unsupported-option': 'Manatee Wallet does not support this option.',
  'network-mismatch': 'The request is for another network.',
  'address-mismatch': 'The request is for another wallet than the one on this device.',
  'invalid-xdr': 'The XDR could not be read.',
  'invalid-transaction': 'The transaction is not one Manatee Wallet takes.',
  'foreign-authorization': 'The call needs an authorisation other than the wallet’s.',
  'forbidden-invocation': 'The call touches the wallet itself or a contract it relies on.',
  'expiry-too-long': 'The authorisation would stay valid longer than the wallet allows.',
  expired: 'The request has expired.',
  'fee-limit': 'The fee would be over the wallet’s limit.',
  'simulation-failed': 'The call would fail.',
  'rpc-unavailable': 'The network could not be reached.',
  'submission-failed': 'The network refused the transaction. Nothing happened.',
  'account-not-ready': 'The wallet is not set up yet.',
  'insufficient-fee-balance': 'The wallet’s fee balance is too low.',
  timeout: 'The request was not confirmed in time.',
  'site-unreachable': 'The site did not answer, so nothing was sent.',
  'internal-error': 'Something went wrong in the wallet.',
};

export function protocolError(reason: Reason, ext?: readonly string[], message?: string): ProtocolError {
  return { code: CODES[reason], message: message ?? MESSAGES[reason], reason, ...(ext && ext.length > 0 ? { ext: [...ext] } : {}) };
}

// ---------- Requests ----------

export interface SigningOptions {
  readonly networkPassphrase: string | null;
  readonly address: string | null;
}

/** submitOperations' options beside the signing ones: the site's `requestId` for the request, and the transaction's memo and preconditions (base64 XDR, read later). */
export interface OperationsOptions {
  readonly requestId: string;
  readonly memo: unknown;
  readonly preconditions: unknown;
}

export type Request =
  | { readonly id: string; readonly method: 'getAddress' }
  /** The operations (base64 XDR, read later); the wallet builds, signs and sends the transaction, and answers `opts.requestId` once the network takes it. */
  | { readonly id: string; readonly method: 'submitOperations'; readonly operations: unknown; readonly opts: SigningOptions & OperationsOptions }
  | { readonly id: string; readonly method: 'signAuthEntry'; readonly authEntry: unknown; readonly opts: SigningOptions }
  /** A request answered at once, before anything is shown. */
  | { readonly id: string; readonly method: 'refused'; readonly error: ProtocolError };

export type Incoming =
  | { readonly type: 'request'; readonly request: Request }
  | { readonly type: 'cancel'; readonly id: string }
  /** The site holds the envelope with this hash: it may go out. */
  | { readonly type: 'ack'; readonly id: string; readonly txHash: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID;
const HASH = /^[0-9a-f]{64}$/;

/**
 * A message from the site, or null for anything that is not one of ours
 * (ignored). A request with an id is always answerable: what this page does
 * not take comes back as `refused`, with its error.
 */
export function readIncoming(data: unknown): Incoming | null {
  if (!isObject(data) || data['protocol'] !== PROTOCOL) return null;
  if (data['type'] === 'cancel') return isId(data['id']) ? { type: 'cancel', id: data['id'] } : null;
  if (data['type'] === 'ack') return isId(data['id']) && typeof data['txHash'] === 'string' && HASH.test(data['txHash']) ? { type: 'ack', id: data['id'], txHash: data['txHash'] } : null;
  if (data['type'] !== 'request' || !isId(data['id'])) return null;
  const id = data['id'];
  const refused = (error: ProtocolError): Incoming => ({ type: 'request', request: { id, method: 'refused', error } });
  if (typeof data['v'] !== 'number' || !VERSIONS.includes(data['v'])) return refused(protocolError('unsupported-option', undefined, `Protocol version ${String(data['v'])} is not supported; use one of ${VERSIONS.join(', ')}.`));
  const method = data['method'];
  const params = data['params'] === undefined ? {} : data['params'];
  if (!isObject(params)) return refused(protocolError('invalid-xdr', undefined, 'params must be an object.'));
  switch (method) {
    case 'getAddress':
      return { type: 'request', request: { id, method } };
    case 'signAuthEntry': {
      const opts = readOptions(params['opts']);
      if ('error' in opts) return refused(opts.error);
      return { type: 'request', request: { id, method, authEntry: params['authEntry'], opts } };
    }
    case 'submitOperations': {
      const opts = readOptions(params['opts']);
      if ('error' in opts) return refused(opts.error);
      const o = isObject(params['opts']) ? params['opts'] : {};
      // The site looks the outcome up by its requestId: the SDK always sends one (the site's, or its own), it must keep it first.
      if (!isId(o['requestId'])) return refused(protocolError('invalid-transaction', undefined, `opts.requestId must be a string of 1 to ${MAX_ID} characters.`));
      return { type: 'request', request: { id, method, operations: params['operations'], opts: { ...opts, requestId: o['requestId'], memo: o['memo'], preconditions: o['preconditions'] } } };
    }
    default:
      return refused(protocolError('unsupported-method', undefined, typeof method === 'string' && method.length <= 64 ? `Manatee Wallet does not support ${method}.` : undefined));
  }
}

function readOptions(value: unknown): SigningOptions | { error: ProtocolError } {
  if (value === undefined) return { networkPassphrase: null, address: null };
  if (!isObject(value)) return { error: protocolError('invalid-xdr', undefined, 'opts must be an object.') };
  const passphrase = value['networkPassphrase'];
  const address = value['address'];
  if (passphrase !== undefined && typeof passphrase !== 'string') return { error: protocolError('network-mismatch') };
  if (address !== undefined && typeof address !== 'string') return { error: protocolError('address-mismatch') };
  return { networkPassphrase: passphrase ?? null, address: address ?? null };
}

// ---------- Messages to the site ----------

/**
 * The `signed` event's data (submitOperations), never with the envelope:
 * where the outcome is to be found, which the site keeps before it
 * acknowledges. Every hash that may be the one applied (the envelope's own
 * first, then those it replaced); the ledgers it can be in
 * (`firstLedger <= L < maxLedger`); and the account's signed authorisation in
 * it, absent when the call needs only the fee: its nonce entry's `LedgerKey`
 * (base64), its last ledger (`L <= expirationLedger`), and the last ledger at
 * which an absent nonce entry proves it was never used
 * (`conclusiveUntilLedger`).
 */
export interface HandOver {
  readonly txHash: string;
  readonly hashes: readonly string[];
  readonly firstLedger: number;
  readonly maxLedger: number;
  readonly authorization?: { readonly nonceKey: string; readonly expirationLedger: number; readonly conclusiveUntilLedger: number };
}

export type Outgoing =
  | { protocol: typeof PROTOCOL; type: 'ready'; versions: number[]; wallet: { name: string; rdns: string; version: string } }
  | { protocol: typeof PROTOCOL; type: 'event'; id: string; event: 'signed'; data: HandOver }
  | { protocol: typeof PROTOCOL; type: 'response'; id: string; result: Record<string, unknown> }
  | { protocol: typeof PROTOCOL; type: 'response'; id: string; error: ProtocolError }
  | { protocol: typeof PROTOCOL; type: 'closing' };

/** The answer to the request: a result or an error. */
export type Answer = { readonly result: Record<string, unknown> } | { readonly error: ProtocolError };

export const readyMessage = (): Outgoing => ({ protocol: PROTOCOL, type: 'ready', versions: [...VERSIONS], wallet: { ...WALLET } });

// ---------- Who may ask ----------

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Whether a site's origin (as the browser reports it) may send requests:
 * https anywhere; plain http only from this machine, and only off mainnet.
 * The opaque origin "null" (sandboxed frames, file:, data:) never.
 */
export function originAllowed(origin: string, network: NetworkId): boolean {
  if (origin === 'null') return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin || url.hostname === '') return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && network !== 'mainnet' && LOCAL_HOSTS.has(url.hostname);
}

/** The origin in three parts for display: scheme with any subdomains, the last two labels (in bold), and the port. */
export function originParts(origin: string): { lead: string; domain: string; port: string } {
  const url = new URL(origin);
  const host = url.hostname;
  const ip = /^[\d.]+$/.test(host) || host.startsWith('[');
  const labels = host.split('.');
  const cut = ip || labels.length <= 2 ? 0 : labels.length - 2;
  const sub = labels.slice(0, cut).join('.');
  return { lead: `${url.protocol}//${sub ? `${sub}.` : ''}`, domain: cut === 0 ? host : labels.slice(cut).join('.'), port: url.port ? `:${url.port}` : '' };
}

/** The site as named in sentences: its host and port, without the scheme. */
export function siteName(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

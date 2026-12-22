/**
 * A small Stellar RPC client over `fetch` (JSON-RPC 2.0). No Horizon.
 *
 * Two errors, and only two:
 * - `NetworkError`: the network could not be reached or did not answer
 *   sensibly (timeout, HTTP error, not JSON, wrong shape). Retrying may help.
 * - `RpcError`: the server answered with a JSON-RPC error object.
 */

export class NetworkError extends Error {
  readonly kind = 'network' as const;
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'NetworkError';
  }
}

export class RpcError extends Error {
  readonly kind = 'rpc' as const;
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data: unknown) {
    super(`RPC error ${code}: ${message}`);
    this.name = 'RpcError';
    this.code = code;
    this.data = data;
  }
}

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export interface RpcOptions {
  readonly url: string;
  /** Per request. Default 15 s. */
  readonly timeoutMs?: number;
  /** Default `globalThis.fetch`. */
  readonly fetch?: FetchLike;
}

/**
 * Posts `body` as JSON and gives the answer whole, whatever its status.
 * Throws `NetworkError`, which begins with `what`, when none comes, and the
 * signal's own reason (an `AbortError` by default) once `signal` is aborted.
 */
export async function postJson(
  url: string,
  body: unknown,
  options: {
    readonly what: string;
    /** Default 15 s. */
    readonly timeoutMs?: number | undefined;
    /** Default `globalThis.fetch`. */
    readonly fetch?: FetchLike | undefined;
    readonly signal?: AbortSignal | undefined;
  },
): Promise<{ readonly ok: boolean; readonly status: number; readonly text: string }> {
  const { what, timeoutMs = 15_000, signal } = options;
  signal?.throwIfAborted();
  // Browsers require fetch to be called on the global object ("Illegal invocation" otherwise).
  const fetchFn: FetchLike = options.fetch ?? ((to, init) => globalThis.fetch(to, init));
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, timeoutMs);
  signal?.addEventListener('abort', abort);
  try {
    const response = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    return { ok: response.ok, status: response.status, text: await response.text() };
  } catch (e) {
    signal?.throwIfAborted();
    throw new NetworkError(controller.signal.aborted ? `${what}: no answer within ${timeoutMs} ms` : `${what}: ${String(e)}`, { cause: e });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

// ------------------------------------------------------------------ responses (the fields we use)

export interface LatestLedger {
  readonly id: string;
  readonly protocolVersion: number;
  readonly sequence: number;
}

export interface LedgerEntryResult {
  /** Base64 `LedgerKey`. */
  readonly key: string;
  /** Base64 `LedgerEntryData`. */
  readonly xdr: string;
  readonly lastModifiedLedgerSeq: number;
  readonly liveUntilLedgerSeq?: number;
}

export interface GetLedgerEntriesResult {
  readonly entries: readonly LedgerEntryResult[] | null;
  readonly latestLedger: number;
}

export interface SimulateResult {
  readonly latestLedger: number;
  readonly minResourceFee?: string;
  /** Base64 `SorobanTransactionData`. */
  readonly transactionData?: string;
  readonly results?: readonly { readonly auth: readonly string[]; readonly xdr: string }[];
  readonly error?: string;
  /** Base64 `DiagnosticEvent`s. */
  readonly events?: readonly string[];
  readonly restorePreamble?: { readonly minResourceFee: string; readonly transactionData: string };
}

export interface SendResult {
  /** Only checked to be a string: an RPC may answer one not listed here, which is no refusal. */
  readonly status: 'PENDING' | 'DUPLICATE' | 'TRY_AGAIN_LATER' | 'ERROR';
  readonly hash: string;
  readonly latestLedger: number;
  /** Base64 `TransactionResult`, with `ERROR`. */
  readonly errorResultXdr?: string;
  readonly diagnosticEventsXdr?: readonly string[];
}

export interface GetTransactionResult {
  readonly status: 'SUCCESS' | 'FAILED' | 'NOT_FOUND';
  readonly latestLedger: number;
  /** The oldest ledger the RPC still keeps transactions of. */
  readonly oldestLedger: number;
  readonly ledger?: number;
  readonly envelopeXdr?: string;
  readonly resultXdr?: string;
  readonly resultMetaXdr?: string;
  readonly diagnosticEventsXdr?: readonly string[];
}

export interface FeeDistribution {
  readonly p50: string;
  readonly p70: string;
  readonly p90: string;
  readonly max: string;
}

export interface FeeStats {
  /** Inclusion fees per operation of recent Soroban transactions. */
  readonly sorobanInclusionFee: FeeDistribution;
  /** Inclusion fees per operation of recent classic transactions. */
  readonly inclusionFee: FeeDistribution;
  readonly latestLedger: number;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isLedger = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 0xffffffff;

export class RpcClient {
  readonly url: string;
  private readonly timeoutMs: number | undefined;
  private readonly fetchFn: FetchLike | undefined;
  private nextId = 1;

  constructor(options: RpcOptions) {
    this.url = options.url;
    if (options.fetch === undefined && typeof globalThis.fetch !== 'function') throw new Error('no fetch available');
    this.timeoutMs = options.timeoutMs;
    this.fetchFn = options.fetch;
  }

  /** One JSON-RPC call. Throws `NetworkError` or `RpcError`. */
  async call<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    const request = { jsonrpc: '2.0', id: this.nextId++, method, ...(params ? { params } : {}) };
    const { ok, status, text } = await postJson(this.url, request, { what: method, timeoutMs: this.timeoutMs, fetch: this.fetchFn });
    if (!ok && !text.trim().startsWith('{')) throw new NetworkError(`${method}: HTTP ${status}`);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch (e) {
      throw new NetworkError(`${method}: the answer is not JSON`, { cause: e });
    }
    if (!isObject(body)) throw new NetworkError(`${method}: the answer is not a JSON-RPC object`);
    if (isObject(body['error'])) {
      const err = body['error'];
      throw new RpcError(
        typeof err['code'] === 'number' ? err['code'] : 0,
        typeof err['message'] === 'string' ? err['message'] : 'unknown error',
        err['data'],
      );
    }
    if (!('result' in body)) throw new NetworkError(`${method}: the answer has no result`);
    return body['result'] as T;
  }

  private async checked<T>(method: string, params: Record<string, unknown> | undefined, ok: (r: unknown) => boolean) {
    const r = await this.call<unknown>(method, params);
    if (!ok(r)) throw new NetworkError(`${method}: unexpected answer`);
    return r as T;
  }

  getLatestLedger(): Promise<LatestLedger> {
    return this.checked('getLatestLedger', undefined, (r) => isObject(r) && isLedger(r['sequence']));
  }

  getNetwork(): Promise<{ passphrase: string; protocolVersion: number; friendbotUrl?: string }> {
    return this.checked('getNetwork', undefined, (r) => isObject(r) && typeof r['passphrase'] === 'string');
  }

  /** `keys`: base64 `LedgerKey`s, at most 200. */
  getLedgerEntries(keys: readonly string[]): Promise<GetLedgerEntriesResult> {
    return this.checked(
      'getLedgerEntries',
      { keys },
      (r) => isObject(r) && isLedger(r['latestLedger']) && (r['entries'] === null || r['entries'] === undefined || Array.isArray(r['entries'])),
    );
  }

  /** `transaction`: base64 envelope. */
  simulateTransaction(
    transaction: string,
    options: { authMode?: 'enforce' | 'record' | 'record_allow_nonroot' } = {},
  ): Promise<SimulateResult> {
    return this.checked(
      'simulateTransaction',
      { transaction, ...(options.authMode ? { authMode: options.authMode } : {}) },
      (r) => isObject(r) && isLedger(r['latestLedger']),
    );
  }

  sendTransaction(transaction: string): Promise<SendResult> {
    return this.checked('sendTransaction', { transaction }, (r) => isObject(r) && typeof r['status'] === 'string' && typeof r['hash'] === 'string');
  }

  getTransaction(hash: string): Promise<GetTransactionResult> {
    return this.checked(
      'getTransaction',
      { hash },
      (r) =>
        isObject(r) &&
        (r['status'] === 'SUCCESS' || r['status'] === 'FAILED' || r['status'] === 'NOT_FOUND') &&
        isLedger(r['latestLedger']) &&
        isLedger(r['oldestLedger']) &&
        r['oldestLedger'] <= r['latestLedger'],
    );
  }

  getFeeStats(): Promise<FeeStats> {
    const distribution = (d: unknown) => isObject(d) && ['p50', 'p70', 'p90', 'max'].every((k) => typeof d[k] === 'string' && /^\d{1,19}$/.test(d[k] as string));
    return this.checked('getFeeStats', undefined, (r) => isObject(r) && distribution(r['sorobanInclusionFee']) && distribution(r['inclusionFee']));
  }
}

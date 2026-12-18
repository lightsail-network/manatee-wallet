import { errors, sdkError } from './errors.js';
import { operationsStatus } from './status.js';
import {
  isAddress,
  isBase64,
  isHash,
  isLedger,
  isRequestId,
  isRecord,
  MAX_HASHES,
  type Method,
  NETWORKS,
  randomId,
  RPC_URLS,
  WALLET_ORIGINS,
} from './protocol.js';
import { type Handover, HANDED_OVER, type Outcome, Session } from './session.js';
import {
  type Authorization,
  forgetOperations,
  keepOperations,
  type OperationsRecord,
  readAuthorization,
  recall,
  recallOperations,
  remember,
  sameAuthorization,
  settleOperations,
} from './storage.js';
import type {
  Answer,
  CallOptions,
  GetAddressResult,
  GetNetworkResult,
  ManateeWalletOptions,
  NetworkName,
  OperationsStatus,
  PendingWindow,
  SignAuthEntryResult,
  SignMessageResult,
  SignOptions,
  SignTransactionOptions,
  SignTransactionResult,
  SubmitOperationsOptions,
  SubmitOperationsResult,
  WalletError,
} from './types.js';

/** The origin of a wallet running on this machine: http://localhost or http://127.0.0.1, any port. */
function developmentOrigin(walletUrl: string): string {
  let url: URL;
  try {
    url = new URL(walletUrl);
  } catch {
    throw new TypeError(`walletUrl is not a URL: ${walletUrl}`);
  }
  const local = url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  if (!local || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new TypeError('walletUrl can only be http://localhost:<port> or http://127.0.0.1:<port>, for working on the wallet itself');
  }
  return url.origin;
}

/** The RPC for getOperationsStatus: https, or http on this machine. */
function rpcEndpoint(rpcUrl: string): string {
  let url: URL;
  try {
    url = new URL(rpcUrl);
  } catch {
    throw new TypeError(`rpcUrl is not a URL: ${rpcUrl}`);
  }
  const local = url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  if ((url.protocol !== 'https:' && !local) || url.username || url.password) {
    throw new TypeError('rpcUrl can only be an https: URL, or http://localhost or http://127.0.0.1 on any port');
  }
  return url.href;
}

type HandedOver = { hashes: string[]; firstLedger: number; maxLedger: number; authorization?: Authorization };

/**
 * What the wallet hands over in `signed` for submitOperations, as kept; null
 * when it cannot be read. There is no envelope in it; a `signedTxXdr` is
 * ignored, and never kept.
 */
function handedOver(data: Record<string, unknown>): HandedOver | null {
  const { txHash, hashes, firstLedger, maxLedger, authorization } = data;
  if (!isHash(txHash) || !Array.isArray(hashes) || hashes.length === 0 || hashes.length > MAX_HASHES) return null;
  if (!hashes.every(isHash) || !hashes.includes(txHash)) return null;
  if (!isLedger(firstLedger) || !isLedger(maxLedger) || firstLedger >= maxLedger) return null;
  const handed: HandedOver = { hashes: [...hashes], firstLedger, maxLedger };
  if (authorization !== undefined) {
    const auth = readAuthorization(authorization);
    if (!auth) return null;
    handed.authorization = auth;
  }
  return handed;
}

/**
 * Whether a rebuilt envelope's hand-over may replace what the request kept:
 * it keeps every hash kept before, and the same authorization when it had one.
 */
function keepsAll(before: OperationsRecord, now: HandedOver): boolean {
  if (!before.hashes.every((h) => now.hashes.includes(h))) return false;
  if (before.authorization && (!now.authorization || !sameAuthorization(before.authorization, now.authorization))) return false;
  return true;
}

const fail = <T>(error: WalletError): Promise<Answer<T>> => Promise.resolve({ error } as Answer<T>);

/**
 * A request the SDK turns down itself, before sending anything. Made on a
 * prepared window, it ends that window: closed, and the wallet free again.
 */
function refuse<T extends { error?: WalletError | undefined }>(through: Session | null | 'busy', error: WalletError): Promise<T> {
  if (through instanceof Session) through.refuse();
  return Promise.resolve({ error } as T);
}

/** Which window a request goes through: a new one, or one opened by prepare(). */
type Through = Session | null;

export class ManateeWallet {
  readonly network: NetworkName;
  /** The wallet's site, where its /connect window is opened. */
  readonly walletOrigin: string;
  private active: Session | null = null;
  /** Null for a wallet on this machine given without an rpcUrl. */
  private readonly rpcUrl: string | null;

  constructor(options: ManateeWalletOptions) {
    if (!options || (options.network !== 'mainnet' && options.network !== 'testnet')) {
      throw new TypeError('network must be "mainnet" or "testnet"');
    }
    this.network = options.network;
    this.walletOrigin = options.walletUrl === undefined ? WALLET_ORIGINS[options.network] : developmentOrigin(options.walletUrl);
    if (options.rpcUrl !== undefined) this.rpcUrl = rpcEndpoint(options.rpcUrl);
    else this.rpcUrl = options.walletUrl === undefined ? RPC_URLS[options.network] : null;
  }

  /**
   * Opens the wallet window now, in the click, for a site that has to do
   * something asynchronous before it knows what to ask. Make the request on the
   * returned object; the window waits for it.
   */
  prepare(): PendingWindow {
    let session: Session | null = null;
    let busy = false;
    if (this.active) busy = true;
    else session = this.openSession();
    const through = (): Through | 'busy' => (busy ? 'busy' : session && !session.isUsed ? session : null);
    return {
      getAddress: (opts) => this.getAddressThrough(through(), opts),
      // signTransaction and signMessage are always answered here (-5): they end
      // the window like any request turned down before sending.
      signTransaction: (xdr, opts) => {
        const prepared = through();
        if (prepared instanceof Session) prepared.refuse();
        return this.signTransaction(xdr, opts);
      },
      signAuthEntry: (entry, opts) => this.signAuthEntryThrough(through(), entry, opts),
      signMessage: (message, opts) => {
        const prepared = through();
        if (prepared instanceof Session) prepared.refuse();
        return this.signMessage(message, opts);
      },
      getNetwork: () => this.getNetwork(),
      submitOperations: (operations, opts) => this.submitOperationsThrough(through(), operations, opts),
      // Answered here, from the site's records and the RPC: the window is left as it is.
      getOperationsStatus: (requestId, opts) => this.getOperationsStatus(requestId, opts),
      close: () => {
        if (session && !session.isUsed) session.close();
      },
    };
  }

  /**
   * The connected account. The first call opens the wallet; the answer is
   * remembered on this site, so later calls return at once until disconnect().
   */
  getAddress(opts?: CallOptions): Promise<Answer<GetAddressResult>> {
    if (opts?.signal?.aborted) return fail(errors.aborted());
    const known = recall(this.walletOrigin);
    if (known) return Promise.resolve(known);
    return this.getAddressThrough(null, opts);
  }

  /**
   * Not offered for a contract account, as SEP-43 says: always answers -5,
   * without a window. Use submitOperations, or signAuthEntry when the site
   * sends the transaction itself.
   */
  signTransaction(_xdr: string, _opts?: SignTransactionOptions): Promise<Answer<SignTransactionResult>> {
    return fail(errors.unsupportedMethod('Manatee Wallet doesn’t sign transactions. Use submitOperations.'));
  }

  /**
   * Signs one authorization: `authEntry` is the base64 HashIdPreimage of the
   * entry, with its expiration already set. For a contract account the answer
   * is the signature ScVal to put in the entry's credentials.
   */
  signAuthEntry(authEntry: string, opts?: SignOptions): Promise<Answer<SignAuthEntryResult>> {
    return this.signAuthEntryThrough(null, authEntry, opts);
  }

  /** Not available for a contract account yet: always answers -5. */
  signMessage(_message: string, _opts?: SignOptions): Promise<Answer<SignMessageResult>> {
    return fail(errors.unsupportedMethod('Manatee Wallet cannot sign messages yet: a contract account has no message signature.'));
  }

  /** Answered here: each wallet site serves one network. */
  getNetwork(): Promise<Answer<GetNetworkResult>> {
    const { network, networkPassphrase } = NETWORKS[this.network];
    return Promise.resolve({ network, networkPassphrase });
  }

  /**
   * From the SEP-43 pull request. Hands the wallet operations
   * (base64 XDR of each `Operation`); it builds the transaction, signs it and
   * sends it, and answers with a `requestId` as soon as the network has taken it.
   * Before each envelope goes out the SDK keeps its hashes, its ledgers and
   * the account's authorization on this site, so `getOperationsStatus` can
   * tell the outcome. The site never gets the signed transaction.
   */
  submitOperations(operations: string[], opts?: SubmitOperationsOptions): Promise<Answer<SubmitOperationsResult>> {
    return this.submitOperationsThrough(null, operations, opts);
  }

  /**
   * From the SEP-43 pull request. The outcome of a submitOperations
   * `requestId`, from the records kept on this site and the RPC. Never opens a window.
   */
  async getOperationsStatus(requestId: string, opts?: CallOptions): Promise<Answer<OperationsStatus>> {
    if (opts?.signal?.aborted) return { error: errors.aborted() };
    if (!isRequestId(requestId)) return { error: errors.invalidOption('The requestId must be a string of 1 to 128 characters.') };
    const record = recallOperations(this.walletOrigin, requestId);
    if (!record) return { error: errors.unknownRequestId() };
    if (record.status === 'success' || record.status === 'failed') {
      return record.txHash === undefined ? { status: record.status } : { status: record.status, txHash: record.txHash };
    }
    if (this.rpcUrl === null) return { error: errors.invalidOption('With walletUrl, pass rpcUrl too: the RPC that wallet uses.') };
    const answer = await operationsStatus(this.rpcUrl, record, opts?.signal);
    // Final: kept in the record it was learnt from, and answered from there from now on.
    if (!answer.error && answer.status !== 'pending') settleOperations(this.walletOrigin, requestId, record, answer.status, answer.txHash);
    return answer;
  }

  /** Forgets the connected address on this site. The wallet keeps no record of the site. */
  disconnect(): void {
    remember(this.walletOrigin, null);
  }

  // ---------- Behind the methods ----------

  private openSession(): Session {
    const session = new Session(this.walletOrigin, () => {
      if (this.active === session) this.active = null;
    });
    this.active = session;
    session.open();
    return session;
  }

  /**
   * Sends one request, through the given window or a new one. Everything up
   * to opening the window runs synchronously, inside the caller's click.
   */
  private ask(
    through: Through | 'busy',
    method: Method,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    handover?: Handover,
  ): Promise<Outcome> {
    if (through === 'busy') return Promise.resolve({ error: errors.busy() });
    if (signal?.aborted) return refuse<Outcome>(through, errors.aborted());
    let session = through;
    if (!session) {
      if (this.active) return Promise.resolve({ error: errors.busy() });
      session = this.openSession();
    }
    return session.ask(method, params, signal, handover);
  }

  private getAddressThrough(through: Through | 'busy', opts: CallOptions | undefined): Promise<Answer<GetAddressResult>> {
    return this.ask(through, 'getAddress', {}, opts?.signal).then((outcome) => {
      if (outcome.error) return { error: outcome.error };
      const r = outcome.result;
      if (!isRecord(r) || !isAddress(r.address)) return { error: errors.violation('The wallet sent an address the SDK cannot read.') };
      // The address alone: anything else an older wallet sends with it is dropped.
      const result: GetAddressResult = { address: r.address };
      remember(this.walletOrigin, result);
      return result;
    });
  }

  /** The options to send: checked, with the network and the connected address filled in. */
  private signOptions(opts: SignOptions | undefined): { error: WalletError } | { sent: Record<string, unknown>; address: string | undefined } {
    const { label, networkPassphrase } = NETWORKS[this.network];
    const o = opts ?? {};
    for (const key of ['networkPassphrase', 'address'] as const) {
      if (o[key] !== undefined && typeof o[key] !== 'string') return { error: errors.invalidOption(`${key} must be a string.`) };
    }
    if (o.networkPassphrase !== undefined && o.networkPassphrase !== networkPassphrase) {
      const asked = Object.values(NETWORKS).find((n) => n.networkPassphrase === o.networkPassphrase)?.label ?? 'another network';
      return { error: sdkError(-3, 'network-mismatch', `The site asked for ${asked}. This is the ${label} wallet.`) };
    }
    const address = o.address ?? recall(this.walletOrigin)?.address;
    const sent: Record<string, unknown> = { networkPassphrase };
    if (address !== undefined) sent.address = address;
    return { sent, address };
  }

  /** A request the wallet turned down because it holds another account: the remembered address is stale. */
  private noted<T>(answer: Answer<T>): Answer<T> {
    if (answer.error?.reason === 'address-mismatch') remember(this.walletOrigin, null);
    return answer;
  }

  private signAuthEntryThrough(through: Through | 'busy', authEntry: string, opts: SignOptions | undefined): Promise<Answer<SignAuthEntryResult>> {
    if (!isBase64(authEntry)) return refuse(through, errors.invalidXdr('The authorization preimage must be base64 XDR.'));
    const checked = this.signOptions(opts);
    if ('error' in checked) return refuse(through, checked.error);
    const { sent, address } = checked;
    return this.ask(through, 'signAuthEntry', { authEntry, opts: sent }, opts?.signal).then((outcome) => {
      if (outcome.error) return this.noted<SignAuthEntryResult>({ error: outcome.error });
      const r = outcome.result;
      if (!isRecord(r) || !isBase64(r.signedAuthEntry) || !isAddress(r.signerAddress)) {
        return { error: errors.violation('The wallet sent a signature the SDK cannot read.') };
      }
      if (address !== undefined && r.signerAddress !== address) return { error: errors.violation('The wallet signed as another account.') };
      return { signedAuthEntry: r.signedAuthEntry, signerAddress: r.signerAddress };
    });
  }

  private submitOperationsThrough(through: Through | 'busy', operations: string[], opts: SubmitOperationsOptions | undefined): Promise<Answer<SubmitOperationsResult>> {
    if (!Array.isArray(operations) || operations.length === 0 || !operations.every(isBase64)) {
      return refuse(through, errors.invalidXdr('The operations must be a list of base64 XDR, one or more.'));
    }
    const checked = this.signOptions(opts);
    if ('error' in checked) return refuse(through, checked.error);
    const { sent } = checked;
    for (const key of ['memo', 'preconditions'] as const) {
      const value = opts?.[key];
      if (value === undefined) continue;
      if (typeof value !== 'string') return refuse(through, errors.invalidOption(`${key} must be a string.`));
      if (!isBase64(value)) return refuse(through, errors.invalidXdr(`${key} must be base64 XDR.`));
      sent[key] = value;
    }
    const given = opts?.requestId;
    if (given !== undefined && !isRequestId(given)) return refuse(through, errors.invalidOption('requestId must be a string of 1 to 128 characters.'));
    // The site's own requestId may come again after a lost answer: refused, so the same operations are not sent twice.
    if (given !== undefined && recallOperations(this.walletOrigin, given)) return refuse(through, errors.duplicateRequestId());
    const requestId = given ?? randomId(16);
    sent.requestId = requestId;

    /** What this request kept last; null until its first envelope is handed over. */
    let own: OperationsRecord | null = null;
    const handover: Handover = {
      keep: (data) => {
        const handed = handedOver(data);
        if (!handed) return false;
        // A rebuilt envelope replaces this request's own record, and only when it drops nothing of it.
        if (own && !keepsAll(own, handed)) return false;
        const record: OperationsRecord = { ...handed, createdAt: own?.createdAt ?? Date.now() };
        // Not durably kept: no ack, and the wallet sends nothing.
        if (!keepOperations(this.walletOrigin, requestId, record, own)) return false;
        own = record;
        return true;
      },
    };
    return this.ask(through, 'submitOperations', { operations, opts: sent }, opts?.signal, handover).then((outcome): Answer<SubmitOperationsResult> => {
      if (outcome.result === HANDED_OVER) return { requestId };
      if (outcome.error) {
        // Nothing was applied and nothing will be: the record goes.
        if (own) forgetOperations(this.walletOrigin, requestId, own);
        return this.noted<SubmitOperationsResult>({ error: outcome.error });
      }
      // Kept and acknowledged: the answer is the requestId, whatever else came with it.
      if (own) return { requestId };
      return { error: errors.violation('The wallet answered without handing the transaction over first.') };
    });
  }
}

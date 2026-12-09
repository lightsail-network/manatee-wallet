import { errors, sdkError } from './errors.js';
import { isAccount, isAddress, isBase64, isHash, isRecord, type Method, NETWORKS, WALLET_ORIGINS } from './protocol.js';
import { type Outcome, Session } from './session.js';
import { recall, remember } from './storage.js';
import type {
  Answer,
  CallOptions,
  GetAddressResult,
  GetNetworkResult,
  ManateeWalletOptions,
  NetworkName,
  PendingWindow,
  SentTransaction,
  SignAuthEntryResult,
  SignMessageResult,
  SignOptions,
  SignTransactionAnswer,
  SignTransactionOptions,
  SignTransactionResult,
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

const fail = <T>(error: WalletError): Promise<Answer<T>> => Promise.resolve({ error } as Answer<T>);

/**
 * A request the SDK turns down itself, before sending anything. Made on a
 * prepared window, it ends that window: closed, and the wallet free again.
 */
function refuse<T extends { error?: WalletError | undefined }>(through: Session | null | 'busy', error: WalletError): Promise<T> {
  if (through instanceof Session) through.refuse();
  return Promise.resolve({ error } as T);
}

/** What came with the error of a transaction sent that did not succeed; null when it cannot be read. */
function sentTransaction(r: unknown, address: string | undefined): SentTransaction | null {
  if (!isRecord(r) || !isBase64(r.signedTxXdr) || !isHash(r.txHash) || (r.status !== 'failed' && r.status !== 'unknown')) return null;
  if (r.signerAddress !== undefined && (!isAddress(r.signerAddress) || (address !== undefined && r.signerAddress !== address))) return null;
  const known: SentTransaction = { signedTxXdr: r.signedTxXdr, txHash: r.txHash, status: r.status };
  if (r.signerAddress !== undefined) known.signerAddress = r.signerAddress;
  return known;
}

/** Which window a request goes through: a new one, or one opened by prepare(). */
type Through = Session | null;

export class ManateeWallet {
  readonly network: NetworkName;
  /** The wallet's site, where its /connect window is opened. */
  readonly walletOrigin: string;
  private active: Session | null = null;

  constructor(options: ManateeWalletOptions) {
    if (!options || (options.network !== 'mainnet' && options.network !== 'testnet')) {
      throw new TypeError('network must be "mainnet" or "testnet"');
    }
    this.network = options.network;
    this.walletOrigin = options.walletUrl === undefined ? WALLET_ORIGINS[options.network] : developmentOrigin(options.walletUrl);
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
      signTransaction: (xdr, opts) => this.signTransactionThrough(through(), xdr, opts),
      signAuthEntry: (entry, opts) => this.signAuthEntryThrough(through(), entry, opts),
      // Always answered here (-5): it ends the window like any request turned down before sending.
      signMessage: (message, opts) => {
        const prepared = through();
        if (prepared instanceof Session) prepared.refuse();
        return this.signMessage(message, opts);
      },
      getNetwork: () => this.getNetwork(),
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
   * With `submit: true` the wallet sends the transaction and answers with its
   * outcome on the ledger. No `error` means it succeeded; a transaction that
   * failed on the ledger, or whose outcome is not known, comes with its error.
   */
  signTransaction(xdr: string, opts?: SignTransactionOptions): Promise<SignTransactionAnswer> {
    return this.signTransactionThrough(null, xdr, opts);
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
  private ask(through: Through | 'busy', method: Method, params: Record<string, unknown>, address: string | undefined, signal: AbortSignal | undefined): Promise<Outcome> {
    if (through === 'busy') return Promise.resolve({ error: errors.busy() });
    if (signal?.aborted) return refuse<Outcome>(through, errors.aborted());
    let session = through;
    if (!session) {
      if (this.active) return Promise.resolve({ error: errors.busy() });
      session = this.openSession();
    }
    return session.ask(method, params, address, signal);
  }

  private getAddressThrough(through: Through | 'busy', opts: CallOptions | undefined): Promise<Answer<GetAddressResult>> {
    return this.ask(through, 'getAddress', {}, undefined, opts?.signal).then((outcome) => {
      if (outcome.error) return { error: outcome.error };
      const r = outcome.result;
      if (!isRecord(r) || !isAddress(r.address) || (r.sourceAccount !== undefined && !isAccount(r.sourceAccount))) {
        return { error: errors.violation('The wallet sent an address the SDK cannot read.') };
      }
      const result: GetAddressResult = r.sourceAccount === undefined ? { address: r.address } : { address: r.address, sourceAccount: r.sourceAccount };
      remember(this.walletOrigin, result);
      return result;
    });
  }

  /** The options to send: checked, with the network and the connected address filled in. */
  private signOptions(opts: SignTransactionOptions | undefined, extra: 'transaction' | 'entry'): { error: WalletError } | { sent: Record<string, unknown>; address: string | undefined } {
    const { label, networkPassphrase } = NETWORKS[this.network];
    const o = opts ?? {};
    const keys: Array<'networkPassphrase' | 'address' | 'submitUrl'> = extra === 'transaction' ? ['networkPassphrase', 'address', 'submitUrl'] : ['networkPassphrase', 'address'];
    for (const key of keys) {
      if (o[key] !== undefined && typeof o[key] !== 'string') return { error: errors.invalidOption(`${key} must be a string.`) };
    }
    if (extra === 'transaction' && o.submit !== undefined && typeof o.submit !== 'boolean') return { error: errors.invalidOption('submit must be true or false.') };
    if (o.networkPassphrase !== undefined && o.networkPassphrase !== networkPassphrase) {
      const asked = Object.values(NETWORKS).find((n) => n.networkPassphrase === o.networkPassphrase)?.label ?? 'another network';
      return { error: sdkError(-3, 'network-mismatch', `The site asked for ${asked}. This is the ${label} wallet.`) };
    }
    const address = o.address ?? recall(this.walletOrigin)?.address;
    const sent: Record<string, unknown> = { networkPassphrase };
    if (address !== undefined) sent.address = address;
    if (extra === 'transaction') {
      if (o.submit !== undefined) sent.submit = o.submit;
      if (o.submitUrl !== undefined) sent.submitUrl = o.submitUrl;
    }
    return { sent, address };
  }

  /** A request the wallet turned down because it holds another account: the remembered address is stale. */
  private noted<T>(answer: Answer<T>): Answer<T> {
    if (answer.error?.reason === 'address-mismatch') remember(this.walletOrigin, null);
    return answer;
  }

  private signTransactionThrough(through: Through | 'busy', xdr: string, opts: SignTransactionOptions | undefined): Promise<SignTransactionAnswer> {
    if (!isBase64(xdr)) return refuse(through, errors.invalidXdr('The transaction must be base64 XDR.'));
    const checked = this.signOptions(opts, 'transaction');
    if ('error' in checked) return refuse(through, checked.error);
    const { sent, address } = checked;
    const submit = sent.submit === true;
    return this.ask(through, 'signTransaction', { xdr, opts: sent }, address, opts?.signal).then((outcome): SignTransactionAnswer => {
      if (outcome.error) {
        // Sent, and not succeeded: what is known of the transaction comes with the error.
        this.noted<SignTransactionResult>({ error: outcome.error });
        const known = submit ? sentTransaction(outcome.result, address) : null;
        return known ? { ...known, error: outcome.error } : { error: outcome.error };
      }
      const r = outcome.result;
      const bad = (what: string) => ({ error: errors.violation(what) });
      if (!isRecord(r) || !isBase64(r.signedTxXdr) || typeof r.signerAddress !== 'string') return bad('The wallet sent a transaction the SDK cannot read.');
      if (!isAddress(r.signerAddress) || (address !== undefined && r.signerAddress !== address)) return bad('The wallet signed as another account.');
      const result: SignTransactionResult = { signedTxXdr: r.signedTxXdr, signerAddress: r.signerAddress };
      if (!submit) return result;
      // Without an error, the wallet sent it and it succeeded on the ledger.
      if (r.status !== 'success' || !isHash(r.txHash)) return bad('The wallet sent an outcome the SDK cannot read.');
      result.txHash = r.txHash;
      result.status = 'success';
      return result;
    });
  }

  private signAuthEntryThrough(through: Through | 'busy', authEntry: string, opts: SignOptions | undefined): Promise<Answer<SignAuthEntryResult>> {
    if (!isBase64(authEntry)) return refuse(through, errors.invalidXdr('The authorization preimage must be base64 XDR.'));
    const checked = this.signOptions(opts, 'entry');
    if ('error' in checked) return refuse(through, checked.error);
    const { sent, address } = checked;
    return this.ask(through, 'signAuthEntry', { authEntry, opts: sent }, address, opts?.signal).then((outcome) => {
      if (outcome.error) return this.noted<SignAuthEntryResult>({ error: outcome.error });
      const r = outcome.result;
      if (!isRecord(r) || !isBase64(r.signedAuthEntry) || !isAddress(r.signerAddress)) {
        return { error: errors.violation('The wallet sent a signature the SDK cannot read.') };
      }
      if (address !== undefined && r.signerAddress !== address) return { error: errors.violation('The wallet signed as another account.') };
      return { signedAuthEntry: r.signedAuthEntry, signerAddress: r.signerAddress };
    });
  }
}

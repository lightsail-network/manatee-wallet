/** The two networks a Manatee wallet runs on, one wallet site each. */
export type NetworkName = 'mainnet' | 'testnet';

export interface ManateeWalletOptions {
  network: NetworkName;
  /**
   * Only for working on the wallet itself: the address of a wallet running on
   * this machine, `http://localhost:<port>` or `http://127.0.0.1:<port>`.
   * Nothing else is accepted. Leave it out to use the real wallet.
   */
  walletUrl?: string;
  /**
   * The RPC `getOperationsStatus` asks (`getTransaction`, `getLedgerEntries`,
   * `getTransactions`): an `https:` URL, or `http://localhost`
   * or `http://127.0.0.1` on any port. Left out, the one the wallet itself
   * uses for the network; with `walletUrl`, it has to be given.
   */
  rpcUrl?: string;
}

/**
 * Every stable `reason` the wallet or this SDK can give. `reason` is Manatee's
 * own addition to SEP-43's error: an untranslated word a program can branch on.
 */
export type ErrorReason =
  | 'user-rejected'
  | 'popup-closed'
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
  | 'busy'
  | 'rpc-unavailable'
  | 'submission-failed'
  | 'outcome-unknown'
  | 'account-not-ready'
  | 'insufficient-fee-balance'
  | 'popup-blocked'
  | 'wallet-unreachable'
  | 'timeout'
  | 'aborted'
  | 'wallet-violation'
  | 'duplicate-request-id'
  | 'unknown-request-id'
  | 'site-unreachable'
  | 'internal-error';

/** SEP-43's error, with Manatee's own `reason`. Named so it does not hide the global `Error`. */
export interface WalletError {
  /** -1 wallet or window, -2 network, -3 invalid request, -4 the person said no, -5 not supported, -6 the wallet cannot answer for this requestId (-5 and -6 from the SEP-43 pull request). */
  code: number;
  /** For people; may be translated. Do not branch on it. */
  message: string;
  /** More for people, as in SEP-43. */
  ext?: string[];
  /** For programs: a fixed word from {@link ErrorReason}. A newer wallet may send one not listed there. */
  reason?: ErrorReason | (string & {});
}

/**
 * What every method resolves to: the result, or `{ error }`. Methods never throw.
 * Either way the result's fields can be destructured; on an error they are undefined.
 */
export type Answer<T> = (T & { error?: undefined }) | ({ [K in keyof T]?: undefined } & { error: WalletError });

export interface CallOptions {
  /** Stops waiting: the SDK cancels the request and closes the window. */
  signal?: AbortSignal;
}

export interface SignOptions extends CallOptions {
  /** Must be this wallet's network; filled in when left out. */
  networkPassphrase?: string;
  /** The account to sign as; filled in with the connected address when left out. */
  address?: string;
}

/** SEP-43's options for `signTransaction`, which Manatee does not offer (`-5`). */
export interface SignTransactionOptions extends SignOptions {
  submit?: boolean;
  submitUrl?: string;
}

export interface SubmitOperationsOptions extends SignOptions {
  /** Base64 XDR of a `Memo`. */
  memo?: string;
  /** Base64 XDR of a `Preconditions`. The wallet may narrow them, never widen them. */
  preconditions?: string;
  /** Your own id for this request, 1 to 128 characters; one is made when left out. One still remembered on this site is refused. */
  requestId?: string;
}

export interface SubmitOperationsResult {
  /** Ask `getOperationsStatus` with it for the outcome. */
  requestId: string;
}

export interface OperationsStatus {
  /**
   * - `pending`: the operations may still take effect. After a failure on
   *   the ledger this can last a few minutes, until the account's
   *   authorization has expired.
   * - `success`: they took effect.
   * - `failed`: they did not take effect and never will, so it is safe to
   *   try again. With `txHash` when a transaction of the wallet's failed on
   *   the ledger.
   */
  status: 'pending' | 'success' | 'failed';
  /** Only with a final status. With `success`, the transaction that applied them, when it can be found. */
  txHash?: string;
}

export interface GetAddressResult {
  /** The account the person acts as: a contract (C...) address for a Manatee wallet. */
  address: string;
}

/** SEP-43's result for `signTransaction`. Manatee never gives one: it answers `-5`. */
export interface SignTransactionResult {
  signedTxXdr: string;
  signerAddress: string;
}

export interface SignAuthEntryResult {
  /**
   * For a contract account (C...), the base64 XDR of the ScVal to put in the
   * entry's `credentials.signature`. A G-account wallet returns the signature
   * itself, as SEP-43 says.
   */
  signedAuthEntry: string;
  signerAddress: string;
}

export interface SignMessageResult {
  signedMessage: string;
  signerAddress: string;
}

export interface GetNetworkResult {
  network: string;
  networkPassphrase: string;
}

/** The SEP-43 methods. */
export interface Sep43Methods {
  getAddress(opts?: CallOptions): Promise<Answer<GetAddressResult>>;
  /** Not offered for a contract account: Manatee always answers `-5` (`unsupported-method`), without a window. */
  signTransaction(xdr: string, opts?: SignTransactionOptions): Promise<Answer<SignTransactionResult>>;
  /** `authEntry`: the base64 XDR of the entry's HashIdPreimage (Soroban authorization), as in SEP-43. */
  signAuthEntry(authEntry: string, opts?: SignOptions): Promise<Answer<SignAuthEntryResult>>;
  signMessage(message: string, opts?: SignOptions): Promise<Answer<SignMessageResult>>;
  getNetwork(): Promise<Answer<GetNetworkResult>>;
  /**
   * From the SEP-43 pull request. `operations`: base64 XDR of each
   * `Operation`. The wallet builds the transaction, signs it and sends it, and
   * answers with a `requestId` as soon as the network has taken it.
   */
  submitOperations(operations: string[], opts?: SubmitOperationsOptions): Promise<Answer<SubmitOperationsResult>>;
  /** From the SEP-43 pull request. The outcome of a submitOperations `requestId`. Never opens a window. */
  getOperationsStatus(requestId: string, opts?: CallOptions): Promise<Answer<OperationsStatus>>;
}

/**
 * A wallet window opened ahead of time by `prepare()`. Its first request goes
 * to that window; later ones open a new window, as on the wallet itself.
 */
export interface PendingWindow extends Sep43Methods {
  /** Closes the window when it turns out not to be needed. */
  close(): void;
}

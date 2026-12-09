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
}

/**
 * Every stable `reason` the wallet or this SDK can give. `reason` is a proposed
 * addition to SEP-43: an untranslated word a program can branch on.
 */
export type ErrorReason =
  | 'user-rejected'
  | 'popup-closed'
  | 'unsupported-method'
  | 'unsupported-option'
  | 'unsupported-source'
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
  | 'transaction-failed'
  | 'transaction-expired'
  | 'outcome-unknown'
  | 'account-not-ready'
  | 'insufficient-fee-balance'
  | 'popup-blocked'
  | 'wallet-unreachable'
  | 'timeout'
  | 'aborted'
  | 'wallet-violation';

/** SEP-43's error, with the proposed `reason`. Named so it does not hide the global `Error`. */
export interface WalletError {
  /** -1 wallet or window, -2 network, -3 invalid request, -4 the person said no, -5 not supported (proposed). */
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

export interface SignTransactionOptions extends SignOptions {
  /** The wallet sends the transaction itself, and answers with its outcome on the ledger. */
  submit?: boolean;
  /** Not supported by Manatee: the wallet only uses its own RPC. */
  submitUrl?: string;
}

export interface GetAddressResult {
  /** The account the person acts as: a contract (C...) address for a Manatee wallet. */
  address: string;
  /** A G address that pays the fee and signs the envelope for `address`. Not a payment address. */
  sourceAccount?: string;
}

export interface SignTransactionResult {
  signedTxXdr: string;
  /** Always `address`, never `sourceAccount`. */
  signerAddress: string;
  /** With `submit: true`. */
  txHash?: string;
  /** With `submit: true`: an answer without `error` means the transaction succeeded on the ledger. */
  status?: 'success';
}

/**
 * With `submit: true`, what comes with the error when the transaction was sent
 * but did not succeed:
 * - `failed` (reason `transaction-failed`): it is on the ledger and failed. The
 *   fee was spent; nothing else took effect.
 * - `unknown` (reason `outcome-unknown`): no final answer. It may have taken
 *   effect, or still may: look the hash up before doing it again.
 */
export interface SentTransaction {
  signedTxXdr: string;
  txHash: string;
  status: 'failed' | 'unknown';
  signerAddress?: string;
}

/** What `signTransaction` resolves to. No `error` means success; with `submit: true`, success on the ledger. */
export type SignTransactionAnswer = Answer<SignTransactionResult> | (SentTransaction & { error: WalletError });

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
  signTransaction(xdr: string, opts?: SignTransactionOptions): Promise<SignTransactionAnswer>;
  /** `authEntry`: the base64 XDR of the entry's HashIdPreimage (Soroban authorization), as in SEP-43. */
  signAuthEntry(authEntry: string, opts?: SignOptions): Promise<Answer<SignAuthEntryResult>>;
  signMessage(message: string, opts?: SignOptions): Promise<Answer<SignMessageResult>>;
  getNetwork(): Promise<Answer<GetNetworkResult>>;
}

/**
 * A wallet window opened ahead of time by `prepare()`. Its first request goes
 * to that window; later ones open a new window, as on the wallet itself.
 */
export interface PendingWindow extends Sep43Methods {
  /** Closes the window when it turns out not to be needed. */
  close(): void;
}

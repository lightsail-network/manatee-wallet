// What the authorisation page needs from the wallet. One page, one request:
// the service keeps the request it prepared until the page goes.
//
// Methods marked "Tap" start a passkey ceremony before their first await, so
// a tap's user activation reaches it. A read may reject with
// NetworkUnavailable. Nothing here ever sends a transaction of the fee
// account other than the one built around the site's operation, with one
// exception: a top-up of the fee balance from the person's own wallet, when
// it does not cover that one, confirmed on this page with the passkey.

import type { PasskeyPromptControl, TopUpQuote } from '../wallet/types';
import type { InsideCall, TokenChange } from './changes';
import type { CallView } from './describe';
import type { ErrorCode, HandOver, Reason } from './protocol';
import type { TokenView } from './token';

export interface Review {
  readonly kind: 'transaction' | 'entry';
  /** The call itself. */
  readonly call: CallView;
  /** The call as what it does, when it is a token call on an asset the wallet knows; null: shown as it is. */
  readonly token: TokenView | null;
  /** What else it may do as the wallet (the authorisation tree after its root, flat) that `changes` and `allowances` do not say. */
  readonly inner: readonly CallView[];
  /** What leaves the wallet and what comes in; none beside `token`, which says it. */
  readonly changes: readonly TokenChange[];
  /** Allowances given or taken away by calls inside. */
  readonly allowances: readonly TokenView[];
  /** Every call it makes inside, from the trial run; none when there was none. */
  readonly inside: readonly InsideCall[];
  /** The network fee, estimated, to the next hundredth of an XLM, in stroops; null for an entry (the site pays). */
  readonly fee: bigint | null;
  /** For an authorisation (signAuthEntry): about how long it lasts, in minutes. */
  readonly minutes: number | null;
}

/**
 * Why a request stops, with what the page shows and the site hears.
 * `invalid` covers the rest: the reason is shown as it is.
 */
export type Stop =
  | { readonly kind: 'would-fail'; readonly detail: string | null }
  /** The fee balance does not cover the network fee, and the wallet cannot top it up. */
  | { readonly kind: 'fee-low'; readonly fee: bigint }
  | { readonly kind: 'refused' }
  | { readonly kind: 'network'; readonly asked: string | null }
  | { readonly kind: 'other-wallet'; readonly asked: string; readonly last: string }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'not-ready' }
  | { readonly kind: 'invalid'; readonly code: ErrorCode; readonly reason: Reason; readonly detail?: string };

/** What signing gave: a transaction to send (sendOperations), or an entry's signature to hand back. */
export type Signed = { readonly kind: 'transaction' } | { readonly kind: 'entry'; readonly signedAuthEntry: string; readonly signerAddress: string };

export type Approval =
  | { readonly ok: true; readonly signed: Signed }
  /** The passkey was not given (cancelled, or another passkey than the one needed): the page stays. */
  | { readonly ok: false; readonly reason: 'cancelled' }
  | { readonly ok: false; readonly stop: Stop }
  /** Signed, then the network could not be reached: nothing went out. */
  | { readonly ok: false; readonly reason: 'network' };

/** How sending for submitOperations ended: it waits for no ledger. */
export type OperationsSending =
  /** The network took it. */
  | { readonly status: 'accepted' }
  /** Refused when sent: nothing happened. */
  | { readonly status: 'refused'; readonly codes: readonly string[] }
  /** No clear answer: the network may have taken it. */
  | { readonly status: 'unknown' }
  /** The site did not acknowledge a hand-over: that envelope did not go out, and none before it was taken. */
  | { readonly status: 'unreachable' };

export type SigningRequest =
  /** submitOperations: the operations, memo and preconditions as the site sent them; the wallet builds the transaction and sends it. */
  | { readonly kind: 'operations'; readonly operations: unknown; readonly memo: unknown; readonly preconditions: unknown; readonly account: string }
  /** signAuthEntry: the authorisation preimage, as SEP-43 sends it. */
  | { readonly kind: 'entry'; readonly preimage: unknown; readonly account: string };

/** `topUp`: the fee balance does not cover the review's fee, and this brings it there; approve() only after it. */
export type Prepared = { readonly ok: true; readonly review: Review; readonly topUp: TopUpQuote | null } | { readonly ok: false; readonly stop: Stop };

/** How a top-up came to nothing: it was not sent or not taken, or the network gave no answer in time. */
export type TopUpFailure = 'failed' | 'no-answer';

export type TopUpResult = { readonly ok: true } | { readonly ok: false; readonly reason: 'cancelled' | TopUpFailure } | { readonly ok: false; readonly stop: Stop };

export type WalletAddress = { readonly ok: true; readonly address: string } | { readonly ok: false; readonly reason: 'not-ready' };

/**
 * Signing in with any passkey of this site: its wallet; `not-ready` also for a passkey with no rule
 * on its wallet any more; `unsupported` for a browser without what the wallet needs (PRF).
 */
export type SignInResult = WalletAddress | { readonly ok: false; readonly reason: 'cancelled' | 'unsupported' };

/** `not-ready`: the passkey's fee key does not sign for the fee account, so it cannot sign a transaction the wallet pays for. */
export type Chosen = { readonly ok: true } | { readonly ok: false; readonly reason: 'cancelled' | 'other-wallet' | 'not-ready' };

export interface ConnectService {
  readonly passkeyPrompt: PasskeyPromptControl;
  /** The network this wallet is on: its name and passphrase. */
  readonly networkPassphrase: string;
  /** The wallet used last on this device, or null. */
  lastWallet(): string | null;

  /** getAddress for the wallet used last here: whether it is set up, from the network. */
  walletAddress(address: string): Promise<WalletAddress>;
  /** Tap. getAddress without a wallet here, or another one: any passkey of this site says which wallet; it is remembered as the one used last. */
  signIn(): Promise<SignInResult>;

  /** Tap. "Use another passkey": any passkey of this site; it must be `account`'s, and signs next. */
  choosePasskey(account: string): Promise<Chosen>;

  /** Reads, checks and tries the request out, before any passkey. */
  prepare(request: SigningRequest): Promise<Prepared>;
  /**
   * The arguments' names of a call in what prepare() gave, from its
   * contract's description; null: by position. Never rejects; each contract
   * is read once a request. Nothing waits for it.
   */
  argumentNames(call: CallView): Promise<readonly string[] | null>;
  /** The decimals an unverified token gives for itself; null when it does not. Never rejects. Nothing waits for it. */
  tokenDecimals(contract: string): Promise<number | null>;
  /**
   * Tap. The top-up prepare() gave: `signed` hears that the passkey was given,
   * and it ends once the network confirmed it, or did not. prepare() again
   * after that, but for a passkey that was not given.
   */
  topUp(signed: () => void): Promise<TopUpResult>;
  /** Tap. The passkey signs what prepare() prepared. */
  approve(): Promise<Approval>;
  /**
   * After approve(), for a transaction: `handOver` hears where to find
   * each envelope's outcome, and the envelope goes out only once what it
   * returned has resolved (rejected: nothing more goes out, `unreachable`).
   * Ends as soon as the network took one, refused it, or gave no clear
   * answer; waits for no ledger. The fee key is forgotten when it ends.
   */
  sendOperations(handOver: (data: HandOver) => Promise<void>): Promise<OperationsSending>;
  /** The page is done with the request: keys and timers go. */
  release(): void;
}

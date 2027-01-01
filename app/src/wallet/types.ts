// Shapes that cross the wallet service boundary. Screens see only these; how
// they are produced (passkeys, PRF, RPC, the fee account) stays behind the
// service.

import type { Stroops } from '../lib/amount';
import type { DestinationType } from '../lib/address';
import type { AssetInfo, HeldAsset } from '../lib/assets';
import type { AquariusRoute } from '@manatee/chain';

export type { AssetInfo, HeldAsset, Stroops };

/** A C… smart account address. */
export type WalletAddress = string;
/** A G… classic account address. In this wallet, only ever the fee account. */
export type AccountAddress = string;

// ---------- Passkeys and the session ----------

/** "Standard" (P-256 only) or "Post-quantum" (hardened, or native ML-DSA). */
export type ProtectionLevel = 'standard' | 'post-quantum';

export interface PasskeyInfo {
  kind: 'passkey';
  /** Opaque and stable: the credential ID in the real wallet. */
  id: string;
  /** The rule label, public on chain, at most 20 bytes. */
  name: string;
  protection: ProtectionLevel;
  /**
   * The passkey's own key: P-256, or ML-DSA (RFC 9964), which is post-quantum
   * by itself and has no protection switch. A P-256 passkey is post-quantum
   * when hardened (P-256 + ML-DSA-87).
   */
  key: PasskeyKey;
  /** The passkey this device signed in with. */
  inUse: boolean;
}

export type PasskeyKey = 'p256' | 'ml-dsa-44' | 'ml-dsa-65' | 'ml-dsa-87';

/**
 * A rule on the account that the wallet does not recognise: a policy, several
 * signers, anything that is not one of the passkey or recovery shapes.
 * Shown, never edited.
 */
export interface CustomRule {
  kind: 'custom';
  id: string;
  name: string;
}

/** The account's rules as the settings list shows them. The recovery code is not listed. */
export type AccountRule = PasskeyInfo | CustomRule;

/** The account as a whole is as strong as its weakest rule; an unknown rule makes it "custom". */
export type OverallProtection = ProtectionLevel | 'custom';

export interface WalletSession {
  address: WalletAddress;
  feeAccount: AccountAddress;
  passkey: PasskeyInfo;
  /** The account runs code whose hash is not in the network's known list. */
  unknownCode: boolean;
}

/** "network": the wallet's contracts are not on this network yet; "browser": no passkeys with PRF here. */
export type EnvironmentCheck = { supported: true } | { supported: false; reason: 'browser' | 'network' };

/**
 * The outcome of anything that needs the passkey once. "network": the network
 * did not answer while the action was being finished; nothing was sent and
 * the screen offers "Try again".
 */
export type PasskeyResult<T> = { ok: true; value: T } | { ok: false; reason: 'cancelled' | 'network' };

/**
 * Whether a passkey ceremony is under way, and whether it needs a tap on the
 * app's "Confirm with your passkey" panel to start. Decided per ceremony by
 * the service. The real wallet's rule: the first ceremony of an action starts
 * from the person's own tap on the action's button (needsTap false; the
 * system prompt is already up). A further confirmation of a new passkey
 * starts by itself; if the browser refuses it without a fresh tap, it waits
 * for a tap on the panel (needsTap true), as any other further ceremony in
 * the same action does. One a screen tries without a tap ends when refused.
 * The mock needs a tap every time but that one.
 */
export type PromptState = { waiting: false } | { waiting: true; needsTap: boolean; what?: PromptWhat };

/**
 * Which passkey a ceremony is for, while one is added: the prompts that follow
 * each other are for two passkeys, which may be in different places. A new
 * passkey's name is null where it is not chosen yet.
 */
export type PromptWhat =
  | { kind: 'create'; name: string | null }
  | { kind: 'confirm'; passkey: 'new'; name: string | null }
  | { kind: 'confirm'; passkey: 'current'; name: string };

/** How the panel talks to the service. */
export interface PasskeyPromptControl {
  state(): PromptState;
  subscribe(listener: () => void): () => void;
  /** The panel was tapped. Starts a ceremony that needs a tap; otherwise nothing. */
  activate(): void;
  /** Gives up the ceremony (the person left, or pressed Cancel). */
  cancel(): void;
}

// ---------- Steps shown as a checklist ----------

/** `gone`: the step was refused and the operation dropped; trying again cannot finish it. */
export type StepOutcome<S extends string> = { ok: true } | { ok: false; stoppedAt: S; gone?: true };

/**
 * Work that runs after the passkey confirmation, shown step by step. Running
 * it again after it stopped picks up where it stopped, with the signature
 * already given: no second confirmation.
 */
export interface PendingOperation<S extends string> {
  readonly steps: readonly S[];
  /** Steps already done, in order; after a reload, what the earlier attempt finished. */
  doneSteps(): readonly S[];
  /**
   * When the next step must be signed again (its authorisation expired), the
   * preparation that "Try again" waits for: run() then asks for the passkey
   * once and goes on. Null when trying again needs no passkey.
   */
  prepareRetry(): PreparedAction | null;
  run(onStep: (running: S) => void): Promise<StepOutcome<S>>;
}

// ---------- Getting a passkey action ready before the tap ----------

/**
 * An action that ends in a passkey confirmation. The screen hands it to
 * prepare() when the review, sheet or step appears, so the network work is
 * done before the tap and the tap starts the passkey prompt at once (iPhone
 * Safari shows the prompt only in direct answer to a tap).
 */
export type PasskeyAction =
  | { kind: 'send'; review: SendReview }
  | { kind: 'swap'; order: SwapOrder }
  | { kind: 'top-up'; quote: TopUpQuote }
  | { kind: 'rename'; passkeyId: string; name: string }
  | { kind: 'remove'; passkeyId: string }
  | { kind: 'approve-passkey' }
  | { kind: 'approve-request'; request: string; name: string }
  | { kind: 'protection'; step: ProtectionStep; passkeyId: string; change: ProtectionChange }
  | { kind: 'replace-recovery-code' };

/**
 * preparing: not yet; ready: a tap starts the prompt; unavailable: the network
 * did not answer (offer "Try again"); refused: the network (or the wallet)
 * will not build it; fee-short: the fee account cannot pay for it (an idle
 * wallet's first transaction also restores archived entries), so offer the
 * top-up first.
 */
export type PreparationState = 'preparing' | 'ready' | 'unavailable' | 'refused' | 'fee-short';

/**
 * Why a preparation was refused, when the screen can say more than "refused":
 * a network fee that came out, once signed, far over the one shown; the
 * wallet's shared code archived on this network; or the same action signed a
 * moment ago and not sent, whose signature is still valid (trying again now
 * could pay twice). A swap: see SwapProblem.
 */
export type PreparationProblem =
  | { kind: 'fee-too-high'; fee: Stroops }
  | { kind: 'shared-code-archived' }
  | { kind: 'signed-not-sent' }
  | { kind: Exclude<SwapProblem, 'too-late'> };

/** What a transaction takes from the fee account. */
export interface FeeNeed {
  /** Its network fee, estimated from trying it out. */
  fee: Stroops;
  /** What it locks there besides, for an asset the account does not hold yet. */
  locks: Stroops;
}

/** What an action costs, and what there is to pay it with. */
export interface ActionCost extends FeeNeed {
  /** The fee balance then. */
  feeBalance: Stroops;
}

/** A prepared action, kept fresh by the service until released. The confirm button waits for "ready". */
export interface PreparedAction {
  state(): PreparationState;
  /** With 'refused': why, when known. */
  problem?(): PreparationProblem | null;
  /** As it was last prepared; null until then. */
  cost?(): ActionCost | null;
  subscribe(listener: () => void): () => void;
  /** After "unavailable": prepare again. */
  retry(): void;
  /** Prepares it again now, while what is ready stays on offer: for a call that is good for a short time only. */
  refresh(): void;
  /** The screen is gone. */
  release(): void;
}

/**
 * An account change that did not finish, reported on load (the service keeps
 * a record of every operation until it completes). The screen shows its
 * steps, what is done, and "Try again" for the rest.
 */
export type UnfinishedOperation =
  | { kind: 'add-passkey'; name: string; operation: PendingOperation<AddStep> }
  | { kind: 'remove-passkey'; name: string; operation: PendingOperation<RemoveStep> }
  | { kind: 'replace-recovery-code'; operation: PendingOperation<ReplaceStep> }
  /** A fee account change cut off earlier; finished on the way in. */
  | { kind: 'fee-account'; operation: PendingOperation<'fee-account'> }
  /** A post-quantum switch with step 1 done: the passkey has two rules. */
  | { kind: 'protection'; passkeyId: string; passkeyName: string; change: ProtectionChange };

// ---------- Creating a wallet ----------

export type CreationStage =
  /** Passkey made and checked; the recovery code is being saved and checked. */
  | 'recovery-code'
  /** Creation request signed; waiting for XLM at the fee account. */
  | 'activate'
  /** XLM arrived; the account is being deployed and set up. */
  | 'setup'
  /** An unfinished creation is stored on this device; sign in to continue. */
  | 'resume';

export interface CreationState {
  stage: CreationStage;
}

export type CeremonyOutcome = { ok: true } | { ok: false; reason: 'cancelled' | 'unsupported' | 'network' };

export type RecoveryCheck =
  | { ok: true }
  /** `position` is the first problem; `invalid` lists every position that is wrong. */
  | { ok: false; reason: 'empty' | 'mismatch'; position: number; invalid: number[] };

export type ActivationStatus =
  | { state: 'waiting' | 'partial'; feeAccount: AccountAddress; minimum: Stroops; received: Stroops }
  /**
   * intoWallet is an estimate (≈): less what the fee account keeps and the creation's fee.
   * setupNeedsYou: the passkey's pre-signed check expired or is missing, so setup asks for the passkey;
   * otherwise setup starts by itself.
   */
  | { state: 'arrived'; feeAccount: AccountAddress; minimum: Stroops; received: Stroops; intoWallet: Stroops; arrivedAt: number; setupNeedsYou: boolean };

/** In the order they run, like the steps of every operation below. */
export const SETUP_STEPS = ['account', 'check', 'fee-account', 'move'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

export type SetupOutcome = StepOutcome<SetupStep>;

// ---------- Signing in ----------

export type SignInOutcome =
  /** Signed in. Anything left unfinished is reported by getPendingOperation(). */
  | { kind: 'signed-in'; passkeyName: string }
  /** Signed in, but this passkey has two rules: a protection switch stopped after step 1. */
  | { kind: 'protection-half-done'; passkeyId: string; passkeyName: string; change: ProtectionChange }
  | { kind: 'unfinished'; feeAccount: AccountAddress; received: Stroops; minimum: Stroops }
  | { kind: 'other-device'; feeAccount: AccountAddress; waiting: Stroops; movable: Stroops }
  | { kind: 'no-wallet' }
  | { kind: 'removed' }
  /** This passkey's fee key does not sign for the fee account: another passkey signs in first and adds it. */
  | { kind: 'fee-key-missing' }
  /** An ML-DSA passkey whose key the network does not give back (not registered, or not the key): still on the account. */
  | { kind: 'key-unavailable' }
  | { kind: 'unsupported' }
  | { kind: 'cancelled' };

/** Signed by the fee key alone: after "no-answer", trying again simply sends again. */
export type MoveOutOutcome =
  | { ok: true }
  | { ok: false; reason: 'not-an-account' | 'empty' | 'no-answer' };

// ---------- Adding this device to a wallet ----------

export interface PairingInfo {
  code: string;
  walletAddress: WalletAddress;
}

export type PairingCodeCheck =
  | { ok: true; pairing: PairingInfo }
  | { ok: false; reason: 'empty' | 'address' | 'not-a-code' | 'other-network' };

export type JoinRequestOutcome =
  | { ok: true; request: string }
  | { ok: false; reason: 'cancelled' | 'unsupported' };

export interface JoinResult {
  passkey: PasskeyInfo;
  walletAddress: WalletAddress;
}

/** Added and signed in; or `unsupported`: the passkey's rule on the account does not match this device's keys, so the wallet is not opened. */
export type JoinOutcome = ({ ok: true } & JoinResult) | { ok: false; reason: 'unsupported' };

// ---------- Everyday ----------

export type FeeState = 'ok' | 'low' | 'empty';

export interface Balances {
  /** XLM in the wallet. */
  wallet: Stroops;
  /** The network's other listed assets the wallet holds (above zero), in order. */
  assets: HeldAsset[];
  /** Issued assets the Relay account accepts, including empty balances. */
  feeAssets: HeldAsset[];
  /** Spendable fee balance: the part not locked by the network. */
  fee: Stroops;
  /** Locked by the network as the fee account's minimum balance. */
  feeLocked: Stroops;
  /** The spendable fee balance the Relay account keeps, and a top-up brings back to: one of `KEEP_CHOICES`. */
  feeTarget: Stroops;
  feeState: FeeState;
  /** XLM on its way from the fee account into the wallet, if any. */
  incoming: Stroops | null;
}

/** Absent for a direct send. An empty memo still requests classic payment. */
export interface RelaySend {
  memo: string;
}

export type RelayAssetChange = 'add' | 'remove';
export type RelayAssetResult = 'done' | 'low' | 'stopped';
export type RelayAssetProgress = (step: 'move' | 'remove', amount: Stroops) => void;

export type RelayStep = 'add' | 'wallet' | 'payment';
export type RelayProgress = (step: RelayStep) => void;

export interface SendDraft {
  relay?: RelaySend;
  to: string;
  amount: string;
  /** A listed asset's id (its token contract); undefined for XLM. */
  asset?: string;
}

export type SendFieldError =
  | { field: 'memo'; reason: 'required' | 'invalid' }
  | { field: 'to'; reason: 'empty' | 'secret-key' | 'federation' | 'other-chain' | 'wrong-start' | 'bad-characters' | 'own-wallet' | 'own-fee-account' }
  /** A G or M address whose account cannot hold the asset: no account, no trustline, or one not authorised. */
  | { field: 'to'; reason: 'cannot-receive' }
  /** The asset is not one this network lists. */
  | { field: 'asset'; reason: 'not-listed' }
  | { field: 'to'; reason: 'too-short' | 'too-long'; length: number; expected: number }
  | { field: 'amount'; reason: 'empty' | 'not-a-number' | 'comma' | 'too-many-decimals' | 'zero' | 'too-large' }
  | { field: 'amount'; reason: 'over-balance'; available: Stroops };

export interface SendReview {
  relay?: RelaySend;
  /** The address the payment goes to, as pasted: G, M, C or W. */
  to: string;
  type: DestinationType;
  asset: AssetInfo;
  amount: Stroops;
  /** Of the asset sent. */
  walletAfter: Stroops;
}

export type SendPreparation = { ok: true; review: SendReview } | { ok: false; errors: SendFieldError[] };

/**
 * The send is tried out before the passkey is asked for. `cannot-receive`:
 * another asset than XLM to a G or M account without an authorised trustline for it.
 */
export type SendCheck = { ok: true } | { ok: false; reason: 'new-account-minimum' | 'cannot-receive' };

/** What a swap is asked for: two assets, by id (NATIVE for XLM), and how much of the first goes in. */
export interface SwapRequest {
  from: string;
  to: string;
  amountIn: Stroops;
}

/**
 * How a swap is carried out, by where it goes: what the service needs to carry
 * out what was quoted. Screens hand it back and read only `venue`.
 */
export type SwapPath = { venue: 'aquarius'; route: AquariusRoute };
export type SwapVenue = SwapPath['venue'];

/** What a swap would do now, at the venue that gives the most. */
export interface SwapOffer extends SwapRequest {
  amountOut: Stroops;
  /** Null when the network did not say. */
  feeEstimate: Stroops | null;
  path: SwapPath;
}

/** `cannot-swap`: there is no way between the two assets for this amount now. */
export type SwapQuote = { ok: true; offer: SwapOffer } | { ok: false; reason: 'cannot-swap' | 'over-balance' };

/** What the passkey signs: this much in, by this path. */
export interface SwapOrder extends SwapRequest {
  /** The least that is accepted: the swap fails rather than bring less. */
  minOut: Stroops;
  path: SwapPath;
}

/**
 * Why a swap does not go through:
 * - `price-moved`: its price went past `minOut`;
 * - `cannot-swap`: there is no way between the two assets for it now;
 * - `too-late`: the passkey took longer than what it signed is valid;
 * - `earlier-swap`: the swap signed before it, in whose place it is, went
 *   through after all.
 */
export type SwapProblem = 'price-moved' | 'cannot-swap' | 'too-late' | 'earlier-swap';

/** Of these, the ones a swap ends with, on the network or before it is sent. The others are said while it is reviewed. */
export type SwapFailure = Extract<SwapProblem, 'price-moved' | 'earlier-swap'>;

/** Signed; or tried once more after the passkey and not sent. */
export type SwapConfirmation = PasskeyResult<SubmissionTicket> | { ok: false; reason: SwapProblem };

/** An asset in a ticket. `id`: absent for XLM. */
export interface TicketAsset {
  id?: string;
  code: string;
}

/**
 * A signed transaction, stored by the service before it is submitted so a
 * reload can pick it up. Plain JSON: amounts are stroops written
 * as decimal strings. Until `authExpiresAtLedger` passes, only this same
 * signed transaction is ever resubmitted; after it, nothing more is sent.
 */
export type SubmissionTicket =
  /** `asset`: another asset than XLM (absent in tickets stored before assets, all XLM). */
  | { kind: 'send'; relay?: RelaySend; addAsset?: boolean; hash: string; authExpiresAtLedger: number; to: string; amount: string; asset?: { id: string; code: string } }
  /** `venue`: where it goes, and so how it is followed. */
  | { kind: 'swap'; venue: SwapVenue; hash: string; authExpiresAtLedger: number; from: TicketAsset; to: TicketAsset; amountIn: string }
  | { kind: 'top-up'; hash: string; authExpiresAtLedger: number; amount: string }
  | { kind: 'account-change'; hash: string; authExpiresAtLedger: number; change: AccountChange };

/** The ticket of one kind of submission. */
export type TicketOf<K extends SubmissionTicket['kind']> = Extract<SubmissionTicket, { kind: K }>;

/** What a screen follows by its ticket. An account change comes back as an operation instead. */
export type SubmissionKind = Exclude<SubmissionTicket['kind'], 'account-change'>;

/** Every change to the account is one signed transaction, submitted and retried like a send. */
export type AccountChange = 'rename' | 'protection-step-1' | 'protection-step-2' | 'protection-undo' | UnfinishedOperation['kind'];

/**
 * A signed account change the network did not confirm in time. "Try again"
 * passes the ticket to waitForSubmission(): the same signed transaction, no
 * passkey. Once that says "expired", the action starts over and asks again.
 */
export type NoAnswer = { ok: false; reason: 'no-answer'; ticket: SubmissionTicket };

/** The network refused the transaction: nothing was sent, and trying the same again would not help. */
export type Refused = { ok: false; reason: 'failed' };

export type SubmissionOutcome =
  /** `received`: what a swap brought; absent when the network did not say, and for anything else. */
  | { status: 'confirmed'; hash: string; fee: Stroops; received?: Stroops }
  /** The network did not answer in time. Resubmitting is safe. */
  | { status: 'no-answer' }
  /** The authorisation expired before the network took it: nothing was sent. */
  | { status: 'expired' }
  /** The network refused it: nothing was sent. `reason`: of a swap, where the network said. */
  | { status: 'failed'; atRelay?: boolean; reason?: SwapFailure };

export interface TopUpQuote {
  move: Stroops;
  /**
   * What the fee account is short of; 0 when it has enough. When the wallet
   * cannot cover it, move is 0 and this much has to reach the fee account from
   * outside.
   */
  shortBy: Stroops;
  /** The network fee of the transaction the fee account was found short for, when it is sized for one. */
  forFee: Stroops | null;
  feeNow: Stroops;
  feeAfter: Stroops;
  walletNow: Stroops;
  walletAfter: Stroops;
}

// ---------- Settings and keys ----------

export const REMOVE_STEPS = ['remove', 'fee-account'] as const;
export type RemoveStep = (typeof REMOVE_STEPS)[number];
export const ADD_STEPS = ['fee-account', 'add'] as const;
export type AddStep = (typeof ADD_STEPS)[number];
/** The old code's backup signer off the fee account (fee key), the batch (passkey), the new backup signer on (fee key). */
export const REPLACE_STEPS = ['old-backup', 'replace', 'fee-account'] as const;
export type ReplaceStep = (typeof REPLACE_STEPS)[number];

export type RemoveRefusal = { ok: false; reason: 'in-use' };

/**
 * What a new passkey is asked for. ML-DSA-87: post-quantum first, the whole list
 * (ML-DSA-87, 65, 44, then P-256), where the network takes ML-DSA passkeys; the
 * password manager picks (or only the set ?mldsa pins). P-256: that alone, the fallback.
 */
export type NewPasskeyType = 'P-256' | 'ML-DSA-87';

export interface NewPasskeyOptions {
  /** The wait between creating the passkey and confirming it (CONFIRM_AFTER_CREATE_MS). */
  confirmAfterMs?: number;
}

export type NewPasskeyOutcome =
  | { ok: true; name: string }
  /** exists: the password manager already holds a passkey for this wallet. */
  | { ok: false; reason: 'cancelled' | 'unsupported' | 'exists' | 'name-empty' | 'name-too-long' };

export type RequestCheckItem =
  | { id: 'origin'; ok: true }
  | { id: 'origin'; ok: false; origin: string }
  | { id: 'pairing' | 'verified'; ok: boolean };

export type AddRequestCheck =
  | {
      ok: true;
      checks: RequestCheckItem[];
      suggestedName: string;
      protection: ProtectionLevel;
      confirmWith: string;
    }
  | { ok: false; reason: 'failed-checks'; checks: RequestCheckItem[] }
  /** The request's passkey is already in this wallet. */
  | { ok: false; reason: 'already-added' }
  | { ok: false; reason: 'not-a-request' };

export type ProtectionChange = 'on' | 'off';

/**
 * step1 adds the new version of the passkey's rule, step2 removes the old
 * one; undo, after step 1 only, removes the new one: back to how it was.
 */
export type ProtectionStep = 'step1' | 'step2' | 'undo';

export type ProtectionStepOutcome = { ok: true } | { ok: false; reason: 'cancelled' | 'mismatch' | 'network' } | NoAnswer | Refused;

export type RpcChoice = { mode: 'default' } | { mode: 'custom'; url: string };

export interface NetworkSettings {
  defaultUrl: string;
  current: RpcChoice;
}

export type NetworkSaveOutcome =
  | { ok: true; checked: boolean }
  /** other-network: the endpoint answers for another network than this build's. */
  | { ok: false; reason: 'not-https' | 'other-network' | 'no-answer' };


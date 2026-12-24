import type {
  AccountRule,
  AssetInfo,
  ActivationStatus,
  AddRequestCheck,
  AddStep,
  Balances,
  CeremonyOutcome,
  CreationState,
  EnvironmentCheck,
  FeeNeed,
  JoinRequestOutcome,
  JoinOutcome,
  MoveOutOutcome,
  NetworkSaveOutcome,
  NetworkSettings,
  NewPasskeyOutcome,
  NewPasskeyOptions,
  NewPasskeyType,
  NoAnswer,
  PairingCodeCheck,
  PairingInfo,
  PasskeyPromptControl,
  PasskeyAction,
  PasskeyResult,
  PreparedAction,
  PendingOperation,
  ProtectionChange,
  ProtectionStepOutcome,
  RecoveryCheck,
  RemoveRefusal,
  RemoveStep,
  Refused,
  ReplaceStep,
  RpcChoice,
  RelayAssetChange,
  RelayAssetProgress,
  RelayAssetResult,
  RelayProgress,
  SendCheck,
  SendDraft,
  SendPreparation,
  SendReview,
  SetupOutcome,
  SetupStep,
  SignInOutcome,
  SubmissionKind,
  SubmissionOutcome,
  SubmissionTicket,
  SwapConfirmation,
  SwapOffer,
  SwapOrder,
  SwapQuote,
  SwapRequest,
  TicketOf,
  TopUpQuote,
  UnfinishedOperation,
  WalletSession,
} from './types';
import type { Contact } from '../lib/contacts';
import type { SwapMargin } from '../lib/swapMargin';

/**
 * Everything the screens need from the wallet. Components never touch
 * passkeys, PRF, the network or storage; they call this, and get plain data
 * and discriminated outcomes back.
 *
 * Errors: expected outcomes (a cancelled passkey, a failed check) are values.
 * A read (anything named get…, list…, check…, plus signIn and the waits) may
 * reject with NetworkUnavailable when the network cannot be reached; screens
 * show one shared "Could not reach the network." with "Try again". Anything
 * else thrown is a bug.
 *
 * Passkeys: methods marked "Passkey" ask for the passkey once per ceremony.
 * While a ceremony waits, `passkeyPrompt.state()` says so and whether the
 * panel needs a tap (see PromptState). Actions confirmed on a button
 * (sending, swapping, top-up, renaming, removing, approving, protection steps,
 * replacing the recovery code) are prepared first with prepare(): the
 * button waits until the preparation is ready, and its tap starts the
 * prompt at once. Without a ready preparation they end as "cancelled".
 *
 * Reloads: the service keeps, in local storage, what it needs to carry on:
 * a creation under way, a submitted transaction (getPendingSubmission), an
 * account change that did not finish (getPendingOperation). Nothing secret.
 */
export interface WalletService {
  readonly passkeyPrompt: PasskeyPromptControl;

  // ---------- State ----------

  /** Does this browser support what the wallet needs (passkeys with PRF)? */
  checkEnvironment(): Promise<EnvironmentCheck>;
  /** Rejects with NetworkUnavailable when the RPC server in use does not answer. */
  checkNetwork(): Promise<void>;
  /** The signed-in wallet, or null. */
  getSession(): Promise<WalletSession | null>;
  /** A wallet being created on this device, or null. */
  getCreation(): Promise<CreationState | null>;
  /**
   * A send, swap or top-up submitted but not yet known to have landed or
   * expired: the first of `kind`, or of any of them. (Account changes come
   * back through getPendingOperation.)
   */
  getPendingSubmission<K extends SubmissionKind = SubmissionKind>(kind?: K): Promise<TicketOf<K> | null>;
  /** An account change that did not finish. Needs a session. */
  getPendingOperation(): Promise<UnfinishedOperation | null>;

  // ---------- Creating a wallet ----------

  /**
   * Passkey. Creates the passkey (first confirmation). `type` ML-DSA-87: the
   * list with ML-DSA first; P-256: that alone; none: the password manager's
   * default list, P-256. Nothing awaits before the ceremony, so a tap's user
   * activation reaches it. A P-256 passkey's rule 0 is hardened from the start.
   */
  createPasskey(type?: NewPasskeyType): Promise<CeremonyOutcome>;
  /** Passkey. Confirms the new passkey once more and checks PRF. */
  confirmNewPasskey(): Promise<CeremonyOutcome>;
  /** The address of the wallet being created, known from the first passkey on; null without a creation. */
  getCreationAddress(): Promise<string | null>;
  /** The 24 words being set up. Generated once per creation. */
  getRecoveryCode(): Promise<readonly string[]>;
  /** Positions the person types back, 1-based. */
  getRecoveryCheckPositions(): Promise<readonly number[]>;
  /**
   * Checks the asked words typed back, the only way the code is checked (no
   * pasting it whole). On success the creation moves on to activation.
   */
  checkRecoveryCode(entries: { position: number; value: string }[]): Promise<RecoveryCheck>;
  /** Polled while waiting for XLM at the fee account. */
  getActivation(): Promise<ActivationStatus>;
  /** Whether this network has a friendbot to fund the fee account with test XLM (testnet, local). */
  readonly canGetTestXlm: boolean;
  /** Asks the network's friendbot for test XLM at the fee account. */
  getTestXlm(): Promise<{ ok: boolean }>;
  /** Deploys and sets up the wallet; picks up where an earlier run stopped. Never asks for the recovery code again. */
  runSetup(onStep: (running: SetupStep) => void): Promise<SetupOutcome>;

  // ---------- Signing in ----------

  /**
   * Passkey. `pending-creation` asks only for the passkey of the wallet
   * being created on this device.
   */
  signIn(options?: { credential?: 'any' | 'pending-creation' }): Promise<SignInOutcome>;
  /** Moves the XLM of a creation started on another device out to a G… account. */
  moveOutUnfinished(destination: string): Promise<MoveOutOutcome>;

  // ---------- Adding this device to a wallet ----------

  readPairingCode(text: string): Promise<PairingCodeCheck>;
  /**
   * Whether a new passkey may be ML-DSA here: the network has the ML-DSA
   * passkey verifier and the key registry. Then a new passkey is asked for
   * with ML-DSA first (`type` ML-DSA-87), with P-256 one tap away if that fails.
   */
  mlDsaPasskeysAvailable(): boolean;
  /**
   * Debug self-test (?debug): one signature by the passkey in use (any of
   * this site's without a session), random challenge, nothing sent anywhere.
   * Starts before its first await, for a tap handler. Absent in the mock.
   */
  debugProbe?(withPrf: boolean): Promise<string>;
  /**
   * Passkey. Creates the passkey on this device and returns the add request
   * to show (a P-256 passkey's carries its hardening key's hash; an ML-DSA
   * passkey's needs a series of QR codes). `type` as for createPasskey.
   */
  createJoinRequest(pairing: PairingInfo, type?: NewPasskeyType, options?: NewPasskeyOptions): Promise<JoinRequestOutcome>;
  /** Resolves once the other device has added this passkey; then this device is signed in, unless its rule does not match this device's keys. */
  waitForJoin(signal: AbortSignal): Promise<JoinOutcome>;

  // ---------- Everyday ----------

  /** Changes only when the session or RPC changes. */
  readonly balanceSource: { key(): symbol; subscribe(listener: () => void): () => void };
  /** Last successful read for display while refreshing. Cleared by transactions and session or RPC changes. */
  lastBalances(): Balances | null;
  getBalances(): Promise<Balances>;
  /** Signed by the session fee key alone. A removal first returns any balance to this wallet. */
  changeRelayAsset(id: string, change: RelayAssetChange, progress?: RelayAssetProgress): Promise<RelayAssetResult>;
  /** What the wallet receives on this network: XLM, then the listed assets in order. */
  listedAssets(): AssetInfo[];
  /** The recipient's SEP-29 declaration, used only to set the initial Relay switch. */
  memoRequired(address: string): Promise<boolean>;
  /** Validates a send and works out what the review screen shows. */
  prepareSend(draft: SendDraft): Promise<SendPreparation>;
  /** Tries the send out, before any passkey. */
  checkSend(review: SendReview): Promise<SendCheck>;
  /**
   * Passkey. Signs and stores the ticket; waitForSubmission sends it. A send
   * for which the Relay account must add the asset first is stored there too.
   */
  confirmSend(review: SendReview): Promise<PasskeyResult<SubmissionTicket>>;
  /** Whether assets can be swapped on this network. The methods below are only for where they can. */
  readonly canSwap: boolean;
  /** How far under its quote a swap may land: the choice kept on this device, for whichever wallet. */
  swapMargin(): SwapMargin;
  /** Kept where the browser lets it be; elsewhere for this visit. */
  setSwapMargin(margin: SwapMargin): void;
  /**
   * What a swap would bring now, tried out on the network. No passkey. Once
   * `signal` is aborted nothing more is asked, and it rejects with the
   * signal's reason (an AbortError by default), never NetworkUnavailable.
   */
  quoteSwap(request: SwapRequest, signal?: AbortSignal): Promise<SwapQuote>;
  /** How much worse the offer's rate is than a small swap's, by the offer's own path or a better one, as a fraction (0.02 is 2%). Null when it cannot be told; never rejects. */
  getPriceImpact(offer: SwapOffer): Promise<number | null>;
  /**
   * The person is told that an earlier swap went through (a swap prepared with
   * the problem `earlier-swap`). Until then every swap is prepared with it;
   * after it the next one is a new swap.
   */
  earlierSwapSeen(): void;
  /** Passkey. Signs and stores the ticket; waitForSubmission sends it. */
  confirmSwap(order: SwapOrder): Promise<SwapConfirmation>;
  /** `need`: of the transaction the fee account was found short for, from whose page it is opened; null for a plain one. */
  getTopUpQuote(need: FeeNeed | null): Promise<TopUpQuote>;
  /** Passkey. Signs moving XLM from the wallet to the fee account, and stores the ticket; waitForSubmission sends it. */
  confirmTopUp(quote: TopUpQuote): Promise<PasskeyResult<SubmissionTicket>>;
  /** Submits a signed transaction and waits for how it ends, also for one found after a reload. */
  waitForSubmission(ticket: SubmissionTicket, progress?: RelayProgress): Promise<SubmissionOutcome>;
  /**
   * Submits the same signed transaction again (a send, a swap, a top-up or an
   * account change); never signs anew. "expired" once its authorisation has passed.
   */
  resubmit(ticket: SubmissionTicket, progress?: RelayProgress): Promise<SubmissionOutcome>;

  // ---------- Passkeys and other rules ----------

  /** The passkeys, then any rules the wallet does not recognise. */
  listRules(): Promise<AccountRule[]>;
  /** Whether the account has a recovery code rule. */
  hasRecoveryRule(): Promise<boolean>;
  /** Passkey. Renames on chain. */
  renamePasskey(id: string, name: string): Promise<PasskeyResult<void> | NoAnswer | Refused>;
  /** Passkey. A passkey cannot remove itself. */
  removePasskey(id: string): Promise<PasskeyResult<PendingOperation<RemoveStep>> | RemoveRefusal>;
  /**
   * Passkey (the new one). Creates a passkey on this device to add; `type` as
   * for createPasskey. A P-256 one is added with post-quantum protection on.
   */
  createAdditionalPasskey(name: string, type?: NewPasskeyType, options?: NewPasskeyOptions): Promise<NewPasskeyOutcome>;
  /** Passkey (the one in use). Adds the passkey made by createAdditionalPasskey. */
  approveAdditionalPasskey(): Promise<PasskeyResult<PendingOperation<AddStep>>>;

  // ---------- Adding another device ----------

  /**
   * A new pairing code, replacing any earlier one. It is good for one request,
   * for 10 minutes, while it is shown (spec/formats.md section 14).
   */
  createPairingCode(): Promise<string>;
  /** The code shown no longer counts: the person left the screen that shows it. */
  forgetPairingCode(): void;
  checkAddRequest(pairingCode: string, request: string): Promise<AddRequestCheck>;
  /** Passkey. Adds the new device's passkey under the given name. */
  approveAddRequest(request: string, name: string): Promise<PasskeyResult<PendingOperation<AddStep>>>;

  // ---------- Post-quantum protection: two confirmations ----------

  /** Passkey. Adds the new version of the passkey's rule. */
  protectionStep1(passkeyId: string, change: ProtectionChange): Promise<ProtectionStepOutcome>;
  /** Passkey. Removes the old version. */
  protectionStep2(passkeyId: string, change: ProtectionChange): Promise<ProtectionStepOutcome>;
  /** Passkey. After step 1 only: removes the new version, back to how it was. */
  protectionUndo(passkeyId: string, change: ProtectionChange): Promise<ProtectionStepOutcome>;

  // ---------- Replacing the recovery code ----------

  /** New words, generated once per replacement. */
  newRecoveryCode(): Promise<readonly string[]>;
  getNewRecoveryCheckPositions(): Promise<readonly number[]>;
  /** Positions that are empty or do not match; empty when all match. */
  checkNewRecoveryCode(entries: { position: number; value: string }[]): Promise<{ position: number }[]>;
  /** Passkey. Switches to the new code in one transaction. */
  approveNewRecoveryCode(): Promise<PasskeyResult<PendingOperation<ReplaceStep>>>;
  /** The replacement screen was left: new words not yet approved leave memory (a replacement under way keeps them until it is done). */
  forgetNewRecoveryCode(): void;

  // ---------- Before the tap ----------

  /** Does the network work of a passkey action and keeps it fresh until released. */
  prepare(action: PasskeyAction): PreparedAction;

  // ---------- Contacts ----------

  /** The addresses saved in this browser for this network. They are not a wallet's: no session is needed, and signing in with another keeps them. */
  getContacts(): Promise<Contact[]>;
  /** Replaces the saved addresses. Rejects when the browser lets nothing be stored. */
  saveContacts(contacts: readonly Contact[]): Promise<void>;

  // ---------- Network ----------

  getNetwork(): Promise<NetworkSettings>;
  /** Checks a custom endpoint (HTTPS, this build's network, answers) before saving it. */
  saveNetwork(choice: RpcChoice): Promise<NetworkSaveOutcome>;
}

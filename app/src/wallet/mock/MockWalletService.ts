// An in-memory, deterministic wallet for building and testing the screens.
// No network, no storage, no real passkeys: where the real wallet would show
// the operating system's passkey prompt, this one waits for a tap on the
// app's own panel (TapPrompt). Waits are realistic by default and can be
// scaled to zero for tests. A "reload" in the mock world is the app being
// rendered again over the same instance: what the real wallet would keep in
// local storage (creation, submissions, unfinished operations) survives.

import { checkDestination, isAccountAddress } from '../../lib/address';
import { toBase64Url } from '../../lib/base64url';
import { xlm, type Stroops } from '../../lib/amount';
import { NATIVE, XLM_ASSET, assetInfo, heldAssets, type AssetInfo } from '../../lib/assets';
import { MAINNET_ASSETS, BASE_RESERVE, byOrder, priceImpact } from '@manatee/chain';
import { checkPasskeyName, nextPasskeyName } from '../../lib/names';
import { checkAskedWords, type WordEntry } from '../../lib/recovery';
import { checkRpcUrl } from '../../lib/rpc';
import { DEFAULT_SWAP_MARGIN, type SwapMargin } from '../../lib/swapMargin';
import { contactsText, isContact, MAX_CONTACTS, type Contact } from '../../lib/contacts';
import {
  ascii,
  buildAddRequest,
  buildUserId,
  decodeContractAddress,
  deriveFeeKeyPair,
  deriveHardeningKeyPair,
  addRequestChallenge,
  hkdfSeed,
  makePairingCode,
  mlDsaPublicKeyHash,
  type NewPasskey,
  PAIRING,
  parseAddRequest,
  parsePairingCode,
  type PairingCode,
  PASSKEY_ALGORITHMS_OFFERED,
} from '@manatee/core';
import { BalanceCache } from '../BalanceCache';
import { actionKey, checkRecoveryInput, confirmationWhat, firstTicket, prepareSendDraft, PROTECTION_TICKETS, readPairingText, sortAddRequestCheck } from '../common';
import { topUpQuote } from '../topUp';
import { MAINNET, type NetworkConfig } from '../../config/networks';
import { SoftPasskeyProvider } from '../real/passkeys/SoftPasskeyProvider';
import type { PasskeyProvider, RelyingParty } from '../real/passkeys/PasskeyProvider';
import type { ScanPurpose } from '../../device/scanner';
import { NetworkUnavailable } from '../errors';
import type { WalletService } from '../WalletService';
import { ADD_STEPS, REMOVE_STEPS, REPLACE_STEPS, SETUP_STEPS } from '../types';
import type {
  AccountChange,
  ActionCost,
  FeeNeed,
  PasskeyKey,
  AccountRule,
  ActivationStatus,
  AddRequestCheck,
  AddStep,
  Balances,
  CeremonyOutcome,
  CreationStage,
  CreationState,
  EnvironmentCheck,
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
  PasskeyInfo,
  PasskeyAction,
  PasskeyResult,
  PreparationState,
  PreparedAction,
  PendingOperation,
  ProtectionChange,
  ProtectionLevel,
  ProtectionStep,
  ProtectionStepOutcome,
  RecoveryCheck,
  Refused,
  RemoveRefusal,
  RemoveStep,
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
  TicketAsset,
  TicketOf,
  TopUpQuote,
  UnfinishedOperation,
  WalletSession,
} from '../types';
import { DELAY, sleep } from './delay';
import {
  CREATION_CHECK_POSITIONS,
  ESTABLISHED_BALANCE,
  FEE_ACCOUNT,
  FIRST_RECOVERY_CODE,
  NETWORK_FEE,
  OTHER_DEVICE_CONTACTS,
  NEW_RECOVERY_CODE,
  REPLACE_CHECK_POSITIONS,
  SAMPLE_CONTRACT,
  SWAP_FEE,
  WALLET_ADDRESS,
} from './fixtures';
import { mockAmountOut, partOf } from './swaps';
import { TapPrompt, type TapResult } from './TapPrompt';

// Stellar's own reserves: 1 XLM for an account, 0.5 XLM per extra signer.
const ACCOUNT_RESERVE = xlm(1);
const SIGNER_RESERVE = xlm(0, 5_000_000);
const NEW_ACCOUNT_MINIMUM = xlm(1);
/** About five minutes of ledgers: how long a signed authorisation stays valid. */
const AUTH_LEDGERS = 60;
/** About two minutes: a swap's. */
const SWAP_AUTH_LEDGERS = 24;

export type SignInScenario = 'wallet' | 'finishing' | 'protection-half-done' | 'other-device' | 'no-wallet' | 'removed' | 'fee-key-missing' | 'key-unavailable' | 'unsupported';

/** Switches for the failure cases. "Once" flags reset after use. */
export interface MockFlags {
  environmentSupported: boolean;
  createPasskeyCancelledOnce: boolean;
  /** False: the browser cannot give a PRF result after creating the passkey. */
  prfAfterCreate: boolean;
  /**
   * The password manager makes no ML-DSA passkey: from the list (ML-DSA first,
   * P-256 last) it picks P-256. One that fails on the list instead is a
   * cancelled ceremony (createPasskeyCancelledOnce, or a dismissed prompt).
   */
  mlDsaRefused: boolean;
  setupStopsOnce: boolean;
  /** The friendbot request fails once. */
  testXlmFailsOnce: boolean;
  /** No XLM arrives at the fee account by itself. */
  noDeposit: boolean;
  /** Setup loses the network once, after its last step. */
  setupNetworkDownOnce: boolean;
  /** The passkey's pre-signed check expired: setup asks for one more confirmation, after "Set up wallet". */
  setupNeedsPasskey: boolean;
  /** The next sign-in leads here; then back to "wallet". */
  signIn: SignInScenario;
  sendNoAnswerOnce: boolean;
  /** The next submission gets no answer and its authorisation then expires. */
  submissionExpiresOnce: boolean;
  /** Add, remove and replace stop at "Setting up Relay account" once. */
  operationStopsOnce: boolean;
  /** A step is refused for good once: the operation cannot finish. */
  operationRefusedOnce: boolean;
  /** Trying a stopped operation again cannot be prepared once (no network): its own Try again prepares it. */
  retryUnavailableOnce: boolean;
  protectionMismatchOnce: boolean;
  newPasskeyUnsupportedOnce: boolean;
  /** The site the scanned add request's passkey was made on; null for this network's own site. */
  addRequestOrigin: string | null;
  /** The scanned add request is from the wallet's second passkey. */
  addRequestAlreadyAdded: boolean;
  /** Every read rejects with NetworkUnavailable while this is on. */
  networkDown: boolean;
  /** The next account change (rename, a protection step) gets no answer; resubmitting lands it. */
  accountChangeNoAnswerOnce: boolean;
  /** The next account change gets no answer and its authorisation then expires. */
  accountChangeExpiresOnce: boolean;
  /** Moving XLM out of an unfinished setup gets no answer once. */
  moveOutNoAnswerOnce: boolean;
  /** The next send, top-up or account change is refused by the network. */
  submissionRefusedOnce: boolean;
  /** The password manager already holds a passkey for this wallet, once. */
  newPasskeyExistsOnce: boolean;
  /** The browser refuses a passkey prompt that no tap started. */
  untappedRefused: boolean;
  /** The next passkey action (or the second confirmation at creation) loses the network after the passkey. */
  actionNetworkOnce: boolean;
  /** The next preparation of a passkey action finds no network, until "Try again". */
  preparationUnavailableOnce: boolean;
  /** The next preparation of a passkey action is refused, until "Try again". */
  preparationRefusedOnce: boolean;
  /** What every transaction but a top-up costs, when it is not the usual. */
  networkFee: Stroops | null;
  /** No G or M address can receive an asset other than XLM (no trustline). */
  noTrustline: boolean;
  relayPaymentFails: boolean;
  /** The network has no swaps. */
  noSwaps: boolean;
  /** A quote never comes. */
  swapQuoteHangs: boolean;
  /** The next quote finds no network. */
  swapQuoteUnavailableOnce: boolean;
  /** Asked again for the same swap, the price is 1.1% lower, and stays there. */
  swapPriceFalls: boolean;
  /** The next swap fails on the network: its price moved past the least accepted. */
  swapPriceMovedOnce: boolean;
  /** The next swap's passkey takes longer than what it signs is valid. */
  swapPasskeyTooLateOnce: boolean;
  /** The next swap is not taken by the network before its authorisation expires. */
  swapExpiresOnce: boolean;
  /** The next swap fails on the network: the one signed before it went through after all. */
  swapEarlierWentThroughOnce: boolean;
}

const DEFAULT_FLAGS: MockFlags = {
  environmentSupported: true,
  createPasskeyCancelledOnce: false,
  prfAfterCreate: true,
  mlDsaRefused: false,
  setupStopsOnce: false,
  testXlmFailsOnce: false,
  noDeposit: false,
  setupNetworkDownOnce: false,
  setupNeedsPasskey: false,
  signIn: 'wallet',
  sendNoAnswerOnce: false,
  submissionExpiresOnce: false,
  operationStopsOnce: false,
  operationRefusedOnce: false,
  retryUnavailableOnce: false,
  protectionMismatchOnce: false,
  newPasskeyUnsupportedOnce: false,
  addRequestOrigin: null,
  addRequestAlreadyAdded: false,
  networkDown: false,
  accountChangeNoAnswerOnce: false,
  accountChangeExpiresOnce: false,
  moveOutNoAnswerOnce: false,
  submissionRefusedOnce: false,
  newPasskeyExistsOnce: false,
  untappedRefused: false,
  actionNetworkOnce: false,
  preparationUnavailableOnce: false,
  preparationRefusedOnce: false,
  networkFee: null,
  noTrustline: false,
  relayPaymentFails: false,
  noSwaps: false,
  swapQuoteHangs: false,
  swapQuoteUnavailableOnce: false,
  swapPriceFalls: false,
  swapPriceMovedOnce: false,
  swapPasskeyTooLateOnce: false,
  swapExpiresOnce: false,
  swapEarlierWentThroughOnce: false,
};

/** A starting point for the mock, used by the dev page and the tests. */
export interface MockSetup {
  signedIn?: boolean;
  wallet?: 'established' | 'all-pq' | 'with-custom' | 'with-ml-dsa';
  fee?: 'full' | 'low' | 'empty';
  /** What the Relay account was told to keep, and has. */
  keep?: Stroops;
  incoming?: boolean;
  /** By code. Zero means the relay takes it but holds none. */
  feeAssets?: Record<string, Stroops>;
  /** The wallet's balance, in place of the established 1,284.50 XLM. */
  balance?: Stroops;
  /** Other assets held, by code (from the mainnet list, which the mock world uses on every network). */
  assets?: Readonly<Record<string, Stroops>>;
  /** The account's code hash is not in the known list. */
  unknownCode?: boolean;
  creation?: { stage: CreationStage; received?: Stroops } | null;
  flags?: Partial<MockFlags>;
  /** Turns networkDown on and off again after this many milliseconds (not scaled). */
  networkDownForMs?: number;
  /** The addresses saved in this browser; none unless given. */
  contacts?: readonly Contact[];
  /** The account has no recovery code rule. */
  noRecoveryRule?: boolean;
}

export interface MockOptions {
  /** Multiplies every wait. 1 feels real; 0 for tests. */
  speed?: number;
  setup?: MockSetup;
  network?: NetworkConfig;
  /** Development: a prompt whose next ceremonies confirm on their own (see TapPrompt.autoConfirm). */
  prompt?: TapPrompt;
}

interface MockPasskey {
  id: string;
  name: string;
  protection: ProtectionLevel;
  /** P-256 unless given. */
  key?: PasskeyKey;
}

interface MockWallet {
  address: string;
  feeAccount: string;
  balance: Stroops;
  /** Other assets, by token contract. */
  assets: Map<string, Stroops>;
  feeAssets: Map<string, Stroops>;
  moveAt: number | null;
  fee: Stroops;
  /** What the fee account keeps spendable. */
  keep: Stroops;
  passkeys: MockPasskey[];
  custom: { id: string; name: string }[];
  /** Null: no recovery code rule on the account. */
  recovery: readonly string[] | null;
  /** `excess`: still counted in the fee balance. */
  incoming: { amount: Stroops; until: number; excess?: true } | null;
  unknownCode: boolean;
}

interface MockCreation {
  stage: CreationStage | 'passkey';
  words: readonly string[];
  received: Stroops;
  polls: number;
  arrivedAt: number | null;
  setupDone: SetupStep[];
  /** The first passkey is ML-DSA-87 (else P-256). */
  mlDsa: boolean;
}

/** A submission as the mock "stores" it: the ticket plus what it will do. */
interface StoredSubmission {
  ticket: SubmissionTicket;
  apply: () => void;
  fee: Stroops;
  noAnswer: boolean;
  expires: boolean;
  refused: boolean;
  /** A swap: what it brings. */
  received?: Stroops;
  /** A swap: it expires without the network ever failing to answer. */
  late?: boolean;
  /** A swap: it fails, for this. */
  problem?: Extract<SubmissionOutcome, { status: 'failed' }>['reason'];
  settled: SubmissionOutcome | null;
}

/** The assets the mock world lists: mainnet's on every network, so that every state can be shown. */
const LISTED = MAINNET_ASSETS;
/** And mainnet's amounts, for the same reason. */
const { amounts: AMOUNTS } = MAINNET;

export class MockWalletService implements WalletService {
  readonly passkeyPrompt: TapPrompt;
  private readonly config: NetworkConfig;
  private speed: number;
  private flags: MockFlags = { ...DEFAULT_FLAGS };
  private wallet: MockWallet;
  private sessionPasskeyId: string | null = null;
  readonly balanceSource = new BalanceCache();
  private creation: MockCreation | null = null;
  private network: RpcChoice = { mode: 'default' };
  private counter = 0;
  private ledger = 1_000_000;
  private submissions = new Map<string, StoredSubmission>();
  private margin: SwapMargin = DEFAULT_SWAP_MARGIN;
  /** Swaps quoted so far, for the price to fall the second time (swapPriceFalls). */
  private quoted = new Set<string>();
  private unfinished: UnfinishedOperation | null = null;
  /** The pairing code shown, and the add requests that passed their checks against it. Gone once one is approved. */
  private pairing: { code: PairingCode; madeAt: number; checked: Set<string> } | null = null;
  /** The preparations the screens hold: only what is prepared can be confirmed. */
  private readonly preparations = new Set<{ key: string; state: () => PreparationState }>();
  /** This device's password manager, for the passkey it makes to join a wallet. */
  private readonly thisDevice: SoftPasskeyProvider;
  private additionalName: string | null = null;
  private additionalMlDsa = false;
  /** What each wallet creation asked for, in order (tests read it). */
  readonly creationRequests: (NewPasskeyType | undefined)[] = [];
  /** What each passkey to add or to join with asked for, in order (tests read it). */
  readonly newPasskeyRequests: (NewPasskeyType | undefined)[] = [];
  private joinMlDsa = false;
  private replacementPending = false;
  private networkTimer: ReturnType<typeof setTimeout> | undefined;
  /** This browser's saved addresses: they outlive the session, as the real wallet's in local storage do. */
  private contacts: Contact[] = [];

  constructor(options: MockOptions = {}) {
    this.speed = options.speed ?? 1;
    this.config = options.network ?? MAINNET;
    this.passkeyPrompt = options.prompt ?? new TapPrompt();
    // Makes whichever key the mock is set to; the list offers each, so the soft provider never refuses.
    this.thisDevice = new SoftPasskeyProvider({ relyingParty: this.relyingParty(), seed: ascii('this device'), algorithms: PASSKEY_ALGORITHMS_OFFERED.withMlDsa });
    this.wallet = this.establishedWallet('established');
    if (options.setup) this.reset(options.setup);
  }

  // ---------- Dev controls (not part of WalletService) ----------

  /** Puts the mock world into a known state. */
  reset(setup: MockSetup): void {
    this.passkeyPrompt.cancel();
    clearTimeout(this.networkTimer);
    this.flags = { ...DEFAULT_FLAGS, ...setup.flags };
    this.wallet = this.establishedWallet(setup.wallet ?? 'established');
    this.wallet.unknownCode = setup.unknownCode ?? false;
    if (setup.noRecoveryRule) this.wallet.recovery = null;
    if (setup.balance !== undefined) this.wallet.balance = setup.balance;
    for (const [code, amount] of Object.entries(setup.assets ?? {})) {
      const listed = LISTED.find((a) => a.code === code);
      if (!listed) throw new Error(`the mock lists no ${code}`);
      this.wallet.assets.set(listed.contract, amount);
    }
    for (const [code, amount] of Object.entries(setup.feeAssets ?? {})) {
      const listed = LISTED.find((a) => a.code === code);
      if (!listed) throw new Error(`the mock lists no ${code}`);
      this.wallet.feeAssets.set(listed.contract, amount);
      if (amount) this.wallet.moveAt = Date.now() + DELAY.incoming * (this.speed || 1);
    }
    if (setup.keep !== undefined) this.wallet.keep = this.wallet.fee = setup.keep;
    if (setup.fee === 'low') this.wallet.fee = xlm(0, 8_200_000);
    if (setup.fee === 'empty') this.wallet.fee = 0n;
    if (setup.incoming) {
      const amount = xlm(250);
      this.wallet.balance -= amount;
      this.wallet.incoming = { amount, until: Date.now() + DELAY.incoming * this.speed };
    }
    this.setSession(setup.signedIn ? (this.wallet.passkeys[0]?.id ?? null) : null);
    this.creation = setup.creation ? creationAt(setup.creation.stage, setup.creation.received ?? 0n, this.config) : null;
    this.network = { mode: 'default' };
    this.submissions.clear();
    this.margin = DEFAULT_SWAP_MARGIN;
    // A new one: a quote still under way counts in the world it was asked in.
    this.quoted = new Set();
    this.unfinished = null;
    this.pairing = null;
    this.additionalName = null;
    this.additionalMlDsa = false;
    this.joinMlDsa = false;
    this.replacementPending = false;
    this.contacts = [...(setup.contacts ?? [])];
    if (setup.networkDownForMs !== undefined) {
      this.flags.networkDown = true;
      this.networkTimer = setTimeout(() => this.setNetworkDown(false), setup.networkDownForMs);
    }
  }

  setSpeed(speed: number): void {
    this.speed = speed;
  }

  /** Ends the session but keeps stored work, as a real reload does. */
  endSessionForTest(): void {
    this.setSession(null);
  }

  /** Tests: the trustlines go (or come back) while a send is under way. */
  setTrustlines(present: boolean): void {
    this.flags.noTrustline = !present;
  }

  setNetworkDown(down: boolean): void {
    this.flags.networkDown = down;
  }

  /**
   * What the mock camera reads, so a scan matches the mock world: core's
   * pairing codes, and add requests signed by a software passkey of a "new
   * device" against the pairing code this wallet shows.
   */
  async sampleQr(purpose: ScanPurpose): Promise<string> {
    switch (purpose) {
      case 'address':
        return SAMPLE_CONTRACT;
      case 'contacts':
        return contactsText(OTHER_DEVICE_CONTACTS, this.config.networkPassphrase);
      case 'pairing-code':
        return makePairingCode({ networkPassphrase: this.config.networkPassphrase, contractId: decodeContractAddress(WALLET_ADDRESS), nonce: this.nonce() }).text;
      case 'add-request': {
        const pairing = this.pairing?.code ?? makePairingCode({ networkPassphrase: this.config.networkPassphrase, contractId: decodeContractAddress(this.wallet.address), nonce: this.nonce() });
        const site = this.flags.addRequestOrigin;
        const relyingParty = site === null ? this.relyingParty() : { id: site, name: 'Manatee Wallet', origin: `https://${site}` };
        const request = await addRequestFrom(new SoftPasskeyProvider({ relyingParty, seed: ascii(`new device ${this.nextId('d')}`) }), pairing);
        const second = this.wallet.passkeys[1];
        if (this.flags.addRequestAlreadyAdded && request && second) second.id = requestPasskeyId(request);
        return request ?? '';
      }
    }
  }

  // ---------- State ----------

  async checkEnvironment(): Promise<EnvironmentCheck> {
    await this.wait('quick');
    return this.flags.environmentSupported ? { supported: true } : { supported: false, reason: 'browser' };
  }

  async checkNetwork(): Promise<void> {
    await this.read('quick');
  }

  async getSession(): Promise<WalletSession | null> {
    const passkey = this.sessionPasskey();
    if (!passkey) return null;
    return { address: this.wallet.address, feeAccount: this.wallet.feeAccount, passkey: this.info(passkey), unknownCode: this.wallet.unknownCode };
  }

  async getCreation(): Promise<CreationState | null> {
    if (!this.creation || this.creation.stage === 'passkey') return null;
    return { stage: this.creation.stage };
  }

  async getPendingSubmission<K extends SubmissionKind = SubmissionKind>(kind?: K): Promise<TicketOf<K> | null> {
    return firstTicket([...this.submissions.values()].filter((s) => !s.settled).map((s) => s.ticket), kind);
  }

  async getPendingOperation(): Promise<UnfinishedOperation | null> {
    return this.sessionPasskeyId ? this.unfinished : null;
  }

  // ---------- Creating a wallet ----------

  async createPasskey(type?: NewPasskeyType): Promise<CeremonyOutcome> {
    if (!this.flags.environmentSupported) return { ok: false, reason: 'unsupported' };
    if (type === 'ML-DSA-87' && !this.mlDsaPasskeysAvailable()) return { ok: false, reason: 'unsupported' };
    this.creationRequests.push(type);
    if ((await this.passkeyPrompt.wait()) === 'cancelled') return { ok: false, reason: 'cancelled' };
    if (this.takeFlag('createPasskeyCancelledOnce')) return { ok: false, reason: 'cancelled' };
    // ML-DSA-87 stands for the list, as the real wallet asks: the password manager picks what it makes.
    this.creation = creationAt('passkey', 0n, this.config, type === 'ML-DSA-87' && !this.flags.mlDsaRefused);
    return { ok: true };
  }

  async confirmNewPasskey(): Promise<CeremonyOutcome> {
    if ((await this.passkeyPrompt.wait()) === 'cancelled') return { ok: false, reason: 'cancelled' };
    if (this.takeFlag('actionNetworkOnce')) return { ok: false, reason: 'network' };
    if (!this.flags.prfAfterCreate) {
      // No PRF: no fee key, so no wallet. The passkey is cleaned up.
      this.creation = null;
      return { ok: false, reason: 'unsupported' };
    }
    if (!this.creation) this.creation = creationAt('passkey', 0n, this.config);
    this.creation.stage = 'recovery-code';
    return { ok: true };
  }

  /** The mock's wallet gets WALLET_ADDRESS once set up. */
  async getCreationAddress(): Promise<string | null> {
    return this.creation ? WALLET_ADDRESS : null;
  }

  async getRecoveryCode(): Promise<readonly string[]> {
    return this.creation?.words ?? [];
  }

  async getRecoveryCheckPositions(): Promise<readonly number[]> {
    return CREATION_CHECK_POSITIONS;
  }

  async checkRecoveryCode(entries: WordEntry[]): Promise<RecoveryCheck> {
    const creation = this.creation;
    if (!creation) return { ok: false, reason: 'mismatch', position: 1, invalid: [1] };
    const result = checkRecoveryInput(creation.words, CREATION_CHECK_POSITIONS, entries);
    if (result.ok) {
      creation.stage = 'activate';
      creation.polls = 0;
    }
    return result;
  }

  async getActivation(): Promise<ActivationStatus> {
    await this.read('quick');
    const creation = this.creation ?? creationAt('activate', 0n, this.config);
    const minimum = AMOUNTS.activationMinimum;
    // A scripted deposit: nothing at first, then 3 XLM, then 22 XLM more.
    creation.polls += 1;
    const scripted = this.flags.noDeposit || creation.polls < 3 ? 0n : creation.polls < 5 ? xlm(3) : xlm(25);
    if (scripted > creation.received) creation.received = scripted;
    const base = { feeAccount: FEE_ACCOUNT, minimum, received: creation.received };
    if (creation.received < minimum) {
      return { ...base, state: creation.received === 0n ? 'waiting' : 'partial' };
    }
    creation.arrivedAt ??= Date.now();
    if (creation.stage === 'activate') creation.stage = 'setup';
    const setupNeedsYou = this.flags.setupNeedsPasskey && !creation.setupDone.includes('check');
    return { ...base, state: 'arrived', intoWallet: this.intoWallet(creation.received), arrivedAt: creation.arrivedAt, setupNeedsYou };
  }

  get canGetTestXlm(): boolean {
    return this.config.id !== 'mainnet' && this.config.friendbotUrl !== null;
  }

  async getTestXlm(): Promise<{ ok: boolean }> {
    await this.read('quick');
    const creation = this.creation;
    if (!creation || !this.canGetTestXlm) return { ok: false };
    if (this.takeFlag('testXlmFailsOnce')) return { ok: false };
    // Friendbot funds a new account with 10,000 test XLM.
    if (creation.received === 0n) creation.received = xlm(10_000);
    return { ok: creation.received >= xlm(10_000) };
  }

  async runSetup(onStep: (running: SetupStep) => void): Promise<SetupOutcome> {
    const creation = this.creation;
    if (!creation) return { ok: false, stoppedAt: 'account' };
    for (const step of SETUP_STEPS) {
      if (creation.setupDone.includes(step)) continue;
      onStep(step);
      // The passkey's check expired: one more confirmation.
      if (step === 'check' && this.flags.setupNeedsPasskey && (await this.passkeyPrompt.wait()) === 'cancelled') return { ok: false, stoppedAt: step };
      await this.wait('step');
      if (step === 'fee-account' && this.takeFlag('setupStopsOnce')) return { ok: false, stoppedAt: step };
      creation.setupDone.push(step);
    }
    if (this.takeFlag('setupNetworkDownOnce')) throw new NetworkUnavailable('setup lost the network');
    // A P-256 first passkey's rule 0 is hardened from the start: post-quantum either way.
    const passkey: MockPasskey = creation.mlDsa ? { id: 'pk-new-1', name: 'manatee#01', protection: 'post-quantum', key: 'ml-dsa-87' } : { id: 'pk-new-1', name: 'manatee#01', protection: 'post-quantum' };
    this.wallet = {
      address: WALLET_ADDRESS,
      feeAccount: FEE_ACCOUNT,
      balance: this.intoWallet(creation.received),
      assets: new Map(),
      feeAssets: new Map(),
      moveAt: null,
      fee: this.feeTarget(),
      keep: this.feeTarget(),
      passkeys: [passkey],
      custom: [],
      recovery: creation.words,
      incoming: null,
      unknownCode: false,
    };
    this.setSession(passkey.id);
    this.creation = null;
    return { ok: true };
  }

  // ---------- Signing in ----------

  async signIn(options: { credential?: 'any' | 'pending-creation' } = {}): Promise<SignInOutcome> {
    if (!this.flags.environmentSupported) return { kind: 'unsupported' };
    if ((await this.passkeyPrompt.wait()) === 'cancelled') return { kind: 'cancelled' };
    await this.read('network');

    const minimum = AMOUNTS.activationMinimum;
    if (options.credential === 'pending-creation' && this.creation) {
      if (this.creation.stage === 'resume') this.creation.stage = this.creation.received >= minimum ? 'setup' : 'activate';
      return { kind: 'unfinished', feeAccount: FEE_ACCOUNT, received: this.creation.received, minimum };
    }

    const scenario = this.flags.signIn;
    this.flags.signIn = 'wallet';
    const passkey = this.wallet.passkeys[0];
    switch (scenario) {
      case 'unsupported':
        return { kind: 'unsupported' };
      case 'no-wallet':
        return { kind: 'no-wallet' };
      case 'removed':
        return { kind: 'removed' };
      case 'fee-key-missing':
        return { kind: 'fee-key-missing' };
      case 'key-unavailable':
        return { kind: 'key-unavailable' };
      case 'other-device': {
        const waiting = xlm(12);
        return { kind: 'other-device', feeAccount: FEE_ACCOUNT, waiting, movable: waiting - ACCOUNT_RESERVE };
      }
      case 'finishing':
        this.unfinished = { kind: 'fee-account', operation: this.operation<'fee-account'>(['fee-account'], () => undefined) };
        break;
      case 'protection-half-done':
        if (passkey) {
          this.setSession(passkey.id);
          this.unfinished = { kind: 'protection', passkeyId: passkey.id, passkeyName: passkey.name, change: 'on' };
          return { kind: 'protection-half-done', passkeyId: passkey.id, passkeyName: passkey.name, change: 'on' };
        }
        break;
      case 'wallet':
        break;
    }
    if (!passkey) return { kind: 'no-wallet' };
    this.setSession(passkey.id);
    return { kind: 'signed-in', passkeyName: passkey.name };
  }

  async moveOutUnfinished(destination: string): Promise<MoveOutOutcome> {
    if (!destination.trim()) return { ok: false, reason: 'empty' };
    if (!isAccountAddress(destination)) return { ok: false, reason: 'not-an-account' };
    await this.wait('transaction');
    // Signed by the fee key alone: the caller just sends again.
    if (this.takeFlag('moveOutNoAnswerOnce')) return { ok: false, reason: 'no-answer' };
    this.creation = null;
    return { ok: true };
  }

  // ---------- Adding this device to a wallet ----------

  async readPairingCode(text: string): Promise<PairingCodeCheck> {
    return readPairingText(text, this.config.networkPassphrase, (value) => checkDestination(value).ok);
  }

  mlDsaPasskeysAvailable(): boolean {
    return mlDsaOn(this.config);
  }

  /** Two ceremonies, as the real wallet: create the passkey, then sign the add request with it. */
  async createJoinRequest(pairing: PairingInfo, type?: NewPasskeyType, options: NewPasskeyOptions = {}): Promise<JoinRequestOutcome> {
    if (type === 'ML-DSA-87' && !this.mlDsaPasskeysAvailable()) return { ok: false, reason: 'unsupported' };
    this.newPasskeyRequests.push(type);
    if ((await this.passkeyPrompt.wait({ kind: 'create', name: null })) === 'cancelled') return { ok: false, reason: 'cancelled' };
    await pause(options.confirmAfterMs);
    if (this.takeFlag('newPasskeyUnsupportedOnce') || !this.flags.prfAfterCreate) return { ok: false, reason: 'unsupported' };
    if ((await this.passkeyPrompt.wait({ kind: 'confirm', passkey: 'new', name: null })) === 'cancelled') return { ok: false, reason: 'cancelled' };
    this.joinMlDsa = type === 'ML-DSA-87' && !this.flags.mlDsaRefused;
    this.thisDevice.makeKeys(this.joinMlDsa ? 'ML-DSA-87' : 'P-256');
    const request = await addRequestFrom(this.thisDevice, parsePairingCode(pairing.code));
    return request ? { ok: true, request } : { ok: false, reason: 'unsupported' };
  }

  async waitForJoin(signal: AbortSignal): Promise<JoinOutcome> {
    await sleep(DELAY.join * this.speed, signal);
    const name = nextPasskeyName(this.wallet.passkeys.map((p) => p.name));
    // A P-256 passkey's request carries its hardening key: it is added hardened, post-quantum either way.
    const passkey: MockPasskey = this.joinMlDsa ? { id: this.nextId('pk'), name, protection: 'post-quantum', key: 'ml-dsa-87' } : { id: this.nextId('pk'), name, protection: 'post-quantum' };
    this.wallet.passkeys.push(passkey);
    this.setSession(passkey.id);
    return { ok: true, passkey: this.info(passkey), walletAddress: this.wallet.address };
  }

  // ---------- Everyday ----------

  lastBalances(): Balances | null {
    return this.balanceSource.last;
  }

  getBalances(): Promise<Balances> {
    return this.balanceSource.read(() => this.loadBalances());
  }

  private async loadBalances(): Promise<Balances> {
    const w = this.wallet;
    await this.read('quick');
    if (w.incoming && Date.now() >= w.incoming.until) {
      w.balance += w.incoming.amount;
      if (w.incoming.excess) w.fee -= w.incoming.amount;
      w.incoming = null;
    }
    if (w.moveAt !== null && Date.now() >= w.moveAt) {
      for (const [id, amount] of w.feeAssets) {
        this.addBalance(id, amount);
        w.feeAssets.set(id, 0n);
      }
      w.moveAt = null;
    }
    return {
      wallet: w.balance,
      feeAssets: byOrder(LISTED).filter((a) => w.feeAssets.has(a.contract)).map((a) => ({ ...assetInfo(a), balance: w.feeAssets.get(a.contract) ?? 0n })),
      assets: heldAssets(LISTED, (contract) => this.balanceOf(contract)),
      fee: w.fee,
      feeLocked: this.feeLocked(w),
      feeTarget: w.keep,
      feeState: w.fee < AMOUNTS.feeEmptyBelow ? 'empty' : w.fee < AMOUNTS.feeRemindBelow ? 'low' : 'ok',
      incoming: w.incoming?.amount ?? null,
    };
  }

  listedAssets(): AssetInfo[] {
    return [XLM_ASSET, ...byOrder(LISTED).map(assetInfo)];
  }

  async changeRelayAsset(id: string, change: RelayAssetChange, progress?: RelayAssetProgress): Promise<RelayAssetResult> {
    if (!LISTED.some((a) => a.contract === id)) return 'stopped';
    const w = this.wallet;
    const balance = w.feeAssets.get(id);
    if (change === 'add') {
      if (balance !== undefined) return 'done';
      if (w.fee < BASE_RESERVE + 100n) return 'low';
      await this.wait('step');
      if (this.takeFlag('operationStopsOnce')) return 'stopped';
      w.fee -= BASE_RESERVE + 100n;
      w.feeAssets.set(id, 0n);
    } else {
      if (balance === undefined) return 'done';
      if (balance > 0n) {
        progress?.('move', balance);
        await this.wait('step');
        this.addBalance(id, balance);
        w.feeAssets.set(id, 0n);
        this.balanceSource.invalidate();
      }
      progress?.('remove', balance);
      await this.wait('step');
      if (this.takeFlag('operationStopsOnce')) return 'stopped';
      w.feeAssets.delete(id);
      w.fee += BASE_RESERVE - 100n;
    }
    this.balanceSource.invalidate();
    return 'done';
  }

  async changeFeeTarget(amount: Stroops): Promise<RelayAssetResult> {
    const w = this.wallet;
    if (w.keep === amount) return 'done';
    const locks = this.keepLocks(amount) - this.keepLocks(w.keep);
    if (w.fee < locks + 100n) return 'low';
    await this.wait('step');
    if (this.takeFlag('operationStopsOnce')) return 'stopped';
    w.keep = amount;
    w.fee -= locks + 100n;
    const excess = w.fee - amount;
    w.incoming = excess > MAINNET.feeRules.moveThreshold ? { amount: excess, until: Date.now() + DELAY.incoming * (this.speed || 1), excess: true } : null;
    this.balanceSource.invalidate();
    return 'done';
  }

  private keepLocks(amount: Stroops): Stroops {
    return amount === this.feeTarget() ? 0n : BASE_RESERVE;
  }

  async memoRequired(_address: string): Promise<boolean> {
    return false;
  }

  async prepareSend(draft: SendDraft): Promise<SendPreparation> {
    const listed = draft.asset === undefined || draft.asset === NATIVE ? null : LISTED.find((a) => a.contract === draft.asset);
    if (listed === undefined) return { ok: false, errors: [{ field: 'asset', reason: 'not-listed' }] };
    const asset = listed === null ? XLM_ASSET : assetInfo(listed);
    const balance = this.balanceOf(asset.id);
    const prepared = prepareSendDraft(draft, {
      network: this.config.id, own: { wallet: this.wallet.address, feeAccount: this.wallet.feeAccount }, asset, balance,
    });
    if (prepared.ok && this.cannotReceive(prepared.review)) {
      await this.read('quick');
      return { ok: false, errors: [{ field: 'to', reason: 'cannot-receive' }] };
    }
    return prepared;
  }

  /** With noTrustline on, another asset than XLM to a G or M address. */
  private cannotReceive(review: SendReview): boolean {
    return this.flags.noTrustline && review.asset.id !== NATIVE && (review.type === 'G' || review.type === 'M');
  }

  async checkSend(review: SendReview): Promise<SendCheck> {
    await this.read('quick');
    if (this.cannotReceive(review)) return { ok: false, reason: 'cannot-receive' };
    // Every plain G account is new in the mock world, so under 1 XLM fails
    // the trial run, as it would for an account that does not exist yet.
    if (review.type === 'G' && review.asset.id === NATIVE && review.amount < NEW_ACCOUNT_MINIMUM) {
      return { ok: false, reason: 'new-account-minimum' };
    }
    return { ok: true };
  }

  async confirmSend(review: SendReview): Promise<PasskeyResult<SubmissionTicket>> {
    if ((await this.confirmPrepared({ kind: 'send', review })) === 'cancelled') return { ok: false, reason: 'cancelled' };
    if (this.takeFlag('actionNetworkOnce')) return { ok: false, reason: 'network' };
    const ticket = this.store(
      {
        kind: 'send',
        hash: this.hash(),
        authExpiresAtLedger: this.ledger + AUTH_LEDGERS,
        to: review.to,
        ...(review.relay ? { relay: review.relay } : {}),
        ...(this.addsAsset(review) ? { addAsset: true } : {}),
        amount: review.amount.toString(),
        ...(review.asset.id === NATIVE ? {} : { asset: { id: review.asset.id, code: review.asset.code } }),
      },
      this.networkFee('send'),
      () => {
        this.addBalance(review.asset.id, -review.amount);
        this.wallet.fee -= this.networkFee('send');
      },
    );
    return { ok: true, value: ticket };
  }

  get canSwap(): boolean {
    return this.config.swapVenues.length > 0 && !this.flags.noSwaps;
  }

  swapMargin(): SwapMargin {
    return this.margin;
  }

  setSwapMargin(margin: SwapMargin): void {
    this.margin = margin;
  }

  async quoteSwap(request: SwapRequest, signal?: AbortSignal): Promise<SwapQuote> {
    if (this.flags.swapQuoteHangs) return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(signal.reason)));
    const { quoted } = this;
    await this.read('network', signal);
    if (this.takeFlag('swapQuoteUnavailableOnce')) throw new NetworkUnavailable();
    const { from, to, amountIn } = request;
    let amountOut = mockAmountOut(this.assetCode(from), this.assetCode(to), amountIn);
    if (amountOut === null) return { ok: false, reason: 'cannot-swap' };
    if (amountIn > this.balanceOf(from)) return { ok: false, reason: 'over-balance' };
    const key = `${from} ${to} ${amountIn}`;
    if (this.flags.swapPriceFalls && quoted.has(key)) amountOut = partOf(amountOut, 9_890n);
    quoted.add(key);
    // So little that less any margin nothing would be left to insist on.
    if (amountOut <= 1n) return { ok: false, reason: 'cannot-swap' };
    const path = { venue: 'aquarius', route: { tokenIn: from, tokenOut: to, swapsChain: { type: 'void' }, swapsChainXdr: '' } } as const;
    return { ok: true, offer: { from, to, amountIn, amountOut, feeEstimate: this.networkFee('swap'), path } };
  }

  async getPriceImpact(offer: SwapOffer): Promise<number | null> {
    await this.wait('quick');
    const amountIn = offer.amountIn / 100n || 1n;
    const amountOut = mockAmountOut(this.assetCode(offer.from), this.assetCode(offer.to), amountIn);
    return amountOut ? priceImpact(offer, { amountIn, amountOut }) : null;
  }

  /** Nothing to forget: the mock's swaps are never sent again. */
  earlierSwapSeen(): void {}

  async confirmSwap(order: SwapOrder): Promise<SwapConfirmation> {
    if ((await this.confirmPrepared({ kind: 'swap', order })) === 'cancelled') return { ok: false, reason: 'cancelled' };
    if (this.takeFlag('actionNetworkOnce')) return { ok: false, reason: 'network' };
    if (this.takeFlag('swapPasskeyTooLateOnce')) return { ok: false, reason: 'too-late' };
    const { from, to, amountIn, minOut, path } = order;
    // A little under the quote, as it often lands, and never under the minimum.
    const landed = partOf(mockAmountOut(this.assetCode(from), this.assetCode(to), amountIn) ?? 0n, 9_996n);
    const received = landed > minOut ? landed : minOut;
    const side = (id: string): TicketAsset => (id === NATIVE ? { code: XLM_ASSET.code } : { id, code: this.assetCode(id) });
    const ticket = this.store(
      { kind: 'swap', venue: path.venue, hash: this.hash(), authExpiresAtLedger: this.ledger + SWAP_AUTH_LEDGERS, from: side(from), to: side(to), amountIn: amountIn.toString() },
      this.networkFee('swap'),
      () => {
        this.addBalance(from, -amountIn);
        this.addBalance(to, received);
        this.wallet.fee -= this.networkFee('swap');
      },
      { received, late: this.takeFlag('swapExpiresOnce'), problem: this.takeFlag('swapPriceMovedOnce') ? 'price-moved' : this.takeFlag('swapEarlierWentThroughOnce') ? 'earlier-swap' : undefined },
    );
    return { ok: true, value: ticket };
  }

  private assetCode(id: string): string {
    const asset = this.listedAssets().find((a) => a.id === id);
    if (!asset) throw new Error('the asset is not listed on this network');
    return asset.code;
  }

  private balanceOf(id: string): Stroops {
    return id === NATIVE ? this.wallet.balance : (this.wallet.assets.get(id) ?? 0n);
  }

  private addBalance(id: string, amount: Stroops): void {
    if (id === NATIVE) this.wallet.balance += amount;
    else this.wallet.assets.set(id, this.balanceOf(id) + amount);
  }

  async getTopUpQuote(need: FeeNeed | null): Promise<TopUpQuote> {
    await this.read('quick');
    const { fee, balance, keep } = this.wallet;
    return topUpQuote(MAINNET, { feeAccount: { balance: fee, locked: 0n, spendable: fee, keepSpendable: keep }, wallet: balance, need });
  }

  async confirmTopUp(quote: TopUpQuote): Promise<PasskeyResult<SubmissionTicket>> {
    if ((await this.confirmPrepared({ kind: 'top-up', quote })) === 'cancelled') return { ok: false, reason: 'cancelled' };
    if (this.takeFlag('actionNetworkOnce')) return { ok: false, reason: 'network' };
    const ticket = this.store({ kind: 'top-up', hash: this.hash(), authExpiresAtLedger: this.ledger + AUTH_LEDGERS, amount: quote.move.toString() }, 0n, () => {
      this.wallet.balance -= quote.move;
      this.wallet.fee = quote.feeAfter;
    });
    return { ok: true, value: ticket };
  }

  async waitForSubmission(ticket: SubmissionTicket, progress?: RelayProgress): Promise<SubmissionOutcome> {
    const stored = this.submissions.get(ticket.hash);
    if (!stored) return { status: 'expired' };
    if (stored.settled) return stored.settled;
    // Past its authorisation, the same transaction can no longer land, and a new signature is the person's call.
    if (this.ledger > ticket.authExpiresAtLedger) {
      await this.wait('quick');
      return this.settle(stored, 'expired');
    }
    const relay = ticket.kind === 'send' && ticket.relay;
    if (relay && ticket.addAsset && ticket.asset && !this.wallet.feeAssets.has(ticket.asset.id)) {
      progress?.('add');
      if (await this.changeRelayAsset(ticket.asset.id, 'add') !== 'done') return this.settle(stored, 'failed');
    }
    if (relay) progress?.('wallet');
    await this.wait(ticket.kind === 'top-up' ? 'topUp' : 'transaction');
    this.ledger += 1;
    if (stored.noAnswer || stored.expires) {
      stored.noAnswer = false;
      // An expiring submission: the ledgers pass while nobody answers.
      if (stored.expires) this.ledger = ticket.authExpiresAtLedger + 1;
      return { status: 'no-answer' };
    }
    if (stored.late) {
      this.ledger = ticket.authExpiresAtLedger + 1;
      return this.settle(stored, 'expired');
    }
    if (stored.refused || stored.problem) return this.settle(stored, 'failed');
    if (relay) {
      progress?.('payment');
      await this.wait('transaction');
      if (this.flags.relayPaymentFails) {
        stored.apply();
        this.balanceSource.invalidate();
        if (ticket.asset) {
          this.wallet.feeAssets.set(ticket.asset.id, (this.wallet.feeAssets.get(ticket.asset.id) ?? 0n) + BigInt(ticket.amount));
          this.wallet.moveAt = Date.now() + DELAY.incoming * (this.speed || 1);
        } else this.wallet.incoming = { amount: BigInt(ticket.amount), until: Date.now() + DELAY.incoming * this.speed };
        stored.settled = { status: 'failed', atRelay: true };
        return stored.settled;
      }
    }
    return this.settle(stored, 'confirmed');
  }

  // ---------- Passkeys and other rules ----------

  async listRules(): Promise<AccountRule[]> {
    await this.read('quick');
    return [...this.wallet.passkeys.map((p) => this.info(p)), ...this.wallet.custom.map((c) => ({ kind: 'custom' as const, ...c }))];
  }

  async hasRecoveryRule(): Promise<boolean> {
    await this.read('quick');
    return this.wallet.recovery !== null;
  }

  async renamePasskey(id: string, name: string): Promise<PasskeyResult<void> | NoAnswer | Refused> {
    if ((await this.confirmPrepared({ kind: 'rename', passkeyId: id, name })) === 'cancelled') return { ok: false, reason: 'cancelled' };
    if (this.takeFlag('actionNetworkOnce')) return { ok: false, reason: 'network' };
    await this.wait('network');
    const noAnswer = this.submitChange('rename', () => {
      const passkey = this.wallet.passkeys.find((p) => p.id === id);
      const check = checkPasskeyName(name);
      if (passkey && check.ok) passkey.name = check.name;
    });
    return noAnswer ?? { ok: true, value: undefined };
  }

  async removePasskey(id: string): Promise<PasskeyResult<PendingOperation<RemoveStep>> | RemoveRefusal> {
    if (id === this.sessionPasskeyId) return { ok: false, reason: 'in-use' };
    if ((await this.confirmPrepared({ kind: 'remove', passkeyId: id })) === 'cancelled') return { ok: false, reason: 'cancelled' };
    if (this.takeFlag('actionNetworkOnce')) return { ok: false, reason: 'network' };
    const name = this.wallet.passkeys.find((p) => p.id === id)?.name ?? '';
    const operation = this.operation<RemoveStep>(REMOVE_STEPS, (step) => {
      if (step === 'remove') this.wallet.passkeys = this.wallet.passkeys.filter((p) => p.id !== id);
    });
    this.unfinished = { kind: 'remove-passkey', name, operation };
    return { ok: true, value: operation };
  }

  /** Two ceremonies, as the real wallet: create the passkey, then confirm with it. */
  async createAdditionalPasskey(name: string, type?: NewPasskeyType, options: NewPasskeyOptions = {}): Promise<NewPasskeyOutcome> {
    const check = checkPasskeyName(name);
    if (!check.ok) return { ok: false, reason: check.reason === 'empty' ? 'name-empty' : 'name-too-long' };
    if (type === 'ML-DSA-87' && !this.mlDsaPasskeysAvailable()) return { ok: false, reason: 'unsupported' };
    this.newPasskeyRequests.push(type);
    if ((await this.passkeyPrompt.wait({ kind: 'create', name: check.name })) === 'cancelled') return { ok: false, reason: 'cancelled' };
    await pause(options.confirmAfterMs);
    if (this.takeFlag('newPasskeyUnsupportedOnce')) return { ok: false, reason: 'unsupported' };
    if (this.takeFlag('newPasskeyExistsOnce')) return { ok: false, reason: 'exists' };
    if ((await this.passkeyPrompt.wait({ kind: 'confirm', passkey: 'new', name: check.name })) === 'cancelled') return { ok: false, reason: 'cancelled' };
    this.additionalName = check.name;
    // ML-DSA-87 stands for the list: the password manager picks what it makes.
    this.additionalMlDsa = type === 'ML-DSA-87' && !this.flags.mlDsaRefused;
    return { ok: true, name: check.name };
  }

  async approveAdditionalPasskey({ untapped = false } = {}): Promise<PasskeyResult<PendingOperation<AddStep>>> {
    if ((await this.confirmPrepared({ kind: 'approve-passkey' }, untapped)) === 'cancelled') return { ok: false, reason: 'cancelled' };
    if (this.takeFlag('actionNetworkOnce')) return { ok: false, reason: 'network' };
    const name = this.additionalName ?? nextPasskeyName(this.wallet.passkeys.map((p) => p.name));
    return { ok: true, value: this.addOperation(name, this.additionalMlDsa ? 'ml-dsa-87' : 'p256-hardened') };
  }

  // ---------- Adding another device ----------

  async createPairingCode(): Promise<string> {
    await this.wait('quick');
    const code = makePairingCode({ networkPassphrase: this.config.networkPassphrase, contractId: decodeContractAddress(this.wallet.address), nonce: this.nonce() });
    this.pairing = { code, madeAt: Date.now(), checked: new Set() };
    return code.text;
  }

  forgetPairingCode(): void {
    this.pairing = null;
  }

  /** The pairing code shown now, while it is under 10 minutes old. */
  private validPairing() {
    return this.pairing && Date.now() - this.pairing.madeAt <= PAIRING.lifetimeMs ? this.pairing : null;
  }

  async checkAddRequest(pairingCode: string, request: string): Promise<AddRequestCheck> {
    await this.read('network');
    const sorted = sortAddRequestCheck(pairingCode, request, { origin: this.config.origin, rpId: this.config.rpId, mlDsaPasskeys: this.mlDsaPasskeysAvailable() });
    if (!sorted.ok) return sorted;
    const pairing = this.validPairing();
    if (pairing?.code.text !== pairingCode) {
      return { ok: false, reason: 'failed-checks', checks: sorted.checks.map((c) => (c.id === 'pairing' ? { id: 'pairing', ok: false } : c)) };
    }
    const id = requestPasskeyId(request);
    if (this.wallet.passkeys.some((p) => p.id === id)) return { ok: false, reason: 'already-added' };
    pairing.checked.add(request.trim());
    return {
      ok: true,
      checks: sorted.checks,
      suggestedName: nextPasskeyName(this.wallet.passkeys.map((p) => p.name)),
      // A P-256 passkey is added with its hardening key; an ML-DSA passkey is post-quantum by itself.
      protection: 'post-quantum',
      confirmWith: this.sessionPasskey()?.name ?? '',
    };
  }

  async approveAddRequest(request: string, name: string): Promise<PasskeyResult<PendingOperation<AddStep>>> {
    // Only a request that passed its checks, against the code still shown.
    if (!this.validPairing()?.checked.has(request.trim())) return { ok: false, reason: 'cancelled' };
    if ((await this.confirmPrepared({ kind: 'approve-request', request, name })) === 'cancelled') return { ok: false, reason: 'cancelled' };
    if (this.takeFlag('actionNetworkOnce')) return { ok: false, reason: 'network' };
    // The code has had its one request.
    this.pairing = null;
    const check = checkPasskeyName(name);
    // As the real wallet: a P-256 passkey hardened, with the hash its request carries.
    const mlDsa = parseAddRequest(request.trim()).publicKey.algorithm !== 'P-256';
    return { ok: true, value: this.addOperation(check.ok ? check.name : nextPasskeyName(this.wallet.passkeys.map((p) => p.name)), mlDsa ? 'ml-dsa-87' : 'p256-hardened', requestPasskeyId(request)) };
  }

  // ---------- Post-quantum protection ----------

  async protectionStep(step: ProtectionStep, passkeyId: string, change: ProtectionChange): Promise<ProtectionStepOutcome> {
    if ((await this.confirmPrepared({ kind: 'protection', step, passkeyId, change })) === 'cancelled') return { ok: false, reason: 'cancelled' };
    if (this.takeFlag('actionNetworkOnce')) return { ok: false, reason: 'network' };
    await this.wait('network');
    if (step === 'step1' && change === 'on' && this.takeFlag('protectionMismatchOnce')) return { ok: false, reason: 'mismatch' };
    const noAnswer = this.submitChange(PROTECTION_TICKETS[step], () => {
      if (step === 'step1') {
        // Turning off: the account is Standard again as soon as step 1 lands.
        if (change === 'off') this.setProtection(passkeyId, 'standard');
        const name = this.wallet.passkeys.find((p) => p.id === passkeyId)?.name ?? '';
        this.unfinished = { kind: 'protection', passkeyId, passkeyName: name, change };
        return;
      }
      // Post-quantum once turning it on is finished, or turning it off undone.
      if (change === (step === 'step2' ? 'on' : 'off')) this.setProtection(passkeyId, 'post-quantum');
      if (this.unfinished?.kind === 'protection') this.unfinished = null;
    });
    return noAnswer ?? { ok: true };
  }

  // ---------- Replacing the recovery code ----------

  forgetNewRecoveryCode(): void {
    // The mock's words are fixed; nothing secret to let go.
  }

  async newRecoveryCode(): Promise<readonly string[]> {
    this.replacementPending = true;
    return NEW_RECOVERY_CODE;
  }

  async getNewRecoveryCheckPositions(): Promise<readonly number[]> {
    return REPLACE_CHECK_POSITIONS;
  }

  async checkNewRecoveryCode(entries: WordEntry[]): Promise<{ position: number }[]> {
    return checkAskedWords(NEW_RECOVERY_CODE, REPLACE_CHECK_POSITIONS, entries).map(({ position }) => ({ position }));
  }

  async approveNewRecoveryCode(): Promise<PasskeyResult<PendingOperation<ReplaceStep>>> {
    if ((await this.confirmPrepared({ kind: 'replace-recovery-code' })) === 'cancelled') return { ok: false, reason: 'cancelled' };
    if (this.takeFlag('actionNetworkOnce')) return { ok: false, reason: 'network' };
    const operation = this.operation<ReplaceStep>(REPLACE_STEPS, (step) => {
      if (step === 'replace' && this.replacementPending) {
        this.wallet.recovery = NEW_RECOVERY_CODE;
        this.replacementPending = false;
      }
    });
    this.unfinished = { kind: 'replace-recovery-code', operation };
    return { ok: true, value: operation };
  }

  // ---------- Before the tap ----------

  /** Ready at once, as the mock has no network to prepare against; unless the switch says otherwise. */
  prepare(action: PasskeyAction): PreparedAction {
    const cost: ActionCost = {
      fee: action.kind === 'top-up' ? NETWORK_FEE : this.networkFee(action.kind),
      locks: action.kind === 'send' && this.addsAsset(action.review) ? BASE_RESERVE : 0n,
      feeBalance: this.wallet.fee,
    };
    const prepared: PreparationState = cost.fee + cost.locks > cost.feeBalance ? 'fee-short' : 'ready';
    let state: PreparationState = this.takeFlag('preparationUnavailableOnce') ? 'unavailable' : this.takeFlag('preparationRefusedOnce') ? 'refused' : prepared;
    const listeners = new Set<() => void>();
    const held = { key: actionKey(action), state: () => state };
    this.preparations.add(held);
    return {
      state: held.state,
      cost: () => (state === prepared ? cost : null),
      subscribe: (listener) => {
        // Released, then watched again (React may do this).
        this.preparations.add(held);
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      retry: () => {
        state = prepared;
        for (const listener of listeners) listener();
      },
      refresh: () => undefined,
      release: () => {
        listeners.clear();
        this.preparations.delete(held);
      },
    };
  }

  /** The tap: asks for the passkey only when this very action is prepared and ready. Else nothing starts ("cancelled"). */
  private confirmPrepared(action: PasskeyAction, untapped = false): Promise<TapResult> {
    const key = actionKey(action);
    const ready = [...this.preparations].some((held) => held.key === key && held.state() === 'ready');
    if (!ready || (untapped && this.flags.untappedRefused)) return Promise.resolve('cancelled');
    const what = confirmationWhat(action, this.sessionPasskey()?.name ?? '');
    return untapped ? this.passkeyPrompt.waitUntapped(this.wait('step'), what) : this.passkeyPrompt.wait(what);
  }

  /** The Relay account does not hold the asset yet: it is added first. */
  private addsAsset({ relay, asset }: SendReview): boolean {
    return relay !== undefined && asset.id !== NATIVE && !this.wallet.feeAssets.has(asset.id);
  }

  /** What a transaction costs here: a swap more than a transfer, unless every one costs the same. */
  private networkFee(kind: PasskeyAction['kind']): Stroops {
    return this.flags.networkFee ?? (kind === 'swap' ? SWAP_FEE : NETWORK_FEE);
  }

  // ---------- Contacts ----------

  async getContacts(): Promise<Contact[]> {
    return [...this.contacts];
  }

  async saveContacts(contacts: readonly Contact[]): Promise<void> {
    if (contacts.length > MAX_CONTACTS || !contacts.every(isContact)) throw new Error('refusing to store malformed contacts');
    this.contacts = [...contacts];
  }

  // ---------- Network ----------

  async getNetwork(): Promise<NetworkSettings> {
    await this.read('quick');
    return { defaultUrl: this.config.rpcUrl, current: this.network };
  }

  async saveNetwork(choice: RpcChoice): Promise<NetworkSaveOutcome> {
    if (choice.mode === 'default') {
      this.network = choice;
      this.balanceSource.reset();
      return { ok: true, checked: false };
    }
    const checked = checkRpcUrl(choice.url, { allowLocalHttp: import.meta.env.DEV });
    if (!checked.ok) return { ok: false, reason: 'not-https' };
    await this.wait('network');
    // Mock rules: another network's name in the address is the wrong network; *.invalid never answers.
    const others = (['mainnet', 'testnet'] as const).filter((n) => n !== this.config.id);
    if (others.some((n) => new RegExp(n === 'mainnet' ? 'mainnet|public' : n, 'i').test(choice.url))) return { ok: false, reason: 'other-network' };
    if (checked.url.hostname.endsWith('.invalid')) return { ok: false, reason: 'no-answer' };
    this.network = { mode: 'custom', url: checked.url.href.replace(/\/$/, '') };
    this.balanceSource.reset();
    return { ok: true, checked: true };
  }

  // ---------- Internals ----------

  private setSession(passkeyId: string | null): void {
    this.sessionPasskeyId = passkeyId;
    this.balanceSource.reset();
  }

  /** A read: rejects with NetworkUnavailable while the network is down. */
  private async read(kind: keyof typeof DELAY, signal?: AbortSignal): Promise<void> {
    await this.wait(kind);
    signal?.throwIfAborted();
    if (this.flags.networkDown) throw new NetworkUnavailable();
  }

  private establishedWallet(kind: 'established' | 'all-pq' | 'with-custom' | 'with-ml-dsa'): MockWallet {
    return {
      address: WALLET_ADDRESS,
      feeAccount: FEE_ACCOUNT,
      balance: ESTABLISHED_BALANCE,
      assets: new Map(),
      feeAssets: new Map(),
      moveAt: null,
      fee: this.feeTarget(),
      keep: this.feeTarget(),
      passkeys: [
        { id: 'pk-1', name: 'manatee#01', protection: kind === 'all-pq' ? 'post-quantum' : 'standard' },
        { id: 'pk-2', name: 'manatee#02', protection: 'post-quantum' },
        // A passkey whose own key is ML-DSA-87 (1Password makes them).
        ...(kind === 'with-ml-dsa' ? [{ id: 'pk-3', name: 'manatee#03', protection: 'post-quantum' as const, key: 'ml-dsa-87' as const }] : []),
      ],
      custom: kind === 'with-custom' ? [{ id: 'rule-3', name: 'team-policy' }] : [],
      recovery: FIRST_RECOVERY_CODE,
      incoming: null,
      unknownCode: false,
    };
  }

  /** The spendable fee balance a full fee account has: what it keeps, less the reserve of one passkey and the recovery code. */
  private feeTarget(): Stroops {
    return AMOUNTS.feeAccountKeeps - ACCOUNT_RESERVE - SIGNER_RESERVE;
  }

  private feeLocked(wallet: MockWallet): Stroops {
    return ACCOUNT_RESERVE + SIGNER_RESERVE * BigInt(wallet.passkeys.length) + BASE_RESERVE * BigInt(wallet.feeAssets.size) + this.keepLocks(wallet.keep);
  }

  /** What the fee account passes on: everything above what it keeps. */
  private intoWallet(received: Stroops): Stroops {
    const keep = AMOUNTS.feeAccountKeeps;
    return received > keep ? received - keep : 0n;
  }

  private sessionPasskey(): MockPasskey | null {
    return this.wallet.passkeys.find((p) => p.id === this.sessionPasskeyId) ?? null;
  }

  private info(passkey: MockPasskey): PasskeyInfo {
    return { kind: 'passkey', ...passkey, key: passkey.key ?? 'p256', inUse: passkey.id === this.sessionPasskeyId };
  }

  private setProtection(id: string, protection: ProtectionLevel): void {
    const passkey = this.wallet.passkeys.find((p) => p.id === id);
    if (passkey) passkey.protection = protection;
  }

  /** `key` p256-hardened: a P-256 passkey, added with protection on, whether made here or on another device. */
  private addOperation(name: string, key: 'ml-dsa-87' | 'p256-hardened', id = this.nextId('pk')): PendingOperation<AddStep> {
    const operation = this.operation<AddStep>(ADD_STEPS, (step) => {
      if (step !== 'add') return;
      this.wallet.passkeys.push(key === 'ml-dsa-87' ? { id, name, protection: 'post-quantum', key } : { id, name, protection: 'post-quantum' });
    });
    this.unfinished = { kind: 'add-passkey', name, operation };
    return operation;
  }

  /** Steps that can stop at "Setting up Relay account" and pick up again, also after a reload. */
  private operation<S extends string>(steps: readonly S[], apply: (step: S) => void): PendingOperation<S> {
    const done: S[] = [];
    const operation: PendingOperation<S> = {
      steps,
      doneSteps: () => [...done],
      prepareRetry: () => {
        if (!this.takeFlag('retryUnavailableOnce')) return null;
        let state: PreparationState = 'unavailable';
        const listeners = new Set<() => void>();
        return {
          state: () => state,
          subscribe: (listener) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
          retry: () => {
            state = 'ready';
            for (const listener of listeners) listener();
          },
          refresh: () => undefined,
          release: () => listeners.clear(),
        };
      },
      run: async (onStep) => {
        for (const step of steps) {
          if (done.includes(step)) continue;
          onStep(step);
          await this.wait('step');
          if (step === 'fee-account' && this.takeFlag('operationStopsOnce')) return { ok: false, stoppedAt: step };
          if (step === 'fee-account' && this.takeFlag('operationRefusedOnce')) return { ok: false, stoppedAt: step, gone: true };
          apply(step);
          this.balanceSource.invalidate();
          done.push(step);
        }
        if (this.unfinished && 'operation' in this.unfinished && this.unfinished.operation === operation) this.unfinished = null;
        return { ok: true };
      },
    };
    return operation;
  }

  private store(ticket: SubmissionTicket, fee: Stroops, apply: () => void, swap: Pick<StoredSubmission, 'received' | 'late' | 'problem'> = {}): SubmissionTicket {
    this.submissions.set(ticket.hash, {
      ticket,
      apply,
      fee,
      noAnswer: this.takeFlag('sendNoAnswerOnce'),
      expires: this.takeFlag('submissionExpiresOnce'),
      refused: this.takeFlag('submissionRefusedOnce'),
      ...swap,
      settled: null,
    });
    return ticket;
  }

  /**
   * An account change, signed once. Normally it lands at once; with the
   * switches on, it gets no answer and waits to be tried again (or expires).
   */
  private submitChange(change: AccountChange, apply: () => void): NoAnswer | Refused | null {
    if (this.takeFlag('submissionRefusedOnce')) return { ok: false, reason: 'failed' };
    const noAnswer = this.takeFlag('accountChangeNoAnswerOnce');
    const expires = this.takeFlag('accountChangeExpiresOnce');
    if (!noAnswer && !expires) {
      apply();
      this.balanceSource.invalidate();
      return null;
    }
    const ticket: SubmissionTicket = { kind: 'account-change', hash: this.hash(), authExpiresAtLedger: this.ledger + AUTH_LEDGERS, change };
    this.submissions.set(ticket.hash, { ticket, apply, fee: 0n, noAnswer: false, expires: false, refused: false, settled: null });
    // An expiring change: the ledgers pass while nobody answers.
    if (expires) this.ledger = ticket.authExpiresAtLedger + 1;
    return { ok: false, reason: 'no-answer', ticket };
  }

  private settle(stored: StoredSubmission, status: 'confirmed' | 'expired' | 'failed'): SubmissionOutcome {
    if (status === 'confirmed') {
      stored.apply();
      this.balanceSource.invalidate();
    }
    stored.settled = outcomeOf(stored, status);
    return stored.settled;
  }

  private takeFlag(
    name:
      | 'createPasskeyCancelledOnce'
      | 'setupStopsOnce'
      | 'testXlmFailsOnce'
      | 'setupNetworkDownOnce'
      | 'sendNoAnswerOnce'
      | 'submissionExpiresOnce'
      | 'operationStopsOnce'
      | 'operationRefusedOnce'
      | 'retryUnavailableOnce'
      | 'protectionMismatchOnce'
      | 'newPasskeyUnsupportedOnce'
      | 'accountChangeNoAnswerOnce'
      | 'accountChangeExpiresOnce'
      | 'moveOutNoAnswerOnce'
      | 'submissionRefusedOnce'
      | 'newPasskeyExistsOnce'
      | 'actionNetworkOnce'
      | 'preparationUnavailableOnce'
      | 'preparationRefusedOnce'
      | 'swapQuoteUnavailableOnce'
      | 'swapPriceMovedOnce'
      | 'swapPasskeyTooLateOnce'
      | 'swapExpiresOnce'
      | 'swapEarlierWentThroughOnce',
  ): boolean {
    const value = this.flags[name];
    this.flags[name] = false;
    return value;
  }

  private wait(kind: keyof typeof DELAY): Promise<void> {
    return sleep(DELAY[kind] * this.speed);
  }

  private nextId(prefix: string): string {
    this.counter += 1;
    return `${prefix}-${this.counter}`;
  }

  /** A pairing nonce: deterministic in the mock, random in the real wallet. */
  private nonce(): Uint8Array {
    this.counter += 1;
    return hkdfSeed(ascii('manatee-wallet/mock/nonce'), ascii(String(this.counter))).slice(0, 16);
  }

  private relyingParty(): RelyingParty {
    return { id: this.config.rpId, name: 'Manatee Wallet', origin: this.config.origin };
  }

  private hash(): string {
    const id = this.nextId('tx');
    let h = 0x811c9dc5;
    let out = '';
    for (let round = 0; out.length < 64; round += 1) {
      for (const ch of `${id}:${round}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
      out += h.toString(16).padStart(8, '0');
    }
    return out.slice(0, 64);
  }
}

function outcomeOf({ ticket, fee, received, problem }: StoredSubmission, status: 'confirmed' | 'expired' | 'failed'): SubmissionOutcome {
  if (status === 'confirmed') return { status, hash: ticket.hash, fee, ...(received === undefined ? {} : { received }) };
  if (status === 'failed' && problem) return { status, reason: problem };
  return { status };
}

function creationAt(stage: MockCreation['stage'], received: Stroops, config: NetworkConfig, mlDsa = mlDsaOn(config)): MockCreation {
  const arrived = received >= AMOUNTS.activationMinimum;
  return {
    stage,
    words: FIRST_RECOVERY_CODE,
    received,
    // The scripted deposit (see getActivation) picks up from the amount set.
    polls: arrived ? 5 : received > 0n ? 2 : 0,
    arrivedAt: arrived ? Date.now() : null,
    setupDone: [],
    mlDsa,
  };
}

/** Whether the network takes ML-DSA passkeys: then a new wallet's first passkey is one. */
function mlDsaOn(config: NetworkConfig): boolean {
  return Boolean(config.contracts.mlDsaPasskeyVerifier && config.contracts.keyRegistry);
}

/**
 * A new device's add request, as spec section 14 has it: a passkey for the
 * account in the pairing code, its fee key, and one assertion over the
 * request's challenge. Null when the passkey gives no PRF output.
 */
async function addRequestFrom(device: PasskeyProvider, pairing: PairingCode): Promise<string | null> {
  const userId = buildUserId(pairing.contractId);
  const created = await device.create({ userId, userName: 'Manatee Wallet', challenge: hkdfSeed(userId, ascii('create')) });
  if (!created.ok) return null;
  // The fee key needs the PRF output: from creation where the browser gives
  // it (Chrome does), else from one more assertion.
  let prf = created.value.prf;
  if (!prf) {
    const first = await device.get({ challenge: new Uint8Array(32), credentialIds: [created.value.credentialId] });
    if (!first.ok) return null;
    prf = first.value.prf;
  }
  const base = { credentialId: created.value.credentialId, feePublicKey: deriveFeeKeyPair(prf, pairing.contractId).publicKey };
  const key = created.value.publicKey;
  const passkey: NewPasskey =
    key.algorithm === 'P-256' ? { ...base, publicKey: key, hardeningKeyHash: mlDsaPublicKeyHash(deriveHardeningKeyPair(prf, pairing.contractId).publicKey) } : { ...base, publicKey: key };
  const signed = await device.get({ challenge: addRequestChallenge(pairing, passkey), credentialIds: [created.value.credentialId] });
  return signed.ok ? buildAddRequest(passkey, signed.value) : null;
}

/** The id the wallet lists the request's passkey by once it is added. */
function requestPasskeyId(request: string): string {
  return toBase64Url(parseAddRequest(request.trim()).credentialId);
}

/** The mock's wait between creating a passkey and confirming it. */
function pause(ms: number | undefined): Promise<void> {
  return ms && ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

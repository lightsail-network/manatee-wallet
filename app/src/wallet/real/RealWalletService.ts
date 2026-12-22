// The wallet on a real network: passkeys through a PasskeyProvider, the
// network through @manatee/chain, what must survive a reload in the
// DeviceStore. Implements creating a wallet, signing in, sending, settings
// and the recovery code behind the WalletService the screens already use.
//
// Secrets:
// - a PRF output is used and wiped in the task that received it;
// - the fee key is held for the session by FeeKey (non-extractable WebCrypto
//   where possible), never stored, logged or put in an error;
// - recovery code words live only from showing them to finishing the creation
//   or replacement; keys derived from them are wiped when their step is done;
// - the one-time deploy key is wiped as soon as the creation request is signed.
//
// Stored before the action it protects: the creation plan before the fee
// address is shown, a transaction's record before it is submitted, an
// operation's remaining steps before the first one runs.

import {
  type AccountSigner,
  type ChainConfig,
  type BalanceRead,
  BASE_RESERVE,
  recordFirstRelayTransfer,
  type ClassicAccount,
  type ContractCall,
  type Outcome,
  type PreparedCall,
  type PresignedCheck,
  type SubmitOptions,
  type TxRecord,
  ContractCallError,
  FEE_RULES,
  PRESIGNED_CHECK_LEDGERS,
  ArchivedEntriesError,
  AuthorizationExpiredError,
  AuthorizationMismatchError,
  FeeAccountMissingError,
  FeeTooHighError,
  SharedCodeArchivedError,
  inclusionFee,
  nonceAlreadyUsed,
  nonceState,
  recordAuthorizations,
  type SignedAuthorization,
  signedAuthorizationOf,
  type UnsignedCall,
  RpcClient,
  SignerMismatchError,
  estimateRestoreFee,
  batchCall,
  completeContractCall,
  recordContractCall,
  transferCall,
  checkSend as chainCheckSend,
  creationAddress,
  priceImpact,
  externalFeePayer,
  feeAccountStatus,
  feeSignerHousekeeping,
  lookupRecoveryIndex,
  mlDsaSignature,
  passkeySignature,
  planOps,
  planWalletCreation,
  type CreationPlan,
  prepareAddBackupSigner,
  prepareRemoveBackupSigner,
  prepareDeployment,
  prepareFeeSignerChange,
  prepareMoveExcess,
  prepareClassic,
  createAccountOp,
  checkRecord,
  paymentOp,
  presignCheck,
  readBalances,
  readClassicAccount,
  readMemoRequired,
  readTokenBalance,
  readWalletAccount,
  byOrder,
  canReceiveAsset,
  type ListedAsset,
  runPresignedChecks,
  checkPasskeyRule,
  supportsMlDsaPasskeys,
  checkRecoveryRule,
  signInData,
  simulateSignedCall,
  submitRecord,
  verifyCreation,
  walletContracts,
} from '@manatee/chain';
import {
  COSE_ALGORITHM,
  type AccountView,
  type Op,
  type PairingCode,
  type NewPasskey,
  type PasskeyPublicKeys,
  type PasskeyRule,
  type Signer,
  type SignerSignature,
  addPasskeyOps,
  addRequestChallenge,
  base64Decode,
  batchArgs,
  buildAddRequest,
  buildUserId,
  bytesToHex,
  classifyDestination,
  decodeAccountAddress,
  decodeAuthEntry,
  decodeContractAddress,
  deriveFeeSeed,
  deriveHardeningKeyPair,
  deriveRecoveryKeys,
  ed25519KeyPairFromSeed,
  encodeAccountAddress,
  encodeContractAddress,
  equalBytes,
  generateEphemeralKeyPair,
  generateRecoveryCode,
  hexToBytes,
  makePairingCode,
  PAIRING,
  mlDsaPublicKeyHash,
  parseAddRequest,
  parsePairingCode,
  parseUserId,
  passkeySigner,
  hardeningSigner,
  protectionOffStep1Ops,
  protectionOffStep2Ops,
  protectionOnStep1Ops,
  protectionOnStep2Ops,
  recoveryCodeToSeed64,
  removeRuleOps,
  renameRuleOps,
  replaceRecoveryOps,
  rulesForCredential,
  ruleProtection,
  secureRandomBytes,
  wipe,
  type Ed25519KeyPair,
  type RecoveryKeys,
  selfCheckRecoveryKeys,
  verifyPasskeyAssertion,
  type PasskeyKeyData,
  type PasskeyPublicKey,
} from '@manatee/core';
import { checkDestination, isAccountAddress, normalizeAddress, shortAddress } from '../../lib/address';
import type { Stroops } from '../../lib/amount';
import { NATIVE, XLM_ASSET, assetInfo, heldAssets, type AssetInfo } from '../../lib/assets';
import { fromBase64Url, toBase64Url } from '../../lib/base64url';
import { checkPasskeyName, nextPasskeyName } from '../../lib/names';
import { checkAskedWords, type WordEntry } from '../../lib/recovery';
import { checkRpcUrl } from '../../lib/rpc';
import { DEFAULT_SWAP_MARGIN, type SwapMargin } from '../../lib/swapMargin';
import type { NetworkConfig } from '../../config/networks';
import { BalanceCache } from '../BalanceCache';
import { actionKey, checkRecoveryInput, firstTicket, type OperationStep, prepareSendDraft, topUpPlan, randomCheckPositions, readPairingText, sortAddRequestCheck } from '../common';
import { NetworkUnavailable } from '../errors';
import type { WalletService } from '../WalletService';
import type {
  AccountChange,
  AccountRule,
  ActivationStatus,
  AddRequestCheck,
  AddStep,
  Balances,
  CeremonyOutcome,
  CreationState,
  EnvironmentCheck,
  JoinOutcome,
  JoinRequestOutcome,
  MoveOutOutcome,
  NetworkSaveOutcome,
  NetworkSettings,
  NewPasskeyOutcome,
  NewPasskeyOptions,
  NewPasskeyType,
  NoAnswer,
  PairingCodeCheck,
  PairingInfo,
  PasskeyAction,
  PasskeyInfo,
  PasskeyResult,
  PreparedAction,
  PendingOperation,
  ProtectionChange,
  ProtectionLevel,
  ProtectionStepOutcome,
  RecoveryCheck,
  RecoveryInput,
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
  StepOutcome,
  SubmissionKind,
  SubmissionOutcome,
  SubmissionTicket,
  SwapConfirmation,
  SwapOffer,
  SwapOrder,
  SwapProblem,
  SwapQuote,
  SwapRequest,
  SwapVenue,
  TicketAsset,
  TicketOf,
  TopUpQuote,
  UnfinishedOperation,
  WalletSession,
} from '../types';
import { chainConfigFor, isNetworkFailure, reading } from './chainConfig';
import { debugNote, debugOn } from '../../debug/passkeyLog';
import { mlDsaAlgorithmsOffered, mlDsaPin } from '../../debug/mlDsaPin';
import { CeremonyPrompt, type CeremonyStart } from './CeremonyPrompt';
import { type FeeKey, holdFeeKey } from './feeKey';
import { type Built, PreparationRefused, Preparations } from './preparations';
import type { CeremonyResult, CreatedPasskey, PasskeyAssertion, PasskeyProvider } from './passkeys/PasskeyProvider';
import { addAsset, canAddAsset, moveReceipts, relayIdle, removeAsset, type RelayAccount } from './relay';
import { bestQuote, priceMovedAt, quoteAt, quoteBy, receivedAt, recordAt, swapProblem, type VenueQuote } from './swapVenues';
import type { DeviceStore } from './storage/DeviceStore';
import type { Contact } from '../../lib/contacts';
import { SignedSwaps, type SwapNonce } from './storage/SignedSwaps';
import type { StoredOperation, StoredStep, StoredSubmission, UnfinishedCreation } from './storage/records';

/** A hundredth of an XLM: swap fee estimates are rounded up to it. */
const XLM_HUNDREDTH = 100_000n;
/**
 * How long a swap's authorisation is valid, about two minutes. Short: a swap
 * that fails on the ledger leaves it unused, and it could still be applied
 * until then. Not shorter: a hardware key takes its time, and the network has
 * to be done within it too.
 */
const SWAP_LEDGERS = 24;
/** How many times, a second apart, a transaction refused as too late is looked up before it counts as expired. */
const LATE_CHECKS = 15;
/** How often waitForJoin looks for the new passkey on the account. */
const JOIN_POLL_MS = 3_000;
/** Replacing the recovery code: the old backup signer off, the batch, the new backup signer on. */
const REPLACE_STEPS: readonly ReplaceStep[] = ['old-backup', 'replace', 'fee-account'];
/** Steps the fee key signs when they run; the others were signed by a passkey beforehand. */
const FEE_KEY_STEPS: ReadonlySet<string> = new Set(['fee-account', 'old-backup']);
/** At most this many fee account transactions in one fee account step: each makes one signer change. */
const FEE_ACCOUNT_ROUNDS = 6;
/** Ledgers setup may take before its checks run. */
const SETUP_LEDGERS = 60;
const SETUP_STEPS: readonly SetupStep[] = ['account', 'check', 'fee-account', 'move'];

/** Stops a preparation once the entries are restored, before anyone is asked to sign. */
/** A rule's passkey fields as core builds key data from them; protection exists for P-256 passkeys only. */
function p256Fields(passkey: PasskeyKeyData): PasskeyPublicKeys {
  if (passkey.algorithm !== 'P-256') throw new Error('post-quantum protection is for P-256 passkeys');
  return { publicKey: { algorithm: 'P-256', bytes: passkey.publicKey }, feePublicKey: passkey.feePublicKey, credentialId: passkey.credentialId };
}

/** A stored passkey key: hex bytes and its algorithm; records from before ML-DSA passkeys are P-256. */
function storedKey(stored: { publicKey: string; algorithm?: PasskeyPublicKey['algorithm'] }): PasskeyPublicKey {
  return { algorithm: stored.algorithm ?? 'P-256', bytes: hexToBytes(stored.publicKey) };
}

/** The settings label of a passkey's key. */
function keyLabel(algorithm: PasskeyPublicKey['algorithm']): PasskeyInfo['key'] {
  return algorithm === 'ML-DSA-87' ? 'ml-dsa-87' : algorithm === 'ML-DSA-65' ? 'ml-dsa-65' : algorithm === 'ML-DSA-44' ? 'ml-dsa-44' : 'p256';
}

/** The first passkey's rule name. */
const FIRST_PASSKEY_NAME = 'manatee#01';

/**
 * What a password manager shows as the passkey's username: the short wallet
 * address and the passkey's rule name, as "CDLV…JBFJ manatee#01". No wallet
 * or network name: the password manager titles the item with the site, which
 * says both.
 */
export function passkeyUserName(account: string, ruleName: string): string {
  return `${shortAddress(account)} ${ruleName}`;
}

/** Chain errors after which a step is stopped and can be tried again later (not a bug). */
function stoppableChainError(error: unknown): boolean {
  return (
    isNetworkFailure(error) ||
    error instanceof ContractCallError ||
    error instanceof FeeAccountMissingError ||
    error instanceof FeeTooHighError ||
    error instanceof SharedCodeArchivedError ||
    error instanceof AuthorizationMismatchError ||
    error instanceof ArchivedEntriesError ||
    error instanceof AuthorizationExpiredError
  );
}


/** A prepared call after its tap: signed and assembled, or why not. */
type Signed = { ok: true; prepared: PreparedCall } | { ok: false; reason: 'cancelled' | 'network' | 'mismatch'; unsent?: Unsent };

/** A replaceable call signed and not sent: whoever asked for it finds out why, then has it prepared again. */
interface Unsent {
  unsigned: UnsignedCall;
  error: unknown;
}

/** A ceremony that did not give an assertion: cancelled, or no PRF here. */
class CeremonyStopped extends Error {
  constructor(readonly reason: 'cancelled' | 'unsupported') {
    super(`passkey ceremony ${reason}`);
    this.name = 'CeremonyStopped';
  }
}

/** A signed step of an operation can no longer land: its authorisation expired or the network refused it. */
class SignedStepLost extends Error {
  constructor() {
    super('a signed step can no longer land');
    this.name = 'SignedStepLost';
  }
}

/** The PRF output of this confirmation does not give the keys it gave before. */
class PrfMismatch extends Error {
  constructor() {
    super('the passkey gave a different PRF output');
    this.name = 'PrfMismatch';
  }
}

interface Session {
  account: string;
  contractId: Uint8Array;
  credentialId: Uint8Array;
  feeKey: FeeKey;
  feeAccount: string;
  /** The key of the passkey in use: an ML-DSA passkey's signatures carry it. */
  passkeyKey: PasskeyPublicKey;
  /** The passkey's user.id, as the password manager keeps it (null when unknown): its name there is changed by it. */
  userHandle: Uint8Array | null;
  /** Hardening key hashes by credential (Base64Url), from PRF outputs of this session. */
  hardening: Map<string, Uint8Array>;
  unknownCode: boolean;
  view: AccountView;
  /** The account's archived entries, as last read: the next transaction restores them, at the fee account's cost. */
  archived: readonly string[];
}

/** A creation up to its recovery code, before the request is signed, in memory only. */
interface Draft {
  ephemeral: Ed25519KeyPair;
  account: string;
  contractId: Uint8Array;
  credentialId: Uint8Array;
  publicKey: PasskeyPublicKey;
  /** The user.id the passkey was made with. */
  userId: Uint8Array;
  /** The fee key's public key from the PRF output at creation, to compare at the confirmation. */
  feeAtCreation: Uint8Array | null;
  confirmed: { feeKey: FeeKey; feePublicKey: Uint8Array; hardeningKeyHash: Uint8Array; check: PresignedCheck } | null;
  words: string[] | null;
  positions: number[];
}

/** The fee key of a wallet being created, after the confirmation or after signing in to continue. */
interface CreationKey {
  account: string;
  credentialId: Uint8Array;
  feeKey: FeeKey;
  hardeningKeyHash: Uint8Array;
  /** The passkey's user.id (null when the browser did not say): what renaming it in the password manager names. */
  userHandle: Uint8Array | null;
}

export interface RealWalletOptions {
  network: NetworkConfig;
  passkeys: PasskeyProvider;
  store: DeviceStore;
  /** Tests only: how long the creation's pre-signed checks stay valid (default about 30 days). */
  checkValidForLedgers?: number;
}

export class RealWalletService implements WalletService {
  readonly passkeyPrompt = new CeremonyPrompt();
  private readonly network: NetworkConfig;
  private readonly passkeys: PasskeyProvider;
  private readonly store: DeviceStore;
  private readonly checkValidForLedgers: number;
  private chainConfig: ChainConfig | null;
  private rpcChoice: RpcChoice = { mode: 'default' };
  /** Counts endpoint saves, so only the latest applies. */
  private rpcSaves = 0;
  private readonly rpcLoaded: Promise<void>;

  /** The choice for swaps, once read or made. */
  private margin: SwapMargin | null = null;
  private session: Session | null = null;
  readonly balanceSource = new BalanceCache();
  private draft: Draft | null = null;
  private creationKey: CreationKey | null = null;
  /** The stored creation as last read or written: sign-in needs it before its first await. */
  private creationCache: UnfinishedCreation | null = null;
  private readonly creationLoaded: Promise<UnfinishedCreation | null>;
  private creationKnown = false;
  private funded = false;
  private arrivedAt: number | null = null;
  /** A fee key whose account holds XLM of a creation that cannot finish here. */
  private orphan: { feeKey: FeeKey; feeAccount: string } | null = null;
  private joining: (CreationKey & { contractId: Uint8Array; publicKey: PasskeyPublicKey }) | null = null;
  /** A passkey made to add on this device; a P-256 one with its hardening key, to be added hardened. */
  private additional: { name: string; passkey: PasskeyPublicKeys; hardeningKeyHash: Uint8Array | null } | null = null;
  /** The new recovery code while it is replaced; `publicKeys` once its batch is built (public keys only, hex). */
  /** The name a passkey made by joining will most likely get, from the account read with the pairing code. */
  private joinName: { account: string; name: string } | null = null;
  private replacement: { words: string[]; positions: number[]; publicKeys?: { publicKey: string; backupFeeSignerPublicKey: string }; approved?: boolean } | null = null;
  /** The pairing code shown: good for one request, for 10 minutes, for this session's wallet. */
  private pairing: { code: PairingCode; account: string; madeAt: number; used: boolean } | null = null;
  /** Add requests that passed checkAddRequest, with the pairing code they were checked against. */
  private readonly checkedRequests = new Map<string, string>();
  private readonly settled = new Map<string, SubmissionOutcome>();
  private readonly operations = new Map<string, PendingOperation<string>>();
  // Only an in-session confirmation may create a new classic payment. After
  // reload we can check the first leg or resume a signed payment by hash.
  private readonly relayApprovals = new Map<string, SendReview>();
  private queue: Promise<unknown> = Promise.resolve();
  private moving = false;
  /** Signing precedes adding a new asset. No payment has been submitted at this point. */
  private firstRelay: {
    ticket: SubmissionTicket;
    asset: ListedAsset;
    unsigned: UnsignedCall;
    signatures: SignerSignature[];
  } | null = null;
  /** The creation transaction's fee, estimated once the XLM has arrived. */
  private creationFee: bigint | null = null;
  /** What a transaction the fee account was last found short for needs, spendable. */
  private feeNeed: Stroops | null = null;
  /** Actions signed and not sent, by wallet and action key: whose authorisation, its nonce, and the ledger it is valid until. */
  private readonly held = new Map<string, { account: string; nonce: bigint | null; expirationLedger: number }>();
  private readonly signedSwaps: SignedSwaps;
  private readonly preparations = new Preparations(async () => (await this.requireChain().rpc.getLatestLedger()).sequence);

  constructor(options: RealWalletOptions) {
    this.network = options.network;
    this.passkeys = options.passkeys;
    this.store = options.store;
    this.signedSwaps = new SignedSwaps(options.store);
    this.checkValidForLedgers = options.checkValidForLedgers ?? PRESIGNED_CHECK_LEDGERS;
    this.chainConfig = chainConfigFor(this.network, this.network.rpcUrl);
    this.rpcLoaded = this.loadRpcChoice();
    this.creationLoaded = this.loadCreation();
  }

  // ---------- State ----------

  async checkEnvironment(): Promise<EnvironmentCheck> {
    if (!this.chainConfig) return { supported: false, reason: 'network' };
    const can = await this.passkeys.capabilities();
    return can.webauthn && can.prf !== false ? { supported: true } : { supported: false, reason: 'browser' };
  }

  async checkNetwork(): Promise<void> {
    const cfg = this.chainConfig;
    if (!cfg) return;
    await reading(() => cfg.rpc.getLatestLedger());
  }

  async getSession(): Promise<WalletSession | null> {
    const s = this.session;
    if (!s) return null;
    return { address: s.account, feeAccount: s.feeAccount, passkey: this.sessionPasskeyInfo(s), unknownCode: s.unknownCode };
  }

  async getCreation(): Promise<CreationState | null> {
    if (this.draft?.confirmed) return { stage: 'recovery-code' };
    const stored = await this.loadCreation();
    if (!stored) return null;
    if (!this.creationKey || this.creationKey.account !== stored.plan.account) return { stage: 'resume' };
    if (stored.stage === 'deployed' || this.funded) return { stage: 'setup' };
    return { stage: 'activate' };
  }

  async getPendingSubmission<K extends SubmissionKind = SubmissionKind>(kind?: K): Promise<TicketOf<K> | null> {
    const tickets = (await this.submissionsHere()).map((s) => s.ticket);
    return firstTicket(this.firstRelay ? [this.firstRelay.ticket, ...tickets] : tickets, kind);
  }

  async getPendingOperation(): Promise<UnfinishedOperation | null> {
    const s = this.session;
    if (!s) return null;
    const stored = await this.operationsHere();
    for (const op of stored) {
      if (op.kind === 'protection') {
        // Still half done? Another device may have finished or undone it. Without the network: as stored.
        let fresh: Session | null = null;
        try {
          fresh = await reading(() => this.refreshView(s));
        } catch (error) {
          if (!(error instanceof NetworkUnavailable)) throw error;
        }
        const rules = fresh ? rulesForCredential(fresh.view, fromBase64Url(op.credentialId) ?? new Uint8Array()) : [null, null];
        if (rules.length < 2) {
          await this.dropOperation(op.id);
          continue;
        }
        return { kind: 'protection', passkeyId: op.credentialId, passkeyName: op.passkeyName, change: op.change };
      }
      return this.unfinishedOf(op);
    }
    return null;
  }

  // ---------- Creating a wallet ----------

  async createPasskey(type?: NewPasskeyType): Promise<CeremonyOutcome> {
    const cfg = this.chainConfig;
    if (!cfg) return { ok: false, reason: 'unsupported' };
    const algorithms = this.algorithmsFor(type);
    if (algorithms === null) return { ok: false, reason: 'unsupported' };
    // The one-time deploy key gives the address. Nothing awaits
    // before the ceremony starts, so it keeps the tap's user activation.
    const ephemeral = generateEphemeralKeyPair();
    const account = creationAddress(cfg, ephemeral.secretKey);
    const contractId = decodeContractAddress(account);
    this.forgetDraft();
    const userId = buildUserId(contractId);
    const result = await this.passkeyPrompt.run(
      'now',
      (signal) =>
        this.passkeys.create({
          userId,
          userName: passkeyUserName(account, FIRST_PASSKEY_NAME),
          challenge: secureRandomBytes(32),
          ...(algorithms ? { algorithms } : {}),
          signal,
          purpose: 'create wallet',
          start: 'now',
        }),
      (late) => this.lateCreation(late),
    );
    if (result === 'cancelled' || !result.ok) {
      wipe(ephemeral.secretKey);
      if (result !== 'cancelled') diagnose('creating the passkey', result);
      if (result !== 'cancelled' && result.reason === 'failed' && result.problem === 'not-supported') return { ok: false, reason: 'unsupported' };
      return { ok: false, reason: 'cancelled' };
    }
    const created = result.value;
    let feeAtCreation: Uint8Array | null = null;
    if (created.prf) {
      feeAtCreation = feePublicKeyOf(created.prf, contractId);
      wipe(created.prf);
    }
    this.draft = {
      ephemeral,
      account,
      contractId,
      credentialId: created.credentialId,
      publicKey: created.publicKey,
      userId,
      feeAtCreation,
      confirmed: null,
      words: null,
      positions: [],
    };
    return { ok: true };
  }

  async confirmNewPasskey(): Promise<CeremonyOutcome> {
    const cfg = this.requireChain();
    const d = this.draft;
    if (!d) return { ok: false, reason: 'cancelled' };
    // Confirmed already, and only the recovery index check waited for the network: no second confirmation.
    if (d.confirmed) return this.draftRecoveryCode(cfg, d);
    let expiresAt: number;
    try {
      expiresAt = (await cfg.rpc.getLatestLedger()).sequence + this.checkValidForLedgers;
    } catch (error) {
      // The passkey exists; its check waits for the network ("Try again").
      if (isNetworkFailure(error)) return { ok: false, reason: 'network' };
      throw error;
    }
    let confirmed: Omit<NonNullable<Draft['confirmed']>, 'check'> | null = null;
    // The confirmation: one that gives the PRF output, checks it against
    // creation's, checks the signature locally, and signs the passkey's check.
    // Which PRF value counts: sign-in gives a get() value, so a confirmation's.
    // - creation gave a value and the confirmation matches it: done;
    // - creation gave none: the confirmation's value is used;
    // - creation gave one that differs: one more confirmation (a tap on the
    //   panel), and the two confirmations must agree, else this passkey stops.
    const sign: AccountSigner = async (request) => {
      const a = await this.assertion('auto', request.digest, [d.credentialId], 'creation confirm');
      const feeSeed = deriveFeeSeed(a.prf, d.contractId);
      let held = false;
      try {
        const feePublicKey = feePublicKeyFromSeed(feeSeed);
        if (!d.feeAtCreation) {
          diagnose('confirming the new passkey', 'no PRF value at creation; the confirmation’s value is used');
        } else if (equalBytes(d.feeAtCreation, feePublicKey)) {
          diagnose('confirming the new passkey', 'the PRF values at creation and confirmation agree');
        } else {
          const again = await this.assertion('auto', secureRandomBytes(32), [d.credentialId], 'creation confirm again');
          const agree = equalBytes(feePublicKeyOf(again.prf, d.contractId), feePublicKey);
          wipe(again.prf);
          diagnose(
            'confirming the new passkey',
            agree ? 'the PRF value at creation differed; two confirmations agree, their value is used' : 'the PRF values of two confirmations differ',
          );
          if (!agree) throw new PrfMismatch();
        }
        const hardeningKeyHash = hardeningKeyHashOf(a.prf, d.contractId);
        // The signature first: a passkey whose signature does not check never gets a fee key held.
        const signer = passkeySigner(walletContracts(cfg), { publicKey: d.publicKey, feePublicKey, credentialId: d.credentialId });
        const signatures = [passkeySignature(signer, a, d.publicKey)];
        // A P-256 passkey's rule 0 is hardened from the start: its check carries the hardening key's signature too.
        if (d.publicKey.algorithm === 'P-256') signatures.push(hardeningSignature(hardeningSigner(walletContracts(cfg), hardeningKeyHash), a.prf, d.contractId, request.digest));
        held = true;
        const feeKey = await holdFeeKey(feeSeed);
        confirmed = { feeKey, feePublicKey, hardeningKeyHash };
        return signatures;
      } finally {
        wipe(a.prf);
        if (!held) wipe(feeSeed);
      }
    };
    let check: PresignedCheck;
    try {
      check = await presignCheck(cfg, { account: d.account, ruleId: 0, expiresAt, sign });
    } catch (error) {
      if (error instanceof CeremonyStopped && error.reason === 'cancelled') return { ok: false, reason: 'cancelled' };
      if (error instanceof CeremonyStopped || error instanceof PrfMismatch || error instanceof SignerMismatchError) {
        // No usable PRF, or a signature that does not check: no wallet with this passkey. It is cleaned up.
        // forgetDraft tells the password manager.
        this.forgetDraft();
        return { ok: false, reason: 'unsupported' };
      }
      throw error;
    }
    const done = confirmed as Omit<NonNullable<Draft['confirmed']>, 'check'> | null;
    if (!done) return { ok: false, reason: 'cancelled' };
    d.confirmed = { ...done, check };
    return this.draftRecoveryCode(cfg, d);
  }

  /** The recovery code, checked against the recovery index first. */
  private async draftRecoveryCode(cfg: ChainConfig, d: Draft): Promise<CeremonyOutcome> {
    try {
      d.words = await this.freshRecoveryCode(cfg);
    } catch (error) {
      if (isNetworkFailure(error)) return { ok: false, reason: 'network' };
      throw error;
    }
    d.positions = randomCheckPositions(randomBelow);
    return { ok: true };
  }

  async getCreationAddress(): Promise<string | null> {
    return this.draft?.account ?? null;
  }

  async getRecoveryCode(): Promise<readonly string[]> {
    return this.draft?.words ?? [];
  }

  async getRecoveryCheckPositions(): Promise<readonly number[]> {
    return this.draft?.positions ?? [];
  }

  async checkRecoveryCode(input: RecoveryInput): Promise<RecoveryCheck> {
    const cfg = this.requireChain();
    const d = this.draft;
    if (!d?.words || !d.confirmed) return { ok: false, reason: 'mismatch', position: 1, invalid: [1] };
    const result = checkRecoveryInput(d.words, d.positions, input);
    if (!result.ok) return result;

    // Sign the creation request with the one-time key; store the plan; then forget the key and words.
    // The recovery code signs nothing the network sees (its signature would carry its ML-DSA public key):
    // its keys are checked here, locally, while the words are in memory.
    const keys = recoveryKeysOf(d.words);
    const { feeKey, feePublicKey, hardeningKeyHash, check } = d.confirmed;
    try {
      if (!selfCheckRecoveryKeys(keys)) throw new Error('the recovery code does not sign and verify');
      const plan = await planWalletCreation(cfg, {
        ephemeralSecretKey: d.ephemeral.secretKey,
        passkey: { publicKey: d.publicKey, feePublicKey, credentialId: d.credentialId },
        // P-256: rule 0 is the two-signer rule, post-quantum from the start. An ML-DSA passkey is already.
        ...(d.publicKey.algorithm === 'P-256' ? { hardeningKeyHash } : {}),
        recovery: {
          publicKey: keys.signing.publicKey,
          backupFeeSignerPublicKey: keys.backupFeeSigner.publicKey,
          lookupSecretKey: keys.lookup.secretKey,
          lookupPublicKey: keys.lookup.publicKey,
        },
        signPasskeyCheck: check,
      });
      await this.saveCreation({
        stage: 'awaiting-funds',
        plan,
        passkey: { credentialId: toBase64Url(d.credentialId), publicKey: bytesToHex(d.publicKey.bytes), algorithm: d.publicKey.algorithm, name: FIRST_PASSKEY_NAME },
        pending: null,
        setupDone: [],
        startedAt: Date.now(),
      });
    } finally {
      wipeRecoveryKeys(keys);
    }
    // Only once the plan is stored: if storing failed, the check can be made again with the same key.
    wipe(d.ephemeral.secretKey);
    this.creationKey = { account: d.account, credentialId: d.credentialId, feeKey, hardeningKeyHash, userHandle: d.userId };
    this.funded = false;
    this.arrivedAt = null;
    d.confirmed = null;
    this.draft = null;
    return { ok: true };
  }

  async getActivation(): Promise<ActivationStatus> {
    const cfg = this.requireChain();
    const creation = await this.loadCreation();
    if (!creation) throw new Error('no wallet is being created');
    const feeAccount = creation.plan.feeAccount;
    const minimum = this.network.amounts.activationMinimum;
    const fee = await reading(() => readClassicAccount(cfg, feeAccount));
    const received = fee.state === 'live' ? fee.value.balance : 0n;
    if (received < minimum && creation.stage !== 'deployed') {
      return { state: received === 0n ? 'waiting' : 'partial', feeAccount, minimum, received };
    }
    this.funded = true;
    this.arrivedAt ??= Date.now();
    // An estimate: what the fee account keeps and the creation transaction's fee, from simulating it.
    if (this.creationFee === null && creation.stage !== 'deployed') {
      try {
        const deploy = await prepareDeployment(cfg, creation.plan, externalFeePayer(feeAccount));
        // The inclusion fee follows the network now (baseFee is only its floor).
        this.creationFee = deploy.resourceFee + (await inclusionFee(cfg, { soroban: true, operations: 1 }));
      } catch (error) {
        if (!stoppableChainError(error)) throw error;
      }
    }
    const into = received - this.network.amounts.feeAccountKeeps - (this.creationFee ?? 0n);
    return { state: 'arrived', feeAccount, minimum, received, intoWallet: into > 0n ? into : 0n, arrivedAt: this.arrivedAt, setupNeedsYou: await this.setupNeedsYou(cfg, creation) };
  }

  get canGetTestXlm(): boolean {
    return this.network.id !== 'mainnet' && this.network.friendbotUrl !== null;
  }

  async getTestXlm(): Promise<{ ok: boolean }> {
    const creation = await this.loadCreation();
    const friendbot = this.network.friendbotUrl;
    if (!creation || !friendbot || this.network.id === 'mainnet') return { ok: false };
    try {
      const response = await fetch(`${friendbot}?addr=${encodeURIComponent(creation.plan.feeAccount)}`);
      return { ok: response.ok };
    } catch {
      return { ok: false };
    }
  }

  /** Whether setup will ask for the passkey: its pre-signed check expired, or is missing. */
  private async setupNeedsYou(cfg: ChainConfig, creation: UnfinishedCreation): Promise<boolean> {
    if (creation.setupDone.includes('check')) return false;
    const { checks, checksExpireAt } = creation.plan;
    // Only the passkey has a check (the recovery code signs none; its rule is compared with the plan).
    if (!checks?.passkey) return true;
    // Setup's first step takes a few ledgers before the checks run.
    const latest = await reading(() => cfg.rpc.getLatestLedger());
    return latest.sequence + SETUP_LEDGERS > checksExpireAt;
  }

  async runSetup(onStep: (running: SetupStep) => void): Promise<SetupOutcome> {
    const cfg = this.requireChain();
    const key = this.creationKey;
    let creation = await this.loadCreation();
    if (!creation || !key || key.account !== creation.plan.account) return { ok: false, stoppedAt: 'account' };
    const payer = key.feeKey.payer(creation.plan.feeAccount);
    const plan = creation.plan;

    for (const step of SETUP_STEPS) {
      if (creation.setupDone.includes(step)) continue;
      onStep(step);
      let ok = false;
      try {
        if (step === 'account') {
          // Deploy, then read the chain whatever the outcome said.
          if ((await verifyCreation(cfg, plan)).state !== 'created') {
            if (creation.pending?.label !== 'create-wallet') {
              const prepared = await prepareDeployment(cfg, plan, payer);
              creation = await this.saveCreation({ ...creation, pending: prepared.record });
            }
            if (creation.pending) {
              const outcome = await this.submit(creation.pending, payer, (r) => this.saveCreation({ ...this.requireCreation(), pending: r }).then(() => undefined));
              // Expired or refused: it never lands, so Try again builds a new one instead of asking about this one forever.
              if (outcome.status === 'expired' || outcome.status === 'failed') creation = await this.saveCreation({ ...this.requireCreation(), pending: null });
            }
          }
          ok = (await verifyCreation(cfg, plan)).state === 'created';
          if (ok) creation = await this.saveCreation({ ...this.requireCreation(), stage: 'deployed', pending: null });
        } else if (step === 'check') {
          ok = (await this.checkCreation(cfg, creation, key)) === 'ok';
        } else if (step === 'fee-account') {
          ok = await this.runCreationTransaction(creation, 'fee-account-backup-signer', () => prepareAddBackupSigner(cfg, plan, payer), payer);
        } else {
          ok = await this.runCreationTransaction(creation, 'move-excess', async () => (await prepareMoveExcess(cfg, { feePayer: payer, wallet: plan.account }))?.record ?? null, payer);
        }
      } catch (error) {
        if (!stoppableChainError(error)) throw error;
        ok = false;
      }
      if (!ok) return { ok: false, stoppedAt: step };
      creation = await this.saveCreation({ ...this.requireCreation(), setupDone: [...this.requireCreation().setupDone, step], pending: null });
    }

    // Set up: this device is signed in with the new wallet.
    const contractId = decodeContractAddress(plan.account);
    let data: Awaited<ReturnType<typeof signInData>>;
    try {
      data = await reading(() => signInData(cfg, { contractId, credentialId: key.credentialId, feePublicKey: key.feeKey.publicKey }));
    } catch (error) {
      // Every step is done; only reading the wallet back waits for the network ("Try again").
      if (error instanceof NetworkUnavailable || isNetworkFailure(error)) return { ok: false, stoppedAt: 'move' };
      throw error;
    }
    if (data.state !== 'ready') return { ok: false, stoppedAt: 'account' };
    this.openSession({
      account: plan.account,
      contractId,
      credentialId: key.credentialId,
      feeKey: key.feeKey,
      hardeningKeyHash: key.hardeningKeyHash,
      passkeyKey: data.publicKey ?? storedKey(creation.passkey),
      userHandle: key.userHandle,
      view: data.wallet.view,
      unknownCode: !data.knownCode,
    });
    await this.rememberAccount({ walletAddress: plan.account, credentialId: toBase64Url(key.credentialId), usedAt: Date.now() });
    await this.store.remove('creation');
    this.creationCache = null;
    this.creationKey = null;
    return { ok: true };
  }

  // ---------- Signing in ----------

  async signIn(options: { credential?: 'any' | 'pending-creation' } = {}): Promise<SignInOutcome> {
    const cfg = this.chainConfig;
    if (!cfg) return { kind: 'unsupported' };
    // The stored creation is read at start-up, long before anyone taps. Nothing
    // is awaited before the prompt (that would cost the tap's user activation):
    // if it is not read yet, any passkey of this site is offered.
    const known = this.creationCache;
    const creationCredential = known ? fromBase64Url(known.passkey.credentialId) : null;
    const credentialIds = options.credential === 'pending-creation' && creationCredential ? [creationCredential] : [];
    // The assertion, started before anything awaits.
    const result = await this.passkeyPrompt.run('now', (signal) => this.passkeys.get({ challenge: secureRandomBytes(32), credentialIds, signal, purpose: 'sign-in', start: 'now' }), lateAssertion);
    if (result === 'cancelled') return { kind: 'cancelled' };
    if (!result.ok) {
      diagnose('signing in', result);
      return result.reason === 'cancelled' ? { kind: 'cancelled' } : ceremonyUnsupported(result) ? { kind: 'unsupported' } : { kind: 'cancelled' };
    }
    const a = result.value;
    try {
      const creation = this.creationKnown ? this.creationCache : await this.creationLoaded;
      return await reading(() => this.signInWith(cfg, a, creation));
    } finally {
      wipe(a.prf);
    }
  }

  async moveOutUnfinished(destination: string): Promise<MoveOutOutcome> {
    const cfg = this.requireChain();
    if (!destination.trim()) return { ok: false, reason: 'empty' };
    if (!isAccountAddress(destination)) return { ok: false, reason: 'not-an-account' };
    const orphan = this.orphan;
    if (!orphan) return { ok: false, reason: 'empty' };
    // Read the way it was checked: spaces and line breaks of a pasted address go.
    const to = normalizeAddress(destination);
    // Back to the fee account itself would burn a fee and leave the XLM where it is.
    if (to === orphan.feeAccount) return { ok: false, reason: 'not-an-account' };
    try {
      if ((await readClassicAccount(cfg, to)).state !== 'live') return { ok: false, reason: 'not-an-account' };
      const payer = orphan.feeKey.payer(orphan.feeAccount);
      const [fee, txFee] = await Promise.all([readClassicAccount(cfg, orphan.feeAccount), moveOutFee(cfg)]);
      const movable = fee.state === 'live' ? movableOf(fee.value, txFee) : 0n;
      if (movable <= 0n) return { ok: false, reason: 'empty' };
      // What the screen says: the account's 1 XLM minimum stays behind.
      const record = await prepareClassic(cfg, { feePayer: payer, operations: [paymentOp(to, movable)], label: 'move-out' });
      const outcome = await this.submit(record, payer);
      if (outcome.status !== 'confirmed') return { ok: false, reason: 'no-answer' };
    } catch (error) {
      if (isNetworkFailure(error)) return { ok: false, reason: 'no-answer' };
      throw error;
    }
    orphan.feeKey.forget();
    this.orphan = null;
    if (this.creationCache?.plan.feeAccount === orphan.feeAccount) {
      await this.store.remove('creation');
      this.creationCache = null;
    }
    return { ok: true };
  }

  // ---------- Adding this device to a wallet ----------

  async readPairingCode(text: string): Promise<PairingCodeCheck> {
    const read = readPairingText(text, this.network.networkPassphrase, (value) => checkDestination(value).ok);
    if (read.ok) {
      // The name the new passkey will most likely get: the next free one. The other device decides;
      // the name shown in the password manager is put right once it has (signalUserDetails).
      this.joinName = null;
      try {
        const cfg = this.requireChain();
        const account = await reading(() => readWalletAccount(cfg, read.pairing.walletAddress));
        if (account.state !== 'missing') this.joinName = { account: read.pairing.walletAddress, name: nextPasskeyName(account.value.view.passkeys.map((p) => p.rule.name)) };
      } catch {
        // Without it, the address alone.
      }
    }
    return read;
  }

  debugProbe(withPrf: boolean): Promise<string> {
    const ids = this.session ? [this.session.credentialId] : [];
    // Started before any await: the tap on "Sign" or "Next" is the one the password manager needs.
    return this.passkeys.probe?.({ credentialIds: ids, prf: withPrf, purpose: `self-test ${withPrf ? 'with' : 'without'} PRF` }) ?? Promise.resolve('failed: not available');
  }

  mlDsaPasskeysAvailable(): boolean {
    return this.chainConfig !== null && supportsMlDsaPasskeys(this.chainConfig);
  }

  /**
   * The COSE list for a new passkey (undefined: the provider's own). ML-DSA-87:
   * the whole list (ML-DSA-87, 65, 44, then P-256), so a password manager picks
   * the first it supports, as WebAuthn intends; null where the network cannot
   * take ML-DSA passkeys. One that fails on the list instead (1Password on iOS
   * did on 2026-12-07) gets the screens' fallback, which asks for P-256 alone.
   * With ?mldsa pinning a parameter set: that one algorithm alone.
   */
  private algorithmsFor(type: NewPasskeyType | undefined): readonly number[] | undefined | null {
    if (type === undefined) return undefined;
    if (type === 'P-256') return [COSE_ALGORITHM['P-256']];
    if (!this.mlDsaPasskeysAvailable()) return null;
    const pin = mlDsaPin();
    if (pin) debugNote(`new passkey: ${pin} alone (?mldsa)`);
    return mlDsaAlgorithmsOffered();
  }

  async createJoinRequest(pairing: PairingInfo, type?: NewPasskeyType, options: NewPasskeyOptions = {}): Promise<JoinRequestOutcome> {
    const algorithms = this.algorithmsFor(type);
    if (algorithms === null) return { ok: false, reason: 'unsupported' };
    const code = parsePairingCode(pairing.code);
    const account = encodeContractAddress(code.contractId);
    const userId = buildUserId(code.contractId);
    const created = await this.passkeyPrompt.run(
      'now',
      (signal) =>
        this.passkeys.create({
          userId,
          userName: this.joinName?.account === account ? passkeyUserName(account, this.joinName.name) : shortAddress(account),
          challenge: secureRandomBytes(32),
          ...(algorithms ? { algorithms } : {}),
          signal,
          purpose: 'join create',
          start: 'now',
        }),
      (late) => this.lateCreation(late),
    );
    if (created === 'cancelled' || !created.ok) {
      return created !== 'cancelled' && created.reason === 'failed' && created.problem === 'not-supported' ? { ok: false, reason: 'unsupported' } : { ok: false, reason: 'cancelled' };
    }
    const { credentialId, publicKey } = created.value;
    await pause(options.confirmAfterMs);
    try {
      // The fee key and the hardening key need the PRF output: from creation where the browser gives it, else from
      // one more confirmation. As at creation, a confirmation's value is what counts: if creation's differs from the
      // signing confirmation's, the request is signed again with the confirmation's value, and the two must agree.
      const fromCreation = created.value.prf !== null;
      let prf = created.value.prf ?? (await this.assertion('auto', secureRandomBytes(32), [credentialId], 'join prf')).prf;
      for (let attempt = 0; ; attempt += 1) {
        const feeSeed = deriveFeeSeed(prf, code.contractId);
        const feePublicKey = feePublicKeyFromSeed(feeSeed);
        const hardeningKeyHash = hardeningKeyHashOf(prf, code.contractId);
        wipe(prf);
        // A P-256 passkey's request carries its hardening key's hash: the other device adds it hardened.
        const passkey: NewPasskey =
          publicKey.algorithm === 'P-256' ? { publicKey, hardeningKeyHash, credentialId, feePublicKey } : { publicKey, credentialId, feePublicKey };
        let signed: PasskeyAssertion;
        try {
          signed = await this.assertion('auto', addRequestChallenge(code, passkey), [credentialId], 'join sign request');
        } catch (error) {
          wipe(feeSeed);
          throw error;
        }
        // The signing confirmation's PRF output must give the keys the request carries, or no request is shown.
        const sameKeys =
          equalBytes(feePublicKeyOf(signed.prf, code.contractId), feePublicKey) &&
          (passkey.hardeningKeyHash === undefined || equalBytes(hardeningKeyHashOf(signed.prf, code.contractId), passkey.hardeningKeyHash));
        if (sameKeys) {
          wipe(signed.prf);
          const feeKey = await holdFeeKey(feeSeed);
          this.joining?.feeKey.forget();
          this.joining = { account, contractId: code.contractId, credentialId, feeKey, hardeningKeyHash, publicKey, userHandle: userId };
          return { ok: true, request: buildAddRequest(passkey, signed) };
        }
        wipe(feeSeed);
        if (attempt > 0 || !fromCreation) {
          wipe(signed.prf);
          diagnose('making the add request', 'the PRF values of two confirmations differ');
          throw new PrfMismatch();
        }
        diagnose('making the add request', 'the PRF value at creation differed; signing again with the confirmation’s');
        prf = signed.prf;
      }
    } catch (error) {
      // The confirmation dismissed: the next try makes another passkey, so this one is no one's.
      if (error instanceof CeremonyStopped && error.reason === 'cancelled') {
        await this.passkeys.signalUnknown(credentialId);
        return { ok: false, reason: 'cancelled' };
      }
      if (error instanceof CeremonyStopped || error instanceof PrfMismatch) {
        await this.passkeys.signalUnknown(credentialId);
        return { ok: false, reason: 'unsupported' };
      }
      throw error;
    }
  }

  async waitForJoin(signal: AbortSignal): Promise<JoinOutcome> {
    const cfg = this.requireChain();
    const j = this.joining;
    if (!j) throw new Error('no add request was made on this device');
    for (;;) {
      if (signal.aborted) throw signal.reason;
      try {
        const data = await signInData(cfg, { contractId: j.contractId, credentialId: j.credentialId, feePublicKey: j.feeKey.publicKey });
        if (data.state === 'ready' && data.rules.length > 0) {
          // As at sign-in: a hardened rule's hardening key must be this passkey's own. Otherwise the wallet does not open.
          if (!data.rules.every((r) => r.kind !== 'p256-hardened' || equalBytes(r.hardeningKeyHash, j.hardeningKeyHash))) {
            diagnose('joining', 'the hardening key on the account is not this passkey’s');
            j.feeKey.forget();
            this.joining = null;
            return { ok: false, reason: 'unsupported' };
          }
          const s = this.openSession({
            account: j.account,
            contractId: j.contractId,
            credentialId: j.credentialId,
            feeKey: j.feeKey,
            hardeningKeyHash: j.hardeningKeyHash,
            passkeyKey: data.publicKey ?? j.publicKey,
            userHandle: j.userHandle,
            view: data.wallet.view,
            unknownCode: !data.knownCode,
          });
          this.joining = null;
          await this.rememberAccount({ walletAddress: j.account, credentialId: toBase64Url(j.credentialId), usedAt: Date.now() });
          this.signalUserName(s);
          return { ok: true, passkey: this.sessionPasskeyInfo(s), walletAddress: j.account };
        }
      } catch (error) {
        if (!isNetworkFailure(error)) throw error;
      }
      await abortableSleep(JOIN_POLL_MS, signal);
    }
  }

  // ---------- Everyday ----------

  lastBalances(): Balances | null {
    return this.balanceSource.last;
  }

  getBalances(): Promise<Balances> {
    return this.balanceSource.read(() => this.loadBalances());
  }

  private async loadBalances(): Promise<Balances> {
    const cfg = this.requireChain();
    const s = this.requireSession();
    // XLM, every listed asset and the fee account, in one request.
    const read = await reading(() => readBalances(cfg, { holder: s.account, tokens: [cfg.nativeToken, ...this.network.assets.map((a) => a.contract)], account: s.feeAccount, accountAssets: this.network.assets }));
    const balanceOf = (token: string) => read.tokens.get(token)?.amount ?? 0n;
    const wallet = balanceOf(cfg.nativeToken);
    const fee = read.account ?? { state: 'missing' as const };
    const status = fee.state === 'live' ? feeAccountStatus(cfg, fee.value) : null;
    const spendable = status?.spendable ?? 0n;
    const feeAssets = byOrder(this.network.assets).flatMap((asset) => {
      const line = read.lines.get(asset.contract);
      return line?.authorized ? [{ ...assetInfo(asset), balance: line.balance }] : [];
    });
    if ((status?.shouldMoveExcess || feeAssets.some((a) => a.balance > 0n)) && relayIdle(read)) this.moveExcess(s, cfg, read);
    return {
      wallet,
      assets: heldAssets(this.network.assets, balanceOf),
      fee: spendable,
      feeLocked: status?.locked ?? 0n,
      feeTarget: this.network.feeRules.keepSpendable,
      feeState: spendable < this.network.amounts.feeEmptyBelow ? 'empty' : spendable < this.network.amounts.feeRemindBelow ? 'low' : 'ok',
      feeAssets,
      incoming: status?.shouldMoveExcess ? status.excess : null,
    };
  }

  listedAssets(): AssetInfo[] {
    return [XLM_ASSET, ...byOrder(this.network.assets).map(assetInfo)];
  }

  async changeRelayAsset(id: string, change: RelayAssetChange, progress?: RelayAssetProgress): Promise<RelayAssetResult> {
    const s = this.requireSession();
    const asset = this.listedAsset(id);
    if (!asset) return 'stopped';
    return this.enqueue(async () => {
      if (this.session !== s) return 'stopped';
      const relay = this.relayAccount(s, this.requireChain());
      try {
        if (change === 'remove') return await removeAsset(relay, asset, progress);
        const result = await addAsset(relay, asset);
        return typeof result === 'bigint' ? 'done' : result;
      } catch (error) {
        if (!stoppableChainError(error)) throw error;
        return 'stopped';
      }
    });
  }

  async memoRequired(address: string): Promise<boolean> {
    return reading(() => readMemoRequired(this.requireChain(), address));
  }

  async prepareSend(draft: SendDraft): Promise<SendPreparation> {
    const cfg = this.requireChain();
    const s = this.requireSession();
    const listed = draft.asset === undefined || draft.asset === NATIVE ? null : this.listedAsset(draft.asset);
    if (listed === undefined) return { ok: false, errors: [{ field: 'asset', reason: 'not-listed' }] };
    const token = listed === null ? cfg.nativeToken : listed.contract;
    const read = await reading(() => readBalances(cfg, { holder: s.account, tokens: [token] }));
    const balance = read.tokens.get(token)?.amount ?? 0n;
    const asset = listed === null ? XLM_ASSET : assetInfo(listed);
    const prepared = prepareSendDraft(draft, {
      network: this.network.id, own: { wallet: s.account, feeAccount: s.feeAccount }, asset, balance, feeEstimate: this.network.amounts.sendFeeEstimate,
    });
    // Another asset to a G or M address: the account must be able to hold it, or nothing is sent.
    if (prepared.ok && listed !== null && (prepared.review.type === 'G' || prepared.review.type === 'M')) {
      const destination = classifyDestination(prepared.review.to);
      const account = destination.kind === 'M' ? destination.base : prepared.review.to;
      const can = await reading(() => canReceiveAsset(cfg, { account, asset: listed, amount: prepared.review.amount }));
      if (!can) return { ok: false, errors: [{ field: 'to', reason: 'cannot-receive' }] };
    }
    return prepared;
  }

  async checkSend(review: SendReview): Promise<SendCheck> {
    const cfg = this.requireChain();
    const s = this.requireSession();
    const listed = this.sendAsset(review);
    const check = await reading(() =>
      chainCheckSend(cfg, { from: s.account, to: review.to, amount: review.amount, ...(listed === null ? {} : { token: listed.contract, asset: listed }) }),
    );
    if (check.problems.includes('cannot-receive')) return { ok: false, reason: 'cannot-receive' };
    if (check.problems.includes('new-account-minimum')) return { ok: false, reason: 'new-account-minimum' };
    return { ok: true };
  }


  /** Passkey: the tap starts the prompt with the send prepared while the review showed. */
  async confirmSend(review: SendReview): Promise<PasskeyResult<SubmissionTicket>> {
    const action = { kind: 'send', review } as const;
    const key = actionKey(action);
    const built = this.preparations.ready(key);
    if (built?.kind === 'call' && built.addAsset) {
      const s = this.requireSession();
      const asset = this.sendAsset(review);
      if (!asset || !review.relay) throw new Error('missing relay asset');
      // A signed authorization is enough to leave Review. The first envelope
      // can be simulated and signed only once the relay accepts this asset.
      const ceremony = this.startAssertion(action, built);
      const result = await this.verifiedSignatures(s, built, ceremony);
      if (!result.ok || this.session !== s) return { ok: false, reason: 'cancelled' };
      this.preparations.spent(key);
      const ticket: SubmissionTicket = {
        kind: 'send', hash: bytesToHex(built.unsigned.digest), authExpiresAtLedger: built.unsigned.expiresAt,
        to: review.to, amount: review.amount.toString(), asset: { id: asset.contract, code: asset.code },
        relay: review.relay, addAsset: true,
      };
      this.firstRelay = { ticket, asset, unsigned: built.unsigned, signatures: result.signatures };
      this.relayApprovals.set(ticket.hash, structuredClone(review));
      return { ok: true, value: ticket };
    }
    const signed = await this.confirmPrepared(action);
    if (!signed.ok) return { ok: false, reason: signed.reason === 'network' ? 'network' : 'cancelled' };
    const record = signed.prepared.record;
    const listed = this.sendAsset(review);
    const ticket: SubmissionTicket = {
      kind: 'send',
      hash: record.hash,
      authExpiresAtLedger: authExpiry(record),
      to: review.to,
      amount: review.amount.toString(),
      ...(review.relay ? { relay: review.relay } : {}),
      ...(listed === null ? {} : { asset: { id: listed.contract, code: listed.code } }),
    };
    await this.saveSubmission({ ticket, record, submittedAt: Date.now() });
    if (review.relay) this.relayApprovals.set(ticket.hash, structuredClone(review));
    return { ok: true, value: ticket };
  }

  get canSwap(): boolean {
    return this.chainConfig !== null && this.network.swapVenues.length > 0;
  }

  swapMargin(): SwapMargin {
    return (this.margin ??= this.store.readNow('swapMargin') ?? DEFAULT_SWAP_MARGIN);
  }

  setSwapMargin(margin: SwapMargin): void {
    this.margin = margin;
    // Not kept where storage is blocked; it still applies for this visit.
    void this.store.write('swapMargin', margin).catch(() => undefined);
  }

  async quoteSwap(request: SwapRequest, signal?: AbortSignal): Promise<SwapQuote> {
    const cfg = this.requireChain();
    const quote = bestQuote(await reading(() => Promise.all(this.network.swapVenues.map(({ venue }) => this.venueQuote(cfg, venue, request, signal)))));
    if (!quote.ok) return quote;
    // So little that less any margin nothing would be left to insist on.
    if (quote.amountOut <= 1n) return { ok: false, reason: 'cannot-swap' };
    const { from, to, amountIn } = request;
    const fee = quote.resourceFee === null ? null : await this.expectedFee(cfg, quote.resourceFee);
    signal?.throwIfAborted();
    return {
      ok: true,
      offer: {
        from, to, amountIn, amountOut: quote.amountOut, path: quote.path,
        feeEstimate: fee === null ? null : ((fee + XLM_HUNDREDTH - 1n) / XLM_HUNDREDTH) * XLM_HUNDREDTH,
      },
    };
  }

  /**
   * Compared with a swap of a hundredth of the amount at the same venue, by
   * whichever brings more: the offer's own path, for which only the network
   * is asked, or the best one for so little, where the venue finds one.
   */
  async getPriceImpact(offer: SwapOffer): Promise<number | null> {
    try {
      const cfg = this.requireChain();
      const amountIn = offer.amountIn / 100n || 1n;
      const answers = await Promise.allSettled([
        quoteBy(cfg, offer.path, { account: this.requireSession().account, amountIn }),
        this.venueQuote(cfg, offer.path.venue, { ...offer, amountIn }),
      ]);
      const reference = bestQuote(answers.flatMap((answer) => (answer.status === 'fulfilled' ? [answer.value] : [])));
      return reference.ok ? priceImpact(offer, reference) : null;
    } catch {
      return null;
    }
  }

  /** Passkey: the tap starts the prompt with the swap prepared while the review showed. */
  async confirmSwap(order: SwapOrder): Promise<SwapConfirmation> {
    switch (order.path.venue) {
      case 'aquarius':
        return this.confirmSwapCall(order);
    }
  }

  /** A swap that is one contract call: signed, assembled and stored, like a send. */
  private async confirmSwapCall(order: SwapOrder): Promise<SwapConfirmation> {
    const cfg = this.requireChain();
    const { venue } = order.path;
    const action = { kind: 'swap', order } as const;
    const prepareAgain = () => this.preparations.invalidate((key) => key === actionKey(action));
    if (this.missesLastSwap(actionKey(action))) {
      // Then in the place of that one.
      prepareAgain();
      return { ok: false, reason: 'cancelled' };
    }
    const signed = await this.confirmPrepared(action);
    if (!signed.ok && signed.unsent) {
      // Known before it is prepared again: a nonce found used is not taken over once more.
      const problem = await this.unsentProblem(cfg, venue, signed.unsent);
      prepareAgain();
      return { ok: false, reason: problem ?? 'network' };
    }
    if (!signed.ok) return { ok: false, reason: signed.reason === 'network' ? 'network' : 'cancelled' };
    const record = signed.prepared.record;
    const ticket: SubmissionTicket = {
      kind: 'swap',
      venue,
      hash: record.hash,
      authExpiresAtLedger: authExpiry(record),
      from: this.ticketAsset(order.from),
      to: this.ticketAsset(order.to),
      amountIn: order.amountIn.toString(),
    };
    await this.saveSubmission({ ticket, record, submittedAt: Date.now() });
    return { ok: true, value: ticket };
  }

  /** Whether another tab signed a swap since this one was prepared: both could go through. */
  private missesLastSwap(key: string): boolean {
    const built = this.preparations.ready(key);
    if (built?.kind !== 'call') return false;
    const last = this.signedSwaps.last(built.unsigned.account);
    // One that had expired, or was used, was forgotten when this was prepared.
    return last !== null && last.nonce !== built.unsigned.nonce;
  }

  /** Why a swap could not be sent after the passkey: the earlier one went through, or its time ran out, however either showed; else by the error it met. Null for network trouble. */
  private async unsentProblem(cfg: ChainConfig, venue: SwapVenue, { unsigned, error }: Unsent): Promise<SwapProblem | null> {
    const problem = swapProblem(venue, error);
    if (problem === 'price-moved') return problem;
    const { account, nonce, expiresAt } = unsigned;
    // Out of time it fails like any refused call when it is simulated. It can be in the next ledger at the
    // earliest and in the one before `expiresAt` at the latest: too late once `expiresAt - 2` has passed.
    const state = await this.nonceAfter(cfg, { account, nonce, expirationLedger: expiresAt - 2 }, error);
    if (state === 'used') return 'earlier-swap';
    return state === 'expired' || error instanceof AuthorizationExpiredError ? 'too-late' : problem;
  }

  /**
   * The authorisation the wallet's last swap was signed with, for the next to
   * take over: null when there is none that can still be used. Used, that swap
   * went through after all, perhaps sent again by someone else: another in its
   * place would be a second one, so none is prepared until the person knows
   * (earlierSwapSeen).
   */
  private async swapToReplace(cfg: ChainConfig, s: Session): Promise<SwapNonce | null> {
    const last = this.signedSwaps.last(s.account);
    if (last === null) return null;
    const state = await nonceState(cfg, { account: s.account, ...last });
    if (state === 'unused') return last;
    if (state === 'used') {
      this.balanceSource.invalidate();
      throw new PreparationRefused({ kind: 'earlier-swap' });
    }
    this.signedSwaps.forget(s.account, last.nonce);
    return null;
  }

  earlierSwapSeen(): void {
    const { account } = this.requireSession();
    const last = this.signedSwaps.last(account);
    if (last !== null) this.swapNonceUsed({ account, ...last });
  }

  /** A swap on this nonce was applied: nothing prepared to take it over can go through any more. */
  private swapNonceUsed({ account, nonce }: SignedAuthorization): void {
    this.signedSwaps.forget(account, nonce);
    this.preparations.invalidate((key) => (JSON.parse(key) as { kind?: unknown }).kind === 'swap');
  }

  /**
   * How the nonce of a swap that did not go through stands; null when that
   * cannot be read. Used: the swap before it was applied, which is then over,
   * and the balances are read again.
   */
  private async nonceAfter(cfg: ChainConfig, authorization: SignedAuthorization, failure: unknown): Promise<Awaited<ReturnType<typeof nonceState>> | null> {
    // Without events, which not every RPC gives, the nonce itself tells.
    const state = nonceAlreadyUsed(failure) ? 'used' : await nonceState(cfg, authorization).catch(() => null);
    if (state === 'used') {
      this.swapNonceUsed(authorization);
      this.balanceSource.invalidate();
    }
    return state;
  }

  private venueQuote(cfg: ChainConfig, venue: SwapVenue, { from, to, amountIn }: SwapRequest, signal?: AbortSignal): Promise<VenueQuote> {
    return quoteAt(cfg, venue, { account: this.requireSession().account, tokenIn: this.swapToken(cfg, from), tokenOut: this.swapToken(cfg, to), amountIn, ...(signal ? { signal } : {}) });
  }

  /** The token contract of an asset swapped: XLM's, or one from this network's list. */
  private swapToken(cfg: ChainConfig, id: string): string {
    if (id === NATIVE) return cfg.nativeToken;
    const listed = this.listedAsset(id);
    if (!listed) throw new Error('the asset is not listed on this network');
    return listed.contract;
  }

  private ticketAsset(id: string): TicketAsset {
    const listed = id === NATIVE ? undefined : this.listedAsset(id);
    return listed ? { id: listed.contract, code: listed.code } : { code: XLM_ASSET.code };
  }

  async getTopUpQuote(): Promise<TopUpQuote> {
    const cfg = this.requireChain();
    const s = this.requireSession();
    const [wallet, fee] = await reading(() => Promise.all([readTokenBalance(cfg, cfg.nativeToken, s.account), readClassicAccount(cfg, s.feeAccount)]));
    if (fee.state !== 'live') throw new NetworkUnavailable('the fee account cannot be read');
    const status = feeAccountStatus(cfg, fee.value);
    // Sized for a transaction the fee account was found short for, if any (see feeAccountCovers).
    const { move, sendToFeeAccount } = topUpPlan(this.network, { balance: status.balance, locked: status.locked, walletBalance: wallet, need: this.feeNeed });
    const { topUpFee } = this.network.feeRules;
    const after = status.spendable + (move > topUpFee ? move - topUpFee : 0n);
    return { move, sendToFeeAccount, feeNow: status.spendable, feeAfter: move > 0n ? after : status.spendable, walletNow: wallet, walletAfter: wallet - move };
  }


  async confirmTopUp(quote: TopUpQuote): Promise<PasskeyResult<SubmissionTicket>> {
    const signed = await this.confirmPrepared({ kind: 'top-up', quote });
    if (!signed.ok) return { ok: false, reason: signed.reason === 'network' ? 'network' : 'cancelled' };
    const record = signed.prepared.record;
    const ticket: SubmissionTicket = { kind: 'top-up', hash: record.hash, authExpiresAtLedger: authExpiry(record), amount: quote.move.toString() };
    await this.saveSubmission({ ticket, record, submittedAt: Date.now() });
    return { ok: true, value: ticket };
  }

  async waitForSubmission(ticket: SubmissionTicket, progress?: RelayProgress): Promise<SubmissionOutcome> {
    // Keep both legs in the same queue slot. A second waiter re-reads what
    // the first one saved, including a payment that has no answer yet.
    return this.enqueue(() => this.runSubmission(ticket, progress));
  }

  private async runSubmission(ticket: SubmissionTicket, progress?: RelayProgress): Promise<SubmissionOutcome> {
    const cfg = this.requireChain();
    const known = this.settled.get(ticket.hash);
    if (known) return known;
    const addition = this.firstRelay?.ticket.hash === ticket.hash ? this.firstRelay : null;
    if (addition) {
      const s = this.requireSession();
      const relay = this.relayAccount(s, cfg);
      try {
        progress?.('add');
        if ((await cfg.rpc.getLatestLedger()).sequence + 2 >= addition.unsigned.expiresAt) return this.settleSubmission(ticket, { status: 'expired' });
        const cost = await addAsset(relay, addition.asset);
        if (typeof cost !== 'bigint' || this.session !== s) return this.settleSubmission(ticket, { status: 'failed' });
        progress?.('wallet');
        const { record } = await completeContractCall(cfg, addition.unsigned, addition.signatures, { feePayer: relay.feePayer, label: 'send' });
        await this.saveSubmission({ ticket: addition.ticket, record, addFee: cost.toString(), submittedAt: Date.now(), walletAddress: s.account });
        this.firstRelay = null;
      } catch (error) {
        if (!stoppableChainError(error)) throw error;
        if (error instanceof AuthorizationExpiredError) return this.settleSubmission(ticket, { status: 'expired' });
        // No wallet transfer has been sent. A retry of this authorization needs
        // neither another asset nor another passkey confirmation.
        return { status: 'no-answer' };
      }
    }
    const pending = (await this.submissionsHere()).find((s) => s.ticket.hash === ticket.hash);
    if (!pending) return { status: 'expired' };
    let stored = pending;
    ticket = stored.ticket;
    const session = this.requireSession();
    if (ticket.kind === 'swap') return this.runSwap(cfg, session, ticket, stored);
    const feePayer = this.payer(session);
    const persist = async (record: TxRecord) => {
      stored = { ...stored, record };
      await this.saveSubmission(stored);
    };
    const submit = () => this.submitInQueue(cfg, stored.record, { feePayer, onRecord: persist });
    let outcome: Outcome;
    if (ticket.kind === 'send' && ticket.relay && stored.relayFee === undefined) {
      if (!addition) progress?.('wallet');
      const approved = this.relayApprovals.get(ticket.hash);
      // An interrupted transfer can still land. Never create a fresh payment
      // from a destination or amount read out of local storage.
      const first = approved ? await submit() : await reading(() => checkRecord(cfg, stored.record));
      if (first.status === 'pending' || first.status === 'no-answer') return { status: 'no-answer' };
      if (first.status === 'confirmed') {
        progress?.('payment');
        let payment: TxRecord | null = null;
        if (approved && this.session === session) {
          try {
            payment = await this.relayPayment(cfg, session, approved, first.ledger);
          } catch (error) {
            if (!stoppableChainError(error)) throw error;
          }
        }
        if (!payment) return this.settleSubmission(ticket, { status: 'failed', atRelay: true });
        stored = { ...stored, record: payment, relayFee: first.feeCharged.toString() };
        await this.saveSubmission(stored);
        this.relayApprovals.delete(ticket.hash);
        outcome = await submit();
      } else outcome = first;
    } else {
      if (stored.relayFee !== undefined) progress?.('payment');
      outcome = await submit();
    }
    if (outcome.status === 'no-answer') return { status: 'no-answer' };
    let settled: SubmissionOutcome;
    if (outcome.status === 'confirmed') {
      // Settle the final transaction even if a later balance refresh fails.
      settled = {
        status: 'confirmed',
        hash: outcome.hash,
        fee: outcome.feeCharged + BigInt(stored.relayFee ?? 0) + BigInt(stored.addFee ?? 0),
      };
    } else if (stored.relayFee !== undefined) {
      settled = { status: 'failed', atRelay: true };
    } else {
      settled = { status: outcome.status };
    }
    return this.settleSubmission(ticket, settled);
  }

  /** A swap submitted and followed to its end: what it brought, or why it did not go through. */
  private async runSwap(cfg: ChainConfig, s: Session, ticket: Extract<SubmissionTicket, { kind: 'swap' }>, stored: StoredSubmission): Promise<SubmissionOutcome> {
    let { record } = stored;
    const onRecord = async (next: TxRecord) => {
      record = next;
      await this.saveSubmission({ ...stored, record });
    };
    let outcome: Outcome;
    switch (ticket.venue) {
      // One transaction.
      case 'aquarius':
        outcome = await this.submitInQueue(cfg, record, { feePayer: this.payer(s), onRecord });
        if (outcome.status === 'failed' && outcome.ledger === null && outcome.codes[0] === 'txTooLate') outcome = await this.lateOutcome(cfg, record);
        break;
    }
    if (outcome.status === 'no-answer') return { status: 'no-answer' };
    const [authorization] = recordAuthorizations(record);
    let settled: SubmissionOutcome;
    if (outcome.status === 'confirmed') {
      // Its nonce is used up: the next swap needs one of its own.
      if (authorization) this.swapNonceUsed(authorization);
      const received = receivedAt(ticket.venue, outcome);
      settled = { status: 'confirmed', hash: outcome.hash, fee: outcome.feeCharged, ...(received === null ? {} : { received }) };
    } else if (priceMovedAt(ticket.venue, outcome)) {
      settled = { status: 'failed', reason: 'price-moved' };
    } else if (authorization && (await this.nonceAfter(cfg, authorization, outcome)) === 'used') {
      settled = { status: 'failed', reason: 'earlier-swap' };
    } else {
      settled = { status: outcome.status };
    }
    return this.settleSubmission(ticket, settled);
  }

  /**
   * The network refused a transaction as too late: it expired, unless an
   * earlier try was taken, which shows once its last ledger has passed.
   */
  private async lateOutcome(cfg: ChainConfig, record: TxRecord): Promise<Outcome> {
    for (let i = 0; i < LATE_CHECKS; i += 1) {
      const seen = await checkRecord(cfg, record).catch((error: unknown) => {
        if (!isNetworkFailure(error)) throw error;
        return null;
      });
      if (seen !== null && seen.status !== 'pending') return seen;
      await pause(1_000);
    }
    return { status: 'no-answer', hash: record.hash, error: 'refused as too late, and its last ledger is not seen yet' };
  }

  private async relayPayment(cfg: ChainConfig, s: Session, review: SendReview, ledger: number): Promise<TxRecord | null> {
    const dest = classifyDestination(review.to);
    if (!review.relay || (dest.kind !== 'G' && dest.kind !== 'M')) return null;
    const base = dest.kind === 'M' ? dest.base : dest.address;
    const maxLedger = ledger + FEE_RULES.relayWait;
    if ((await cfg.rpc.getLatestLedger()).sequence + 1 >= maxLedger) return null;
    const asset = this.sendAsset(review);
    const create = !asset && (await readClassicAccount(cfg, base)).state === 'missing';
    const operation = create ? createAccountOp(base, review.amount) : paymentOp(review.to, review.amount, asset ?? undefined);
    return prepareClassic(cfg, {
      feePayer: this.payer(s), operations: [operation], memo: review.relay.memo, maxLedger, label: 'relay-payment',
    });
  }

  private async settleSubmission(ticket: SubmissionTicket, settled: SubmissionOutcome): Promise<SubmissionOutcome> {
    // On resume the wallet leg may have landed without a submission in this session.
    if (settled.status === 'failed' && settled.atRelay) this.balanceSource.invalidate();
    this.relayApprovals.delete(ticket.hash);
    if (this.firstRelay?.ticket.hash === ticket.hash) this.firstRelay = null;
    this.settled.set(ticket.hash, settled);
    await this.dropSubmission(ticket.hash);
    return settled;
  }

  async resubmit(ticket: SubmissionTicket, progress?: RelayProgress): Promise<SubmissionOutcome> {
    // chain looks the transaction up first and refuses it once its last ledger has passed.
    return this.waitForSubmission(ticket, progress);
  }

  // ---------- Passkeys and other rules ----------

  async listRules(): Promise<AccountRule[]> {
    const s = this.requireSession();
    const view = (await reading(() => this.refreshView(s))).view;
    const seen = new Map<string, PasskeyInfo>();
    for (const rule of view.passkeys) {
      const id = toBase64Url(rule.passkey.credentialId);
      const level = protectionOf(rule);
      const earlier = seen.get(id);
      // A passkey half way through a protection switch has two rules: it counts as its weaker one.
      if (earlier) {
        if (level === 'standard') earlier.protection = 'standard';
        continue;
      }
      seen.set(id, { kind: 'passkey', id, name: rule.rule.name, protection: level, key: keyLabel(rule.passkey.algorithm), inUse: equalBytes(rule.passkey.credentialId, s.credentialId) });
    }
    const custom: AccountRule[] = view.customRules.map((r) => ({ kind: 'custom', id: `rule-${r.rule.id}`, name: r.rule.name }));
    return [...seen.values(), ...custom];
  }


  async hasRecoveryRule(): Promise<boolean> {
    const s = this.requireSession();
    return (await reading(() => this.refreshView(s))).view.recoveryRules.length > 0;
  }


  async renamePasskey(id: string, name: string): Promise<PasskeyResult<void> | NoAnswer | Refused> {
    const signed = await this.confirmPrepared({ kind: 'rename', passkeyId: id, name });
    if (!signed.ok) return { ok: false, reason: signed.reason === 'network' ? 'network' : 'cancelled' };
    const landed = await this.submitChange('rename', signed.prepared);
    if (!landed.ok) return landed;
    // The name in the password manager follows the passkey in use's rule name.
    const s = this.session;
    if (s) {
      await reading(() => this.refreshView(s)).catch(() => undefined);
      this.signalUserName(s);
    }
    return { ok: true, value: undefined };
  }


  removePasskey(id: string): Promise<PasskeyResult<PendingOperation<RemoveStep>> | RemoveRefusal> {
    const s = this.session;
    if (s && id === toBase64Url(s.credentialId)) return Promise.resolve({ ok: false, reason: 'in-use' });
    const signing = this.confirmPrepared({ kind: 'remove', passkeyId: id });
    return (async () => {
      const signed = await signing;
      if (!signed.ok) return { ok: false, reason: signed.reason === 'network' ? 'network' : 'cancelled' };
      const rule = this.rulesOf(this.requireSession(), id)[0];
      const op: StoredOperation = {
        kind: 'remove-passkey',
        id: newId(),
        name: rule?.rule.name ?? '',
        credentialId: id,
        doneSteps: [],
        pending: [{ step: 'remove', record: signed.prepared.record }],
        startedAt: Date.now(),
      };
      await this.saveOperation(op);
      return { ok: true, value: this.pendingOperation<RemoveStep>(op, ['remove', 'fee-account']) };
    })();
  }

  async createAdditionalPasskey(name: string, type?: NewPasskeyType, options: NewPasskeyOptions = {}): Promise<NewPasskeyOutcome> {
    const check = checkPasskeyName(name);
    if (!check.ok) return { ok: false, reason: check.reason === 'empty' ? 'name-empty' : 'name-too-long' };
    const algorithms = this.algorithmsFor(type);
    if (algorithms === null) return { ok: false, reason: 'unsupported' };
    const s = this.requireSession();
    const exclude = s.view.passkeys.map((p) => p.passkey.credentialId);
    const created = await this.passkeyPrompt.run(
      'now',
      (signal) => this.passkeys.create({ userId: buildUserId(s.contractId), userName: passkeyUserName(s.account, check.name), challenge: secureRandomBytes(32), excludeCredentialIds: exclude, ...(algorithms ? { algorithms } : {}), signal, purpose: 'add create', start: 'now' }),
      (late) => this.lateCreation(late),
    );
    if (created === 'cancelled' || !created.ok) {
      if (created !== 'cancelled' && created.reason === 'failed' && created.problem === 'exists') return { ok: false, reason: 'exists' };
      return created !== 'cancelled' && created.reason === 'failed' && created.problem === 'not-supported' ? { ok: false, reason: 'unsupported' } : { ok: false, reason: 'cancelled' };
    }
    const { credentialId, publicKey } = created.value;
    await pause(options.confirmAfterMs);
    try {
      // As at creation: a confirmation's PRF value is what sign-in will reproduce, so it counts.
      // Creation's value, when given, must match it; if it does not, one more confirmation must.
      const fromCreation = created.value.prf;
      let confirmed: Uint8Array | null = null;
      try {
        const confirmation = await this.assertion('auto', secureRandomBytes(32), [credentialId], 'add confirm');
        confirmed = confirmation.prf;
        const feePublicKey = feePublicKeyOf(confirmed, s.contractId);
        // The new passkey really signs with the key it was created with, as its rule will expect.
        if (!equalBytes(confirmation.credentialId, credentialId)) throw new SignerMismatchError('another passkey answered');
        if (!verifyPasskeyAssertion(publicKey, confirmation)) throw new SignerMismatchError('the new passkey did not sign with its key');
        if (fromCreation && !equalBytes(feePublicKeyOf(fromCreation, s.contractId), feePublicKey)) {
          const again = (await this.assertion('auto', secureRandomBytes(32), [credentialId], 'add confirm again')).prf;
          const agree = equalBytes(feePublicKeyOf(again, s.contractId), feePublicKey);
          wipe(again);
          diagnose('confirming the added passkey', agree ? 'the PRF value at creation differed; two confirmations agree' : 'the PRF values of two confirmations differ');
          if (!agree) throw new PrfMismatch();
        }
        const hardeningKeyHash = hardeningKeyHashOf(confirmed, s.contractId);
        s.hardening.set(toBase64Url(credentialId), hardeningKeyHash);
        // A P-256 passkey is added with post-quantum protection on: the two-signer rule, in the same batch.
        this.additional = { name: check.name, passkey: { publicKey, credentialId, feePublicKey }, hardeningKeyHash: publicKey.algorithm === 'P-256' ? hardeningKeyHash : null };
      } finally {
        // On every way out: the PRF outputs are used up.
        if (confirmed) wipe(confirmed);
        if (fromCreation) wipe(fromCreation);
      }
      return { ok: true, name: check.name };
    } catch (error) {
      // The confirmation dismissed: the next try makes another passkey, so this one is no one's.
      if (error instanceof CeremonyStopped && error.reason === 'cancelled') {
        await this.passkeys.signalUnknown(credentialId);
        return { ok: false, reason: 'cancelled' };
      }
      if (error instanceof CeremonyStopped || error instanceof PrfMismatch || error instanceof SignerMismatchError) {
        await this.passkeys.signalUnknown(credentialId);
        return { ok: false, reason: 'unsupported' };
      }
      throw error;
    }
  }


  async approveAdditionalPasskey(): Promise<PasskeyResult<PendingOperation<AddStep>>> {
    const a = this.additional;
    const signing = this.confirmPrepared({ kind: 'approve-passkey' });
    if (!a) return { ok: false, reason: 'cancelled' };
    const result = await this.addPasskeyOperation(signing, a.name, a.passkey, a.hardeningKeyHash);
    if (result.ok) this.additional = null;
    return result;
  }

  // ---------- Adding another device ----------

  async createPairingCode(): Promise<string> {
    const s = this.requireSession();
    const code = makePairingCode({ networkPassphrase: this.network.networkPassphrase, contractId: s.contractId });
    // A new code: requests checked against the old one no longer count.
    this.pairing = { code, account: s.account, madeAt: Date.now(), used: false };
    this.forgetCheckedRequests();
    return code.text;
  }

  forgetPairingCode(): void {
    this.pairing = null;
    this.forgetCheckedRequests();
  }

  /** Requests checked against a code that is gone: neither they nor approvals prepared for them count. */
  private forgetCheckedRequests(): void {
    this.checkedRequests.clear();
    this.preparations.invalidate((key) => (JSON.parse(key) as { kind?: unknown }).kind === 'approve-request');
  }

  /** Where add requests must come from, and whether this network can take an ML-DSA passkey's. */
  private requestSite(): { origin: string; rpId: string; mlDsaPasskeys: boolean } {
    return { origin: this.network.origin, rpId: this.network.rpId, mlDsaPasskeys: supportsMlDsaPasskeys(this.requireChain()) };
  }

  /** Whether `text` is the pairing code shown now, for this wallet, unused and under 10 minutes old. */
  private pairingValid(text: string): boolean {
    const p = this.pairing;
    const s = this.session;
    return p !== null && s !== null && !p.used && p.code.text === text && p.account === s.account && Date.now() - p.madeAt <= PAIRING.lifetimeMs;
  }

  async checkAddRequest(pairingCode: string, request: string): Promise<AddRequestCheck> {
    const s = this.requireSession();
    const sorted = sortAddRequestCheck(pairingCode, request, this.requestSite());
    if (!sorted.ok) return sorted;
    if (!this.pairingValid(pairingCode)) {
      // Not the code shown now: another one, used, expired, or another wallet's.
      return { ok: false, reason: 'failed-checks', checks: sorted.checks.map((c) => (c.id === 'pairing' ? { id: 'pairing', ok: false } : c)) };
    }
    const view = (await reading(() => this.refreshView(s))).view;
    const parsed = parseAddRequest(request.trim());
    if (rulesForCredential(view, parsed.credentialId).length > 0) return { ok: false, reason: 'already-added' };
    // Only a request that passed these checks, against this pairing code, can be approved.
    this.checkedRequests.set(request.trim(), pairingCode);
    return {
      ok: true,
      checks: sorted.checks,
      suggestedName: nextPasskeyName(view.passkeys.map((p) => p.rule.name)),
      // A P-256 passkey is added with its hardening key; an ML-DSA passkey is post-quantum by itself.
      protection: 'post-quantum',
      confirmWith: this.sessionPasskeyInfo(s).name,
    };
  }


  async approveAddRequest(request: string, name: string): Promise<PasskeyResult<PendingOperation<AddStep>>> {
    // Synchronously, before the prompt (still inside the tap): the request reads, and the
    // pairing code it was checked against is still shown, unused and under 10 minutes old.
    const trimmed = request.trim();
    const pairingCode = this.checkedRequests.get(trimmed);
    let parsed: ReturnType<typeof parseAddRequest>;
    try {
      parsed = parseAddRequest(trimmed);
    } catch {
      return { ok: false, reason: 'cancelled' };
    }
    if (pairingCode === undefined || !this.pairingValid(pairingCode)) return { ok: false, reason: 'cancelled' };
    const signing = this.confirmPrepared({ kind: 'approve-request', request, name });
    const passkey: PasskeyPublicKeys = { publicKey: parsed.publicKey, credentialId: parsed.credentialId, feePublicKey: parsed.feePublicKey };
    const result = await this.addPasskeyOperation(signing, this.requestName(name), passkey, parsed.hardeningKeyHash ?? null);
    // Approved: the pairing code has had its one request.
    if (result.ok && this.pairing) {
      this.pairing.used = true;
      this.forgetCheckedRequests();
    }
    return result;
  }

  // ---------- Post-quantum protection ----------


  async protectionStep1(passkeyId: string, change: ProtectionChange): Promise<ProtectionStepOutcome> {
    const signed = await this.confirmPrepared({ kind: 'protection', step: 'step1', passkeyId, change });
    if (!signed.ok) return { ok: false, reason: signed.reason };
    const rule = this.rulesOf(this.requireSession(), passkeyId)[0];
    // Kept from here until step 2 or the undo lands, so a reload comes back to it.
    await this.saveOperation({ kind: 'protection', id: newId(), credentialId: passkeyId, passkeyName: rule?.rule.name ?? '', change, startedAt: Date.now() });
    return this.submitChange('protection-step-1', signed.prepared);
  }


  async protectionStep2(passkeyId: string, change: ProtectionChange): Promise<ProtectionStepOutcome> {
    const signed = await this.confirmPrepared({ kind: 'protection', step: 'step2', passkeyId, change });
    if (!signed.ok) return { ok: false, reason: signed.reason };
    const landed = await this.submitChange('protection-step-2', signed.prepared);
    if (landed.ok) await this.dropProtectionOperation(passkeyId);
    return landed;
  }


  async protectionUndo(passkeyId: string, change: ProtectionChange): Promise<ProtectionStepOutcome> {
    const signed = await this.confirmPrepared({ kind: 'protection', step: 'undo', passkeyId, change });
    if (!signed.ok) return { ok: false, reason: signed.reason };
    const landed = await this.submitChange('protection-undo', signed.prepared);
    if (landed.ok) await this.dropProtectionOperation(passkeyId);
    return landed;
  }

  // ---------- Replacing the recovery code ----------

  async newRecoveryCode(): Promise<readonly string[]> {
    this.replacement ??= { words: generateRecoveryCode().split(' '), positions: randomCheckPositions(randomBelow) };
    return this.replacement.words;
  }

  forgetNewRecoveryCode(): void {
    // Approved and under way: its steps may need to sign again, and finishing lets them go.
    if (this.replacement?.approved) return;
    this.replacement = null;
  }

  async getNewRecoveryCheckPositions(): Promise<readonly number[]> {
    return this.replacement?.positions ?? [];
  }

  async checkNewRecoveryCode(entries: WordEntry[]): Promise<{ position: number }[]> {
    const r = this.replacement;
    if (!r) return entries.map(({ position }) => ({ position }));
    return checkAskedWords(r.words, r.positions, entries).map(({ position }) => ({ position }));
  }


  async approveNewRecoveryCode(): Promise<PasskeyResult<PendingOperation<ReplaceStep>>> {
    const signed = await this.confirmPrepared({ kind: 'replace-recovery-code' });
    if (!signed.ok) return { ok: false, reason: signed.reason === 'network' ? 'network' : 'cancelled' };
    // The rule the batch replaces: its backup signer comes off the fee account first.
    const old = this.requireSession().view.recoveryRules[0];
    // The new code's public keys, kept with the operation: its rule is checked from them, also after a reload.
    const newRecovery = this.replacement?.publicKeys;
    const op: StoredOperation = {
      kind: 'replace-recovery-code',
      id: newId(),
      ...(old ? { oldBackupSigner: bytesToHex(old.backupFeeSignerPublicKey) } : {}),
      ...(newRecovery ? { newRecovery } : {}),
      doneSteps: [],
      pending: [{ step: 'replace', record: signed.prepared.record }],
      startedAt: Date.now(),
    };
    await this.saveOperation(op);
    if (this.replacement) this.replacement.approved = true;
    return { ok: true, value: this.pendingOperation<ReplaceStep>(op, REPLACE_STEPS) };
  }

  // ---------- Before the tap ----------

  prepare(action: PasskeyAction): PreparedAction {
    const key = actionKey(action);
    return this.preparations.handle(key, () => this.buildUnlessHeld(key, action));
  }

  /**
   * Signed a moment ago and not sent (an error after the passkey signed): that
   * signature stays valid until its ledger, so the same action is not offered
   * again before then; doing it twice could pay twice.
   */
  private async buildUnlessHeld(key: string, action: PasskeyAction | OperationStep): Promise<Built> {
    const s = this.requireSession();
    const heldKey = `${s.account} ${key}`;
    const held = this.held.get(heldKey);
    if (held !== undefined) {
      const cfg = this.requireChain();
      // Settled by the nonce where it can be: expired means the signed entry can never apply now.
      const state =
        held.nonce === null
          ? (await reading(() => cfg.rpc.getLatestLedger())).sequence > held.expirationLedger
            ? 'expired'
            : 'unused'
          : await reading(() => nonceState(cfg, { account: held.account, nonce: held.nonce as bigint, expirationLedger: held.expirationLedger }));
      if (state !== 'expired') throw new PreparationRefused({ kind: 'signed-not-sent' });
      this.held.delete(heldKey);
    }
    return this.build(action);
  }

  // ---------- Contacts ----------

  async getContacts(): Promise<Contact[]> {
    // A list this version cannot read shows as none, stays stored, and is not saved over (saveContacts rejects).
    const read = this.store.readContacts(this.network.networkPassphrase);
    return read === 'unreadable' ? [] : read;
  }

  async saveContacts(contacts: readonly Contact[]): Promise<void> {
    this.store.writeContacts(contacts, this.network.networkPassphrase);
  }

  // ---------- Network ----------

  async getNetwork(): Promise<NetworkSettings> {
    await this.rpcLoaded;
    return { defaultUrl: this.network.rpcUrl, current: this.rpcChoice };
  }

  async saveNetwork(choice: RpcChoice): Promise<NetworkSaveOutcome> {
    // Only the latest save counts: a slow check of an earlier one never overrides it.
    const save = ++this.rpcSaves;
    if (choice.mode === 'default') {
      await this.useRpc(choice);
      return { ok: true, checked: false };
    }
    const checked = checkRpcUrl(choice.url, { allowLocalHttp: this.network.id === 'local' });
    if (!checked.ok) return { ok: false, reason: 'not-https' };
    const url = checked.url.href.replace(/\/$/, '');
    try {
      const answer = await new RpcClient({ url, timeoutMs: 10_000 }).getNetwork();
      if (answer.passphrase !== this.network.networkPassphrase) return { ok: false, reason: 'other-network' };
    } catch (error) {
      if (isNetworkFailure(error)) return { ok: false, reason: 'no-answer' };
      throw error;
    }
    if (save !== this.rpcSaves) return { ok: false, reason: 'no-answer' };
    await this.useRpc({ mode: 'custom', url });
    return { ok: true, checked: true };
  }

  // ---------- Signing in, step by step ----------

  private async signInWith(cfg: ChainConfig, a: PasskeyAssertion, creation: UnfinishedCreation | null): Promise<SignInOutcome> {
    const isCreationPasskey = creation !== null && creation.passkey.credentialId === toBase64Url(a.credentialId);
    let contractId: Uint8Array | null = null;
    try {
      if (a.userHandle) contractId = parseUserId(a.userHandle).contractId;
    } catch {
      contractId = null;
    }
    if (!contractId && isCreationPasskey) contractId = decodeContractAddress(creation.plan.account);
    if (!contractId) return { kind: 'no-wallet' };
    const account = encodeContractAddress(contractId);
    const feeSeed = deriveFeeSeed(a.prf, contractId);
    const feePublicKey = feePublicKeyFromSeed(feeSeed);
    // The seed is wiped on every way out, unless a fee key now holds it.
    let held = false;
    const hold = () => {
      held = true;
      return holdFeeKey(feeSeed);
    };
    try {
      // A creation under way on this device continues where it is.
      if (isCreationPasskey && creation.plan.account === account) {
        const creationKey = storedKey(creation.passkey);
        const signer = passkeySigner(walletContracts(cfg), { publicKey: creationKey, feePublicKey, credentialId: a.credentialId });
        const hardeningKeyHash = hardeningKeyHashOf(a.prf, contractId);
        const hardening = plannedHardening(creation.plan);
        const hardeningMatches = !hardening || equalBytes(hardening.keyData, (hardeningSigner(walletContracts(cfg), hardeningKeyHash) as typeof hardening).keyData);
        if (encodeAccountAddress(feePublicKey) !== creation.plan.feeAccount || !signsAs(signer, a, creationKey) || !hardeningMatches) {
          wipe(feeSeed);
          return { kind: 'unsupported' };
        }
        this.creationKey?.feeKey.forget();
        this.creationKey = { account, credentialId: a.credentialId, feeKey: await hold(), hardeningKeyHash, userHandle: a.userHandle ?? null };
        const fee = await readClassicAccount(cfg, creation.plan.feeAccount);
        const received = fee.state === 'live' ? fee.value.balance : 0n;
        return { kind: 'unfinished', feeAccount: creation.plan.feeAccount, received, minimum: this.network.amounts.activationMinimum };
      }

      const data = await signInData(cfg, { contractId, credentialId: a.credentialId, feePublicKey });
      if (data.state === 'no-account') {
        // Started on another device, or abandoned: the XLM sent to activate it can be moved out.
        const feeAccount = encodeAccountAddress(feePublicKey);
        const fee = await readClassicAccount(cfg, feeAccount);
        if (fee.state !== 'live' || fee.value.balance === 0n) {
          wipe(feeSeed);
          return { kind: 'no-wallet' };
        }
        this.orphan?.feeKey.forget();
        this.orphan = { feeKey: await hold(), feeAccount };
        return { kind: 'other-device', feeAccount, waiting: fee.value.balance, movable: movableOf(fee.value, await moveOutFee(cfg)) };
      }

      // An ML-DSA passkey whose key cannot be read from the registry: still on the account, never "removed".
      if (data.state === 'key-unavailable') {
        wipe(feeSeed);
        diagnose('signing in', `the passkey's key is unavailable: ${data.reason}`);
        return { kind: 'key-unavailable' };
      }
      const rules = data.rules;
      const first = rules[0];
      const passkeyKey = data.publicKey;
      if (!first || !passkeyKey) {
        wipe(feeSeed);
        return { kind: 'removed' };
      }
      // The assertion against the key on chain, then the PRF output
      // gives this rule's fee key and, for a hardened rule, its hardening key.
      const hardeningKeyHash = hardeningKeyHashOf(a.prf, contractId);
      const keysMatch =
        rules.every((r) => signsAs(this.signersOf(r).passkey, a, passkeyKey)) &&
        rules.every((r) => equalBytes(r.passkey.feePublicKey, feePublicKey)) &&
        rules.every((r) => r.kind !== 'p256-hardened' || equalBytes(r.hardeningKeyHash, hardeningKeyHash));
      if (!keysMatch || !data.feeAccount.address) {
        wipe(feeSeed);
        return { kind: 'unsupported' };
      }
      // This passkey's fee key does not sign for the fee account; another passkey's sign-in adds it.
      if (data.feeAccount.feeKeyIsSigner === false) {
        wipe(feeSeed);
        return { kind: 'fee-key-missing' };
      }
      const session = this.openSession({
        account,
        contractId,
        credentialId: a.credentialId,
        feeKey: await hold(),
        hardeningKeyHash,
        passkeyKey,
        userHandle: a.userHandle ?? null,
        view: data.wallet.view,
        unknownCode: !data.knownCode,
        archived: data.wallet.archivedEntries,
      });
      await this.rememberAccount({ walletAddress: account, credentialId: toBase64Url(a.credentialId), usedAt: Date.now() });

      // Two rules: a post-quantum switch stopped after step 1.
      const second = rules[1];
      if (second) {
        const added = second.rule.id > first.rule.id ? second : first;
        const change: ProtectionChange = added.kind === 'p256-hardened' ? 'on' : 'off';
        const credentialId = toBase64Url(a.credentialId);
        const stored = (await this.operationsHere()).some((op) => op.kind === 'protection' && op.credentialId === credentialId);
        if (!stored) await this.saveOperation({ kind: 'protection', id: newId(), credentialId, passkeyName: first.rule.name, change, startedAt: Date.now() });
        this.signalUserName(session);
        return { kind: 'protection-half-done', passkeyId: credentialId, passkeyName: first.rule.name, change };
      }
      // Fee account signers left over from an interrupted change are put right first.
      if (data.pendingSignerChange) {
        const pending = (await this.operationsHere()).some((op) => op.kind !== 'protection');
        if (!pending) await this.saveOperation({ kind: 'fee-account', id: newId(), doneSteps: [], pending: [], startedAt: Date.now() });
      } else {
        // An issued asset can arrive without changing the account's XLM balance.
        void this.getBalances().catch(() => undefined);
      }
      this.signalUserName(session);
      return { kind: 'signed-in', passkeyName: this.sessionPasskeyInfo(session).name };
    } catch (error) {
      if (!held) wipe(feeSeed);
      throw error;
    }
  }

  /** Which wallet this device used last: a convenience only, so storage that refuses it never stops anything. */
  private async rememberAccount(last: { walletAddress: string; credentialId: string; usedAt: number }): Promise<void> {
    try {
      await this.store.write('lastAccount', last);
    } catch {
      // Blocked or full storage: the next sign-in simply finds the wallet from the passkey.
    }
  }

  private openSession(p: {
    account: string;
    contractId: Uint8Array;
    credentialId: Uint8Array;
    feeKey: FeeKey;
    hardeningKeyHash: Uint8Array;
    passkeyKey: PasskeyPublicKey;
    userHandle: Uint8Array | null;
    view: AccountView;
    unknownCode: boolean;
    archived?: readonly string[];
  }): Session {
    if (this.session && this.session.feeKey !== p.feeKey) this.session.feeKey.forget();
    // Nothing of an earlier session carries over: its operations, outcomes, preparations and
    // what it was adding, replacing or pairing belong to that session's wallet.
    this.operations.clear();
    this.settled.clear();
    this.relayApprovals.clear();
    this.firstRelay = null;
    this.preparations.reset();
    this.additional = null;
    this.replacement = null;
    this.pairing = null;
    this.checkedRequests.clear();
    this.feeNeed = null;
    const feeAccount = p.view.feeAccount?.address ?? encodeAccountAddress(p.feeKey.publicKey);
    this.session = {
      account: p.account,
      contractId: p.contractId,
      credentialId: p.credentialId,
      feeKey: p.feeKey,
      feeAccount,
      passkeyKey: p.passkeyKey,
      userHandle: p.userHandle,
      hardening: new Map([[toBase64Url(p.credentialId), p.hardeningKeyHash]]),
      unknownCode: p.unknownCode,
      view: p.view,
      archived: p.archived ?? [],
    };
    this.balanceSource.reset();
    return this.session;
  }

  // ---------- Creation helpers ----------

  /**
   * The final check: the passkey's pre-signed check simulated, signed again
   * with one more confirmation when it expired or is missing. The recovery
   * code signs nothing: its side rests on the account step's verifyCreation,
   * which compares every rule with the plan byte for byte (the recovery
   * signer's key data included) and the code's lookup key with the index.
   */
  private async checkCreation(cfg: ChainConfig, creation: UnfinishedCreation, key: CreationKey): Promise<'ok' | 'failed'> {
    const plan = creation.plan;
    const result = await runPresignedChecks(cfg, plan);
    if (result.passkey.ok) return 'ok';
    const expiresAt = (await cfg.rpc.getLatestLedger()).sequence + 60;
    const simulate = async (check: PresignedCheck) =>
      simulateSignedCall(cfg, { source: plan.feeAccount, call: { contract: plan.account, fn: 'batch', args: batchArgs([], check.ruleId) }, entries: [decodeEntry(check.entry)] });
    {
      const creationKey = storedKey(creation.passkey);
      const signer = passkeySigner(walletContracts(cfg), { publicKey: creationKey, feePublicKey: key.feeKey.publicKey, credentialId: key.credentialId });
      const hardening = plannedHardening(plan);
      const contractId = decodeContractAddress(plan.account);
      const sign: AccountSigner = async (request) => {
        const a = await this.assertion('auto', request.digest, [key.credentialId], 'creation check');
        try {
          const signatures = [passkeySignature(signer, a, creationKey)];
          if (hardening) signatures.push(hardeningSignature(hardening, a.prf, contractId, request.digest));
          return signatures;
        } finally {
          wipe(a.prf);
        }
      };
      try {
        await simulate(await presignCheck(cfg, { account: plan.account, ruleId: 0, expiresAt, sign }));
      } catch (error) {
        if (error instanceof CeremonyStopped) return 'failed';
        throw error;
      }
    }
    return 'ok';
  }

  /** A setup step that is one fee account transaction: stored, submitted, confirmed. */
  private async runCreationTransaction(creation: UnfinishedCreation, label: string, prepare: () => Promise<TxRecord | null>, payer: ReturnType<FeeKey['payer']>): Promise<boolean> {
    let pending = creation.pending?.label === label ? creation.pending : null;
    if (!pending) {
      pending = await prepare();
      if (!pending) return true;
      await this.saveCreation({ ...creation, pending });
    }
    const outcome = await this.submit(pending, payer, (r) => this.saveCreation({ ...this.requireCreation(), pending: r }).then(() => undefined));
    // Expired or refused: it never lands, so the next run prepares a new one.
    if (outcome.status === 'expired' || outcome.status === 'failed') await this.saveCreation({ ...this.requireCreation(), pending: null });
    return outcome.status === 'confirmed';
  }

  /** 24 words that are not registered in the recovery index yet. */
  private async freshRecoveryCode(cfg: ChainConfig): Promise<string[]> {
    for (;;) {
      const words = generateRecoveryCode().split(' ');
      const keys = recoveryKeysOf(words);
      const lookup = keys.lookup.publicKey.slice();
      wipeRecoveryKeys(keys);
      if ((await reading(() => lookupRecoveryIndex(cfg, lookup))) === null) return words;
    }
  }

  /** A creation given up before its plan was stored: its passkey belongs to no wallet, so the password manager is told. */
  private forgetDraft(): void {
    const d = this.draft;
    if (!d) return;
    wipe(d.ephemeral.secretKey);
    d.confirmed?.feeKey.forget();
    this.draft = null;
    void this.passkeys.signalUnknown(d.credentialId).catch(() => undefined);
  }

  private async loadCreation(): Promise<UnfinishedCreation | null> {
    let stored = await this.store.read('creation');
    // An older plan holds the recovery code's pre-signed check: a signature, which carries the code's
    // public key. It is never used, so it goes.
    if (stored?.plan.checks.recovery) {
      const { passkey } = stored.plan.checks;
      stored = { ...stored, plan: { ...stored.plan, checks: { passkey } } };
      await this.store.write('creation', stored);
    }
    this.creationCache = stored;
    this.creationKnown = true;
    return stored;
  }

  private async saveCreation(creation: UnfinishedCreation): Promise<UnfinishedCreation> {
    await this.store.write('creation', creation);
    this.creationCache = creation;
    return creation;
  }

  private requireCreation(): UnfinishedCreation {
    if (!this.creationCache) throw new Error('no wallet is being created');
    return this.creationCache;
  }

  // ---------- Passkeys ----------


  /** A passkey made after its ceremony was cancelled: nobody uses it, so its PRF output goes and the password manager is told to forget it. */
  private lateCreation(late: CeremonyResult<CreatedPasskey>): void {
    if (!late.ok) return;
    if (late.value.prf) wipe(late.value.prf);
    void this.passkeys.signalUnknown(late.value.credentialId);
  }

  /** One assertion through the prompt; throws CeremonyStopped when there is none. */
  private async assertion(how: CeremonyStart, challenge: Uint8Array, credentialIds: readonly Uint8Array[], purpose: string): Promise<PasskeyAssertion> {
    const result = await this.passkeyPrompt.run(how, (signal) => this.passkeys.get({ challenge, credentialIds, signal, purpose, start: how }), lateAssertion);
    if (result === 'cancelled') throw new CeremonyStopped('cancelled');
    if (!result.ok) {
      diagnose('passkey confirmation', result);
      throw new CeremonyStopped(result.reason === 'cancelled' || !ceremonyUnsupported(result) ? 'cancelled' : 'unsupported');
    }
    return result.value;
  }

  private signersOf(rule: PasskeyRule): { passkey: Signer; hardening: Signer | null } {
    const cfg = this.requireChain();
    const external = rule.rule.signers.filter((x): x is Extract<Signer, { type: 'External' }> => x.type === 'External');
    const verifier = rule.kind === 'ml-dsa-passkey' ? cfg.contracts.mlDsaPasskeyVerifier : cfg.contracts.p256Verifier;
    const passkey = external.find((x) => x.verifier === verifier);
    if (!passkey) throw new Error('a passkey rule without a passkey signer');
    return { passkey, hardening: rule.kind === 'p256-hardened' ? (external.find((x) => x.verifier === cfg.contracts.mlDsaVerifier) ?? null) : null };
  }

  // ---------- Transactions ----------

  private payer(s: Session) {
    return s.feeKey.payer(s.feeAccount);
  }

  private relayAccount(s: Session, cfg: ChainConfig): RelayAccount {
    const feePayer = this.payer(s);
    return { cfg, feePayer, wallet: s.account, submit: (record) => this.submitInQueue(cfg, record, { feePayer }) };
  }

  /**
   * Called inside the transaction queue. A confirmed step or a charged fee
   * makes the snapshot stale even if the next step or balance read fails.
   */
  private async submitInQueue(cfg: ChainConfig, record: TxRecord, options: SubmitOptions): Promise<Outcome> {
    const source = this.balanceSource.key();
    const { outcome } = await submitRecord(cfg, record, options);
    if (this.chainConfig !== cfg || this.balanceSource.key() !== source) return outcome;
    const charged = outcome.status === 'failed' && (outcome.ledger !== null || (outcome.feeCharged ?? 0n) > 0n);
    if (outcome.status === 'confirmed' || charged) this.balanceSource.invalidate();
    return outcome;
  }

  /** Submits a stored record, one transaction of this device at a time. */
  private submit(record: TxRecord, payer: ReturnType<FeeKey['payer']> | undefined, onRecord?: (record: TxRecord) => Promise<void>): Promise<Outcome> {
    const cfg = this.requireChain();
    return this.enqueue(() => this.submitInQueue(cfg, record, { ...(payer ? { feePayer: payer } : {}), ...(onRecord ? { onRecord } : {}) }));
  }

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** An account change of one transaction: stored, submitted; no answer gives the ticket for "Try again". */
  private async submitChange(change: AccountChange, prepared: PreparedCall): Promise<{ ok: true } | NoAnswer | Refused> {
    const record = prepared.record;
    const ticket: SubmissionTicket = { kind: 'account-change', hash: record.hash, authExpiresAtLedger: authExpiry(record), change };
    await this.saveSubmission({ ticket, record, submittedAt: Date.now() });
    const outcome = await this.waitForSubmission(ticket);
    if (outcome.status === 'confirmed') {
      if (this.session) await reading(() => this.refreshView(this.session as Session)).catch(() => undefined);
      return { ok: true };
    }
    if (outcome.status === 'no-answer') return { ok: false, reason: 'no-answer', ticket };
    // Refused, or (rarely) expired before it landed: nothing changed; the person starts again.
    return { ok: false, reason: 'failed' };
  }

  private moveExcess(s: Session, cfg: ChainConfig, read: BalanceRead): void {
    if (this.moving || this.session !== s || this.chainConfig !== cfg) return;
    this.moving = true;
    void this.enqueue(async () => {
      try {
        if (this.session === s && this.chainConfig === cfg) {
          await moveReceipts(this.relayAccount(s, cfg), this.network.assets, read);
        }
      } catch {
        // Tried again on the next refresh.
      } finally {
        this.moving = false;
      }
    });
  }

  private async saveSubmission(submission: StoredSubmission): Promise<void> {
    const walletAddress = submission.walletAddress ?? this.requireSession().account;
    const all = ((await this.store.read('submissions')) ?? []).filter((s) => s.ticket.hash !== submission.ticket.hash);
    await this.store.write('submissions', [...all, { ...submission, walletAddress }]);
  }

  /** The submissions of the wallet signed in: never another wallet's, on the same device. */
  private async submissionsHere(): Promise<StoredSubmission[]> {
    const account = this.session?.account;
    if (!account) return [];
    return ((await this.store.read('submissions')) ?? []).filter((s) => s.walletAddress === account);
  }

  /** The operations of the wallet signed in: never another wallet's, on the same device. */
  private async operationsHere(): Promise<StoredOperation[]> {
    const account = this.session?.account;
    if (!account) return [];
    return ((await this.store.read('operations')) ?? []).filter((op) => op.walletAddress === account);
  }

  private async dropSubmission(hash: string): Promise<void> {
    const all = ((await this.store.read('submissions')) ?? []).filter((s) => s.ticket.hash !== hash);
    if (all.length) await this.store.write('submissions', all);
    else await this.store.remove('submissions');
  }

  // ---------- Operations ----------


  /** After the approval's confirmation: the add operation, stored before its first step runs. */
  private async addPasskeyOperation(signing: Promise<Signed>, name: string, passkey: PasskeyPublicKeys, hardeningKeyHash: Uint8Array | null = null): Promise<PasskeyResult<PendingOperation<AddStep>>> {
    const signed = await signing;
    if (!signed.ok) return { ok: false, reason: signed.reason === 'network' ? 'network' : 'cancelled' };
    const op: StoredOperation = {
      kind: 'add-passkey',
      id: newId(),
      name,
      passkey: { credentialId: toBase64Url(passkey.credentialId), publicKey: bytesToHex(passkey.publicKey.bytes), algorithm: passkey.publicKey.algorithm, feePublicKey: bytesToHex(passkey.feePublicKey) },
      ...(hardeningKeyHash ? { hardeningKeyHash: bytesToHex(hardeningKeyHash) } : {}),
      doneSteps: [],
      pending: [{ step: 'add', record: signed.prepared.record }],
      startedAt: Date.now(),
    };
    await this.saveOperation(op);
    return { ok: true, value: this.pendingOperation<AddStep>(op, ['fee-account', 'add']) };
  }

  private requestName(name: string): string {
    const check = checkPasskeyName(name);
    return check.ok ? check.name : nextPasskeyName((this.session?.view.passkeys ?? []).map((p) => p.rule.name));
  }

  // ---------- Prepared actions ----------

  /** The network work of an action, before its tap: the call recorded, the digest computed. */
  private async build(action: PasskeyAction | OperationStep): Promise<Built> {
    const cfg = this.requireChain();
    const s = this.requireSession();
    const contracts = walletContracts(cfg);
    const keeper = (): PasskeyRule => {
      const rules = rulesForCredential(s.view, s.credentialId);
      const rule = rules.find((r) => r.kind === 'p256') ?? rules[0];
      if (!rule) throw new Error('the passkey in use is not on the account');
      return rule;
    };
    const record = async (rule: PasskeyRule, call: ContractCall, label: string, checkPrf?: (prf: Uint8Array) => void): Promise<Built> => {
      const unsigned = await this.recordCall(cfg, s, call, rule);
      // Before asking for the passkey: can the fee account pay for it? An idle wallet's first
      // transaction also restores what is archived. A top-up is never held back by this.
      const paymentFee = action.kind === 'send' && action.review.relay ? await inclusionFee(cfg, { soroban: false, operations: 1 }) : 0n;
      if (action.kind !== 'top-up' && !(await this.feeAccountCovers(cfg, s, unsigned, paymentFee))) return { kind: 'fee-short' };
      return { kind: 'call', unsigned, rule, label, ...(checkPrf ? { checkPrf } : {}) };
    };
    const batch = (rule: PasskeyRule, ops: Op[], label: string, checkPrf?: (prf: Uint8Array) => void) => record(rule, batchCall(s.account, ops, rule.rule.id), label, checkPrf);
    switch (action.kind) {
      case 'send': {
        // The token from this network's list, never from what the screen passed in.
        const listed = this.sendAsset(action.review);
        const review = action.review;
        if (review.relay && review.type !== 'G' && review.type !== 'M') throw new Error('invalid relay send');
        if (listed && review.relay) {
          const read = await readBalances(cfg, { holder: s.account, tokens: [], account: s.feeAccount, accountAssets: [listed] });
          const line = read.lines.get(listed.contract);
          if (!line) {
            if (!(await canAddAsset(cfg, listed))) throw new Error('issuer approval required');
            const rule = keeper();
            const unsigned = await recordFirstRelayTransfer(cfg, {
              source: s.feeAccount, account: s.account, ruleId: rule.rule.id, asset: listed, to: review.to, amount: review.amount,
            });
            const classic = await inclusionFee(cfg, { soroban: false, operations: 1 });
            if (!(await this.feeAccountCovers(cfg, s, unsigned, BASE_RESERVE + 2n * classic))) return { kind: 'fee-short' };
            return { kind: 'call', label: 'send', rule, unsigned, addAsset: true };
          }
          if (!line.authorized || line.room < review.amount) throw new Error('cannot receive the asset');
        }
        const destination = review.relay ? s.feeAccount : review.to;
        return record(keeper(), transferCall(listed === null ? cfg.nativeToken : listed.contract, s.account, destination, review.amount), 'send');
      }
      case 'swap':
        return this.buildSwap(cfg, s, action.order, keeper());
      case 'top-up':
        if (action.quote.move <= 0n) throw new Error('nothing to top up');
        return record(keeper(), transferCall(cfg.nativeToken, s.account, s.feeAccount, action.quote.move), 'top-up');
      case 'rename': {
        // Every rule of the passkey, from the latest state: two while a protection switch stopped after step 1.
        await this.refreshView(s);
        const check = checkPasskeyName(action.name);
        const targets = this.rulesOf(s, action.passkeyId);
        if (!check.ok || targets.length === 0) throw new Error('nothing to rename');
        return batch(keeper(), targets.flatMap((t) => renameRuleOps(t.rule.id, check.name)), 'rename');
      }
      case 'remove': {
        // The latest state before removing.
        await this.refreshView(s);
        return batch(keeper(), this.removeAllRulesOps(s, action.passkeyId), 'remove-rule');
      }
      case 'approve-passkey': {
        const a = this.additional;
        if (!a) throw new Error('no passkey was created to add');
        return batch(keeper(), addPasskeyOps({ contracts, name: a.name, passkey: a.passkey, hardeningKeyHash: a.hardeningKeyHash ?? undefined }), 'add-passkey');
      }
      case 'approve-request': {
        // The P-256 passkey verifier on chain does not check origin or RP ID: the wallet does, here, again
        // (spec section 14), with the pairing code the request was checked against.
        const pairingCode = this.checkedRequests.get(action.request.trim());
        const checked = pairingCode === undefined || !this.pairingValid(pairingCode) ? null : sortAddRequestCheck(pairingCode, action.request, this.requestSite());
        if (!checked?.ok) throw new Error('this add request has not passed its checks');
        const parsed = parseAddRequest(action.request.trim());
        const passkey = { publicKey: parsed.publicKey, credentialId: parsed.credentialId, feePublicKey: parsed.feePublicKey };
        // A P-256 passkey is added hardened, with the hardening hash its request carries.
        return batch(keeper(), addPasskeyOps({ contracts, name: this.requestName(action.name), passkey, hardeningKeyHash: parsed.hardeningKeyHash }), 'add-passkey');
      }
      case 'protection':
        return this.buildProtection(s, action, batch);
      case 'replace-recovery-code': {
        const r = this.replacement;
        if (!r) throw new Error('no new recovery code');
        await this.refreshView(s);
        const old = s.view.recoveryRules[0];
        if (!old) throw new Error('the account has no recovery code rule');
        const keys = recoveryKeysOf(r.words);
        try {
          // Checked locally before the passkey signs: the new code signs nothing the network sees.
          if (!selfCheckRecoveryKeys(keys)) throw new Error('the new recovery code does not sign and verify');
          r.publicKeys = { publicKey: bytesToHex(keys.signing.publicKey), backupFeeSignerPublicKey: bytesToHex(keys.backupFeeSigner.publicKey) };
          const ops = replaceRecoveryOps({
            contracts,
            account: s.account,
            oldRuleId: old.rule.id,
            recovery: { publicKey: keys.signing.publicKey, backupFeeSignerPublicKey: keys.backupFeeSigner.publicKey, feeAccountPublicKey: decodeAccountAddress(s.feeAccount) },
            lookupSecretKey: keys.lookup.secretKey,
          });
          return await batch(keeper(), ops, 'replace-recovery-code');
        } finally {
          wipeRecoveryKeys(keys);
        }
      }
      case 'operation-step':
        return this.buildOperationStep(s, action, batch, keeper);
    }
  }

  /** A swap at the venue it was quoted at: the call its one confirmation signs. */
  private async buildSwap(cfg: ChainConfig, s: Session, order: SwapOrder, rule: PasskeyRule): Promise<Built> {
    // The tokens from this network's list, never from what the screen passed in.
    const tokens = { tokenIn: this.swapToken(cfg, order.from), tokenOut: this.swapToken(cfg, order.to) };
    // In the place of the last one signed, if that can still go through: at most one of the two does.
    const replaces = await this.swapToReplace(cfg, s);
    const unsigned = await recordAt(cfg, order.path, {
      source: s.feeAccount, account: s.account, ruleId: rule.rule.id, ...tokens, amountIn: order.amountIn, minOut: order.minOut, validForLedgers: SWAP_LEDGERS, ...(replaces === null ? {} : { replaces }),
    });
    // It expired just now, and this one got a nonce of its own.
    if (replaces !== null && unsigned.nonce !== replaces.nonce) this.signedSwaps.forget(s.account, replaces.nonce);
    if (!(await this.feeAccountCovers(cfg, s, unsigned))) return { kind: 'fee-short' };
    return { kind: 'call', label: 'swap', rule, unsigned, validFor: SWAP_LEDGERS, replaceable: true, once: true };
  }

  private async buildProtection(
    s: Session,
    action: Extract<PasskeyAction, { kind: 'protection' }>,
    batch: (rule: PasskeyRule, ops: Op[], label: string, checkPrf?: (prf: Uint8Array) => void) => Promise<Built>,
  ): Promise<Built> {
    const contracts = walletContracts(this.requireChain());
    await this.refreshView(s);
    const rules = this.rulesOf(s, action.passkeyId);
    const plain = rules.find((r) => r.kind === 'p256');
    const hardened = rules.find((r) => r.kind === 'p256-hardened');
    const on = action.change === 'on';
    if (action.step === 'step1') {
      if (on) {
        if (!plain) throw new Error('this passkey has no plain rule');
        const hardeningKeyHash = s.hardening.get(toBase64Url(plain.passkey.credentialId));
        // Another passkey than the one in use: its key comes from its own confirmation first.
        if (!hardeningKeyHash) return { kind: 'key-first', rule: plain };
        // The PRF output of this confirmation must give the key derived before.
        const checkPrf = (prf: Uint8Array) => {
          if (!equalBytes(hardeningKeyHashOf(prf, s.contractId), hardeningKeyHash)) throw new PrfMismatch();
        };
        return batch(plain, protectionOnStep1Ops({ contracts, name: plain.rule.name, passkey: p256Fields(plain.passkey), hardeningKeyHash }), 'protection-on-1', checkPrf);
      }
      if (!hardened) throw new Error('this passkey has no post-quantum rule');
      return batch(hardened, protectionOffStep1Ops({ contracts, name: hardened.rule.name, passkey: p256Fields(hardened.passkey) }), 'protection-off-1');
    }
    if (!plain || !hardened) throw new Error('this passkey is not half way through a switch');
    if (action.step === 'step2') {
      return on
        ? batch(hardened, protectionOnStep2Ops(plain.rule.id), 'protection-on-2')
        : batch(plain, protectionOffStep2Ops(hardened.rule.id), 'protection-off-2');
    }
    // Undo: the rule that was there before signs; the one step 1 added goes.
    const [keeper, added] = on ? [plain, hardened] : [hardened, plain];
    return batch(keeper, removeRuleOps(added.rule.id), 'protection-undo');
  }

  /**
   * Records a call before the tap. Archived entries of the wallet's own are
   * restored within the transaction. An RPC that prescribes a separate restore
   * instead is refused by @manatee/chain (ArchivedEntriesError): the screen
   * offers another RPC server.
   */
  private recordCall(cfg: ChainConfig, s: Session, call: ContractCall, rule: PasskeyRule) {
    return recordContractCall(cfg, { source: s.feeAccount, call, account: s.account, ruleId: rule.rule.id });
  }

  /**
   * What a call will cost, from its first simulation, restores included: a
   * quarter more for the verifiers the final simulation also runs, and the
   * network's inclusion fee.
   */
  private async expectedFee(cfg: ChainConfig, resourceFee: bigint): Promise<bigint> {
    return resourceFee + resourceFee / 4n + (await inclusionFee(cfg, { soroban: true, operations: 1 }));
  }

  /** Whether the fee account's spendable balance pays for a transaction, with what it restores. */
  private async feeAccountCovers(cfg: ChainConfig, s: Session, unsigned?: UnsignedCall, extra = 0n): Promise<boolean> {
    // As it was read to record the call.
    let fee = unsigned?.feeAccount;
    if (!fee) {
      const read = await readClassicAccount(cfg, s.feeAccount);
      if (read.state !== 'live') return false;
      fee = read.value;
    }
    // The call's own first simulation, when it gave one.
    let need: bigint;
    if (unsigned?.resourceFee !== undefined) {
      need = await this.expectedFee(cfg, unsigned.resourceFee);
    } else {
      const restore = s.archived.length > 0 ? ((await estimateRestoreFee(cfg, s.feeAccount, s.archived)) ?? 0n) : 0n;
      need = this.network.amounts.sendFeeEstimate + restore;
    }
    need += extra;
    const covers = feeAccountStatus(cfg, fee).spendable >= need;
    // Remembered for the top-up the screen offers next: it brings at least this much.
    this.feeNeed = covers ? null : need;
    return covers;
  }

  /** A step of an operation signed again after its authorisation expired. */
  private async buildOperationStep(
    s: Session,
    action: OperationStep,
    batch: (rule: PasskeyRule, ops: Op[], label: string) => Promise<Built>,
    keeper: () => PasskeyRule,
  ): Promise<Built> {
    const op = await this.findOperation(action.operationId);
    if (!op || op.kind === 'protection') throw new Error('that operation is gone');
    const contracts = walletContracts(this.requireChain());
    if (op.kind === 'add-passkey' && action.step === 'add') {
      const passkey = { publicKey: storedKey(op.passkey), feePublicKey: hexToBytes(op.passkey.feePublicKey), credentialId: fromBase64Url(op.passkey.credentialId) ?? new Uint8Array() };
      // Signed again as it was first: hardened if it was.
      return batch(keeper(), addPasskeyOps({ contracts, name: op.name, passkey, hardeningKeyHash: storedHardeningHash(op) }), 'add-passkey');
    }
    if (op.kind === 'remove-passkey' && action.step === 'remove') {
      await this.refreshView(s);
      return batch(keeper(), this.removeAllRulesOps(s, op.credentialId), 'remove-rule');
    }
    if (op.kind === 'replace-recovery-code' && action.step === 'replace') return this.build({ kind: 'replace-recovery-code' });
    throw new Error(`step ${action.step} of ${op.kind} cannot be signed again`);
  }

  /**
   * The tap: takes the prepared call and starts the passkey prompt before
   * anything else, then signs, simulates again and assembles. Without a
   * fresh preparation, nothing starts ("cancelled").
   */
  private confirmPrepared(action: PasskeyAction | OperationStep): Promise<Signed> {
    const s = this.session;
    const cfg = this.chainConfig;
    const key = actionKey(action);
    const built = this.preparations.ready(key);
    if (!s || !cfg || !built) return Promise.resolve({ ok: false, reason: 'cancelled' });
    if (built.kind === 'key-first') return this.confirmKeyFirst(s, action, built.rule);
    if (built.kind === 'fee-short') return Promise.resolve({ ok: false, reason: 'cancelled' });
    const done = this.preparations.asking(key);
    const ceremony = this.startAssertion(action, built);
    void ceremony.then((result) => done(result !== 'cancelled' && result.ok), () => done(false));
    return this.finishPrepared(s, cfg, key, built, ceremony);
  }

  private startAssertion(action: PasskeyAction | OperationStep, built: Extract<Built, { kind: 'call' }>) {
    const { unsigned, rule } = built;
    return this.passkeyPrompt.run('now', (signal) => this.passkeys.get({ challenge: unsigned.digest, credentialIds: [rule.passkey.credentialId], signal, purpose: actionLabel(action), start: 'now' }), lateAssertion);
  }

  private async verifiedSignatures(
    s: Session,
    built: Extract<Built, { kind: 'call' }>,
    ceremony: Promise<CeremonyResult<PasskeyAssertion> | 'cancelled'>,
  ): Promise<{ ok: true; signatures: SignerSignature[] } | Extract<Signed, { ok: false }>> {
    const result = await ceremony;
    if (result === 'cancelled' || !result.ok) return { ok: false, reason: 'cancelled' };
    const a = result.value;
    let signatures: SignerSignature[];
    try {
      built.checkPrf?.(a.prf);
      signatures = this.signaturesFor(s, built.rule, a, built.unsigned.digest);
    } catch (error) {
      if (error instanceof PrfMismatch) return { ok: false, reason: 'mismatch' };
      if (error instanceof SignerMismatchError) return { ok: false, reason: 'cancelled' };
      throw error;
    } finally {
      wipe(a.prf);
    }
    return { ok: true, signatures };
  }

  private async finishPrepared(
    s: Session,
    cfg: ChainConfig,
    key: string,
    built: Extract<Built, { kind: 'call' }>,
    ceremony: Promise<CeremonyResult<PasskeyAssertion> | 'cancelled'>,
  ): Promise<Signed> {
    const signed = await this.verifiedSignatures(s, built, ceremony);
    if (!signed.ok) return signed;
    if (built.replaceable) await this.signedSwaps.remember(s.account, { nonce: built.unsigned.nonce, expirationLedger: built.unsigned.expiresAt });
    try {
      const prepared = await completeContractCall(cfg, built.unsigned, signed.signatures, { feePayer: this.payer(s), label: built.label });
      this.preparations.spent(key);
      return { ok: true, prepared };
    } catch (error) {
      if (!stoppableChainError(error)) throw error;
      if (built.replaceable) return { ok: false, reason: 'network', unsent: { unsigned: built.unsigned, error } };
      // Not sent, but signed: the authorisation stays valid until its ledger. The same action is held back until then.
      const left = signedAuthorizationOf(error);
      // Per wallet: another wallet on this page may do the same action.
      this.held.set(`${s.account} ${key}`, { account: s.account, nonce: left?.nonce ?? null, expirationLedger: left?.expirationLedger ?? built.unsigned.expiresAt });
      this.preparations.spent(key);
      return { ok: false, reason: 'network' };
    }
  }

  /** Protection on for a passkey other than the one in use: its key first (this tap), then the step (a tap on the panel). */
  private confirmKeyFirst(s: Session, action: PasskeyAction | OperationStep, rule: PasskeyRule): Promise<Signed> {
    const cfg = this.requireChain();
    const first = this.passkeyPrompt.run('now', (signal) => this.passkeys.get({ challenge: secureRandomBytes(32), credentialIds: [rule.passkey.credentialId], signal, purpose: `${actionLabel(action)} (its key)`, start: 'now' }), lateAssertion);
    return (async (): Promise<Signed> => {
      const result = await first;
      if (result === 'cancelled' || !result.ok) return { ok: false, reason: 'cancelled' };
      try {
        if (!equalBytes(feePublicKeyOf(result.value.prf, s.contractId), rule.passkey.feePublicKey)) return { ok: false, reason: 'mismatch' };
        s.hardening.set(toBase64Url(rule.passkey.credentialId), hardeningKeyHashOf(result.value.prf, s.contractId));
      } finally {
        wipe(result.value.prf);
      }
      let built: Built;
      try {
        built = await this.build(action);
      } catch (error) {
        if (isNetworkFailure(error)) return { ok: false, reason: 'network' };
        throw error;
      }
      if (built.kind !== 'call') return { ok: false, reason: 'cancelled' };
      const call = built;
      const ceremony = this.passkeyPrompt.run('tap', (signal) => this.passkeys.get({ challenge: call.unsigned.digest, credentialIds: [rule.passkey.credentialId], signal, purpose: actionLabel(action), start: 'tap' }), lateAssertion);
      return this.finishPrepared(s, cfg, actionKey(action), call, ceremony);
    })();
  }

  /** The signatures of a passkey rule over a digest: the passkey's, and with hardening the ML-DSA key's from the same PRF output. */
  private signaturesFor(s: Session, rule: PasskeyRule, a: PasskeyAssertion, digest: Uint8Array): SignerSignature[] {
    const signers = this.signersOf(rule);
    // An ML-DSA passkey's signature carries its key: the one read at sign-in for the passkey in use.
    const out: SignerSignature[] = [passkeySignature(signers.passkey, a, rule.kind === 'ml-dsa-passkey' ? s.passkeyKey : undefined)];
    if (signers.hardening) {
      const pair = deriveHardeningKeyPair(a.prf, s.contractId);
      try {
        out.push(mlDsaSignature(signers.hardening, pair, digest));
      } finally {
        wipe(pair.secretKey);
      }
    }
    return out;
  }

  private unfinishedOf(op: Exclude<StoredOperation, { kind: 'protection' }>): UnfinishedOperation {
    switch (op.kind) {
      case 'add-passkey':
        return { kind: 'add-passkey', name: op.name, operation: this.pendingOperation<AddStep>(op, ['fee-account', 'add']) };
      case 'remove-passkey':
        return { kind: 'remove-passkey', name: op.name, operation: this.pendingOperation<RemoveStep>(op, ['remove', 'fee-account']) };
      case 'replace-recovery-code':
        return { kind: 'replace-recovery-code', operation: this.pendingOperation<ReplaceStep>(op, REPLACE_STEPS) };
      case 'fee-account':
        return { kind: 'fee-account', operation: this.pendingOperation<'fee-account'>(op, ['fee-account']) };
    }
  }

  /** Steps that pick up where they stopped, with the signature already given; also after a reload. */
  private pendingOperation<S extends string>(op: Exclude<StoredOperation, { kind: 'protection' }>, steps: readonly S[]): PendingOperation<S> {
    const cached = this.operations.get(op.id);
    if (cached) return cached as PendingOperation<S>;
    let current = op;
    const done = (step: string) => (current.doneSteps as readonly string[]).includes(step);
    /** The next step, when its signature must be given again (its authorisation expired). */
    const toSignAgain = (): S | null => {
      const next = steps.find((step) => !done(step));
      return next !== undefined && !FEE_KEY_STEPS.has(next) && !current.pending.some((p) => p.step === next) ? next : null;
    };
    const stepAction = (step: string): OperationStep => ({ kind: 'operation-step', operationId: op.id, step });
    const reload = async () => {
      const found = await this.findOperation(current.id);
      if (found && found.kind !== 'protection') current = found;
    };
    const operation: PendingOperation<S> = {
      steps,
      doneSteps: () => [...(current.doneSteps as readonly string[])] as S[],
      prepareRetry: () => {
        const step = toSignAgain();
        return step === null ? null : this.preparations.handle(actionKey(stepAction(step)), () => this.buildUnlessHeld(actionKey(stepAction(step)), stepAction(step)));
      },
      run: (onStep) => {
        // Called from a tap: a step to sign again starts its passkey prompt before anything else.
        const again = toSignAgain();
        const signing = again === null ? null : this.confirmPrepared(stepAction(again));
        return (async (): Promise<StepOutcome<S>> => {
          if (again !== null && signing !== null) {
            onStep(again);
            const signed = await signing;
            if (!signed.ok) return { ok: false, stoppedAt: again };
            current = { ...current, pending: [...current.pending.filter((p) => p.step !== again), { step: again, record: signed.prepared.record }] } as typeof current;
            await this.saveOperation(current);
          }
          for (const step of steps) {
            if (done(step)) continue;
            onStep(step);
            let result: 'ok' | 'stopped' | 'sign-again' = 'stopped';
            try {
              result = await this.runStep(current, step);
            } catch (error) {
              if (error instanceof SignedStepLost) {
                await this.abandonOperation(current);
                return { ok: false, stoppedAt: step, gone: true };
              }
              if (!stoppableChainError(error)) throw error;
            }
            if (result === 'sign-again') {
              await reload();
              // The new recovery code's words are gone after a reload: nothing to sign again with.
              if (current.kind === 'replace-recovery-code' && !this.replacement) {
                await this.abandonOperation(current);
                return { ok: false, stoppedAt: step, gone: true };
              }
              return { ok: false, stoppedAt: step };
            }
            if (result !== 'ok') return { ok: false, stoppedAt: step };
            await reload();
            current = { ...current, doneSteps: [...current.doneSteps, step], pending: current.pending.filter((p) => p.step !== step) } as typeof current;
            await this.saveOperation(current);
          }
          await this.dropOperation(current.id);
          await this.finishOperation(current);
          return { ok: true };
        })();
      },
    };
    this.operations.set(op.id, operation as PendingOperation<string>);
    return operation;
  }

  private async runStep(op: Exclude<StoredOperation, { kind: 'protection' }>, step: string, round = 0): Promise<'ok' | 'stopped' | 'sign-again'> {
    const cfg = this.requireChain();
    const s = this.requireSession();
    const payer = this.payer(s);
    const stored = await this.findOperation(op.id);
    const steps: StoredStep<string>[] = stored && stored.kind !== 'protection' ? stored.pending : [];
    const signed = steps.find((p) => p.step === step);
    const persist = async (record: TxRecord) => {
      const latest = await this.findOperation(op.id);
      if (!latest || latest.kind === 'protection') return;
      await this.saveOperation({ ...latest, pending: latest.pending.map((p) => (p.step === step ? { ...p, record } : p)) } as StoredOperation);
    };
    let record = signed?.record ?? null;
    if (!record) {
      if (!FEE_KEY_STEPS.has(step)) return 'sign-again';
      record = step === 'old-backup' ? await this.oldBackupRemoval(cfg, s, op) : await this.feeAccountChange(cfg, s, op);
      if (!record) return 'ok';
      const latest = await this.findOperation(op.id);
      if (latest && latest.kind !== 'protection') await this.saveOperation({ ...latest, pending: [...latest.pending, { step, record }] } as StoredOperation);
    }
    const outcome = await this.submit(record, payer, persist);
    // Refused by the network: signing the same again would not help.
    if (outcome.status === 'failed' && !FEE_KEY_STEPS.has(step)) throw new SignedStepLost();
    if (outcome.status === 'expired' || outcome.status === 'failed') {
      // Expired: a fee account step is prepared again on the next run; a step the passkey signed is signed again ("Try again").
      const latest = await this.findOperation(op.id);
      if (latest && latest.kind !== 'protection') await this.saveOperation({ ...latest, pending: latest.pending.filter((p) => p.step !== step) } as StoredOperation);
      return FEE_KEY_STEPS.has(step) ? 'stopped' : 'sign-again';
    }
    if (outcome.status !== 'confirmed') return 'stopped';
    await reading(() => this.refreshView(s));
    if (step === 'fee-account' && round < FEE_ACCOUNT_ROUNDS) {
      // One signer change per transaction (removals, then additions, the signing key last): ask again until none is left.
      const latest = await this.findOperation(op.id);
      if (latest && latest.kind !== 'protection') await this.saveOperation({ ...latest, pending: latest.pending.filter((p) => p.step !== step) } as StoredOperation);
      if (await this.feeAccountChange(cfg, s, op)) return this.runStep(op, step, round + 1);
    }
    if (step === 'remove' && op.kind === 'remove-passkey') {
      // Tell the password manager only once the passkey is in no rule at all.
      const id = fromBase64Url(op.credentialId);
      if (id && rulesForCredential(s.view, id).length === 0) await this.passkeys.signalUnknown(id);
    }
    if (step === 'replace') await this.checkNewRecoveryRule(cfg, s, op);
    if (step === 'add' && op.kind === 'add-passkey') await this.checkNewPasskeyRule(cfg, s, op);
    return 'ok';
  }

  /**
   * A step the passkey signed was refused (or expired with nothing left to
   * sign it again with): the operation cannot finish, so it is dropped and
   * the person starts over. What its first steps left on the fee account is put right as a fee
   * account change: signers added for a step that never landed come off.
   */
  private async abandonOperation(op: Exclude<StoredOperation, { kind: 'protection' }>): Promise<void> {
    await this.dropOperation(op.id);
    this.operations.delete(op.id);
    const s = this.session;
    const cfg = this.chainConfig;
    if (!s || !cfg) return;
    try {
      const view = (await this.refreshView(s)).view;
      const fee = await readClassicAccount(cfg, s.feeAccount);
      if (fee.state === 'live' && feeSignerHousekeeping(view, fee.value, s.feeKey.publicKey)) {
        await this.saveOperation({ kind: 'fee-account', id: newId(), doneSteps: [], pending: [], startedAt: Date.now() });
      }
    } catch (error) {
      if (!isNetworkFailure(error)) throw error;
    }
  }

  /** Replacing the recovery code, step 1: the old code's backup signer off the fee account, by the fee key. */
  private async oldBackupRemoval(cfg: ChainConfig, s: Session, op: Exclude<StoredOperation, { kind: 'protection' }>): Promise<TxRecord | null> {
    if (op.kind !== 'replace-recovery-code' || !op.oldBackupSigner) return null;
    return prepareRemoveBackupSigner(cfg, { feePayer: this.payer(s), feeAccount: s.feeAccount, backupSignerPublicKey: hexToBytes(op.oldBackupSigner) });
  }

  /** The fee account's signers after an account change. */
  private async feeAccountChange(cfg: ChainConfig, s: Session, op: Exclude<StoredOperation, { kind: 'protection' }>): Promise<TxRecord | null> {
    const view = (await this.refreshView(s)).view;
    const fee = await readClassicAccount(cfg, s.feeAccount);
    if (fee.state !== 'live') throw new NetworkUnavailable('the fee account cannot be read');
    if (op.kind === 'add-passkey') {
      // The new passkey's fee key first, before its rule exists.
      const key = hexToBytes(op.passkey.feePublicKey);
      if (isSigner(fee.value, key)) return null;
      return prepareFeeSignerChange(cfg, { feePayer: this.payer(s), change: { add: [key] } });
    }
    const change = feeSignerHousekeeping(view, fee.value, s.feeKey.publicKey);
    return change ? prepareFeeSignerChange(cfg, { feePayer: this.payer(s), change }) : null;
  }

  /**
   * After replacing the recovery code: the new code's rule
   * is read back and compared, key data byte for byte, with what the wallet
   * computed from the code's public keys. The code signs nothing.
   */
  private async checkNewRecoveryRule(cfg: ChainConfig, s: Session, op: Exclude<StoredOperation, { kind: 'protection' }>): Promise<void> {
    const keys = op.kind === 'replace-recovery-code' ? (op.newRecovery ?? this.replacement?.publicKeys) : undefined;
    if (!keys) return;
    const check = await reading(() =>
      checkRecoveryRule(cfg, {
        account: s.account,
        recovery: { publicKey: hexToBytes(keys.publicKey), backupFeeSignerPublicKey: hexToBytes(keys.backupFeeSignerPublicKey), feeAccountPublicKey: decodeAccountAddress(s.feeAccount) },
      }),
    );
    if (check.state !== 'ok') throw new Error(`the new recovery code's rule is not as computed: ${check.state === 'different' ? check.reason : 'missing'}`);
  }

  /**
   * After adding a passkey: its rule is read back and compared with the
   * signers the wallet computed (with the hardening key's for a P-256 one
   * added hardened); for an ML-DSA passkey, also its key in the key registry,
   * byte for byte.
   */
  private async checkNewPasskeyRule(cfg: ChainConfig, s: Session, op: Extract<StoredOperation, { kind: 'add-passkey' }>): Promise<void> {
    const passkey = { publicKey: storedKey(op.passkey), feePublicKey: hexToBytes(op.passkey.feePublicKey), credentialId: fromBase64Url(op.passkey.credentialId) ?? new Uint8Array() };
    const check = await reading(() => checkPasskeyRule(cfg, { account: s.account, passkey, hardeningKeyHash: storedHardeningHash(op) }));
    if (check.state !== 'ok') throw new Error(`the new passkey's rule is not as computed: ${check.state === 'different' ? check.reason : 'missing'}`);
  }

  private async finishOperation(op: StoredOperation): Promise<void> {
    // The words were needed until the new code's rule was on the account and checked; now they go.
    if (op.kind === 'replace-recovery-code') this.replacement = null;
    this.operations.delete(op.id);
  }

  private async findOperation(id: string): Promise<StoredOperation | null> {
    return ((await this.store.read('operations')) ?? []).find((op) => op.id === id) ?? null;
  }

  private async saveOperation(op: StoredOperation): Promise<void> {
    const walletAddress = op.walletAddress ?? this.requireSession().account;
    const all = ((await this.store.read('operations')) ?? []).filter((o) => o.id !== op.id);
    await this.store.write('operations', [...all, { ...op, walletAddress }]);
  }

  private async dropOperation(id: string): Promise<void> {
    const all = ((await this.store.read('operations')) ?? []).filter((o) => o.id !== id);
    if (all.length) await this.store.write('operations', all);
    else await this.store.remove('operations');
  }

  private async dropProtectionOperation(credentialId: string): Promise<void> {
    for (const op of await this.operationsHere()) {
      if (op.kind === 'protection' && op.credentialId === credentialId) await this.dropOperation(op.id);
    }
  }

  // ---------- Account ----------

  private async refreshView(s: Session): Promise<Session> {
    const cfg = this.requireChain();
    const account = await readWalletAccount(cfg, s.account);
    // Archived reads in full: the next transaction restores what is archived.
    if (account.state !== 'missing') {
      s.view = account.value.view;
      s.unknownCode = !account.value.knownCode;
      s.archived = account.value.archivedEntries;
    }
    return s;
  }

  /** Removes every rule of a passkey in one batch: two while a protection switch stopped after step 1. */
  private removeAllRulesOps(s: Session, credentialId: string): Op[] {
    const targets = this.rulesOf(s, credentialId);
    if (targets.length === 0) throw new Error('that passkey is not on the account');
    return targets.flatMap((t) => removeRuleOps(t.rule.id));
  }

  private rulesOf(s: Session, credentialId: string): PasskeyRule[] {
    const id = fromBase64Url(credentialId);
    return id ? rulesForCredential(s.view, id) : [];
  }

  private sessionPasskeyInfo(s: Session): PasskeyInfo {
    const rules = rulesForCredential(s.view, s.credentialId);
    const first = rules[0];
    return {
      kind: 'passkey',
      id: toBase64Url(s.credentialId),
      name: first?.rule.name ?? '',
      protection: rules.length > 0 && rules.every((r) => protectionOf(r) === 'post-quantum') ? 'post-quantum' : 'standard',
      key: keyLabel(s.passkeyKey.algorithm),
      inUse: true,
    };
  }

  /** A listed asset of this network by its token contract; undefined when it is not listed. */
  private listedAsset(contract: string): ListedAsset | undefined {
    return this.network.assets.find((a) => a.contract === contract);
  }

  /** What a send moves: null for XLM, else the listed asset. Throws for an asset this network does not list. */
  private sendAsset(review: SendReview): ListedAsset | null {
    if (review.asset.id === NATIVE) return null;
    const listed = this.listedAsset(review.asset.id);
    if (!listed) throw new Error('the asset is not listed on this network');
    return listed;
  }

  private requireSession(): Session {
    if (!this.session) throw new Error('not signed in');
    return this.session;
  }

  private requireChain(): ChainConfig {
    if (!this.chainConfig) throw new Error('Manatee Wallet is not available on this network yet');
    return this.chainConfig;
  }

  /**
   * Keeps the password manager's username for the passkey in use in step with
   * its rule name, where the browser can: by the user.id it keeps, which is
   * random in part, so only a known one names it.
   */
  private signalUserName(s: Session): void {
    const name = this.sessionPasskeyInfo(s).name;
    if (name && s.userHandle) void this.passkeys.signalUserDetails(s.userHandle, passkeyUserName(s.account, name)).catch(() => undefined);
  }

  /** The endpoint the person chose, read before anything can ask the network: never the default first. */
  private async loadRpcChoice(): Promise<void> {
    const stored = this.store.readNow('rpc');
    // Held to the same rule as when it was saved; anything else (an older app's, or edited by hand) gives way to the default.
    if (stored && (stored.mode === 'default' || checkRpcUrl(stored.url, { allowLocalHttp: this.network.id === 'local' }).ok)) this.applyRpc(stored);
  }

  private async useRpc(choice: RpcChoice): Promise<void> {
    await this.store.write('rpc', choice);
    this.applyRpc(choice);
  }

  private applyRpc(choice: RpcChoice): void {
    this.rpcChoice = choice;
    this.chainConfig = chainConfigFor(this.network, choice.mode === 'custom' ? choice.url : this.network.rpcUrl);
    this.balanceSource.reset();
    // What was prepared against the endpoint before is prepared again against this one.
    this.preparations.reset();
  }
}

// ---------- Helpers ----------

/**
 * Development builds only: why a passkey ceremony ended as it did, in the
 * console, for whoever is testing a browser. Never anything secret: the
 * outcome's reason and problem only.
 */
function diagnose(what: string, outcome: Exclude<CeremonyResult<unknown>, { ok: true }> | string): void {
  const dev = import.meta.env.DEV && import.meta.env.MODE !== 'test';
  if (!dev && !debugOn()) return;
  const reason =
    typeof outcome === 'string'
      ? outcome
      : outcome.reason === 'failed'
        ? `${outcome.problem}: ${outcome.message}`
        : outcome.reason === 'prf-unavailable' && outcome.detail
          ? `prf-unavailable (${outcome.detail})`
          : outcome.reason;
  debugNote(`${what} ended: ${reason}`);
  if (dev) console.warn(`Manatee Wallet: ${what} ended: ${reason}`);
}

/** What a prepared confirmation is for, in the debug log. */
function actionLabel(action: PasskeyAction | OperationStep): string {
  switch (action.kind) {
    case 'protection':
      return `protection ${action.change} ${action.step}`;
    case 'operation-step':
      return `operation step ${action.step}`;
    default:
      return action.kind;
  }
}

/** The fee key's public key; the private key copy the derivation makes is wiped at once. */
function feePublicKeyFromSeed(seed: Uint8Array): Uint8Array {
  const pair = ed25519KeyPairFromSeed(seed);
  wipe(pair.secretKey);
  return pair.publicKey;
}

function feePublicKeyOf(prf: Uint8Array, contractId: Uint8Array): Uint8Array {
  const seed = deriveFeeSeed(prf, contractId);
  const pair = ed25519KeyPairFromSeed(seed);
  wipe(seed, pair.secretKey);
  return pair.publicKey;
}

/**
 * A stored add operation's hardening hash: none for a passkey added plain.
 * Operations stored before the hash was kept hold the key itself.
 */
export function storedHardeningHash(op: Extract<StoredOperation, { kind: 'add-passkey' }>): Uint8Array | undefined {
  if (op.hardeningKeyHash) return hexToBytes(op.hardeningKeyHash);
  return op.hardeningPublicKey ? mlDsaPublicKeyHash(hexToBytes(op.hardeningPublicKey)) : undefined;
}

/** The SHA-256 of the hardening key from a PRF output: all its signer's key_data and an add request hold of it. */
function hardeningKeyHashOf(prf: Uint8Array, contractId: Uint8Array): Uint8Array {
  const pair = deriveHardeningKeyPair(prf, contractId);
  wipe(pair.secretKey);
  return mlDsaPublicKeyHash(pair.publicKey);
}

function recoveryKeysOf(words: readonly string[]): RecoveryKeys {
  const seed = recoveryCodeToSeed64(words.join(' '));
  try {
    return deriveRecoveryKeys(seed);
  } finally {
    wipe(seed);
  }
}

function wipeRecoveryKeys(keys: RecoveryKeys): void {
  wipe(keys.signing.secretKey, keys.lookup.secretKey, keys.backupFeeSigner.secretKey);
}

/** Waits `ms` (the 1Password hack between creating a passkey and confirming it, see CONFIRM_AFTER_CREATE_MS). */
function pause(ms: number | undefined): Promise<void> {
  return ms && ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

/** Rule 0's hardening signer in a creation plan: the second signer of its first rule, if it has one. */
function plannedHardening(plan: CreationPlan): Extract<Signer, { type: 'External' }> | null {
  const first = planOps(plan).find((op) => op.op === 'AddRule');
  const second = first?.op === 'AddRule' ? first.signers[1] : undefined;
  return second?.type === 'External' ? second : null;
}

/** The hardening key's signature over a digest: its key pair from the PRF output, used once. */
function hardeningSignature(signer: Signer, prf: Uint8Array, contractId: Uint8Array, digest: Uint8Array): SignerSignature {
  const pair = deriveHardeningKeyPair(prf, contractId);
  try {
    return mlDsaSignature(signer, pair, digest);
  } finally {
    wipe(pair.secretKey);
  }
}

function signsAs(signer: Signer, a: PasskeyAssertion, publicKey?: PasskeyPublicKey): boolean {
  try {
    passkeySignature(signer, a, publicKey);
    return true;
  } catch {
    return false;
  }
}

function isSigner(account: ClassicAccount, key: Uint8Array): boolean {
  if (account.address === encodeAccountAddress(key)) return account.masterWeight > 0;
  return account.signers.some((x) => x.weight > 0 && equalBytes(x.publicKey, key));
}

function protectionOf(rule: PasskeyRule): ProtectionLevel {
  return ruleProtection(rule) === 'post-quantum' ? 'post-quantum' : 'standard';
}

/** An assertion that ended after its cancel: its PRF output is not kept. */
function lateAssertion(late: CeremonyResult<PasskeyAssertion>): void {
  if (late.ok) wipe(late.value.prf);
}

function ceremonyUnsupported(result: Exclude<CeremonyResult<unknown>, { ok: true }>): boolean {
  return result.reason === 'prf-unavailable' || (result.reason === 'failed' && (result.problem === 'not-supported' || result.problem === 'user-not-verified'));
}

/** What can leave an account that stays open: its balance less what is locked and one transaction's fee. */
/** What a move out can send: all but the locked reserve and the move's own fee. */
function movableOf(account: ClassicAccount, fee: bigint): bigint {
  const movable = account.balance - account.locked - fee;
  return movable > 0n ? movable : 0n;
}

/** The fee of moving XLM out of a fee account: one payment at the network's inclusion fee now. */
function moveOutFee(cfg: ChainConfig): Promise<bigint> {
  return inclusionFee(cfg, { soroban: false, operations: 1 });
}

function authExpiry(record: TxRecord): number {
  return record.authExpirationLedger ?? record.maxLedger;
}

function decodeEntry(entry: string) {
  return decodeAuthEntry(base64Decode(entry));
}

function newId(): string {
  return toBase64Url(secureRandomBytes(9));
}

function randomBelow(n: number): number {
  const [x = 0] = crypto.getRandomValues(new Uint32Array(1));
  return x % n;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

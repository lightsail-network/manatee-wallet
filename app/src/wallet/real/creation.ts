// Creating a wallet, from its first passkey until it is set up: the passkey
// and its confirmation, the recovery code, the plan, the XLM that activates it
// and the setup steps. Opening the wallet at the end is the service's.
//
// The secrets, and what is stored before what, are as RealWalletService says.

import {
  type AccountSigner,
  type ChainConfig,
  type Outcome,
  type PresignedCheck,
  type TxRecord,
  SignerMismatchError,
  creationAddress,
  externalFeePayer,
  inclusionFee,
  lookupRecoveryIndex,
  passkeySignature,
  planOps,
  planWalletCreation,
  type CreationPlan,
  prepareAddBackupSigner,
  prepareDeployment,
  prepareMoveExcess,
  presignCheck,
  readClassicAccount,
  readContract,
  runPresignedChecks,
  signInData,
  simulateSignedCall,
  verifyCreation,
  walletContracts,
} from '@manatee/chain';
import {
  type Ed25519KeyPair,
  type PasskeyPublicKey,
  type Signer,
  base64Decode,
  batchArgs,
  buildUserId,
  bytesToHex,
  decodeAuthEntry,
  decodeContractAddress,
  deriveFeeSeed,
  ed25519KeyPairFromSeed,
  equalBytes,
  generateEphemeralKeyPair,
  generateRecoveryCode,
  hardeningSigner,
  passkeySigner,
  secureRandomBytes,
  selfCheckRecoveryKeys,
  wipe,
} from '@manatee/core';
import type { NetworkConfig } from '../../config/networks';
import { forgetDeployKey, suppliedDeployKey } from '../../debug/deployKey';
import { toBase64Url } from '../../lib/base64url';
import type { WordEntry } from '../../lib/recovery';
import { checkRecoveryInput, randomCheckPositions } from '../common';
import { NetworkUnavailable } from '../errors';
import type { ActivationStatus, CeremonyOutcome, CreationState, RecoveryCheck, SetupOutcome, SetupStep } from '../types';
import { SETUP_STEPS } from '../types';
import type { CeremonyPrompt, CeremonyStart } from './CeremonyPrompt';
import { isNetworkFailure, reading } from './chainConfig';
import { type FeeKey, holdFeeKey } from './feeKey';
import {
  CeremonyStopped, PrfMismatch, type SessionStart, diagnose, feePublicKeyFromSeed, feePublicKeyOf, hardeningKeyHashOf, passkeyUserName, randomBelow, recoveryKeysOf,
  stoppableChainError, storedKey, wipeRecoveryKeys,
} from './helpers';
import type { CeremonyResult, CreatedPasskey, PasskeyAssertion, PasskeyProvider } from './passkeys/PasskeyProvider';
import { hardeningSignature } from './signatures';
import type { DeviceStore } from './storage/DeviceStore';
import type { UnfinishedCreation } from './storage/records';

/** Ledgers setup may take before its checks run. */
const SETUP_LEDGERS = 60;

/** The first passkey's rule name. */
const FIRST_PASSKEY_NAME = 'manatee#01';

/** A creation up to its recovery code, before the request is signed, in memory only. */
interface Draft {
  ephemeral: Ed25519KeyPair;
  /** The deploy key was supplied (#deploykey), not made here: its address may be taken already. */
  supplied: boolean;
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
export interface CreationKey {
  account: string;
  credentialId: Uint8Array;
  feeKey: FeeKey;
  hardeningKeyHash: Uint8Array;
  /** The passkey's user.id (null when the browser did not say): what renaming it in the password manager names. */
  userHandle: Uint8Array | null;
}

/** What creating a wallet needs of the service. */
export interface CreationNeeds {
  network: NetworkConfig;
  passkeys: PasskeyProvider;
  passkeyPrompt: CeremonyPrompt;
  store: DeviceStore;
  /** How long the passkey's pre-signed check stays valid. */
  checkValidForLedgers: number;
  /** One assertion through the prompt; throws CeremonyStopped when there is none. */
  assertion(how: CeremonyStart, challenge: Uint8Array, credentialIds: readonly Uint8Array[], purpose: string): Promise<PasskeyAssertion>;
  /** A passkey made after its ceremony was cancelled. */
  lateCreation(late: CeremonyResult<CreatedPasskey>): void;
  /** Submits a stored record, one transaction of this device at a time. */
  submit(record: TxRecord, payer: ReturnType<FeeKey['payer']>, onRecord: (record: TxRecord) => Promise<void>): Promise<Outcome>;
}

export class WalletCreation {
  private readonly network: NetworkConfig;
  private readonly passkeys: PasskeyProvider;
  private readonly passkeyPrompt: CeremonyPrompt;
  private readonly store: DeviceStore;
  private readonly checkValidForLedgers: number;
  private readonly assertion: CreationNeeds['assertion'];
  private readonly lateCreation: CreationNeeds['lateCreation'];
  private readonly submit: CreationNeeds['submit'];

  private draft: Draft | null = null;
  /** Also set by signing in with the passkey of a creation under way. */
  creationKey: CreationKey | null = null;
  /** The stored creation as last read or written: sign-in needs it before its first await. */
  creationCache: UnfinishedCreation | null = null;
  readonly creationLoaded: Promise<UnfinishedCreation | null>;
  creationKnown = false;
  private funded = false;
  private arrivedAt: number | null = null;
  /** The creation transaction's fee, estimated once the XLM has arrived. */
  private creationFee: bigint | null = null;

  constructor(needs: CreationNeeds) {
    this.network = needs.network;
    this.passkeys = needs.passkeys;
    this.passkeyPrompt = needs.passkeyPrompt;
    this.store = needs.store;
    this.checkValidForLedgers = needs.checkValidForLedgers;
    this.assertion = needs.assertion;
    this.lateCreation = needs.lateCreation;
    this.submit = needs.submit;
    this.creationLoaded = this.loadCreation();
  }

  async getCreation(): Promise<CreationState | null> {
    if (this.draft?.confirmed) return { stage: 'recovery-code' };
    const stored = await this.loadCreation();
    if (!stored) return null;
    if (!this.creationKey || this.creationKey.account !== stored.plan.account) return { stage: 'resume' };
    if (stored.stage === 'deployed' || this.funded) return { stage: 'setup' };
    return { stage: 'activate' };
  }

  /** `algorithms`: the COSE list to ask for (undefined: the provider's own). */
  async createPasskey(cfg: ChainConfig, algorithms: readonly number[] | undefined): Promise<CeremonyOutcome> {
    // The one-time deploy key gives the address: a new one, or the one supplied for its address.
    // Nothing awaits before the ceremony starts, so it keeps the tap's user activation.
    const supplied = suppliedDeployKey();
    const ephemeral = supplied ? ed25519KeyPairFromSeed(supplied) : generateEphemeralKeyPair();
    if (supplied) wipe(supplied);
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
      supplied: supplied !== null,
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

  async confirmNewPasskey(cfg: ChainConfig): Promise<CeremonyOutcome> {
    const d = this.draft;
    if (!d) return { ok: false, reason: 'cancelled' };
    // Confirmed already, and only the recovery index check waited for the network: no second confirmation.
    if (d.confirmed) return this.draftRecoveryCode(cfg, d);
    let expiresAt: number;
    let taken = false;
    try {
      expiresAt = (await cfg.rpc.getLatestLedger()).sequence + this.checkValidForLedgers;
      // A supplied deploy key gives its address again every time it is used.
      if (d.supplied) taken = (await readContract(cfg, d.account)).state !== 'missing';
    } catch (error) {
      // The passkey exists; its check waits for the network ("Try again").
      if (isNetworkFailure(error)) return { ok: false, reason: 'network' };
      throw error;
    }
    if (taken) {
      // A wallet is there already: this one could never be deployed, so it stops before anyone pays for it.
      diagnose('confirming the new passkey', 'the supplied deploy key’s address already has a wallet');
      forgetDeployKey();
      this.forgetDraft();
      return { ok: false, reason: 'unsupported' };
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

  async checkRecoveryCode(cfg: ChainConfig, entries: WordEntry[]): Promise<RecoveryCheck> {
    const d = this.draft;
    if (!d?.words || !d.confirmed) return { ok: false, reason: 'mismatch', position: 1, invalid: [1] };
    const result = checkRecoveryInput(d.words, d.positions, entries);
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
    if (d.supplied) forgetDeployKey();
    this.creationKey = { account: d.account, credentialId: d.credentialId, feeKey, hardeningKeyHash, userHandle: d.userId };
    this.funded = false;
    this.arrivedAt = null;
    d.confirmed = null;
    this.draft = null;
    return { ok: true };
  }

  async getActivation(cfg: ChainConfig): Promise<ActivationStatus> {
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

  /** Runs the steps left. Once all are done, `wallet` is what its session is opened with; the creation is still stored then. */
  async runSetup(cfg: ChainConfig, onStep: (running: SetupStep) => void): Promise<{ ok: true; wallet: SessionStart } | Extract<SetupOutcome, { ok: false }>> {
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
    return {
      ok: true,
      wallet: {
        account: plan.account,
        contractId,
        credentialId: key.credentialId,
        feeKey: key.feeKey,
        hardeningKeyHash: key.hardeningKeyHash,
        passkeyKey: data.publicKey ?? storedKey(creation.passkey),
        userHandle: key.userHandle,
        view: data.wallet.view,
        unknownCode: !data.knownCode,
      },
    };
  }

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

  /** Its wallet is open, or its XLM was moved out: nothing is left to continue. */
  async removeCreation(): Promise<void> {
    await this.store.remove('creation');
    this.creationCache = null;
  }

  private requireCreation(): UnfinishedCreation {
    if (!this.creationCache) throw new Error('no wallet is being created');
    return this.creationCache;
  }
}

/** Rule 0's hardening signer in a creation plan: the second signer of its first rule, if it has one. */
export function plannedHardening(plan: CreationPlan): Extract<Signer, { type: 'External' }> | null {
  const first = planOps(plan).find((op) => op.op === 'AddRule');
  const second = first?.op === 'AddRule' ? first.signers[1] : undefined;
  return second?.type === 'External' ? second : null;
}

function decodeEntry(entry: string) {
  return decodeAuthEntry(base64Decode(entry));
}

// What the end-to-end tests stand on: the local network, devices running the
// real wallet service over software passkeys and in-memory storage, and an
// "exchange" that pays new addresses. Local networks only.

import {
  type ChainConfig,
  type FeePayer,
  type Outcome,
  type TxRecord,
  createAccountOp,
  nextSequence,
  paymentOp,
  prepareClassic,
  prepareContractCall,
  prepareUploadWasm,
  rebuildRecord,
  softwareFeePayer,
  submitRecord,
  transferCall,
} from '@manatee/chain';
import { PASSKEY_ALGORITHMS_OFFERED, ascii, ed25519KeyPairFromSeed, encodeAccountAddress, secureRandomBytes, type MlDsaParam } from '@manatee/core';
import { localNetwork, networkConfig, TESTNET } from '../src/config/networks';
import { parseLocalNetwork } from '../src/config/localNetwork';
import { chainConfigFor } from '../src/wallet/real/chainConfig';
import type { CeremonyResult, CreatedPasskey, CreatePasskeyOptions, GetAssertionOptions, PasskeyAssertion } from '../src/wallet/real/passkeys/PasskeyProvider';
import { SoftPasskeyProvider } from '../src/wallet/real/passkeys/SoftPasskeyProvider';
import { RealWalletService } from '../src/wallet/real/RealWalletService';
import type { PasskeyAction, PendingOperation, RecoveryInput, StepOutcome } from '../src/wallet/types';
import { createDeviceStore, memoryBackend, type KeyValueBackend } from '../src/wallet/real/storage/DeviceStore';

export const XLM = 10_000_000n;

/** Set by vitest.archive.config.mjs: the archive network's file; otherwise app/local-network.json. */
declare const __MANATEE_NETWORK__: unknown;
const networkFile: unknown = typeof __MANATEE_NETWORK__ === 'undefined' ? null : __MANATEE_NETWORK__;
const parsedFile = networkFile === null ? null : parseLocalNetwork(networkFile);
if (networkFile !== null && parsedFile === null) throw new Error('the network file given by the test config does not read');
const fromFile = parsedFile === null ? networkConfig('local') : localNetwork(parsedFile);
/** On testnet with the app's own swaps, amounts and fee limits; a local network has no swaps, and mainnet's amounts. */
export const network =
  fromFile.networkPassphrase === TESTNET.networkPassphrase
    ? { ...fromFile, swapVenues: TESTNET.swapVenues, amounts: TESTNET.amounts, feeLimits: TESTNET.feeLimits, feeRules: TESTNET.feeRules }
    : fromFile;
/** `stroops`, or what activates a wallet on this network when that is more. */
export const toActivate = (stroops: bigint) => (stroops > network.amounts.activationMinimum ? stroops : network.amounts.activationMinimum);
/** Set by vitest.testnet.config.mjs only, which refuses to run unless asked for by name. */
declare const __MANATEE_ALLOW_TESTNET__: unknown;
const testnetAllowed = typeof __MANATEE_ALLOW_TESTNET__ !== 'undefined' && __MANATEE_ALLOW_TESTNET__ === true;
export const onTestnet = network.networkPassphrase === 'Test SDF Network ; September 2015';
if (onTestnet ? !testnetAllowed || !/^https:\/\/soroban-testnet\.stellar\.org\b/.test(network.rpcUrl) : !/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(network.rpcUrl)) {
  throw new Error(`refusing to run against ${network.rpcUrl}: local networks only`);
}
const maybeCfg = chainConfigFor(network, network.rpcUrl);
if (!maybeCfg || !network.friendbotUrl) throw new Error('app/local-network.json is missing: run contracts/scripts/local-network.sh up');
export const cfg: ChainConfig = maybeCfg;
const friendbotUrl = network.friendbotUrl;

/**
 * The tap. Browsers (iPhone Safari above all) show the passkey prompt only
 * in direct answer to a tap: WebAuthn must be called while the tap's handler
 * runs, before any await. `tap(fn)` runs fn as that handler; every ceremony
 * the password manager sees outside one is recorded as a violation.
 */
export const taps = {
  active: false,
  violations: [] as string[],
  /** Ceremonies the wallet started by itself, without a tap ('auto'). */
  untapped: 0,
  tap<T>(fn: () => T): T {
    this.active = true;
    try {
      return fn();
    } finally {
      this.active = false;
    }
  },
  /** Records a ceremony; false when it starts outside a tap. */
  check(what: string, automatic = false): boolean {
    if (this.active) return true;
    if (automatic) {
      this.untapped += 1;
      return false;
    }
    this.violations.push(`${what} called after an await that followed the tap: ${new Error().stack?.split('\n').slice(2, 6).join(' / ') ?? ''}`);
    return false;
  },
};

/** A password manager that counts ceremonies. One instance is one synced set of passkeys. */
export class CountingPasskeys extends SoftPasskeyProvider {
  creates = 0;
  gets = 0;

  /**
   * `algorithm`: the key of the passkeys it makes (P-256 by default; an ML-DSA one like 1Password's).
   * The wallet asks for ES256 alone; for an ML-DSA one the test offers the ML-DSA list explicitly.
   */
  constructor(name: string, algorithm: 'P-256' | MlDsaParam = 'P-256', prf: 'on' | 'at-get-only' | 'none' = 'on') {
    super({
      relyingParty: { id: network.rpId, name: 'Manatee Wallet', origin: network.origin },
      seed: ascii(`${name} ${Date.now()} ${Math.random()}`),
      algorithm,
      prf,
      ...(algorithm === 'P-256' ? {} : { algorithms: PASSKEY_ALGORITHMS_OFFERED.withMlDsa }),
    });
  }

  private noPrfAtCreation = false;
  /** The pages' prompts, to tell a ceremony a wallet starts by itself. */
  readonly prompts: { startingWithoutTap: boolean }[] = [];
  private get automatic(): boolean {
    return this.prompts.some((p) => p.startingWithoutTap);
  }
  /**
   * What a browser does with a ceremony started outside a tap: 'show' it
   * (most browsers), or 'refuse' it with NotAllowedError (a browser that
   * wants a fresh tap for every prompt).
   */
  outsideTap: 'show' | 'refuse' = 'show';
  refusedOutsideTap = 0;

  /** Like most password managers: no PRF value at creation, only in confirmations. */
  withoutPrfAtCreation(): void {
    this.noPrfAtCreation = true;
  }

  override create(options: CreatePasskeyOptions): Promise<CeremonyResult<CreatedPasskey>> {
    if (!taps.check('credentials.create', this.automatic) && this.outsideTap === 'refuse') {
      this.refusedOutsideTap += 1;
      return Promise.resolve({ ok: false, reason: 'cancelled' });
    }
    this.creates += 1;
    const made = super.create(options);
    return this.noPrfAtCreation ? made.then((r) => (r.ok ? { ok: true, value: { ...r.value, prf: null } } : r)) : made;
  }

  override get(options: GetAssertionOptions): Promise<CeremonyResult<PasskeyAssertion>> {
    if (!taps.check('credentials.get', this.automatic) && this.outsideTap === 'refuse') {
      this.refusedOutsideTap += 1;
      return Promise.resolve({ ok: false, reason: 'cancelled' });
    }
    this.gets += 1;
    if (this.corruptNext) {
      this.corruptNext = false;
      return super.get(options).then((r) => {
        if (!r.ok) return r;
        const signature = r.value.signature.slice();
        signature[signature.length - 1] = (signature[signature.length - 1] ?? 0) ^ 1;
        return { ok: true, value: { ...r.value, signature } };
      });
    }
    return super.get(options);
  }

  private corruptNext = false;
  /** The next assertion's signature is not the passkey's: what a broken authenticator or extension might hand back. */
  corruptSignatureNext(): void {
    this.corruptNext = true;
  }

  get ceremonies(): number {
    return this.creates + this.gets;
  }
}

/**
 * A browser running the wallet: its passkeys and its storage. reload() is a
 * page reload: a new service over the same storage, nothing in memory.
 * Like the screens, it taps the passkey panel whenever a ceremony waits for a tap.
 */
export class Device {
  service: RealWalletService;
  taps = 0;
  /** Closed when the page reloads: the old page's service can no longer write. */
  private page = { open: true };

  constructor(
    readonly passkeys: CountingPasskeys,
    readonly backend: KeyValueBackend = memoryBackend(),
    private readonly options: { checkValidForLedgers?: number } = {},
  ) {
    this.service = this.boot();
  }

  /** A tap on a button whose handler calls the service directly (create, sign in, Try again). */
  tap<T>(fn: (service: RealWalletService) => T): T {
    return taps.tap(() => fn(this.service));
  }

  /**
   * A confirm button, the way the screens use it: the action is prepared
   * while the screen shows, the button waits until it is ready, and its tap
   * calls the service.
   */
  async confirm<T>(action: PasskeyAction, run: (service: RealWalletService) => Promise<T>): Promise<T> {
    const handle = this.service.prepare(action);
    const unsubscribe = handle.subscribe(() => undefined);
    try {
      for (let i = 0; handle.state() !== 'ready'; i += 1) {
        if (handle.state() === 'unavailable') throw new Error(`could not prepare ${action.kind}`);
        if (i > 600) throw new Error(`${action.kind} was not prepared in time`);
        await sleep(100);
      }
      return await taps.tap(() => run(this.service));
    } finally {
      unsubscribe();
      handle.release();
    }
  }

  /** Runs a pending operation from a tap, waiting first for what "Try again" waits for. */
  async run<S extends string>(operation: PendingOperation<S>, onStep: (step: S) => void = () => undefined): Promise<StepOutcome<S>> {
    const handle = operation.prepareRetry();
    const unsubscribe = handle?.subscribe(() => undefined);
    try {
      for (let i = 0; handle && handle.state() !== 'ready'; i += 1) {
        if (handle.state() === 'unavailable' || i > 600) break;
        await sleep(100);
      }
      return await taps.tap(() => operation.run(onStep));
    } finally {
      unsubscribe?.();
      handle?.release();
    }
  }

  reload(): RealWalletService {
    this.service.passkeyPrompt.cancel();
    this.page.open = false;
    this.page = { open: true };
    this.service = this.boot();
    return this.service;
  }

  private boot(): RealWalletService {
    const page = this.page;
    const backend = this.backend;
    const gated: KeyValueBackend = {
      get: (k) => backend.get(k),
      keys: () => backend.keys(),
      set: (k, v) => {
        if (!page.open) throw new Error('this page was closed');
        backend.set(k, v);
      },
      delete: (k) => {
        if (!page.open) throw new Error('this page was closed');
        backend.delete(k);
      },
    };
    const service = new RealWalletService({ network, passkeys: this.passkeys, store: createDeviceStore(gated, 'local'), ...this.options });
    this.passkeys.prompts.push(service.passkeyPrompt);
    service.passkeyPrompt.subscribe(() => {
      const state = service.passkeyPrompt.state();
      if (state.waiting && state.needsTap) {
        this.taps += 1;
        // A tap on the panel: its handler starts the ceremony.
        setTimeout(() => taps.tap(() => service.passkeyPrompt.activate()), 0);
      }
    });
    return service;
  }
}

/** A friendbot-funded account standing in for an exchange. */
export class Exchange {
  private constructor(
    readonly address: string,
    private readonly payer: FeePayer,
  ) {}

  static async open(): Promise<Exchange> {
    const seed = secureRandomBytes(32);
    const address = encodeAccountAddress(ed25519KeyPairFromSeed(seed).publicKey);
    const response = await fetch(`${friendbotUrl}?addr=${encodeURIComponent(address)}`);
    if (!response.ok) throw new Error(`friendbot ${response.status}`);
    return new Exchange(address, softwareFeePayer(address, seed));
  }

  /** Pays a G… address, creating it if it does not exist yet. */
  async pay(to: string, stroops: bigint, create: boolean): Promise<void> {
    const record = await prepareClassic(cfg, { feePayer: this.payer, operations: [create ? createAccountOp(to, stroops) : paymentOp(to, stroops)], label: 'exchange' });
    await confirm(record, this.payer);
  }

  /** Puts another account's signed operation in a transaction of the exchange's own, as anyone can who has seen it, and waits for how it ends. */
  async resend(record: TxRecord): Promise<Outcome> {
    const own = await rebuildRecord(cfg, { ...record, source: this.address }, await nextSequence(cfg, this.address), this.payer);
    // The one it was taken from is another transaction, not an earlier try of this one.
    const { supersedes: _, ...alone } = own;
    return (await submitRecord(cfg, alone, { maxWaitMs: 90_000 })).outcome;
  }

  /** Installs contract code, paid by the exchange. */
  async upload(wasm: Uint8Array): Promise<void> {
    await confirm(await prepareUploadWasm(cfg, { feePayer: this.payer, wasm }), this.payer);
  }

  /** Pays a C… address: a transfer on XLM's token contract. */
  async payContract(to: string, stroops: bigint): Promise<void> {
    const prepared = await prepareContractCall(cfg, { feePayer: this.payer, call: transferCall(cfg.nativeToken, this.address, to, stroops), label: 'exchange' });
    await confirm(prepared.record, this.payer);
  }
}

export async function confirm(record: Parameters<typeof submitRecord>[1], feePayer: FeePayer): Promise<void> {
  const { outcome } = await submitRecord(cfg, record, { feePayer });
  if (outcome.status !== 'confirmed') throw new Error(`${record.label}: ${outcome.status}`);
}

/** A new G… address nobody has created. */
export function newAccountAddress(): string {
  return encodeAccountAddress(ed25519KeyPairFromSeed(secureRandomBytes(32)).publicKey);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The asked words typed back, the only way the wallet checks the recovery code. */
export async function typedBack(service: RealWalletService, words: readonly string[]): Promise<RecoveryInput> {
  const positions = await service.getRecoveryCheckPositions();
  return { kind: 'words', entries: positions.map((position) => ({ position, value: words[position - 1] ?? '' })) };
}

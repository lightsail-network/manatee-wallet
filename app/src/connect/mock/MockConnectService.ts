// The authorisation page's mock wallet: development builds and tests only.
// Requests from a real site are read (the call shown as it is) but nothing
// is simulated or signed: an authorisation comes back with an empty
// signature, operations are handed over as made-up but well-formed hashes,
// ledgers and authorisation. The panel's tap stands in for the passkey.
// Development states use fixed calls instead (see scenarios.ts).

import { type ContractFunctions, innerInvocations, nonceLedgerKey, readSiteOperations, readSitePreimage } from '@manatee/chain';
import { authPayload, base64Decode, base64Encode, bytesToHex, encodeContractAddress, encodeScVal, secureRandomBytes } from '@manatee/core';
import { TapPrompt } from '../../wallet/mock/TapPrompt';
import { sleep, DELAY } from '../../wallet/mock/delay';
import { NetworkUnavailable } from '../../wallet/errors';
import type { TopUpQuote } from '../../wallet/types';
import { type CallView, describeCall, describeInvocation } from '../describe';
import { argumentNamesOf } from '../names';
import type { HandOver } from '../protocol';
import type { Approval, Chosen, ConnectService, OperationsSending, Prepared, Review, SignInResult, SigningRequest, Stop, TopUpResult, WalletAddress } from '../service';
import { stopOf } from '../stops';

/** The mock's wallet. */
export const MOCK_WALLET = encodeContractAddress(new Uint8Array(32).fill(0x2a));
/** Another wallet, for "a different wallet" and "use another wallet". */
export const MOCK_OTHER_WALLET = encodeContractAddress(new Uint8Array(32).fill(0x3c));
/**
 * The ledgers an envelope the mock hands over for submitOperations can be in, the authorisation's last one, and
 * until when an absent nonce entry is conclusive (signed at 1000, with testnet's 720 ledgers for a temporary entry).
 */
const MOCK_LEDGERS = { firstLedger: 1000, maxLedger: 1060, expirationLedger: 1060, conclusiveUntilLedger: 1719 } as const;

export interface MockConnectSetup {
  /** The wallet this device used last; default MOCK_WALLET. */
  lastWallet?: string | null;
  /** A fixed call to show, in place of reading the request. */
  review?: Review;
  /** Contracts' descriptions, by contract, given a network's wait after the page asks; any other contract has none. */
  functions?: ReadonlyMap<string, ContractFunctions | 'stellar-asset'>;
  /** Unverified tokens' decimals, by contract; any other token gives none. */
  decimals?: ReadonlyMap<string, number>;
  prepare?: 'ok' | 'hold' | 'unavailable' | Stop;
  approve?: 'ok' | 'network' | 'cancelled' | Stop;
  /** The fee balance does not cover the request until this top-up went through. */
  topUp?: TopUpQuote;
  /** How the top-up ends: confirmed (default), not, or never. */
  toppingUp?: 'ok' | 'failed' | 'no-answer' | 'hold';
  /** How sending ends: the network takes it (default), refuses it, gives no clear answer, or never answers. */
  send?: 'accepted' | 'refused' | 'unknown' | 'hold';
  /** What signing in gives: this wallet (default), another one, or a stop. */
  signIn?: 'ok' | 'other' | 'not-ready' | 'unsupported';
  choose?: 'ok' | 'other-wallet' | 'not-ready';
  /** The wallet is not set up: getAddress stops. */
  notReady?: boolean;
  /** Multiplies the mock's waits. */
  speed?: number;
}

export class MockConnectService implements ConnectService {
  readonly passkeyPrompt = new TapPrompt();
  private pending: { request: SigningRequest; review: Review } | null = null;
  private toppedUp = false;

  constructor(
    readonly networkPassphrase: string,
    private readonly setup: MockConnectSetup = {},
  ) {}

  private wait(ms: number): Promise<void> {
    return sleep(ms * (this.setup.speed ?? 1));
  }

  lastWallet(): string | null {
    return this.setup.lastWallet === undefined ? MOCK_WALLET : this.setup.lastWallet;
  }

  async walletAddress(address: string): Promise<WalletAddress> {
    await this.wait(DELAY.quick);
    return this.setup.notReady ? { ok: false, reason: 'not-ready' } : { ok: true, address };
  }

  signIn(): Promise<SignInResult> {
    const tap = this.passkeyPrompt.wait();
    return (async (): Promise<SignInResult> => {
      if ((await tap) === 'cancelled') return { ok: false, reason: 'cancelled' };
      await this.wait(DELAY.network);
      const how = this.setup.signIn ?? 'ok';
      if (how === 'unsupported') return { ok: false, reason: 'unsupported' };
      if (how === 'not-ready' || this.setup.notReady) return { ok: false, reason: 'not-ready' };
      if (how === 'other') return { ok: true, address: MOCK_OTHER_WALLET };
      return { ok: true, address: MOCK_WALLET };
    })();
  }

  choosePasskey(): Promise<Chosen> {
    const tap = this.passkeyPrompt.wait();
    return (async (): Promise<Chosen> => {
      if ((await tap) === 'cancelled') return { ok: false, reason: 'cancelled' };
      await this.wait(DELAY.quick);
      const how = this.setup.choose ?? 'ok';
      return how === 'ok' ? { ok: true } : { ok: false, reason: how };
    })();
  }

  async prepare(request: SigningRequest): Promise<Prepared> {
    const how = this.setup.prepare ?? 'ok';
    if (how === 'hold') return new Promise<Prepared>(() => undefined);
    await this.wait(DELAY.network);
    if (how === 'unavailable') throw new NetworkUnavailable();
    if (how !== 'ok') return { ok: false, stop: how };
    let review = this.setup.review ?? null;
    if (review === null) {
      try {
        review = readReview(request, this.networkPassphrase);
      } catch (error) {
        const stop = stopOf(error);
        if (stop) return { ok: false, stop };
        throw error;
      }
    }
    this.pending = { request, review };
    return { ok: true, review, topUp: this.toppedUp ? null : (this.setup.topUp ?? null) };
  }

  async argumentNames(call: CallView): Promise<readonly string[] | null> {
    const p = this.pending;
    const names = await argumentNamesOf(call, async (contract) => {
      await this.wait(DELAY.network);
      return this.setup.functions?.get(contract) ?? null;
    });
    // Released, or another request since: nothing.
    return p !== null && p === this.pending ? names : null;
  }

  async tokenDecimals(contract: string): Promise<number | null> {
    const p = this.pending;
    await this.wait(DELAY.network);
    return p !== null && p === this.pending ? (this.setup.decimals?.get(contract) ?? null) : null;
  }

  topUp(signed: () => void): Promise<TopUpResult> {
    const tap = this.passkeyPrompt.wait();
    return (async (): Promise<TopUpResult> => {
      if ((await tap) === 'cancelled') return { ok: false, reason: 'cancelled' };
      signed();
      const how = this.setup.toppingUp ?? 'ok';
      if (how === 'hold') return new Promise<TopUpResult>(() => undefined);
      await this.wait(DELAY.network);
      if (how !== 'ok') return { ok: false, reason: how };
      this.toppedUp = true;
      return { ok: true };
    })();
  }

  approve(): Promise<Approval> {
    const p = this.pending;
    if (!p || this.setup.approve === 'cancelled') return Promise.resolve({ ok: false, reason: 'cancelled' });
    const tap = this.passkeyPrompt.wait();
    return (async (): Promise<Approval> => {
      if ((await tap) === 'cancelled') return { ok: false, reason: 'cancelled' };
      await this.wait(DELAY.network);
      const how = this.setup.approve ?? 'ok';
      if (how === 'network') return { ok: false, reason: 'network' };
      if (how === 'cancelled') return { ok: false, reason: 'cancelled' };
      if (how !== 'ok') return { ok: false, stop: how };
      if (p.request.kind === 'entry') {
        // An AuthPayload with no signer in it: the shape of the answer, never a valid signature.
        const signature = authPayload([0], []);
        return { ok: true, signed: { kind: 'entry', signedAuthEntry: base64Encode(encodeScVal(signature)), signerAddress: p.request.account } };
      }
      return { ok: true, signed: { kind: 'transaction' } };
    })();
  }

  async sendOperations(handOver: (data: HandOver) => Promise<void>): Promise<OperationsSending> {
    const account = this.pending?.request.account ?? MOCK_WALLET;
    const hash = bytesToHex(secureRandomBytes(32));
    const nonce = new DataView(secureRandomBytes(8).buffer).getBigUint64(0) & 0x7fffffffffffffffn;
    const { firstLedger, maxLedger, expirationLedger, conclusiveUntilLedger } = MOCK_LEDGERS;
    // The shape a real one has, so that a real SDK acknowledges it; the values stand for nothing.
    const authorization = { nonceKey: nonceLedgerKey(account, nonce), expirationLedger, conclusiveUntilLedger };
    try {
      await handOver({ txHash: hash, hashes: [hash], firstLedger, maxLedger, authorization });
    } catch {
      return { status: 'unreachable' };
    }
    const how = this.setup.send ?? 'success';
    if (how === 'hold') return new Promise<OperationsSending>(() => undefined);
    await this.wait(DELAY.network);
    if (how === 'refused') return { status: 'refused', codes: ['txBadSeq'] };
    if (how === 'unknown') return { status: 'unknown' };
    return { status: 'accepted' };
  }

  release(): void {
    this.pending = null;
  }
}

/** A real request read without a network: the call as it is, nothing tried. */
function readReview(request: SigningRequest, networkPassphrase: string): Review {
  if (request.kind === 'operations') {
    const sent = readSiteOperations(request);
    return { kind: 'transaction', call: describeCall(sent.call, request.account), token: null, inner: [], changes: [], allowances: [], inside: [], fee: 100_000n, minutes: null };
  }
  // No ledger here: the preimage's own expiry, less about ten minutes, stands for now.
  const bytes = typeof request.preimage === 'string' ? safeDecode(request.preimage) : null;
  const expiry = bytes && bytes.length >= 48 ? new DataView(bytes.buffer, bytes.byteOffset).getUint32(44) : 0;
  const preimage = readSitePreimage(request.preimage, { networkPassphrase, account: request.account, latestLedger: Math.max(0, expiry - 120) });
  return {
    kind: 'entry',
    call: describeInvocation(preimage.invocation, request.account),
    token: null,
    inner: innerInvocations(preimage.invocation).map((i) => describeInvocation(i, request.account)),
    changes: [],
    allowances: [],
    inside: [],
    fee: null,
    minutes: 10,
  };
}

function safeDecode(text: string): Uint8Array | null {
  try {
    return base64Decode(text);
  } catch {
    return null;
  }
}

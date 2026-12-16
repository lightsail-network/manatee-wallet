// The authorisation page's mock wallet: development builds and tests only.
// Requests from a real site are read (the call shown as it is) but nothing
// is simulated or signed: a transaction comes back as it was sent, an
// authorisation with an empty signature. The panel's tap stands in for the
// passkey. Development states use fixed calls instead (see scenarios.ts).

import { type ContractFunctions, innerInvocations, readSitePreimage, readSiteTransaction } from '@manatee/chain';
import { authPayload, base64Decode, base64Encode, bytesToHex, encodeAccountAddress, encodeContractAddress, encodeScVal, secureRandomBytes } from '@manatee/core';
import { TapPrompt } from '../../wallet/mock/TapPrompt';
import { sleep, DELAY } from '../../wallet/mock/delay';
import { NetworkUnavailable } from '../../wallet/errors';
import { type CallView, describeCall, describeInvocation } from '../describe';
import { argumentNamesOf } from '../names';
import type { Approval, Chosen, ConnectService, Prepared, Review, Sending, SignInResult, SigningRequest, Stop, WalletAddress } from '../service';
import { stopOf } from '../stops';

/** The mock's wallet and fee account. */
export const MOCK_WALLET = encodeContractAddress(new Uint8Array(32).fill(0x2a));
export const MOCK_FEE_ACCOUNT = encodeAccountAddress(new Uint8Array(32).fill(0x2b));
/** Another wallet, for "a different wallet" and "use another wallet", and its fee account. */
export const MOCK_OTHER_WALLET = encodeContractAddress(new Uint8Array(32).fill(0x3c));
export const MOCK_OTHER_FEE_ACCOUNT = encodeAccountAddress(new Uint8Array(32).fill(0x3d));
/** What a call the mock sends returns, and the ledger it lands in. */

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
  /** How a transaction the wallet sends ends; default success. */
  send?: 'success' | 'failed' | 'refused' | 'expired' | 'unknown' | 'hold';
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
    return this.setup.notReady ? { ok: false, reason: 'not-ready' } : { ok: true, address, feeAccount: MOCK_FEE_ACCOUNT };
  }

  signIn(): Promise<SignInResult> {
    const tap = this.passkeyPrompt.wait();
    return (async (): Promise<SignInResult> => {
      if ((await tap) === 'cancelled') return { ok: false, reason: 'cancelled' };
      await this.wait(DELAY.network);
      const how = this.setup.signIn ?? 'ok';
      if (how === 'unsupported') return { ok: false, reason: 'unsupported' };
      if (how === 'not-ready' || this.setup.notReady) return { ok: false, reason: 'not-ready' };
      if (how === 'other') return { ok: true, address: MOCK_OTHER_WALLET, feeAccount: MOCK_OTHER_FEE_ACCOUNT };
      return { ok: true, address: MOCK_WALLET, feeAccount: MOCK_FEE_ACCOUNT };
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
    return { ok: true, review };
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
      const xdr = typeof p.request.xdr === 'string' ? p.request.xdr : '';
      return { ok: true, signed: { kind: 'transaction', signedTxXdr: xdr, txHash: bytesToHex(secureRandomBytes(32)), signerAddress: p.request.account } };
    })();
  }

  async send(signed: (data: { signedTxXdr: string; txHash: string }) => void): Promise<Sending> {
    const p = this.pending;
    const xdr = p?.request.kind === 'transaction' && typeof p.request.xdr === 'string' ? p.request.xdr : '';
    const hash = bytesToHex(secureRandomBytes(32));
    signed({ signedTxXdr: xdr, txHash: hash });
    const how = this.setup.send ?? 'success';
    if (how === 'hold') return new Promise<Sending>(() => undefined);
    await this.wait(DELAY.transaction);
    switch (how) {
      case 'refused':
        return { status: 'refused', codes: ['txBadSeq'] };
      case 'expired':
        return { status: 'expired' };
      case 'unknown':
        return { status: 'unknown', signedTxXdr: xdr, txHash: hash };
      case 'failed':
        return { status: 'failed', signedTxXdr: xdr, txHash: hash, codes: ['txFailed', 'invokeHostFunctionTrapped'], events: [] };
      case 'success':
        return { status: 'success', signedTxXdr: xdr, txHash: hash };
    }
  }

  release(): void {
    this.pending = null;
  }
}

/** A real request read without a network: the call as it is, nothing tried. */
function readReview(request: SigningRequest, networkPassphrase: string): Review {
  if (request.kind === 'transaction') {
    const sent = readSiteTransaction(request.xdr, MOCK_FEE_ACCOUNT);
    return { kind: 'transaction', call: describeCall(sent.call, request.account), token: null, inner: [], changes: [], allowances: [], inside: [], fee: 100_000n, minutes: null, submit: request.submit };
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
    submit: false,
  };
}

function safeDecode(text: string): Uint8Array | null {
  try {
    return base64Decode(text);
  } catch {
    return null;
  }
}

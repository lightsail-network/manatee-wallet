// Development only: every state of the authorisation page, each as a mock
// wallet set up a certain way and a request already made by a fixed site.
// Opened as /connect?state=<id> from the screen picker.

import { encodeContractAddress, hexToBytes, scvAddress, scvBool, scvBytes, scvI128, scvMap, scvString, scvSymbol, scvU32, scvVec, scvVoid } from '@manatee/core';
import type { ConnectDev } from '../ConnectApp';
import { describeCall } from '../describe';
import type { Request } from '../protocol';
import type { Review } from '../service';
import type { Transport, TransportHandlers } from '../transport';
import { type MockConnectSetup, MOCK_OTHER_WALLET, MOCK_WALLET } from './MockConnectService';

const contract = (n: number) => encodeContractAddress(new Uint8Array(32).fill(n));
const VAULT = contract(0x51);
const MESSENGER = contract(0x52);
const FORWARDER = contract(0x53);
const USDC = contract(0x54);

const BURN = describeCall(
  {
    contract: MESSENGER,
    fn: 'deposit_for_burn',
    args: [
      scvAddress(MOCK_WALLET),
      scvI128(250_000_000n),
      scvU32(6),
      scvBytes(hexToBytes('000000000000000000000000e2b6cf56a20b67c16af8eb6b1c19512a7023c7c1')),
      scvAddress(USDC),
      scvBytes(new Uint8Array(32)),
      scvI128(0n),
      scvU32(2000),
    ],
  },
  MOCK_WALLET,
);
const ROUTER = contract(0x55);
const XLM = contract(0x56);
/** A call whose arguments hold a list and a map, one of them nested again. */
const ORDER = describeCall(
  {
    contract: ROUTER,
    fn: 'place_order',
    args: [
      scvAddress(MOCK_WALLET),
      scvVec([scvAddress(USDC), scvAddress(XLM)]),
      scvMap([
        { key: scvSymbol('amount'), val: scvI128(250_000_000n) },
        { key: scvSymbol('min_out'), val: scvI128(1_180_000_000n) },
        { key: scvSymbol('kind'), val: scvVec([scvSymbol('Limit'), scvU32(30)]) },
        { key: scvSymbol('note'), val: scvString('weekly buy') },
        { key: scvSymbol('referrer'), val: scvVoid },
      ]),
      scvBool(true),
    ],
  },
  MOCK_WALLET,
);
const DEPOSIT = describeCall({ contract: VAULT, fn: 'deposit', args: [scvAddress(MOCK_WALLET), scvI128(1_000_000_000n), scvI128(990_000_000n)] }, MOCK_WALLET);
const TRANSFER = describeCall({ contract: USDC, fn: 'transfer', args: [scvAddress(MOCK_WALLET), scvAddress(VAULT), scvI128(1_000_000_000n)] }, MOCK_WALLET);
const MINT = describeCall(
  {
    contract: FORWARDER,
    fn: 'mint_and_forward',
    args: [
      scvBytes(hexToBytes('0000000100000006000000000000001b9f3c41d2a07be5514c8e6f0d27b3a9e1' + '5d'.repeat(216))),
      scvBytes(hexToBytes('a41c77e0935b2d6f8811c0de4f7a9b3352e86d1ca0f4b7c95e2d3a6b1f08c7d4' + 'e9'.repeat(98))),
    ],
  },
  MOCK_WALLET,
);

const FEE = 100_000n;
const call = (over: Partial<Review> = {}): Review => ({ kind: 'transaction', call: BURN, inner: [], feeOnly: false, fee: FEE, minutes: null, submit: false, ...over });

const CROSSMESH = 'https://crossmesh.xyz';
const EARN = 'https://earn.example.org';

const signTransaction = (submit = false): Request => ({ id: 'dev', method: 'signTransaction', xdr: '', opts: { networkPassphrase: null, address: MOCK_WALLET, submit } });
const signAuthEntry: Request = { id: 'dev', method: 'signAuthEntry', authEntry: '', opts: { networkPassphrase: null, address: MOCK_WALLET } };
const getAddress: Request = { id: 'dev', method: 'getAddress' };

export interface ConnectState {
  id: string;
  label: string;
  setup: MockConnectSetup;
  request: Request | null;
  origin?: string;
  dev?: ConnectDev;
  /** Passkey ceremonies the mock confirms without a tap. */
  autoConfirm?: number;
}

export const CONNECT_STATES: readonly ConnectState[] = [
  { id: 'connect', label: 'Connect: a wallet on this device', setup: {}, request: getAddress },
  { id: 'signin', label: 'Connect: no wallet on this device', setup: { lastWallet: null }, request: getAddress },
  { id: 'anotherwallet', label: 'Connect: another wallet chosen', setup: { signIn: 'other' }, request: getAddress, dev: { autoAnotherWallet: true }, autoConfirm: 1 },
  { id: 'anotherwallet-notready', label: 'Connect: another wallet, not set up', setup: { signIn: 'not-ready' }, request: getAddress, dev: { autoAnotherWallet: true }, autoConfirm: 1 },
  { id: 'checking', label: 'Checking the request', setup: { prepare: 'hold' }, request: signTransaction() },
  { id: 'call', label: 'A contract call', setup: { review: call() }, request: signTransaction() },
  { id: 'passkey', label: 'Waiting for the passkey', setup: { review: call() }, request: signTransaction(), dev: { autoApprove: true } },
  { id: 'nested', label: 'A call with a list and a map', setup: { review: call({ call: ORDER }) }, request: signTransaction(), origin: EARN },
  { id: 'inner', label: 'A call that makes another', setup: { review: call({ call: DEPOSIT, inner: [TRANSFER] }) }, request: signTransaction(), origin: EARN },
  { id: 'feeonly', label: 'Only the fee is the wallet’s', setup: { review: call({ call: MINT, feeOnly: true }) }, request: signTransaction() },
  { id: 'entry', label: 'Approve for a site that pays (signAuthEntry)', setup: { review: { kind: 'entry', call: BURN, inner: [], feeOnly: false, fee: null, minutes: 10, submit: false } }, request: signAuthEntry },
  { id: 'returning', label: 'Confirmed, going back', setup: { review: call() }, request: signTransaction(), dev: { autoApprove: true }, autoConfirm: 1 },
  { id: 'sending', label: 'Sending', setup: { review: call({ submit: true }), send: 'hold' }, request: signTransaction(true), dev: { autoApprove: true }, autoConfirm: 1 },
  { id: 'sent', label: 'Done: on the ledger', setup: { review: call({ submit: true }), speed: 0 }, request: signTransaction(true), dev: { autoApprove: true }, autoConfirm: 1 },
  { id: 'failed', label: 'Failed on the ledger', setup: { review: call({ submit: true }), send: 'failed', speed: 0 }, request: signTransaction(true), dev: { autoApprove: true }, autoConfirm: 1 },
  { id: 'notsent', label: 'Not sent', setup: { review: call({ submit: true }), send: 'refused', speed: 0 }, request: signTransaction(true), dev: { autoApprove: true }, autoConfirm: 1 },
  { id: 'expired', label: 'Expired before it landed', setup: { review: call({ submit: true }), send: 'expired', speed: 0 }, request: signTransaction(true), dev: { autoApprove: true }, autoConfirm: 1 },
  { id: 'noanswer', label: 'Sent, no final answer', setup: { review: call({ submit: true }), send: 'unknown', speed: 0 }, request: signTransaction(true), dev: { autoApprove: true }, autoConfirm: 1 },
  { id: 'cancelled', label: 'The passkey was not given', setup: { review: call(), approve: 'cancelled' }, request: signTransaction(), dev: { autoApprove: true } },
  { id: 'wouldfail', label: 'The call would fail', setup: { prepare: { kind: 'would-fail', detail: 'Error(Contract, #10)' } }, request: signTransaction() },
  { id: 'feelow', label: 'Fee balance too low', setup: { prepare: { kind: 'fee-low' } }, request: signTransaction() },
  { id: 'notready', label: 'Wallet not set up yet', setup: { notReady: true }, request: getAddress },
  { id: 'refused', label: 'A call on the wallet itself', setup: { prepare: { kind: 'refused' } }, request: signTransaction() },
  {
    id: 'network',
    label: 'Wrong network',
    setup: {},
    request: { id: 'dev', method: 'signTransaction', xdr: '', opts: { networkPassphrase: 'Some Other Network', address: MOCK_WALLET, submit: false } },
    origin: 'https://testnet.crossmesh.xyz',
  },
  { id: 'otherwallet', label: 'A different wallet', setup: { lastWallet: MOCK_OTHER_WALLET, review: call() }, request: signTransaction() },
  { id: 'timeout', label: 'Left too long', setup: { review: call() }, request: signTransaction(), dev: { decisionMs: 1 } },
  { id: 'invalid', label: 'A request the wallet does not take', setup: { prepare: { kind: 'invalid', code: -5, reason: 'unsupported-source' } }, request: signTransaction() },
  { id: 'unavailable', label: 'Network unavailable', setup: { prepare: 'unavailable' }, request: signTransaction() },
  { id: 'waiting', label: 'Opened, no request yet', setup: {}, request: null },
  { id: 'direct', label: 'Opened without a site', setup: {}, request: null, origin: '' },
];

export function findConnectState(id: string | null): ConnectState | undefined {
  return CONNECT_STATES.find((s) => s.id === id);
}

/** A site that has already asked: the state's request, from its origin; what goes back is kept, not sent. */
export class DevTransport implements Transport {
  answered = false;
  readonly answers: unknown[] = [];
  constructor(private readonly state: ConnectState) {}

  start(handlers: TransportHandlers): 'waiting' | 'no-opener' {
    if (this.state.origin === '') return 'no-opener';
    const request = this.state.request;
    if (request) queueMicrotask(() => handlers.request(request, this.state.origin ?? CROSSMESH));
    return 'waiting';
  }

  respond(answer: unknown): void {
    if (this.answered) return;
    this.answered = true;
    this.answers.push(answer);
  }

  signed(data: unknown): void {
    this.answers.push({ signed: data });
  }

  close(): void {
    // A development tab stays: the state is there to look at.
  }
}

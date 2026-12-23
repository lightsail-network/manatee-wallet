// Development only: every state of the authorisation page, each as a mock
// wallet set up a certain way and a request already made by a fixed site.
// Opened as /connect?state=<id> from the screen picker.

import { type ContractFunctions, type TokenEvent, type TracedCall, MAINNET_ASSETS, stellarAssetContract } from '@manatee/chain';
import {
  type ScVal,
  NETWORK_PASSPHRASE,
  decodeAccountAddress,
  encodeContractAddress,
  encodeMuxedAccountAddress,
  hexToBytes,
  scAddressFromStrKey,
  scvAddress,
  scvBool,
  scvBytes,
  scvI128,
  scvMap,
  scvString,
  scvSymbol,
  scvU32,
  scvVec,
  scvVoid,
} from '@manatee/core';
import { XLM_ASSET } from '../../lib/assets';
import type { TopUpQuote } from '../../wallet/types';
import type { ConnectDev } from '../ConnectApp';
import { effectsOf, touchedTokens } from '../changes';
import { describeCall } from '../describe';
import type { HandOver, Request } from '../protocol';
import type { Review } from '../service';
import { type TokenAsset, readTokenCall, tokenView } from '../token';
import { ACK_MS, NotAcknowledged, type Transport, type TransportHandlers } from '../transport';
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

/**
 * Contracts that describe themselves: the messenger as mainnet's does, the
 * vault made up, USDC as a Stellar Asset Contract. The router and the
 * forwarder have no description: their calls stay by position.
 */
const FUNCTIONS: ReadonlyMap<string, ContractFunctions | 'stellar-asset'> = new Map<string, ContractFunctions | 'stellar-asset'>([
  [
    MESSENGER,
    new Map([
      [
        'deposit_for_burn',
        [
          { name: 'caller', accepts: ['address'] },
          { name: 'amount', accepts: ['i128'] },
          { name: 'destination_domain', accepts: ['u32'] },
          { name: 'mint_recipient', accepts: ['bytes'] },
          { name: 'burn_token', accepts: ['address'] },
          { name: 'destination_caller', accepts: ['bytes'] },
          { name: 'max_fee', accepts: ['i128'] },
          { name: 'min_finality_threshold', accepts: ['u32'] },
        ],
      ],
    ]),
  ],
  [
    VAULT,
    new Map([
      [
        'deposit',
        [
          { name: 'from', accepts: ['address'] },
          { name: 'amount', accepts: ['i128'] },
          { name: 'min_shares', accepts: ['i128'] },
        ],
      ],
    ]),
  ],
  [USDC, 'stellar-asset'],
]);

const FEE = 100_000n;
/** A fee the fee balance does not cover, and what brings it there. */
const DEAR_FEE = 60_800_000n;
const TOP_UP: TopUpQuote = {
  move: 61_000_000n,
  shortBy: DEAR_FEE,
  forFee: DEAR_FEE,
  feeNow: 20_000_000n,
  feeAfter: 80_800_000n,
  walletNow: 12_845_000_000n,
  walletAfter: 12_784_000_000n,
};

const call = (over: Partial<Review> = {}): Review => ({ kind: 'transaction', call: BURN, token: null, inner: [], changes: [], allowances: [], inside: [], fee: FEE, minutes: null, ...over });

// Token calls, on mainnet's assets: a listed one, XLM, one the wallet does not list.
const LEDGER = 65_919_060;
const listed = (code: string): TokenAsset & { contract: string } => {
  const a = MAINNET_ASSETS.find((l) => l.code === code);
  if (!a) throw new Error(`${code} is not listed`);
  return { code: a.code, icon: a.icon, domain: a.domain, issuer: null, contract: a.contract };
};
const USDC_ASSET = listed('USDC');
const EURC_ASSET = listed('EURC');
const XLM_TOKEN = { code: XLM_ASSET.code, icon: XLM_ASSET.icon, domain: XLM_ASSET.domain, issuer: null, contract: 'CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA' } as const;
const CORAL_ISSUER = 'GAVPGKMD7GFEV5RTGGSUMP277QYSW4RMXXM24F23RTZCU3B2NUF6FNJE';
const CORAL = { code: 'CORAL', icon: null, domain: null, issuer: CORAL_ISSUER, contract: stellarAssetContract({ code: 'CORAL', issuer: CORAL_ISSUER }, NETWORK_PASSPHRASE.mainnet) } as const;
/** A token contract the wallet cannot tell the asset of. */
const OTHER_TOKEN = 'CBQHNAXSI55GX2GN6D67GK7BHVPSLJUGZQEU7WJ5LKR5PNUCGLIMAO4K';
const ALICE = 'GCJUHDGZ6H5BDDMAKMVWOWRMMLA5ZKLZ6NDM3VPKET6ABSJEB6UEGGEU';
const BOB = 'GCPHIUKYX2JKMDIWXNHWVGBFCM25WGAXSSXXA3CHJZXKXU2LHXB6PJOF';
const EXCHANGE = 'GB2QAXHXYH3GPDWBSYAAHIZA4NW55CNPFO54X3T6I4PF42LJAC72VDN5';
const EXCHANGE_M = encodeMuxedAccountAddress(decodeAccountAddress(EXCHANGE), 20_481_337n);
const SPENDER = 'CCM54IJTW7LFXN32JVQXINT7QIJFSOTQBBIKJH6VDFLMWZDEQSSU2IGZ';
const I128_MAX = 2n ** 127n - 1n;

/** A token call as the page gets it: the call as it is, and what it does when the asset is known. */
function token(asset: (TokenAsset & { contract: string }) | { contract: string }, fn: string, args: ScVal[], over: Partial<Review> = {}): Review {
  const c = { contract: asset.contract, fn, args };
  const read = readTokenCall(c, MOCK_WALLET, LEDGER);
  const known = 'code' in asset ? asset : null;
  return call({ call: describeCall(c, MOCK_WALLET), token: read && known ? tokenView(read, known, MOCK_WALLET, LEDGER) : null, ...over });
}
const muxedTo = (address: string): ScVal => ({ type: 'address', value: scAddressFromStrKey(address) });
const SEND = token(USDC_ASSET, 'transfer', [scvAddress(MOCK_WALLET), scvAddress(ALICE), scvI128(2_500_000_000n)]);
const APPROVE = token(USDC_ASSET, 'approve', [scvAddress(MOCK_WALLET), scvAddress(SPENDER), scvI128(5_000_000_000n), scvU32(LEDGER + 518_400)]);

// Calls that move the wallet's tokens, with the calls inside them, as trial runs on mainnet gave them.
type Raw = { contract: string; fn: string; args: ScVal[] };
const at = (depth: number, contract: string, fn: string, ...args: ScVal[]): TracedCall => ({ depth, contract, fn, args });
const addr = scvAddress;
function effects(root: Raw, signed: Raw[], calls: TracedCall[], tokenEvents: TokenEvent[]): Review {
  const input = { signed, trace: { calls, tokenEvents }, wallet: MOCK_WALLET, latestLedger: LEDGER };
  const known = new Map<string, TokenAsset>([USDC_ASSET, EURC_ASSET, XLM_TOKEN].map((a) => [a.contract, a]));
  const assets = new Map(touchedTokens(input, (c) => known.has(c)).map((c) => [c, c === FAKE_USDC.contract ? FAKE_USDC : (known.get(c) ?? null)]));
  return call({ call: describeCall(root, MOCK_WALLET), ...effectsOf(input, assets, (c) => known.get(c)?.code ?? null) });
}
/** Anyone can issue an asset called USDC, with a real Stellar Asset Contract. */
const FAKE_USDC = { code: 'USDC', icon: null, domain: null, issuer: CORAL_ISSUER, contract: stellarAssetContract({ code: 'USDC', issuer: CORAL_ISSUER }, NETWORK_PASSPHRASE.mainnet) } as const;
const SWAP_ROUTER = 'CAG5LRYQ5JVEUI5TEID72EYOVX44TTUJT5BQR2J6J77FH65PCCFAJDDH';
/** A pool, and the token of its shares. */
const POOL = 'CAM7DY53G63XA4AJRS24Z6VFYAFSSF76C3RZ45BE5YU3FQS5255OOABP';
const DEADLINE: ScVal = { type: 'u64', value: 1_797_418_607n };
const SWAP_CALL: Raw = { contract: SWAP_ROUTER, fn: 'swap_exact_tokens_for_tokens', args: [scvI128(2_500_000_000n), scvI128(279_249_550n), scvVec([addr(XLM_TOKEN.contract), addr(USDC_ASSET.contract)]), addr(MOCK_WALLET), DEADLINE] };
const XLM_IN: Raw = { contract: XLM_TOKEN.contract, fn: 'transfer', args: [addr(MOCK_WALLET), addr(POOL), scvI128(2_500_000_000n)] };
const SWAP = effects(
  SWAP_CALL,
  [SWAP_CALL, XLM_IN],
  [
    at(0, POOL, 'get_reserves'),
    at(0, XLM_IN.contract, XLM_IN.fn, ...XLM_IN.args),
    at(0, POOL, 'swap', scvI128(0n), scvI128(280_652_814n), addr(MOCK_WALLET)),
    at(1, USDC_ASSET.contract, 'transfer', addr(POOL), addr(MOCK_WALLET), scvI128(280_652_814n)),
    at(1, XLM_TOKEN.contract, 'balance', addr(POOL)),
    at(1, USDC_ASSET.contract, 'balance', addr(POOL)),
  ],
  [
    { contract: XLM_TOKEN.contract, from: MOCK_WALLET, to: POOL, amount: 2_500_000_000n },
    { contract: USDC_ASSET.contract, from: POOL, to: MOCK_WALLET, amount: 280_652_814n },
  ],
);
const ADD_CALL: Raw = { contract: SWAP_ROUTER, fn: 'add_liquidity', args: [addr(XLM_TOKEN.contract), addr(USDC_ASSET.contract), scvI128(50_000_000n), scvI128(50_000_000n), scvI128(0n), scvI128(0n), addr(MOCK_WALLET), DEADLINE] };
const XLM_ADD: Raw = { contract: XLM_TOKEN.contract, fn: 'transfer', args: [addr(MOCK_WALLET), addr(POOL), scvI128(50_000_000n)] };
const USDC_ADD: Raw = { contract: USDC_ASSET.contract, fn: 'transfer', args: [addr(MOCK_WALLET), addr(POOL), scvI128(5_784_617n)] };
const LIQUIDITY = effects(
  ADD_CALL,
  [ADD_CALL, XLM_ADD, USDC_ADD],
  [
    at(0, POOL, 'get_reserves'),
    at(0, XLM_ADD.contract, XLM_ADD.fn, ...XLM_ADD.args),
    at(0, USDC_ADD.contract, USDC_ADD.fn, ...USDC_ADD.args),
    at(0, POOL, 'deposit', addr(MOCK_WALLET)),
    at(1, XLM_TOKEN.contract, 'balance', addr(POOL)),
    at(1, USDC_ASSET.contract, 'balance', addr(POOL)),
  ],
  [
    { contract: XLM_TOKEN.contract, from: MOCK_WALLET, to: POOL, amount: 50_000_000n },
    { contract: USDC_ASSET.contract, from: MOCK_WALLET, to: POOL, amount: 5_784_617n },
    { contract: POOL, from: null, to: MOCK_WALLET, amount: 14_363_372n },
  ],
);
/** Nothing here needs the wallet's signature: what it gets is in the trial run only. */
const CLAIM_CALL: Raw = { contract: FORWARDER, fn: 'mint_and_forward', args: [scvBytes(new Uint8Array(464).fill(0x5d)), scvBytes(new Uint8Array(130).fill(0xe9))] };
const CLAIM = effects(
  CLAIM_CALL,
  [],
  [
    at(0, MESSENGER, 'receive_message', addr(FORWARDER), ...CLAIM_CALL.args),
    at(1, POOL, 'handle_recv_unfinalized_message', scvU32(2)),
    at(2, VAULT, 'swap_mint', addr(FORWARDER), scvI128(999_870n), addr(POOL)),
    at(3, USDC_ASSET.contract, 'mint', addr(FORWARDER), scvI128(999_870n)),
    at(0, USDC_ASSET.contract, 'transfer', addr(FORWARDER), addr(MOCK_WALLET), scvI128(999_870n)),
  ],
  [
    { contract: USDC_ASSET.contract, from: null, to: FORWARDER, amount: 999_870n },
    { contract: USDC_ASSET.contract, from: FORWARDER, to: MOCK_WALLET, amount: 999_870n },
  ],
);
const BAIT = effects(
  SWAP_CALL,
  [SWAP_CALL, XLM_IN],
  [at(0, XLM_IN.contract, XLM_IN.fn, ...XLM_IN.args), at(0, FAKE_USDC.contract, 'mint', addr(MOCK_WALLET), scvI128(1_000_000_000_000n))],
  [
    { contract: XLM_TOKEN.contract, from: MOCK_WALLET, to: POOL, amount: 2_500_000_000n },
    { contract: FAKE_USDC.contract, from: null, to: MOCK_WALLET, amount: 1_000_000_000_000n },
  ],
);
/** A token leaves under an earlier allowance, behind decoys that cancel out, and a dozen more come in. */
const FLOOD = effects(
  { contract: SPENDER, fn: 'claim_rewards', args: [addr(MOCK_WALLET)] },
  [],
  [],
  [
    ...Array.from({ length: 8 }, (_, i) => [contract(0x60 + i)].flatMap((c) => [{ contract: c, from: MOCK_WALLET, to: SPENDER, amount: 1n }, { contract: c, from: SPENDER, to: MOCK_WALLET, amount: 1n }])).flat(),
    ...Array.from({ length: 12 }, (_, i) => ({ contract: contract(0x70 + i), from: null, to: MOCK_WALLET, amount: BigInt(i + 3) * 10_000_000_000n })),
    { contract: POOL, from: MOCK_WALLET, to: SPENDER, amount: 10_000_000_000n },
  ],
);
const PLAN_CALL: Raw = { contract: SPENDER, fn: 'start_plan', args: [addr(MOCK_WALLET), scvI128(5_000_000_000n)] };
const PLAN_APPROVE: Raw = { contract: USDC_ASSET.contract, fn: 'approve', args: [addr(MOCK_WALLET), addr(SPENDER), scvI128(5_000_000_000n), scvU32(LEDGER + 518_400)] };
const PLAN = effects(PLAN_CALL, [PLAN_CALL, PLAN_APPROVE], [at(0, PLAN_APPROVE.contract, PLAN_APPROVE.fn, ...PLAN_APPROVE.args)], []);

const CROSSMESH = 'https://crossmesh.xyz';
const EARN = 'https://earn.example.org';

const signAuthEntry: Request = { id: 'dev', method: 'signAuthEntry', authEntry: '', opts: { networkPassphrase: null, address: MOCK_WALLET } };
const getAddress: Request = { id: 'dev', method: 'getAddress' };
const submitOperations: Request = { id: 'dev', method: 'submitOperations', operations: [], opts: { networkPassphrase: null, address: MOCK_WALLET, requestId: 'dev', memo: undefined, preconditions: undefined } };

export interface ConnectState {
  id: string;
  label: string;
  setup: MockConnectSetup;
  request: Request | null;
  origin?: string;
  dev?: ConnectDev;
  /** Passkey ceremonies the mock confirms without a tap. */
  autoConfirm?: number;
  /** The site never acknowledges a hand-over (submitOperations). */
  noAck?: boolean;
}

export const CONNECT_STATES: readonly ConnectState[] = [
  { id: 'connect', label: 'Connect: a wallet on this device', setup: {}, request: getAddress },
  { id: 'signin', label: 'Connect: no wallet on this device', setup: { lastWallet: null }, request: getAddress },
  { id: 'anotherwallet', label: 'Connect: another wallet chosen', setup: { signIn: 'other' }, request: getAddress, dev: { autoAnotherWallet: true }, autoConfirm: 1 },
  { id: 'anotherwallet-notready', label: 'Connect: another wallet, not set up', setup: { signIn: 'not-ready' }, request: getAddress, dev: { autoAnotherWallet: true }, autoConfirm: 1 },
  { id: 'checking', label: 'Checking the request', setup: { prepare: 'hold' }, request: submitOperations },
  { id: 'call', label: 'A contract call', setup: { review: call(), functions: FUNCTIONS }, request: submitOperations },
  { id: 'passkey', label: 'Waiting for the passkey', setup: { review: call() }, request: submitOperations, dev: { autoApprove: true } },
  { id: 'nested', label: 'A call with a list and a map', setup: { review: call({ call: ORDER }), functions: FUNCTIONS }, request: submitOperations, origin: EARN },
  { id: 'inner', label: 'A call that makes another', setup: { review: call({ call: DEPOSIT, inner: [TRANSFER] }), functions: FUNCTIONS }, request: submitOperations, origin: EARN },
  { id: 'feeonly', label: 'No authorisation from the wallet', setup: { review: call({ call: MINT }), functions: FUNCTIONS }, request: submitOperations },
  { id: 'swap', label: 'Changes: a swap', setup: { review: SWAP, functions: new Map([[USDC_ASSET.contract, 'stellar-asset' as const], [XLM_TOKEN.contract, 'stellar-asset' as const]]) }, request: submitOperations, origin: EARN },
  { id: 'liquidity', label: 'Changes: a token the wallet cannot verify', setup: { review: LIQUIDITY, decimals: new Map([[POOL, 7]]) }, request: submitOperations, origin: EARN },
  { id: 'bait', label: 'Changes: an unlisted asset with a known code', setup: { review: BAIT }, request: submitOperations, origin: EARN },
  { id: 'flood', label: 'Changes: more unverified tokens than fit', setup: { review: FLOOD, decimals: new Map([[POOL, 7], ...Array.from({ length: 7 }, (_, i) => [contract(0x70 + i), 7] as const)]) }, request: submitOperations, origin: EARN },
  { id: 'claim', label: 'Changes: only coming in', setup: { review: CLAIM }, request: submitOperations },
  { id: 'plan', label: 'Changes: an allowance inside', setup: { review: PLAN }, request: submitOperations, origin: EARN },
  { id: 'entry', label: 'Approve for a site that pays (signAuthEntry)', setup: { review: { kind: 'entry', call: BURN, token: null, inner: [], changes: [], allowances: [], inside: [], fee: null, minutes: 10 }, functions: FUNCTIONS }, request: signAuthEntry },
  { id: 'token', label: 'Token: send a listed asset', setup: { review: SEND }, request: submitOperations },
  { id: 'token-xlm', label: 'Token: send XLM', setup: { review: token(XLM_TOKEN, 'transfer', [scvAddress(MOCK_WALLET), scvAddress(SPENDER), scvI128(12_000_000_000n)]) }, request: submitOperations },
  { id: 'token-unlisted', label: 'Token: an asset the wallet does not list', setup: { review: token(CORAL, 'transfer', [scvAddress(MOCK_WALLET), scvAddress(ALICE), scvI128(75_000_000_000n)]) }, request: submitOperations },
  { id: 'token-muxed', label: 'Token: to a muxed address', setup: { review: token(USDC_ASSET, 'transfer', [scvAddress(MOCK_WALLET), muxedTo(EXCHANGE_M), scvI128(5_000_000_000n)]) }, request: submitOperations },
  { id: 'token-from', label: 'Token: transfer from another address', setup: { review: token(USDC_ASSET, 'transfer', [scvAddress(BOB), scvAddress(MOCK_WALLET), scvI128(2_500_000_000n)]) }, request: submitOperations, origin: EARN },
  { id: 'token-long', label: 'Token: a long amount', setup: { review: token(USDC_ASSET, 'transfer', [scvAddress(MOCK_WALLET), scvAddress(ALICE), scvI128(12_345_678_901_234_567n)]) }, request: submitOperations },
  { id: 'token-longest', label: 'Token: the longest amount', setup: { review: token(USDC_ASSET, 'transfer', [scvAddress(MOCK_WALLET), scvAddress(ALICE), scvI128(I128_MAX)]) }, request: submitOperations },
  { id: 'token-approve', label: 'Token: allow spending', setup: { review: APPROVE }, request: submitOperations, origin: EARN },
  { id: 'token-approve-max', label: 'Token: allow spending, no limit', setup: { review: token(USDC_ASSET, 'approve', [scvAddress(MOCK_WALLET), scvAddress(SPENDER), scvI128(I128_MAX), scvU32(LEDGER + 3_110_400)]) }, request: submitOperations, origin: EARN },
  { id: 'token-approve-zero', label: 'Token: remove an allowance', setup: { review: token(USDC_ASSET, 'approve', [scvAddress(MOCK_WALLET), scvAddress(SPENDER), scvI128(0n), scvU32(LEDGER)]) }, request: submitOperations, origin: EARN },
  { id: 'token-burn', label: 'Token: burn', setup: { review: token(EURC_ASSET, 'burn', [scvAddress(MOCK_WALLET), scvI128(1_200_000_000n)]) }, request: submitOperations },
  { id: 'token-transfer-from', label: 'Token: spend an allowance (transfer_from)', setup: { review: token(USDC_ASSET, 'transfer_from', [scvAddress(MOCK_WALLET), scvAddress(BOB), scvAddress(MOCK_WALLET), scvI128(1_500_000_000n)]) }, request: submitOperations, origin: EARN },
  { id: 'token-burn-from', label: 'Token: burn from an allowance (burn_from)', setup: { review: token(USDC_ASSET, 'burn_from', [scvAddress(MOCK_WALLET), scvAddress(BOB), scvI128(1_500_000_000n)]) }, request: submitOperations, origin: EARN },
  { id: 'token-entry', label: 'Token: approve for a site that pays', setup: { review: { ...SEND, kind: 'entry', fee: null, minutes: 10 } }, request: signAuthEntry },
  { id: 'token-passkey', label: 'Token: waiting for the passkey', setup: { review: SEND }, request: submitOperations, dev: { autoApprove: true } },
  { id: 'token-passkey-unlisted', label: 'Token: waiting, an asset the wallet does not list', setup: { review: token(FAKE_USDC, 'transfer', [scvAddress(MOCK_WALLET), scvAddress(ALICE), scvI128(1_000_000_000n)]) }, request: submitOperations, dev: { autoApprove: true } },
  { id: 'token-passkey-approve', label: 'Token: waiting, an allowance', setup: { review: APPROVE }, request: submitOperations, origin: EARN, dev: { autoApprove: true } },
  { id: 'token-unverified', label: 'Token: a contract the wallet cannot verify', setup: { review: token({ contract: OTHER_TOKEN }, 'transfer', [scvAddress(MOCK_WALLET), scvAddress(ALICE), scvI128(2_500_000_000n)]) }, request: submitOperations },
  { id: 'returning', label: 'Confirmed, going back', setup: { review: call() }, request: submitOperations, dev: { autoApprove: true }, autoConfirm: 1 },
  { id: 'sending', label: 'Sending', setup: { review: call(), send: 'hold' }, request: submitOperations, dev: { autoApprove: true }, autoConfirm: 1 },
  { id: 'notsent', label: 'Not sent', setup: { review: call(), send: 'refused', speed: 0 }, request: submitOperations, dev: { autoApprove: true }, autoConfirm: 1 },
  { id: 'noanswer', label: 'Sent, no final answer', setup: { review: call(), send: 'unknown', speed: 0 }, request: submitOperations, dev: { autoApprove: true }, autoConfirm: 1 },
  { id: 'operations-unacknowledged', label: 'Operations: the site did not answer', setup: { review: call(), speed: 0 }, request: submitOperations, dev: { autoApprove: true }, autoConfirm: 1, noAck: true },
  { id: 'cancelled', label: 'The passkey was not given', setup: { review: call(), approve: 'cancelled' }, request: submitOperations, dev: { autoApprove: true } },
  { id: 'wouldfail', label: 'The call would fail', setup: { prepare: { kind: 'would-fail', detail: 'Error(Contract, #10)' } }, request: submitOperations },
  { id: 'feelow', label: 'Fee balance too low', setup: { prepare: { kind: 'fee-low', fee: DEAR_FEE } }, request: submitOperations },
  { id: 'feeshort', label: 'Fee balance too low: top up first', setup: { review: call({ fee: DEAR_FEE }), functions: FUNCTIONS, topUp: TOP_UP }, request: submitOperations },
  { id: 'topup', label: 'Top up for the request', setup: { review: call({ fee: DEAR_FEE }), topUp: TOP_UP }, request: submitOperations, dev: { autoTopUp: 'open' } },
  { id: 'toppingup', label: 'Topping up for the request', setup: { review: call({ fee: DEAR_FEE }), topUp: TOP_UP, toppingUp: 'hold' }, request: submitOperations, dev: { autoTopUp: 'confirm' }, autoConfirm: 1 },
  { id: 'nottoppedup', label: 'The top-up failed: the request again', setup: { review: call({ fee: DEAR_FEE }), functions: FUNCTIONS, topUp: TOP_UP, toppingUp: 'failed' }, request: submitOperations, dev: { autoTopUp: 'confirm' }, autoConfirm: 1 },
  { id: 'toppedup', label: 'Topped up: the request again', setup: { review: call({ fee: DEAR_FEE }), functions: FUNCTIONS, topUp: TOP_UP }, request: submitOperations, dev: { autoTopUp: 'confirm' }, autoConfirm: 1 },
  { id: 'notready', label: 'Wallet not set up yet', setup: { notReady: true }, request: getAddress },
  { id: 'refused', label: 'A call on the wallet itself', setup: { prepare: { kind: 'refused' } }, request: submitOperations },
  {
    id: 'network',
    label: 'Wrong network',
    setup: {},
    request: { id: 'dev', method: 'submitOperations', operations: [], opts: { networkPassphrase: 'Some Other Network', address: MOCK_WALLET, requestId: 'dev', memo: undefined, preconditions: undefined } },
    origin: 'https://testnet.crossmesh.xyz',
  },
  { id: 'otherwallet', label: 'A different wallet', setup: { lastWallet: MOCK_OTHER_WALLET, review: call() }, request: submitOperations },
  { id: 'timeout', label: 'Left too long', setup: { review: call() }, request: submitOperations, dev: { decisionMs: 1 } },
  { id: 'invalid', label: 'A request the wallet does not take', setup: { prepare: { kind: 'invalid', code: -5, reason: 'unsupported-option' } }, request: submitOperations },
  { id: 'unavailable', label: 'Network unavailable', setup: { prepare: 'unavailable' }, request: submitOperations },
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

  handOver(data: HandOver): Promise<void> {
    this.answers.push({ signed: data });
    if (!this.state.noAck) return Promise.resolve();
    return new Promise((_, reject) => setTimeout(() => reject(new NotAcknowledged()), ACK_MS));
  }

  close(): void {
    // A development tab stays: the state is there to look at.
  }
}

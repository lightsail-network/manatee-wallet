// A call on a token, shown as what it does: the asset, the amount, the
// addresses it names. Only the token interface's five functions that move or
// allow money, matched by name and by their exact arguments, and only on a
// contract whose asset the wallet knows: XLM, a listed asset, or a Stellar
// Asset Contract proven from the ledger. Anything else is shown as it is
// (describe.ts).
//
//   readTokenCall   the call's arguments, read and checked (pure)
//   tokenAssetOf    which asset the contract is: the configuration, else the ledger
//   tokenView       what the page shows (pure)

import type { ContractFunctions } from '@manatee/chain';
import { type ScAddress, type ScVal, encodeAccountAddress, encodeContractAddress, scAddressToStrKey } from '@manatee/core';

/** Seconds per ledger, for "about N minutes" and "in about N days". */
export const LEDGER_SECONDS = 5;

/** The largest balance a classic asset can hold (int64): an allowance above it has no limit. */
const UNLIMITED_ABOVE = 2n ** 63n - 1n;

export type TokenFn = 'transfer' | 'approve' | 'burn' | 'transfer_from' | 'burn_from';

/** The arguments' names in the token interface, in order. */
export const ARGUMENT_NAMES: Readonly<Record<TokenFn, readonly string[]>> = {
  transfer: ['from', 'to', 'amount'],
  approve: ['from', 'spender', 'amount', 'live_until_ledger'],
  burn: ['from', 'amount'],
  transfer_from: ['spender', 'from', 'to', 'amount'],
  burn_from: ['spender', 'from', 'amount'],
};

/** An address a token call names. A muxed one (`M…`, `W…`) also carries what it is made of. */
export interface TokenAddress {
  readonly address: string;
  readonly muxed: { readonly base: string; readonly id: bigint; readonly kind: 'M' | 'W' } | null;
}

/** A token call, read from its arguments. Amounts in the token's smallest unit. */
export type TokenCall =
  | { readonly fn: 'transfer'; readonly contract: string; readonly from: string; readonly to: TokenAddress; readonly amount: bigint }
  | { readonly fn: 'approve'; readonly contract: string; readonly from: string; readonly spender: string; readonly amount: bigint; readonly liveUntilLedger: number }
  | { readonly fn: 'burn'; readonly contract: string; readonly from: string; readonly amount: bigint }
  | { readonly fn: 'transfer_from'; readonly contract: string; readonly spender: string; readonly from: string; readonly to: string; readonly amount: bigint }
  | { readonly fn: 'burn_from'; readonly contract: string; readonly spender: string; readonly from: string; readonly amount: bigint };

/** The argument types each function takes, in order: `Address`, `MuxedAddress` (an address, or a muxed one), `i128`, `u32`. */
const SIGNATURES: Readonly<Record<TokenFn, readonly ('Address' | 'MuxedAddress' | 'i128' | 'u32')[]>> = {
  transfer: ['Address', 'MuxedAddress', 'i128'],
  approve: ['Address', 'Address', 'i128', 'u32'],
  burn: ['Address', 'i128'],
  transfer_from: ['Address', 'Address', 'Address', 'i128'],
  burn_from: ['Address', 'Address', 'i128'],
};

const isTokenFn = (fn: string): fn is TokenFn => Object.hasOwn(SIGNATURES, fn);

/** What a value of each type above may be, as a ScVal. */
const ACCEPTS = { Address: ['address'], MuxedAddress: ['address'], i128: ['i128'], u32: ['u32'], bool: ['bool'] } as const;
const inputs = (names: readonly string[], types: readonly (keyof typeof ACCEPTS)[]) => names.map((name, i) => ({ name, accepts: ACCEPTS[types[i] ?? 'Address'] }));

/**
 * A Stellar Asset Contract's functions that change something, with their
 * arguments as its built-in interface names them (soroban-sdk's
 * StellarAssetInterface): the token interface's five, then the admin's. It
 * has no Wasm to describe itself.
 */
export const STELLAR_ASSET_FUNCTIONS: ContractFunctions = new Map([
  ...(Object.keys(SIGNATURES) as TokenFn[]).map((fn) => [fn, inputs(ARGUMENT_NAMES[fn], SIGNATURES[fn])] as const),
  ['mint', inputs(['to', 'amount'], ['Address', 'i128'])],
  ['clawback', inputs(['from', 'amount'], ['Address', 'i128'])],
  ['set_admin', inputs(['new_admin'], ['Address'])],
  ['set_authorized', inputs(['id', 'authorize'], ['Address', 'bool'])],
  ['trust', inputs(['addr'], ['Address'])],
]);

/** A plain address (an account or a contract), or null. */
function plain(v: ScVal | undefined): string | null {
  return v?.type === 'address' && (v.value.type === 'account' || v.value.type === 'contract') ? scAddressToStrKey(v.value) : null;
}

/** An address that may be muxed, with its parts; null for anything else. */
function muxable(v: ScVal | undefined): TokenAddress | null {
  if (v?.type !== 'address') return null;
  const a: ScAddress = v.value;
  if (a.type === 'account' || a.type === 'contract') return { address: scAddressToStrKey(a), muxed: null };
  if (a.type === 'muxedAccount') return { address: scAddressToStrKey(a), muxed: { base: encodeAccountAddress(a.publicKey), id: a.id, kind: 'M' } };
  if (a.type === 'muxedContract') return { address: scAddressToStrKey(a), muxed: { base: encodeContractAddress(a.contractId), id: a.id, kind: 'W' } };
  return null;
}

/**
 * A token call the page can show as what it does, or null to show it as it
 * is. The function and its arguments must be exactly the token interface's;
 * besides, nothing is guessed: a negative amount, an allowance (not zero)
 * that would end by the latest ledger, a muxed address anywhere but
 * transfer's `to`, or spending an allowance not given to the wallet, all
 * stay as they are.
 */
export function readTokenCall(call: { readonly contract: string; readonly fn: string; readonly args: readonly ScVal[] }, wallet: string, latestLedger: number): TokenCall | null {
  const { contract, fn, args } = call;
  if (!isTokenFn(fn)) return null;
  const signature = SIGNATURES[fn];
  if (args.length !== signature.length) return null;
  const amount = args[signature.indexOf('i128')];
  if (amount?.type !== 'i128' || amount.value < 0n) return null;
  const a = (i: number) => plain(args[i]);
  switch (fn) {
    case 'transfer': {
      const from = a(0);
      const to = muxable(args[1]);
      return from && to ? { fn, contract, from, to, amount: amount.value } : null;
    }
    case 'approve': {
      const [from, spender, ledger] = [a(0), a(1), args[3]];
      if (!from || !spender || ledger?.type !== 'u32') return null;
      if (amount.value !== 0n && ledger.value <= latestLedger) return null;
      return { fn, contract, from, spender, amount: amount.value, liveUntilLedger: ledger.value };
    }
    case 'burn': {
      const from = a(0);
      return from ? { fn, contract, from, amount: amount.value } : null;
    }
    case 'transfer_from': {
      const [spender, from, to] = [a(0), a(1), a(2)];
      return spender === wallet && from && to ? { fn, contract, spender, from, to, amount: amount.value } : null;
    }
    case 'burn_from': {
      const [spender, from] = [a(0), a(1)];
      return spender === wallet && from ? { fn, contract, spender, from, amount: amount.value } : null;
    }
  }
}

// ------------------------------------------------------------------ which asset

/**
 * The asset as the page shows it. A listed asset (and XLM) has its domain and
 * maybe an icon; one the wallet does not list has neither, and its issuer is
 * shown instead.
 */
export type TokenAsset =
  | { readonly code: string; readonly icon: string | null; readonly domain: string; readonly issuer: null }
  | { readonly code: string; readonly icon: null; readonly domain: null; readonly issuer: string };

export interface KnownAssets {
  /** XLM's token contract on this network. */
  readonly nativeToken: string;
  readonly xlm: { readonly code: string; readonly icon: string | null; readonly domain: string };
  readonly listed: readonly { readonly code: string; readonly domain: string; readonly contract: string; readonly icon: string | null }[];
}

/** How long the ledger is given to say which asset a contract is; the page shows the call as it is after that. */
export const ASSET_LOOKUP_MS = 4_000;

/**
 * Which asset a token contract is: XLM or a listed asset, from the
 * configuration; else, from the ledger, the Stellar Asset Contract `read`
 * proves (one request, at most `ASSET_LOOKUP_MS`). Null for anything else,
 * and for any failure of the read: it never stops a request.
 */
export async function tokenAssetOf(
  contract: string,
  known: KnownAssets,
  read: (contract: string) => Promise<{ readonly code: string; readonly issuer: string } | 'native' | null>,
  timeoutMs = ASSET_LOOKUP_MS,
): Promise<TokenAsset | null> {
  if (contract === known.nativeToken) return { code: known.xlm.code, icon: known.xlm.icon, domain: known.xlm.domain, issuer: null };
  const listed = known.listed.find((l) => l.contract === contract);
  if (listed) return { code: listed.code, icon: listed.icon, domain: listed.domain, issuer: null };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const found = await Promise.race([
      read(contract),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    // XLM's contract is the configuration's; a "native" answer for another address proves nothing.
    if (found === null || found === 'native') return null;
    return { code: found.code, icon: null, domain: null, issuer: found.issuer };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ------------------------------------------------------------------ what the page shows

export type TokenTitle = 'send' | 'transfer' | 'allow' | 'remove' | 'burn';

/** The amount, opposite the asset: as it is, as the most an allowance lets spend, or no limit at all. */
export type TokenAmount = { readonly kind: 'exact' | 'up-to'; readonly stroops: bigint } | { readonly kind: 'unlimited' };

export interface TokenPart {
  readonly role: 'from' | 'to' | 'spender';
  readonly address: TokenAddress;
  /** The wallet's own address. */
  readonly mine: boolean;
}

/** About how long until a ledger, in the largest unit that reads well. */
export interface About {
  readonly unit: 'minute' | 'hour' | 'day' | 'month';
  readonly count: number;
}

export interface TokenView {
  readonly fn: TokenFn;
  readonly title: TokenTitle;
  readonly asset: TokenAsset;
  /** Null: an allowance taken away. */
  readonly amount: TokenAmount | null;
  /** The addresses the call names, in the order shown. */
  readonly parts: readonly TokenPart[];
  /** When an allowance ends; null for every other call, and for one taken away. */
  readonly expires: About | null;
  /** The arguments' names in the token interface, for the call as it is. */
  readonly names: readonly string[];
  /** The call in one line: the amount and code, then, for a transfer or an allowance, where it goes or who may spend. */
  readonly line: { readonly word: 'to' | 'for'; readonly address: string } | null;
}

/** About how long `seconds` is: minutes under an hour and a half, hours under a day and a half, days under two months, then months. At least 1. */
export function about(seconds: number): About {
  const minutes = seconds / 60;
  const at = (unit: About['unit'], n: number): About => ({ unit, count: Math.max(1, Math.round(n)) });
  if (minutes < 90) return at('minute', minutes);
  if (minutes < 36 * 60) return at('hour', minutes / 60);
  if (minutes < 60 * 24 * 60) return at('day', minutes / (24 * 60));
  return at('month', minutes / (30 * 24 * 60));
}

const address = (a: string): TokenAddress => ({ address: a, muxed: null });

/** What the page shows for a token call on a known asset. */
export function tokenView(call: TokenCall, asset: TokenAsset, wallet: string, latestLedger: number): TokenView {
  const part = (role: TokenPart['role'], a: TokenAddress): TokenPart => ({ role, address: a, mine: a.address === wallet });
  const from = (a: string): TokenPart[] => (a === wallet ? [] : [part('from', address(a))]);
  const base = { fn: call.fn, asset, names: ARGUMENT_NAMES[call.fn], expires: null };
  switch (call.fn) {
    case 'transfer':
      return {
        ...base,
        title: call.from === wallet ? 'send' : 'transfer',
        amount: { kind: 'exact', stroops: call.amount },
        parts: [...from(call.from), part('to', call.to)],
        line: { word: 'to', address: call.to.address },
      };
    case 'approve': {
      const none = call.amount === 0n;
      return {
        ...base,
        title: none ? 'remove' : 'allow',
        amount: none ? null : call.amount > UNLIMITED_ABOVE ? { kind: 'unlimited' } : { kind: 'up-to', stroops: call.amount },
        parts: [...from(call.from), part('spender', address(call.spender))],
        expires: none ? null : about((call.liveUntilLedger - latestLedger) * LEDGER_SECONDS),
        line: { word: 'for', address: call.spender },
      };
    }
    case 'burn':
      return { ...base, title: 'burn', amount: { kind: 'exact', stroops: call.amount }, parts: from(call.from), line: null };
    case 'transfer_from':
      return {
        ...base,
        title: 'transfer',
        amount: { kind: 'exact', stroops: call.amount },
        parts: [part('from', address(call.from)), part('to', address(call.to))],
        line: { word: 'to', address: call.to },
      };
    case 'burn_from':
      return { ...base, title: 'burn', amount: { kind: 'exact', stroops: call.amount }, parts: [part('from', address(call.from))], line: null };
  }
}

/** A step of the amount's type size, by its length, so a long number stays on one line where it can. */
export function amountSize(text: string): 'l' | 'm' | 's' | 'xs' | 'xxs' {
  const n = [...text].length;
  if (n <= 11) return 'l';
  if (n <= 14) return 'm';
  if (n <= 18) return 's';
  if (n <= 24) return 'xs';
  return 'xxs';
}

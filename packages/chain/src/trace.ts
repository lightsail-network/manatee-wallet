/**
 * What a simulated call does inside, from the diagnostic events the
 * simulation returns: the calls it makes, and the token events its contracts
 * emit. Nothing is asked of the network here.
 *
 * The host writes the calls (`fn_call`, `fn_return`), so a contract cannot
 * make one up. A token event is the word of the contract that emits it: a
 * Stellar Asset Contract's can be relied on, any other contract's may be
 * false. And all of it is one trial run: on the ledger the call may do
 * something else.
 */
import { type ScVal, encodeContractAddress, scAddressToStrKey } from '@manatee/core';
import { xdr } from '@stellar/stellar-sdk/base';
import { fromSdkScVal } from './sdk.ts';

/** A call made inside another, in the order made. One that failed, and was caught, did nothing and is left out. */
export interface TracedCall {
  readonly contract: string;
  readonly fn: string;
  /**
   * The host writes one argument as it is, several as a Vec and none as
   * Void, so a call with one Vec argument reads as its items, and one with a
   * single Void argument as none.
   */
  readonly args: readonly ScVal[];
  /** How far inside the simulated call: 0 for the ones it makes itself. */
  readonly depth: number;
}

/** A token's `transfer`, `mint`, `burn` or `clawback` event (SEP-41). `contract`: the one that emitted it. */
export interface TokenEvent {
  readonly contract: string;
  /** Null: newly made. */
  readonly from: string | null;
  /** Null: gone. */
  readonly to: string | null;
  /** In the token's smallest unit, above zero. */
  readonly amount: bigint;
}

export interface Trace {
  /** The calls inside the simulated one; null when the events do not tell them. */
  readonly calls: readonly TracedCall[] | null;
  readonly tokenEvents: readonly TokenEvent[];
}

/** `ContractEventType`. */
const CONTRACT = 1;
const DIAGNOSTIC = 2;

interface Event {
  readonly type: number;
  readonly contract: string | null;
  readonly topics: readonly ScVal[];
  readonly data: ScVal;
}

function eventOf(base64: string): Event | null {
  const { event, inSuccessfulContractCall } = xdr.DiagnosticEvent.fromXDR(base64, 'base64').toXdrObject();
  // What happened inside a call that failed was undone, the calls it made included.
  if (!inSuccessfulContractCall) return null;
  const { topics, data } = event.body.v0;
  return {
    type: event.type,
    contract: event.contractId ? encodeContractAddress(event.contractId) : null,
    topics: topics.map((t) => fromSdkScVal(xdr.ScVal.fromXdrObject(t))),
    data: fromSdkScVal(xdr.ScVal.fromXdrObject(data)),
  };
}

function argsOf(data: ScVal): readonly ScVal[] {
  if (data.type === 'void') return [];
  return data.type === 'vec' && data.value !== null ? data.value : [data];
}

/** A call's own arguments as `TracedCall.args` reads them, to find the call in a trace. */
export function tracedArgs(args: readonly ScVal[]): readonly ScVal[] {
  return args.length === 1 && args[0] !== undefined ? argsOf(args[0]) : args;
}

/** The calls, from the host's events; null when they do not read as one call and what it makes. */
function callsOf(events: readonly Event[]): TracedCall[] | null {
  const calls: (TracedCall & { returned: boolean })[] = [];
  const running: { readonly contract: string; readonly call: { returned: boolean } }[] = [];
  // At most one: the host refuses to enter a contract that is already running.
  const at = (contract: string | null) => running.findIndex((r) => r.contract === contract);
  for (const e of events) {
    const name = e.topics[0];
    if (e.type !== DIAGNOSTIC || name?.type !== 'symbol') continue;
    if (name.value === 'fn_return') {
      // A call that failed returns nothing: those still above this one have ended.
      const index = at(e.contract);
      const ended = running[index];
      if (!ended) return null;
      ended.call.returned = true;
      running.length = index;
    } else if (name.value === 'fn_call') {
      const [, id, fn] = e.topics;
      if (id?.type !== 'bytes' || id.value.length !== 32 || fn?.type !== 'symbol') return null;
      // `contract` is the caller: none for the simulated call itself.
      const caller = at(e.contract);
      if ((e.contract === null) !== (calls.length === 0) || (e.contract !== null && caller < 0)) return null;
      running.length = caller + 1;
      const contract = encodeContractAddress(id.value);
      const call = { contract, fn: fn.value, args: argsOf(e.data), depth: running.length - 1, returned: false };
      calls.push(call);
      running.push({ contract, call });
    }
  }
  return calls.length === 0 ? null : calls.slice(1).flatMap(({ returned, ...call }) => (returned ? [call] : []));
}

/** An event's amount: an i128, or a map's `amount` (a transfer to a muxed address). */
function amountOf(data: ScVal): bigint | null {
  const v = data.type === 'map' ? data.value?.find((e) => e.key.type === 'symbol' && e.key.value === 'amount')?.val : data;
  return v?.type === 'i128' && v.value > 0n ? v.value : null;
}

function tokenEventOf(e: Event): TokenEvent | null {
  const name = e.topics[0];
  if (e.type !== CONTRACT || e.contract === null || name?.type !== 'symbol') return null;
  const amount = amountOf(e.data);
  if (amount === null) return null;
  // Older tokens name the admin before the holder in `mint` and `clawback`; a Stellar Asset Contract ends with the asset's name.
  const addresses = e.topics.slice(1).flatMap((t) => (t.type === 'address' ? [scAddressToStrKey(t.value)] : []));
  const last = addresses.at(-1);
  if (last === undefined) return null;
  const base = { contract: e.contract, amount };
  switch (name.value) {
    case 'transfer':
      return addresses.length === 2 && addresses[0] !== undefined ? { ...base, from: addresses[0], to: last } : null;
    case 'mint':
      return { ...base, from: null, to: last };
    case 'burn':
      return addresses.length === 1 ? { ...base, from: last, to: null } : null;
    case 'clawback':
      return { ...base, from: last, to: null };
    default:
      return null;
  }
}

/** Reads a simulation's events (base64 `DiagnosticEvent`s). Never throws: what does not read is left out. */
export function readTrace(events: readonly string[]): Trace {
  let read: Event[];
  try {
    read = events.flatMap((e) => eventOf(e) ?? []);
  } catch {
    return { calls: null, tokenEvents: [] };
  }
  return { calls: callsOf(read), tokenEvents: read.flatMap((e) => tokenEventOf(e) ?? []) };
}

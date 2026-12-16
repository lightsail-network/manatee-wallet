import { describe, expect, it } from 'vitest';
import { type ScVal, encodeAccountAddress, encodeContractAddress, scvAddress, scvI128, scvMap, scvSymbol, scvU32, scvVec, scvVoid } from '@manatee/core';
import { xdr } from '@stellar/stellar-sdk/base';
import { readTrace, toSdkScVal, tracedArgs } from '../../src/index.ts';

const id = (n: number) => new Uint8Array(32).fill(n);
const C = (n: number) => encodeContractAddress(id(n));
const G = encodeAccountAddress(id(9));
const bytes = (value: Uint8Array): ScVal => ({ type: 'bytes', value });

function event(type: number, contract: number | null, topics: ScVal[], data: ScVal, ok = true): string {
  const wire = {
    inSuccessfulContractCall: ok,
    event: { ext: { v: 0 }, contractId: contract === null ? null : id(contract), type, body: { v: 0, v0: { topics: topics.map((t) => toSdkScVal(t).toXdrObject()), data: toSdkScVal(data).toXdrObject() } } },
  } as unknown as Parameters<typeof xdr.DiagnosticEvent.fromXdrObject>[0];
  return xdr.DiagnosticEvent.fromXdrObject(wire).toXDR('base64');
}
/** As the host writes a call: the caller as the event's contract, one argument as it is, several as a Vec, none as Void. */
const enter = (caller: number | null, callee: number, fn: string, data: ScVal = scvVoid) => event(2, caller, [scvSymbol('fn_call'), bytes(id(callee)), scvSymbol(fn)], data);
const leave = (callee: number, fn: string) => event(2, callee, [scvSymbol('fn_return'), scvSymbol(fn)], scvVoid);
const emit = (contract: number, topics: ScVal[], data: ScVal, ok = true) => event(1, contract, topics, data, ok);

describe('readTrace: the calls', () => {
  it('lists what the call makes inside, in order, with depth and arguments', () => {
    const { calls } = readTrace([
      enter(null, 1, 'swap'),
      enter(1, 2, 'reserves'),
      leave(2, 'reserves'),
      enter(1, 2, 'pay', scvVec([scvAddress(G), scvI128(5n)])),
      enter(2, 3, 'balance', scvAddress(C(2))),
      leave(3, 'balance'),
      leave(2, 'pay'),
      leave(1, 'swap'),
    ]);
    expect(calls).toEqual([
      { contract: C(2), fn: 'reserves', args: [], depth: 0 },
      { contract: C(2), fn: 'pay', args: [scvAddress(G), scvI128(5n)], depth: 0 },
      { contract: C(3), fn: 'balance', args: [scvAddress(C(2))], depth: 1 },
    ]);
  });

  it('leaves out a call that failed and was caught, with what it made, and keeps the depth after it', () => {
    const pay = scvVec([scvAddress(G), scvI128(5n)]);
    const undone = [event(2, 2, [scvSymbol('fn_call'), bytes(id(3)), scvSymbol('pay')], pay, false), event(2, 3, [scvSymbol('fn_return'), scvSymbol('pay')], scvVoid, false)];
    const { calls } = readTrace([enter(null, 1, 'try'), enter(1, 2, 'fails'), ...undone, enter(1, 3, 'pay', pay), leave(3, 'pay'), enter(1, 4, 'after'), leave(4, 'after'), leave(1, 'try')]);
    expect(calls).toEqual([
      { contract: C(3), fn: 'pay', args: [scvAddress(G), scvI128(5n)], depth: 0 },
      { contract: C(4), fn: 'after', args: [], depth: 0 },
    ]);
  });

  it('is not told by a contract’s own event named fn_call, and gives up on events that do not add up', () => {
    const fake = emit(1, [scvSymbol('fn_call'), bytes(id(7)), scvSymbol('transfer')], scvVoid);
    expect(readTrace([enter(null, 1, 'x'), fake, leave(1, 'x')]).calls).toEqual([]);
    expect(readTrace([]).calls).toBeNull();
    expect(readTrace([enter(1, 2, 'x')]).calls).toBeNull();
    expect(readTrace([enter(null, 1, 'x'), enter(5, 2, 'y')]).calls).toBeNull();
    expect(readTrace([enter(null, 1, 'x'), leave(5, 'y')]).calls).toBeNull();
    expect(readTrace(['AAAA'])).toEqual({ calls: null, tokenEvents: [] });
  });

  it('reads a call’s own arguments the way a trace has them', () => {
    expect(tracedArgs([scvVec([scvU32(1), scvU32(2)])])).toEqual([scvU32(1), scvU32(2)]);
    expect(tracedArgs([scvVoid])).toEqual([]);
    expect(tracedArgs([scvU32(1)])).toEqual([scvU32(1)]);
    expect(tracedArgs([scvU32(1), scvVoid])).toEqual([scvU32(1), scvVoid]);
  });
});

describe('readTrace: token events', () => {
  const asset: ScVal = { type: 'string', value: new TextEncoder().encode('USDC:G') };
  const t = (name: string, ...rest: ScVal[]) => [scvSymbol(name), ...rest];
  const tokens = (...events: string[]) => readTrace(events).tokenEvents;
  const [a, b, admin] = [C(5), G, C(6)];

  it('reads transfer, mint, burn and clawback, with or without the asset’s name and the admin', () => {
    const muxed = scvMap([
      { key: scvSymbol('amount'), val: scvI128(3n) },
      { key: scvSymbol('to_muxed_id'), val: { type: 'u64', value: 1n } },
    ]);
    expect(
      tokens(
        emit(1, t('transfer', scvAddress(a), scvAddress(b), asset), scvI128(2n)),
        emit(1, t('transfer', scvAddress(a), scvAddress(b)), muxed),
        emit(1, t('mint', scvAddress(b), asset), scvI128(4n)),
        emit(1, t('mint', scvAddress(admin), scvAddress(b)), scvI128(5n)),
        emit(1, t('burn', scvAddress(a), asset), scvI128(6n)),
        emit(1, t('clawback', scvAddress(admin), scvAddress(a)), scvI128(7n)),
      ),
    ).toEqual([
      { contract: C(1), from: a, to: b, amount: 2n },
      { contract: C(1), from: a, to: b, amount: 3n },
      { contract: C(1), from: null, to: b, amount: 4n },
      { contract: C(1), from: null, to: b, amount: 5n },
      { contract: C(1), from: a, to: null, amount: 6n },
      { contract: C(1), from: a, to: null, amount: 7n },
    ]);
  });

  it('leaves out what failed, other events, and amounts that are not above zero', () => {
    const topics = t('transfer', scvAddress(a), scvAddress(b));
    expect(tokens(emit(1, topics, scvI128(2n), false), emit(1, topics, scvI128(0n)), emit(1, topics, scvI128(-2n)), emit(1, topics, scvU32(2)), emit(1, t('transfer', scvAddress(a)), scvI128(2n)), emit(1, t('sync'), scvI128(2n)), event(2, 1, topics, scvI128(2n)))).toEqual([]);
  });
});

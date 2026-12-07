/** Deterministic random contract values and invocations for codec tests. */
import type { AuthorizedInvocation, ContractExecutable, ScAddress, ScVal } from '../../src/index.ts';

// A small deterministic PRNG so failures reproduce.
/**
 * `current`: also produce the protocol 30 additions that stellar-base 15 cannot
 * read (muxed contract addresses, `SCV_EXECUTABLE_TAG`, external-ref executables).
 */
export function rng(seed: number, current = false) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  const bytes = (n: number) => Uint8Array.from({ length: n }, () => int(256));
  const big = (bits: number) => {
    let v = 0n;
    for (let i = 0; i < bits; i += 8) v = (v << 8n) | BigInt(int(256));
    return v;
  };
  return { next, int, bytes, big, current };
}

export type R = ReturnType<typeof rng>;

export function randomAddress(r: R): ScAddress {
  switch (r.int(r.current ? 6 : 5)) {
    case 0:
      return { type: 'account', publicKey: r.bytes(32) };
    case 1:
      return { type: 'contract', contractId: r.bytes(32) };
    case 2:
      return { type: 'muxedAccount', id: r.big(64), publicKey: r.bytes(32) };
    case 3:
      return { type: 'claimableBalance', balanceId: r.bytes(32) };
    case 4:
      return { type: 'liquidityPool', poolId: r.bytes(32) };
    default:
      return { type: 'muxedContract', id: r.big(64), contractId: r.bytes(32) };
  }
}

export function randomScVal(r: R, depth = 0): ScVal {
  const pick = r.int(depth > 2 ? 16 : r.current ? 23 : 22);
  switch (pick) {
    case 0:
      return { type: 'bool', value: r.int(2) === 1 };
    case 1:
      return { type: 'void' };
    case 2:
      return r.int(2)
        ? { type: 'error', errorType: 0, code: r.int(5000) }
        : { type: 'error', errorType: 1 + r.int(9), code: r.int(10) };
    case 3:
      return { type: 'u32', value: r.int(2 ** 32) };
    case 4:
      return { type: 'i32', value: r.int(2 ** 32) - 2 ** 31 };
    case 5:
      return { type: 'u64', value: r.big(64) };
    case 6:
      return { type: 'i64', value: r.big(64) - (1n << 63n) };
    case 7:
      return { type: 'timepoint', value: r.big(64) };
    case 8:
      return { type: 'duration', value: r.big(64) };
    case 9:
      return { type: 'u128', value: r.big(128) };
    case 10:
      return { type: 'i128', value: r.big(128) - (1n << 127n) };
    case 11:
      return { type: 'u256', value: r.big(256) };
    case 12:
      return { type: 'i256', value: r.big(256) - (1n << 255n) };
    case 13:
      return { type: 'bytes', value: r.bytes(r.int(40)) };
    case 14:
      return { type: 'string', value: r.bytes(r.int(40)) };
    case 15: {
      const chars = 'abcXYZ_09';
      return {
        type: 'symbol',
        value: Array.from({ length: r.int(33) }, () => chars[r.int(chars.length)]).join(''),
      };
    }
    case 16:
      return {
        type: 'vec',
        value: r.int(8) === 0 ? null : Array.from({ length: r.int(4) }, () => randomScVal(r, depth + 1)),
      };
    case 17:
      return {
        type: 'map',
        value:
          r.int(8) === 0
            ? null
            : Array.from({ length: r.int(4) }, () => ({
                key: randomScVal(r, depth + 1),
                val: randomScVal(r, depth + 1),
              })),
      };
    case 18:
      return { type: 'address', value: randomAddress(r) };
    case 19:
      return {
        type: 'contractInstance',
        executable: randomExecutable(r),
        storage: r.int(3) === 0 ? null : [{ key: randomScVal(r, depth + 1), val: randomScVal(r, depth + 1) }],
      };
    case 20:
      return { type: 'ledgerKeyContractInstance' };
    case 21:
      return { type: 'ledgerKeyNonce', nonce: r.big(64) - (1n << 63n) };
    default:
      return { type: 'executableTag', value: r.bytes(r.int(20)) };
  }
}

export function randomInvocation(r: R, depth = 0): AuthorizedInvocation {
  const kind = r.int(4);
  const preimage = () =>
    r.int(2)
      ? ({ type: 'fromAddress', address: randomAddress(r), salt: r.bytes(32) } as const)
      : ({
          type: 'fromAsset',
          asset: [
            { type: 'native' } as const,
            { type: 'alphanum4', code: r.bytes(4), issuer: r.bytes(32) } as const,
            { type: 'alphanum12', code: r.bytes(12), issuer: r.bytes(32) } as const,
          ][r.int(3)]!,
        } as const);
  const executable = () => randomExecutable(r);
  const fn: AuthorizedInvocation['function'] =
    kind <= 1
      ? {
          type: 'contractFn',
          contract: randomAddress(r),
          functionName: 'transfer_' + r.int(100),
          args: Array.from({ length: r.int(4) }, () => randomScVal(r, 1)),
        }
      : kind === 2
        ? { type: 'createContract', preimage: preimage(), executable: executable() }
        : {
            type: 'createContractV2',
            preimage: preimage(),
            executable: executable(),
            constructorArgs: [randomScVal(r, 1)],
          };
  return {
    function: fn,
    subInvocations: depth < 2 ? Array.from({ length: r.int(3) }, () => randomInvocation(r, depth + 1)) : [],
  };
}

export function randomExecutable(r: R): ContractExecutable {
  const n = r.int(r.current ? 3 : 2);
  if (n === 0) return { type: 'wasm', hash: r.bytes(32) };
  if (n === 1) return { type: 'stellarAsset' };
  return { type: 'externalRef', owner: randomAddress(r), tag: r.bytes(r.int(12)) };
}

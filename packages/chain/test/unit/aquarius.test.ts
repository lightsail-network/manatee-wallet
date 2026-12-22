/**
 * The swap itself: the call and the one authorisation it may ask for, the
 * quote, and what a finished swap says.
 */
import { describe, expect, it } from 'vitest';
import {
  type AuthEntry,
  type AuthorizedInvocation,
  type ScVal,
  base64Decode,
  base64Encode,
  decodeXdr,
  encodeInvocation,
  encodeScVal,
  readInvocation,
  scAddressFromStrKey,
  scvAddress,
  scvI128,
  scvVoid,
} from '@manatee/core';
import { Address, TransactionBuilder, scValToNative } from '@stellar/stellar-sdk/base';
import {
  AuthorizationMismatchError,
  ContractCallError,
  type FetchLike,
  NetworkError,
  type AquariusConfig,
  TESTNET_AQUARIUS,
  completeContractCall,
  contractErrorCodeOf,
  invocationOf,
  quoteAquariusRoute,
  quoteAquariusSwap,
  recordAquariusSwap,
  recordAuthorizations,
  aquariusSwapCall,
  aquariusPriceMoved,
  aquariusReceived,
  aquariusRouteFromXdr,
  transferCall,
} from '../../src/index.ts';
import { type FakeChain, PASSPHRASE, SIGNATURES, errorEvent, fakeChain, fundedFeePayer, randomContract, simResult } from './fake-chain.ts';

// A swap of 100 XLM to USDC as testnet recorded it on 2026-12-22: the route,
// and the authorisation it asked the account for, straight to the router and
// through a collector with a fee of 0.3%.
const ACCOUNT = 'CD2SSOG3SDDQDVK772O456PRKXVRAZ3SWQMOJ3K5GZOYCFGMUESJ3J57';
const XLM = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const USDC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const COLLECTOR = { address: 'CCWA5YCA6SDJTDUOIZPOLSIXUSF4UI2O2UHBHPIYOA55Y5L3BVAHFF7X', feeFraction: 30, denominator: 10_000 };
const CHAIN_XDR =
  'AAAAEAAAAAEAAAABAAAAEAAAAAEAAAADAAAAEAAAAAEAAAACAAAAEgAAAAFQRc1ewHKado/VrQJQWFLfTwKNzoMOWsUiCbpISDsvAQAAABIAAAAB15KLcsJwPM/q9+uf9O9NUEpVqLl5/JtFDqLIQrTRzmEAAAANAAAAILLgL8/KbJb4rVy9hOd4Snd7NtnJaiRZQCxPRYRiqrfwAAAAEgAAAAFQRc1ewHKado/VrQJQWFLfTwKNzoMOWsUiCbpISDsvAQ==';
const AMOUNT = 1_000_000_000n;
const RECORDED = {
  router: {
    minOut: 485_928_698n,
    tree: 'AAAAAAAAAAFEWcJPGECM+j56YKlCymqsfUEV2jif6kewUK2AcYgZ0AAAAAxzd2FwX2NoYWluZWQAAAAFAAAAEgAAAAH1KTjbkMcB1V/+nc758VXrEGdytBjk7V02XYEUzKEknQAAABAAAAABAAAAAQAAABAAAAABAAAAAwAAABAAAAABAAAAAgAAABIAAAABUEXNXsBymnaP1a0CUFhS308Cjc6DDlrFIgm6SEg7LwEAAAASAAAAAdeSi3LCcDzP6vfrn/TvTVBKVai5efybRQ6iyEK00c5hAAAADQAAACCy4C/PymyW+K1cvYTneEp3ezbZyWokWUAsT0WEYqq38AAAABIAAAABUEXNXsBymnaP1a0CUFhS308Cjc6DDlrFIgm6SEg7LwEAAAASAAAAAdeSi3LCcDzP6vfrn/TvTVBKVai5efybRQ6iyEK00c5hAAAACQAAAAAAAAAAAAAAADuaygAAAAAJAAAAAAAAAAAAAAAAHPau+gAAAAEAAAAAAAAAAdeSi3LCcDzP6vfrn/TvTVBKVai5efybRQ6iyEK00c5hAAAACHRyYW5zZmVyAAAAAwAAABIAAAAB9Sk425DHAdVf/p3O+fFV6xBncrQY5O1dNl2BFMyhJJ0AAAASAAAAAURZwk8YQIz6PnpgqULKaqx9QRXaOJ/qR7BQrYBxiBnQAAAACgAAAAAAAAAAAAAAADuaygAAAAAA',
  },
  collector: {
    minOut: 484_470_911n,
    tree: 'AAAAAAAAAAGsDuBA9IaZjo5GXuXJF6SLyiNO1Q4TvRhwO9x1ew1AcgAAAAxzd2FwX2NoYWluZWQAAAAGAAAAEgAAAAH1KTjbkMcB1V/+nc758VXrEGdytBjk7V02XYEUzKEknQAAABAAAAABAAAAAQAAABAAAAABAAAAAwAAABAAAAABAAAAAgAAABIAAAABUEXNXsBymnaP1a0CUFhS308Cjc6DDlrFIgm6SEg7LwEAAAASAAAAAdeSi3LCcDzP6vfrn/TvTVBKVai5efybRQ6iyEK00c5hAAAADQAAACCy4C/PymyW+K1cvYTneEp3ezbZyWokWUAsT0WEYqq38AAAABIAAAABUEXNXsBymnaP1a0CUFhS308Cjc6DDlrFIgm6SEg7LwEAAAASAAAAAdeSi3LCcDzP6vfrn/TvTVBKVai5efybRQ6iyEK00c5hAAAACQAAAAAAAAAAAAAAADuaygAAAAAJAAAAAAAAAAAAAAAAHOBwfwAAAAMAAAAeAAAAAQAAAAAAAAAB15KLcsJwPM/q9+uf9O9NUEpVqLl5/JtFDqLIQrTRzmEAAAAIdHJhbnNmZXIAAAADAAAAEgAAAAH1KTjbkMcB1V/+nc758VXrEGdytBjk7V02XYEUzKEknQAAABIAAAABrA7gQPSGmY6ORl7lyReki8ojTtUOE70YcDvcdXsNQHIAAAAKAAAAAAAAAAAAAAAAO5rKAAAAAAA=',
  },
};

const recorded = (name: keyof typeof RECORDED): AuthorizedInvocation => decodeXdr(base64Decode(RECORDED[name].tree), (r) => readInvocation(r));

const ROUTE = aquariusRouteFromXdr(CHAIN_XDR, { tokenIn: XLM, tokenOut: USDC });

const found: FetchLike = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ success: true, swap_chain_xdr: CHAIN_XDR, amount: 999 }) });
const chainWith = (aquarius: Partial<AquariusConfig> = {}) => fakeChain({ aquarius: { ...TESTNET_AQUARIUS, fetch: found, ...aquarius } });

const entry = (rootInvocation: AuthorizedInvocation, account = ACCOUNT): AuthEntry => ({
  credentials: { type: 'address', address: scAddressFromStrKey(account), nonce: 1n, signatureExpirationLedger: 0, signature: scvVoid },
  rootInvocation,
});

/** A simulation answering `value`. */
const returns = (value: ScVal, resourceFee?: bigint) => {
  const r = simResult(resourceFee === undefined ? {} : { resourceFee });
  return { ...r, results: [{ ...r.results[0]!, xdr: base64Encode(encodeScVal(value)) }] };
};
const u128 = (value: bigint): ScVal => ({ type: 'u128', value });

/** The event of an error `contract` raised. */
const contractError = (contract: string, code: number): string => errorEvent({ contract, error: { type: 0, contractCode: code } });
const refused = (code: number, contract = TESTNET_AQUARIUS.router) => ({ latestLedger: 1000, error: `HostError: Error(Contract, #${code})`, events: [contractError(contract, code)] });

/** Which contract function a simulated envelope calls, and with what. */
function called(envelope: string): { contract: string; fn: string; args: unknown[] } {
  const tx = TransactionBuilder.fromXDR(envelope, PASSPHRASE);
  const op = 'operations' in tx ? tx.operations[0] : undefined;
  if (op?.type !== 'invokeHostFunction' || op.func.type !== 'hostFunctionTypeInvokeContract') throw new Error('not a contract call');
  const c = op.func.invokeContract;
  return { contract: Address.fromScAddress(c.contractAddress).toString(), fn: c.functionName.toString(), args: c.args.map((a) => scValToNative(a) as unknown) };
}

describe('aquariusSwapCall', () => {
  for (const name of ['router', 'collector'] as const) {
    it(`builds exactly the authorisation the network asks for (${name})`, () => {
      const { cfg } = chainWith(name === 'collector' ? { collector: COLLECTOR } : {});
      const s = aquariusSwapCall(cfg, { account: ACCOUNT, route: ROUTE, amountIn: AMOUNT, minOut: RECORDED[name].minOut });
      expect(base64Encode(encodeInvocation(invocationOf(s.call, s.expectedSubInvocations)))).toBe(RECORDED[name].tree);
      expect(s.expectedSubInvocations).toHaveLength(1);
      expect(s.expectedSubInvocations[0]?.subInvocations).toEqual([]);
    });
  }

  it('pays the collector, not the router, even for no fee', () => {
    const { cfg } = chainWith({ collector: { ...COLLECTOR, feeFraction: 0 } });
    const s = aquariusSwapCall(cfg, { account: ACCOUNT, route: ROUTE, amountIn: AMOUNT, minOut: 1n });
    expect(s.call.contract).toBe(COLLECTOR.address);
    expect(s.call.args[5]).toEqual({ type: 'u32', value: 0 });
    const paid = s.expectedSubInvocations[0]?.function;
    expect(paid?.type === 'contractFn' && paid.args[1]).toEqual(scvAddress(COLLECTOR.address));
  });

  it('refuses a fee that is not a fraction, and an amount of nothing', () => {
    for (const feeFraction of [-1, 0.5, 10_000]) {
      const { cfg } = chainWith({ collector: { ...COLLECTOR, feeFraction } });
      expect(() => aquariusSwapCall(cfg, { account: ACCOUNT, route: ROUTE, amountIn: AMOUNT, minOut: 1n })).toThrow(/fraction/);
    }
    expect(() => aquariusSwapCall(chainWith().cfg, { account: ACCOUNT, route: ROUTE, amountIn: 0n, minOut: 1n })).toThrow(/above zero/);
  });
});

describe('quoteAquariusSwap', () => {
  const params = { account: ACCOUNT, tokenIn: XLM, tokenOut: USDC, amountIn: AMOUNT };

  it('gives what the swap returns with no minimum, not the amount of the path API', async () => {
    const chain = chainWith();
    const calls: ReturnType<typeof called>[] = [];
    chain.simulate = (req) => {
      calls.push(called(req.envelope));
      return returns(u128(1_405_070_963n), 600_000n);
    };
    expect(await quoteAquariusSwap(chain.cfg, params)).toEqual({ ok: true, route: ROUTE, amountIn: AMOUNT, amountOut: 1_405_070_963n, resourceFee: 600_000n });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ contract: TESTNET_AQUARIUS.router, fn: 'swap_chained' });
    expect(calls[0]?.args.slice(2)).toEqual([XLM, AMOUNT, 0n]);
  });

  it('quotes through the collector when there is one', async () => {
    const chain = chainWith({ collector: COLLECTOR });
    chain.simulate = (req) => {
      const c = called(req.envelope);
      expect(c.contract).toBe(COLLECTOR.address);
      expect(c.args.slice(3)).toEqual([AMOUNT, 0n, 30]);
      return returns(u128(1_400_855_750n));
    };
    expect(await quoteAquariusSwap(chain.cfg, params)).toMatchObject({ ok: true, amountOut: 1_400_855_750n });
  });

  it('says there is no route without simulating', async () => {
    const chain = chainWith({ fetch: async () => ({ ok: true, status: 200, text: async () => '{"success":false}' }) });
    expect(await quoteAquariusSwap(chain.cfg, params)).toEqual({ ok: false, reason: 'no-route' });
    expect(chain.calls).toEqual([]);
  });

  /** The swap fails with `code`; the account holds `balance`. */
  const failing = (code: number, balance: bigint): FakeChain => {
    const chain = chainWith();
    chain.simulate = (req) => {
      const c = called(req.envelope);
      if (c.fn === 'swap_chained') return refused(code);
      expect(c).toEqual({ contract: XLM, fn: 'balance', args: [ACCOUNT] });
      return returns(scvI128(balance));
    };
    return chain;
  };

  it('tells a balance too low from a route that fails', async () => {
    // 10 is the Stellar Asset Contract's own code for a balance too low; 2019 can also be a pool that cannot pay.
    for (const code of [10, 2019]) {
      expect(await quoteAquariusSwap(failing(code, AMOUNT - 1n).cfg, params)).toEqual({ ok: false, reason: 'insufficient-balance' });
      expect(await quoteAquariusSwap(failing(code, AMOUNT).cfg, params)).toEqual({ ok: false, reason: 'refused' });
    }
  });

  it('is refused when the balance cannot be told, or the swap returns nothing', async () => {
    const chain = chainWith();
    chain.simulate = () => refused(301);
    expect(await quoteAquariusSwap(chain.cfg, params)).toEqual({ ok: false, reason: 'refused' });
    chain.simulate = () => returns(u128(0n));
    expect(await quoteAquariusSwap(chain.cfg, params)).toEqual({ ok: false, reason: 'refused' });
  });

  it('throws on network trouble, at the path API or the RPC', async () => {
    const offline = async () => {
      throw new TypeError('fetch failed');
    };
    await expect(quoteAquariusSwap(chainWith({ fetch: offline }).cfg, params)).rejects.toBeInstanceOf(NetworkError);
    const chain = chainWith();
    chain.before = () => {
      throw new TypeError('fetch failed');
    };
    await expect(quoteAquariusSwap(chain.cfg, params)).rejects.toBeInstanceOf(NetworkError);
  });

  it('stops where it is once it is abandoned, with the signal’s reason', async () => {
    const steps: ((stop: AbortController) => FakeChain)[] = [
      // At the path request: nothing is simulated.
      (stop) => chainWith({ fetch: async (url, init) => (stop.abort(), found(url, init)) }),
      // At the simulation, whether the swap goes through or fails: the balance is not asked for.
      (stop) => Object.assign(chainWith(), { simulate: () => (stop.abort(), returns(u128(5n))) }),
      (stop) => Object.assign(chainWith(), { simulate: () => (stop.abort(), refused(2019)) }),
      // At a request that finds no network.
      (stop) =>
        Object.assign(chainWith(), {
          before: () => {
            stop.abort();
            throw new TypeError('fetch failed');
          },
        }),
    ];
    const requests: number[] = [];
    for (const step of steps) {
      const stop = new AbortController();
      const chain = step(stop);
      const e = await quoteAquariusSwap(chain.cfg, { ...params, signal: stop.signal }).catch((x: unknown) => x);
      expect(e).toBe(stop.signal.reason);
      expect(e).toMatchObject({ name: 'AbortError' });
      requests.push(chain.calls.length);
    }
    expect(requests).toEqual([0, 1, 1, 1]);
  });
});

describe('quoteAquariusRoute', () => {
  const params = { account: ACCOUNT, route: ROUTE, amountIn: AMOUNT / 100n };
  const notAsked: FetchLike = () => {
    throw new Error('the path API was asked');
  };

  it('quotes another amount on a route already known, without the path API', async () => {
    const chain = chainWith({ fetch: notAsked });
    const calls: ReturnType<typeof called>[] = [];
    chain.simulate = (req) => {
      calls.push(called(req.envelope));
      return returns(u128(14_100_000n), 600_000n);
    };
    expect(await quoteAquariusRoute(chain.cfg, params)).toEqual({ ok: true, route: ROUTE, amountIn: 10_000_000n, amountOut: 14_100_000n, resourceFee: 600_000n });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ contract: TESTNET_AQUARIUS.router, fn: 'swap_chained' });
    expect(calls[0]?.args.slice(2)).toEqual([XLM, 10_000_000n, 0n]);
  });

  it('says when the swap is refused, and when the balance is too low for it', async () => {
    const chain = chainWith({ fetch: notAsked });
    let balance = params.amountIn;
    chain.simulate = (req) => (called(req.envelope).fn === 'balance' ? returns(scvI128(balance)) : refused(2019));
    expect(await quoteAquariusRoute(chain.cfg, params)).toEqual({ ok: false, reason: 'refused' });
    balance -= 1n;
    expect(await quoteAquariusRoute(chain.cfg, params)).toEqual({ ok: false, reason: 'insufficient-balance' });
  });

  it('is abandoned with the signal, before it starts or at the simulation', async () => {
    const chain = chainWith({ fetch: notAsked });
    await expect(quoteAquariusRoute(chain.cfg, { ...params, signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
    expect(chain.calls).toEqual([]);
    const stop = new AbortController();
    chain.simulate = () => (stop.abort(), refused(2019));
    await expect(quoteAquariusRoute(chain.cfg, { ...params, signal: stop.signal })).rejects.toBe(stop.signal.reason);
    expect(chain.calls).toEqual(['simulateTransaction']);
  });
});

describe('recordAquariusSwap', () => {
  function setup(aquarius: Partial<AquariusConfig> = {}) {
    const chain = chainWith(aquarius);
    const feePayer = fundedFeePayer(chain);
    const swapParams = { account: ACCOUNT, route: ROUTE, amountIn: AMOUNT, minOut: RECORDED[aquarius.collector ? 'collector' : 'router'].minOut };
    const record = () => recordAquariusSwap(chain.cfg, { source: feePayer.address, ruleId: 3, ...swapParams });
    const answer = (...entries: AuthEntry[]) => {
      chain.simulate = (req) => simResult(req.auth.length === 0 ? { auth: entries } : {});
    };
    return { chain, feePayer, record, answer };
  }
  const transfer = (token: string, to: string, amount: bigint): AuthorizedInvocation => invocationOf(transferCall(token, ACCOUNT, to, amount));

  for (const name of ['router', 'collector'] as const) {
    it(`goes from the recorded authorisation to a signed transaction (${name})`, async () => {
      const s = setup(name === 'collector' ? { collector: COLLECTOR } : {});
      s.answer(entry(recorded(name)));
      const unsigned = await s.record();
      expect(unsigned).toMatchObject({ account: ACCOUNT, ruleId: 3, expiresAt: 1120, resourceFee: 50_000n });
      expect(unsigned.expectedSubInvocations).toHaveLength(1);
      const prepared = await completeContractCall(s.chain.cfg, unsigned, SIGNATURES, { feePayer: s.feePayer, label: 'swap' });
      expect(prepared.signedEntries).toHaveLength(1);
      expect(prepared.record.label).toBe('swap');
      expect(s.chain.authModes).toEqual([undefined, 'enforce']);
    });
  }

  it('refuses any other authorisation', async () => {
    const root = recorded('router');
    const [paid] = root.subInvocations as [AuthorizedInvocation];
    const attacker = randomContract();
    const refusals: [string, AuthEntry[]][] = [
      ['sub-invocations', [entry({ ...root, subInvocations: [paid, transfer(USDC, attacker, 1n)] })]],
      ['sub-invocations', [entry({ ...root, subInvocations: [transfer(USDC, attacker, 1n), paid] })]],
      ['sub-invocations', [entry({ ...root, subInvocations: [{ ...paid, subInvocations: [transfer(USDC, attacker, 1n)] }] })]],
      ['sub-invocations', [entry({ ...root, subInvocations: [transfer(XLM, attacker, AMOUNT)] })]],
      ['sub-invocations', [entry({ ...root, subInvocations: [transfer(XLM, TESTNET_AQUARIUS.router, AMOUNT + 1n)] })]],
      ['sub-invocations', [entry({ ...root, subInvocations: [transfer(USDC, TESTNET_AQUARIUS.router, AMOUNT)] })]],
      ['sub-invocations', [entry({ ...root, subInvocations: [] })]],
      ['root', [entry(transfer(XLM, TESTNET_AQUARIUS.router, AMOUNT))]],
      ['root', [entry(recorded('collector'))]],
      ['count', [entry(root), entry(root)]],
      ['count', []],
    ];
    for (const [reason, entries] of refusals) {
      const s = setup();
      s.answer(...entries);
      const e = await s.record().catch((x: unknown) => x);
      expect(e).toBeInstanceOf(AuthorizationMismatchError);
      expect((e as AuthorizationMismatchError).reason).toBe(reason);
    }
  });

  it('needs a minimum', async () => {
    const s = setup();
    const params = { source: s.feePayer.address, ruleId: 0, account: ACCOUNT, route: ROUTE, amountIn: AMOUNT };
    await expect(recordAquariusSwap(s.chain.cfg, { ...params, minOut: 0n })).rejects.toThrow(/minimum/);
    expect(s.chain.calls).toEqual([]);
  });

  it('takes over the nonce of the swap it replaces', async () => {
    const s = setup();
    s.answer(entry(recorded('router')));
    const params = { source: s.feePayer.address, ruleId: 3, account: ACCOUNT, route: ROUTE, amountIn: AMOUNT, minOut: RECORDED.router.minOut, validForLedgers: 24 };
    const unsigned = await recordAquariusSwap(s.chain.cfg, { ...params, replaces: { nonce: 77n, expirationLedger: 1100 } });
    expect(unsigned.expiresAt).toBe(1100);
    const { record } = await completeContractCall(s.chain.cfg, unsigned, SIGNATURES, { feePayer: s.feePayer, label: 'swap' });
    expect(recordAuthorizations(record)).toEqual([{ account: ACCOUNT, nonce: 77n, expirationLedger: 1100 }]);
  });

  it('says when the price moved, before and after the passkey', async () => {
    const s = setup();
    s.answer(entry(recorded('router')));
    const unsigned = await s.record();
    s.chain.simulate = () => refused(2006);
    for (const e of [
      await s.record().catch((x: unknown) => x),
      await completeContractCall(s.chain.cfg, unsigned, SIGNATURES, { feePayer: s.feePayer, label: 'swap' }).catch((x: unknown) => x),
    ]) {
      expect(e).toBeInstanceOf(ContractCallError);
      expect(aquariusPriceMoved(e)).toBe(true);
    }
  });
});

describe('what a finished swap says', () => {
  it('reads the amount received', () => {
    expect(aquariusReceived(u128(1_405_070_963n))).toBe(1_405_070_963n);
    expect(aquariusReceived(null)).toBeNull();
    expect(aquariusReceived(scvVoid)).toBeNull();
  });

  it('tells a price that moved from any other failure', () => {
    const outcome = (events: string[]) => ({ status: 'failed', hash: '00', ledger: 5, codes: ['txFailed'], feeCharged: 100n, events }) as const;
    const { router } = TESTNET_AQUARIUS;
    expect(aquariusPriceMoved(outcome([contractError(router, 2006)]))).toBe(true);
    expect(aquariusPriceMoved(outcome([contractError(XLM, 10), contractError(router, 2006)]))).toBe(false);
    expect(aquariusPriceMoved(outcome([contractError(router, 2019)]))).toBe(false);
    expect(contractErrorCodeOf(outcome([errorEvent({ error: { type: 2, code: 6 } }), contractError(router, 2019)]))).toBe(2019);
    expect(aquariusPriceMoved(outcome([]))).toBe(false);
    expect(aquariusPriceMoved(new ContractCallError('swap_chained', 'HostError: Error(Contract, #2006)', []))).toBe(true);
    expect(aquariusPriceMoved(new NetworkError('offline'))).toBe(false);
    expect(aquariusPriceMoved(null)).toBe(false);
  });
});

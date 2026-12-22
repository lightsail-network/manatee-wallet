/**
 * Finding a route: what the path API answers is checked before it is used,
 * and "no route" is told apart from a bad route and from network trouble.
 */
import { describe, expect, it } from 'vitest';
import { type ScVal, base64Encode, encodeScVal, scvAddress, scvBytes, scvU32, scvVec } from '@manatee/core';
import { Keypair } from '@stellar/stellar-sdk/base';
import { type FetchLike, NetworkError, AquariusRouteError, TESTNET_AQUARIUS, findAquariusRoute, aquariusRouteFromXdr } from '../../src/index.ts';
import { fakeChain, randomContract } from './fake-chain.ts';

const [A, B, C, D] = [randomContract(), randomContract(), randomContract(), randomContract()] as [string, string, string, string];
const INDEX = new Uint8Array(32).fill(7);

const hop = (tokens: readonly string[], out: string, index = INDEX): ScVal => scvVec([scvVec(tokens.map(scvAddress)), scvBytes(index), scvAddress(out)]);
const route = (...hops: ScVal[]): string => base64Encode(encodeScVal(scvVec(hops)));
const read = (xdr: string, tokenIn = A, tokenOut = D) => aquariusRouteFromXdr(xdr, { tokenIn, tokenOut });

describe('aquariusRouteFromXdr', () => {
  it('reads a route and keeps it as the contract takes it', () => {
    const xdr = route(hop([A, B], B), hop([B, C, D], C), hop([C, D], D));
    const r = read(xdr);
    expect(r).toMatchObject({ tokenIn: A, tokenOut: D, swapsChainXdr: xdr });
    expect(base64Encode(encodeScVal(r.swapsChain))).toBe(xdr);
  });

  it('takes four pools and no more', () => {
    const back = [hop([A, B], B), hop([A, B], A)];
    expect(read(route(...back, hop([A, B], B), hop([B, D], D)))).toMatchObject({ tokenIn: A, tokenOut: D });
    expect(() => read(route(...back, ...back, hop([A, D], D)))).toThrow(AquariusRouteError);
  });

  const account = Keypair.random().publicKey();
  const good = encodeScVal(scvVec([hop([A, D], D)]));
  const malformed: Record<string, string> = {
    'not base64': '***',
    'no bytes': '',
    'bytes that are not a value': base64Encode(new Uint8Array([255, 255, 255, 255])),
    'bytes after the value': base64Encode(new Uint8Array([...good, 0, 0, 0, 0])),
    'another value': base64Encode(encodeScVal(scvU32(1))),
    'no pools': route(),
    'a hop that is not a list': route(scvU32(1)),
    'a hop of two values': route(scvVec([scvVec([scvAddress(A), scvAddress(D)]), scvBytes(INDEX)])),
    'a hop of four values': route(scvVec([scvVec([scvAddress(A), scvAddress(D)]), scvBytes(INDEX), scvAddress(D), scvAddress(D)])),
    'a short pool index': route(hop([A, D], D, new Uint8Array(31))),
    'an account among the tokens': route(hop([A, D, account], D)),
    'an account coming out': route(hop([A, account], account)),
    'a first pool without the token that goes in': route(hop([B, D], D)),
    'a pool without the token that comes out': route(hop([A, B], D)),
    'pools that do not follow each other': route(hop([A, B], B), hop([C, D], D)),
    'another token at the end': route(hop([A, B], B)),
    'a hop that gives back its token': route(hop([A, D], A), hop([A, D], D)),
  };
  for (const [name, xdr] of Object.entries(malformed)) {
    it(`refuses ${name}`, () => {
      expect(() => read(xdr)).toThrow(AquariusRouteError);
    });
  }

  it('refuses a route from a token to itself', () => {
    expect(() => read(route(hop([A, B], B), hop([A, B], A)), A, A)).toThrow(AquariusRouteError);
  });
});

describe('findAquariusRoute', () => {
  const answer =
    (body: string, status = 200): FetchLike =>
    async () => ({ ok: status < 400, status, text: async () => body });
  const withFetch = (fetch: FetchLike, timeoutMs?: number) =>
    fakeChain({ aquarius: { ...TESTNET_AQUARIUS, fetch, ...(timeoutMs === undefined ? {} : { timeoutMs }) } }).cfg;
  const params = { tokenIn: A, tokenOut: D, amountIn: 10n ** 20n };
  const failure = (fetch: FetchLike, timeoutMs?: number) => findAquariusRoute(withFetch(fetch, timeoutMs), params).catch((e: unknown) => e);

  it('asks for the exact amount and returns the checked route', async () => {
    const asked: { url: string; method: string; body: unknown }[] = [];
    const xdr = route(hop([A, D], D));
    const cfg = withFetch(async (url, init) => {
      asked.push({ url, method: init.method, body: JSON.parse(init.body) });
      return { ok: true, status: 200, text: async () => JSON.stringify({ success: true, swap_chain_xdr: xdr, amount: 1 }) };
    });
    expect(await findAquariusRoute(cfg, params)).toEqual(read(xdr));
    expect(asked).toEqual([
      {
        url: 'https://amm-api-testnet.aqua.network/api/external/v2/find-path/',
        method: 'POST',
        body: { token_in_address: A, token_out_address: D, amount: '100000000000000000000' },
      },
    ]);
  });

  it('answers null when there is no route', async () => {
    expect(await findAquariusRoute(withFetch(answer('{"success":false,"swap_chain_xdr":"","amount":0}')), params)).toBeNull();
  });

  it('answers null when a token is unknown there', async () => {
    const unknown = JSON.stringify({ token_out_address: [`Object with address=${D} does not exist.`] });
    expect(await findAquariusRoute(withFetch(answer(unknown, 400)), params)).toBeNull();
  });

  it('does not take a bad route for no route', async () => {
    expect(await failure(answer(JSON.stringify({ success: true, swap_chain_xdr: route(hop([A, B], B)) })))).toBeInstanceOf(AquariusRouteError);
    expect(await failure(answer('{"success":true}'))).toBeInstanceOf(AquariusRouteError);
  });

  it('turns everything else into NetworkError', async () => {
    const cases: FetchLike[] = [
      answer('{"amount":["A valid integer is required."]}', 400),
      answer('{"success":false}', 500),
      answer('<html>bad gateway</html>', 502),
      answer('not json'),
      answer('null'),
      answer('{"no":"success"}'),
      async () => {
        throw new TypeError('fetch failed');
      },
    ];
    for (const fetch of cases) expect(await failure(fetch)).toBeInstanceOf(NetworkError);
  });

  it('times out', async () => {
    const e = await failure((_u, init) => new Promise((_r, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))), 20);
    expect(e).toBeInstanceOf(NetworkError);
    expect((e as Error).message).toMatch(/no answer within 20 ms/);
  });

  it('asks nothing for a swap that makes no sense', async () => {
    const cfg = withFetch(() => {
      throw new Error('asked');
    });
    await expect(findAquariusRoute(cfg, { ...params, amountIn: 0n })).rejects.toThrow(/above zero/);
    await expect(findAquariusRoute(cfg, { ...params, tokenOut: A })).rejects.toThrow(/different/);
    await expect(findAquariusRoute(cfg, { ...params, tokenIn: 'XLM' })).rejects.not.toThrow(/asked/);
  });

  it('works only where Aquarius is configured', async () => {
    await expect(findAquariusRoute(fakeChain().cfg, params)).rejects.toThrow(/no Aquarius/);
  });
});

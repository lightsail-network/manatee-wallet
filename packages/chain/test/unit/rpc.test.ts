import { describe, expect, it } from 'vitest';
import { type FetchLike, NetworkError, RpcClient, RpcError, postJson } from '../../src/index.ts';

const answer =
  (body: string, status = 200): FetchLike =>
  async () => ({ ok: status < 400, status, text: async () => body });

const hang: FetchLike = (_u, init) => new Promise((_r, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));

describe('RpcClient', () => {
  it('returns the result', async () => {
    const rpc = new RpcClient({ url: 'x', fetch: answer('{"jsonrpc":"2.0","id":1,"result":{"sequence":5,"id":"a","protocolVersion":30}}') });
    expect((await rpc.getLatestLedger()).sequence).toBe(5);
  });

  it('turns a JSON-RPC error into RpcError', async () => {
    const rpc = new RpcClient({ url: 'x', fetch: answer('{"jsonrpc":"2.0","id":1,"error":{"code":-32602,"message":"bad"}}') });
    const e = await rpc.getLatestLedger().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RpcError);
    expect((e as RpcError).code).toBe(-32602);
  });

  it('turns everything else into NetworkError', async () => {
    const cases: FetchLike[] = [
      answer('<html>bad gateway</html>', 502),
      answer('not json'),
      answer('[1,2]'),
      answer('{"jsonrpc":"2.0","id":1}'),
      answer('{"jsonrpc":"2.0","id":1,"result":{"no":"sequence"}}'),
      async () => {
        throw new TypeError('fetch failed');
      },
    ];
    for (const fetch of cases) {
      await expect(new RpcClient({ url: 'x', fetch }).getLatestLedger()).rejects.toBeInstanceOf(NetworkError);
    }
  });

  it('times out', async () => {
    const e = await new RpcClient({ url: 'x', fetch: hang, timeoutMs: 20 }).getLatestLedger().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(NetworkError);
    expect((e as Error).message).toMatch(/no answer within 20 ms/);
  });
});

describe('postJson', () => {
  it('rejects with the reason of the caller’s signal, not as network trouble', async () => {
    const stop = new AbortController();
    const asked = postJson('x', {}, { what: 't', fetch: hang, signal: stop.signal }).catch((e: unknown) => e);
    stop.abort();
    expect(await asked).toBe(stop.signal.reason);
    expect(stop.signal.reason).toMatchObject({ name: 'AbortError' });
  });

  it('asks nothing when the signal was aborted before', async () => {
    const reason = new Error('no longer wanted');
    const fetch: FetchLike = () => {
      throw new Error('asked');
    };
    await expect(postJson('x', {}, { what: 't', fetch, signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  });
});

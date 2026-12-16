// The real wallet's argument names over a fake RPC: each contract is read
// once a request, and nothing is named after release().

import { afterEach, describe, expect, it, vi } from 'vitest';
import { contractInstanceLedgerKey } from '@manatee/chain';
import { base64Encode, encodeContractAddress, encodeScVal, scvAddress, scvI128 } from '@manatee/core';
import { MAINNET } from '../../config/networks';
import type { PasskeyProvider } from '../../wallet/real/passkeys/PasskeyProvider';
import { createDeviceStore, memoryBackend } from '../../wallet/real/storage/DeviceStore';
import { describeCall } from '../describe';
import { RealConnectService } from './RealConnectService';

const WALLET = encodeContractAddress(new Uint8Array(32).fill(1));
const TOKEN = new Uint8Array(32).fill(2);
const OTHER = new Uint8Array(32).fill(3);

/** A Stellar Asset Contract's instance, as `getLedgerEntries` gives it: `LedgerEntryData` of contract data. */
function sacInstance(id: Uint8Array): string {
  const int = (n: number) => new Uint8Array([0, 0, 0, n]);
  const parts = [
    int(6), // CONTRACT_DATA
    int(0), // ext
    int(1), // SC_ADDRESS_TYPE_CONTRACT
    id,
    encodeScVal({ type: 'ledgerKeyContractInstance' }),
    int(1), // PERSISTENT
    encodeScVal({ type: 'contractInstance', executable: { type: 'stellarAsset' }, storage: null }),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
  return base64Encode(out);
}

const ENTRIES = new Map([TOKEN, OTHER].map((id) => [contractInstanceLedgerKey(encodeContractAddress(id)), sacInstance(id)]));

function fakeRpc() {
  const requests: string[][] = [];
  let held: (() => void)[] | null = null;
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as { id: number; params: { keys: string[] } };
    requests.push(body.params.keys);
    if (held) await new Promise<void>((resolve) => held?.push(resolve));
    const entries = body.params.keys.flatMap((key) => {
      const xdr = ENTRIES.get(key);
      return xdr ? [{ key, xdr, lastModifiedLedgerSeq: 1 }] : [];
    });
    return { ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { entries, latestLedger: 1000 } }) };
  });
  return {
    requests,
    hold: () => {
      held = [];
    },
    letGo: () => {
      const waiting = held ?? [];
      held = null;
      for (const go of waiting) go();
    },
  };
}

const service = () => new RealConnectService({ network: MAINNET, passkeys: {} as PasskeyProvider, store: createDeviceStore(memoryBackend(), 'mainnet') });
const call = (id: Uint8Array, fn: string, to: string) => describeCall({ contract: encodeContractAddress(id), fn, args: [scvAddress(to), scvI128(1n)] }, WALLET);

describe('the real wallet’s argument names', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reads each contract once a request, however many calls name it', async () => {
    const rpc = fakeRpc();
    const s = service();
    const names = await Promise.all([s.argumentNames(call(TOKEN, 'mint', WALLET)), s.argumentNames(call(TOKEN, 'clawback', WALLET)), s.argumentNames(call(OTHER, 'burn', WALLET))]);
    expect(names).toEqual([
      ['to', 'amount'],
      ['from', 'amount'],
      ['from', 'amount'],
    ]);
    expect(rpc.requests).toHaveLength(2);
    await s.argumentNames(call(TOKEN, 'mint', WALLET));
    expect(rpc.requests).toHaveLength(2);
    // Another request reads again.
    s.release();
    expect(await s.argumentNames(call(TOKEN, 'mint', WALLET))).toEqual(['to', 'amount']);
    expect(rpc.requests).toHaveLength(3);
  });

  it('names nothing when its read ends after release()', async () => {
    const rpc = fakeRpc();
    const s = service();
    rpc.hold();
    const late = s.argumentNames(call(TOKEN, 'mint', WALLET));
    await vi.waitFor(() => expect(rpc.requests).toHaveLength(1));
    s.release();
    rpc.letGo();
    expect(await late).toBeNull();
  });
});

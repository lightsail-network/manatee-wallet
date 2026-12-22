// The real wallet's argument names over a fake RPC: each contract is read
// once a request, and nothing is named after release(). How it sends for
// submitOperations: where to find the outcome handed over (never the
// envelope), nothing before the site acknowledges, done once the network
// takes it. And the account's signature never outliving a site's last ledger.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { type OpenCall, type SiteTransaction, type TxRecord, buildSignedRecord, contractInstanceLedgerKey, nonceLedgerKey, paymentOp } from '@manatee/chain';
import { type AuthEntry, ascii, base64Encode, encodeAccountAddress, encodeContractAddress, encodeScVal, encodeXdr, scAddressFromStrKey, scvAddress, scvI128, scvVoid, secureRandomBytes, writeAuthEntry, writeScAddress } from '@manatee/core';
import { MAINNET } from '../../config/networks';
import { chainConfigFor } from '../../wallet/real/chainConfig';
import { holdFeeKey } from '../../wallet/real/feeKey';
import type { PasskeyProvider } from '../../wallet/real/passkeys/PasskeyProvider';
import { createDeviceStore, memoryBackend } from '../../wallet/real/storage/DeviceStore';
import { describeCall } from '../describe';
import type { HandOver } from '../protocol';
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

/** The network for sending: what sendTransaction answers each time, and getTransaction for any hash. */
function fakeNetwork(answers: { send: (n: number) => Record<string, unknown>; get: () => Record<string, unknown> }) {
  const sent: string[] = [];
  const methods: string[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as { id: number; method: string; params?: { transaction?: string; hash?: string } };
    methods.push(body.method);
    const answer = (payload: Record<string, unknown>) => ({ ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, ...payload }) });
    if (body.method === 'sendTransaction') {
      sent.push(body.params?.transaction ?? '');
      return answer({ result: { hash: '00'.repeat(32), latestLedger: 1000, ...answers.send(sent.length) } });
    }
    if (body.method === 'getTransaction') return answer({ result: { latestLedger: 1000, oldestLedger: 900, ...answers.get() } });
    return answer({ error: { code: -32601, message: 'not here' } });
  });
  return { sent, methods };
}

/** txInsufficientFee, as a refused send's result. */
const FEE_TOO_LOW = (() => {
  const b = new Uint8Array(16);
  new DataView(b.buffer).setInt32(8, -9);
  return base64Encode(b);
})();
/** txTooLate. */
const TOO_LATE = (() => {
  const b = new Uint8Array(16);
  new DataView(b.buffer).setInt32(8, -3);
  return base64Encode(b);
})();
const NOT_FOUND = { status: 'NOT_FOUND' };
const ON_LEDGER = { status: 'SUCCESS', ledger: 1001 };

/** The account's signed authorisation, as a site's call carries it once signed. */
const NONCE = 4_242n;
const ENTRY: AuthEntry = {
  credentials: { type: 'address', address: scAddressFromStrKey(WALLET), nonce: NONCE, signatureExpirationLedger: 1060, signature: scvVoid },
  rootInvocation: { function: { type: 'contractFn', contract: { type: 'contract', contractId: TOKEN }, functionName: 'transfer', args: [] }, subInvocations: [] },
};

/** transfer() on TOKEN carrying ENTRY, as a base64 `Operation` (written here: the SDK's writer does not run in this environment). */
const AUTHORISED_OPERATION = base64Encode(
  encodeXdr((w) => {
    w.u32(0).u32(24).u32(0); // no source; INVOKE_HOST_FUNCTION; HOST_FUNCTION_TYPE_INVOKE_CONTRACT
    writeScAddress(w, { type: 'contract', contractId: TOKEN });
    w.var(ascii('transfer'), 32).u32(0).u32(1);
    writeAuthEntry(w, ENTRY);
  }),
);

/**
 * A service with a transaction signed and waiting to be sent, as approve() leaves it. With `authorised`, the
 * record's operation carries the account's authorisation (the envelope is a payment's: only sending is tried here).
 */
async function signedIn(s: RealConnectService, authorised = false) {
  const cfg = chainConfigFor(MAINNET, MAINNET.rpcUrl);
  if (!cfg) throw new Error('no chain config');
  const feeKey = await holdFeeKey(secureRandomBytes(32));
  const feeAccount = encodeAccountAddress(feeKey.publicKey);
  const built = await buildSignedRecord(cfg, { source: feeAccount, sequence: 11n, inclusionFee: 100n, operations: [paymentOp(feeAccount, 1n)], maxLedger: 1060, firstLedger: 1000, label: 'site-call' }, feeKey.payer(feeAccount));
  const record: TxRecord = authorised ? { ...built, operations: [AUTHORISED_OPERATION], authExpirationLedger: 1060 } : built;
  const nonceLedgers = authorised ? 17_280 : null;
  (s as unknown as { pending: unknown }).pending = { kind: 'transaction', wallet: { account: WALLET, feeAccount }, nonceLedgers, latest: 1000, signing: null, done: { record, feeKey, signedAt: 990 } };
  return { record, feeKey, feeAccount };
}

/** Whether a fee key still signs. */
async function signs(feeKey: Awaited<ReturnType<typeof holdFeeKey>>, feeAccount: string): Promise<boolean> {
  return feeKey
    .payer(feeAccount)
    .sign?.(new Uint8Array(32))
    .then(
      () => true,
      () => false,
    ) ?? false;
}

describe('the real wallet sending for submitOperations', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('hands over where to find the outcome, never the envelope; sends nothing before the site acknowledges; done once the network takes it', async () => {
    const net = fakeNetwork({ send: () => ({ status: 'PENDING' }), get: () => ON_LEDGER });
    const s = service();
    const { record, feeKey, feeAccount } = await signedIn(s, true);
    const handed: HandOver[] = [];
    let acknowledge = () => undefined as void;
    const out = s.sendOperations((d) => {
      handed.push(d);
      return new Promise<void>((resolve) => {
        acknowledge = resolve;
      });
    });
    await vi.waitFor(() => expect(handed).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(net.sent).toEqual([]);
    acknowledge();
    expect(await out).toEqual({ status: 'accepted' });
    expect(handed).toEqual([
      {
        txHash: record.hash,
        hashes: [record.hash],
        firstLedger: 1000,
        maxLedger: 1060,
        // Counted from the ledger the signature was made at (990), not the envelope's first (1000).
        authorization: { nonceKey: nonceLedgerKey(WALLET, NONCE), expirationLedger: 1060, conclusiveUntilLedger: 990 + 17_280 - 1 },
      },
    ]);
    expect(JSON.stringify(handed)).not.toContain(record.envelope);
    // Sent once, and not waited for on the ledger.
    expect(net.sent).toEqual([record.envelope]);
    expect(net.methods).toEqual(['sendTransaction']);
    // Nothing more will be signed: the fee key is gone.
    expect(await signs(feeKey, feeAccount)).toBe(false);
  });

  it('hands over no authorisation for a call that needs only the fee', async () => {
    fakeNetwork({ send: () => ({ status: 'PENDING' }), get: () => NOT_FOUND });
    const s = service();
    const { record } = await signedIn(s);
    const handed: HandOver[] = [];
    expect(await s.sendOperations(async (d) => void handed.push(d))).toEqual({ status: 'accepted' });
    expect(handed).toEqual([{ txHash: record.hash, hashes: [record.hash], firstLedger: 1000, maxLedger: 1060 }]);
  });

  it('without a clear answer from the network: unknown, and the fee key gone', async () => {
    // A status it does not know, then a refusal: the first send may have been taken.
    const net = fakeNetwork({ send: (n) => (n === 1 ? { status: 'QUEUED' } : { status: 'ERROR', errorResultXdr: FEE_TOO_LOW }), get: () => NOT_FOUND });
    const s = service();
    const { record, feeKey, feeAccount } = await signedIn(s, true);
    expect(await s.sendOperations(async () => undefined)).toEqual({ status: 'unknown' });
    expect(new Set(net.sent)).toEqual(new Set([record.envelope]));
    expect(net.methods).not.toContain('getTransaction');
    expect(await signs(feeKey, feeAccount)).toBe(false);
  });

  it('gives the network’s refusal when every send had a clear answer', async () => {
    fakeNetwork({ send: () => ({ status: 'ERROR', errorResultXdr: TOO_LATE }), get: () => NOT_FOUND });
    const s = service();
    await signedIn(s, true);
    expect(await s.sendOperations(async () => undefined)).toEqual({ status: 'refused', codes: ['txTooLate'] });
  });

  it('hands a rebuilt envelope over too, with the one it replaces; unacknowledged, it does not go out', async () => {
    const net = fakeNetwork({ send: () => ({ status: 'ERROR', errorResultXdr: FEE_TOO_LOW }), get: () => NOT_FOUND });
    const s = service();
    const { record } = await signedIn(s);
    const handed: HandOver[] = [];
    const out = await s.sendOperations((d) => {
      handed.push(d);
      return handed.length === 1 ? Promise.resolve() : Promise.reject(new Error('no acknowledgement'));
    });
    expect(out).toEqual({ status: 'unreachable' });
    expect(net.sent).toEqual([record.envelope]);
    expect(handed).toHaveLength(2);
    expect(handed[1]?.txHash).not.toBe(record.hash);
    expect(handed[1]).toEqual({ txHash: handed[1]?.txHash, hashes: [handed[1]?.txHash, record.hash], firstLedger: 1000, maxLedger: 1060 });
  });

  it('hands the same authorisation over for a rebuilt envelope', async () => {
    fakeNetwork({ send: (n) => (n === 1 ? { status: 'ERROR', errorResultXdr: FEE_TOO_LOW } : { status: 'PENDING' }), get: () => NOT_FOUND });
    const s = service();
    const { record } = await signedIn(s, true);
    const handed: HandOver[] = [];
    expect(await s.sendOperations(async (d) => void handed.push(d))).toEqual({ status: 'accepted' });
    expect(handed).toHaveLength(2);
    expect(handed[1]?.hashes).toEqual([handed[1]?.txHash, record.hash]);
    expect(handed[1]?.authorization).toEqual(handed[0]?.authorization);
    expect(handed[1]?.authorization?.conclusiveUntilLedger).toBe(990 + 17_280 - 1);
  });

  it('sends nothing when the site does not acknowledge the first hand-over', async () => {
    const net = fakeNetwork({ send: () => ({ status: 'PENDING' }), get: () => NOT_FOUND });
    const s = service();
    const { feeKey, feeAccount } = await signedIn(s, true);
    expect(await s.sendOperations(() => Promise.reject(new Error('no acknowledgement')))).toEqual({ status: 'unreachable' });
    expect(net.sent).toEqual([]);
    expect(await signs(feeKey, feeAccount)).toBe(false);
  });
});

describe('the real wallet’s signature for a site’s transaction', () => {
  /** What the passkey would sign for a call carrying ENTRY, with the site's bounds as read. */
  function expiryFor(ledgerBounds: SiteTransaction['ledgerBounds'], latest = 1000): number {
    const cfg = chainConfigFor(MAINNET, MAINNET.rpcUrl);
    if (!cfg) throw new Error('no chain config');
    const open: OpenCall = { call: { contract: encodeContractAddress(TOKEN), fn: 'transfer', args: [] }, source: 'G', account: WALLET, entry: ENTRY, recordedAt: latest, resourceFee: 0n, archivedEntries: [], maxFee: 0n, events: [] };
    const p = { kind: 'transaction', sent: { ledgerBounds, timeBounds: null }, open, latest };
    const target = (service() as unknown as { target(cfg: unknown, p: unknown, s: unknown): { unsigned: { expiresAt: number } } }).target(cfg, p, { rule: { rule: { id: 3 } } });
    return target.unsigned.expiresAt;
  }

  it('expires about five minutes from now, or at the last ledger the site’s upper bound allows', () => {
    expect(expiryFor(null)).toBe(1060);
    expect(expiryFor({ minLedger: 0, maxLedger: 0 })).toBe(1060);
    expect(expiryFor({ minLedger: 0, maxLedger: 5000 })).toBe(1060);
    // The bound is exclusive, the expiry inclusive: 1029 is the last ledger the transaction can be in.
    expect(expiryFor({ minLedger: 900, maxLedger: 1030 })).toBe(1029);
    expect(expiryFor({ minLedger: 0, maxLedger: 1061 })).toBe(1060);
  });
});

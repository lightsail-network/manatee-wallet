// A site's request the fee balance does not cover, on the real wallet: what
// prepare() makes of it, the top-up from the wallet, and a fee that comes out
// far over the one shown. What the network answers is each test's.

import { afterEach, describe, expect, it, vi } from 'vitest';
import * as chain from '@manatee/chain';
import { encodeContractAddress } from '@manatee/core';
import { PASSKEY_RULE } from '../../../test/realWallet';
import { TESTNET } from '../../config/networks';
import type { PasskeyProvider } from '../../wallet/real/passkeys/PasskeyProvider';
import { createDeviceStore, memoryBackend } from '../../wallet/real/storage/DeviceStore';
import type { SigningRequest } from '../service';
import { RealConnectService } from './RealConnectService';

const WALLET = encodeContractAddress(new Uint8Array(32).fill(1));
const FEE_ACCOUNT = 'GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ';
const XLM = 10_000_000n;
const REQUEST: SigningRequest = { kind: 'operations', operations: [], memo: undefined, preconditions: undefined, account: WALLET };
const RECORD = { hash: 'aa', source: FEE_ACCOUNT, sequence: '12', firstLedger: 1000, maxLedger: 1110 } as chain.TxRecord;

afterEach(() => vi.restoreAllMocks());

/** A wallet asked for a call of `resourceFee`, with `spendable` in the fee account and `xlm` in the wallet; the passkey is known unless `twoSteps`. */
function asked({ resourceFee = 60_800_000n, spendable = 2n * XLM, xlm = 100n * XLM, twoSteps = false } = {}) {
  const store = createDeviceStore(memoryBackend(), 'testnet');
  const service = new RealConnectService({ network: TESTNET, passkeys: {} as PasskeyProvider, store });
  const fee = { spendable, balance: spendable + 15_000_000n, locked: 15_000_000n };
  const inner = service as unknown as {
    readWallet(): Promise<unknown>; ceremony(how: string, challenge: Uint8Array): Promise<unknown>; signWith(): Promise<unknown>; keepLedgerFresh(): void; effects(): Promise<unknown>; lastCredential(): Uint8Array | null;
  };
  vi.spyOn(chain.RpcClient.prototype, 'getLatestLedger').mockResolvedValue({ sequence: 1000 } as never);
  vi.spyOn(inner, 'readWallet').mockImplementation(async () => ({ account: WALLET, contractId: new Uint8Array(32), view: { passkeys: [PASSKEY_RULE] }, feeAccount: FEE_ACCOUNT, fee: { ...fee } }));
  vi.spyOn(inner, 'keepLedgerFresh').mockReturnValue(undefined);
  vi.spyOn(inner, 'effects').mockResolvedValue({ changes: [], allowances: [], inside: [], inner: [] });
  vi.spyOn(inner, 'lastCredential').mockReturnValue(twoSteps ? null : PASSKEY_RULE.passkey.credentialId);
  const ceremony = vi.spyOn(inner, 'ceremony').mockImplementation(async () => ({ credentialId: PASSKEY_RULE.passkey.credentialId, prf: new Uint8Array(32) }));
  vi.spyOn(inner, 'signWith').mockImplementation(async () => ({ ok: true, signatures: [], feeSeed: new Uint8Array(32).fill(9) }));
  vi.spyOn(chain, 'forbiddenContracts').mockReturnValue(new Set());
  vi.spyOn(chain, 'signsAlone').mockReturnValue(true);
  vi.spyOn(chain, 'readTokenBalance').mockResolvedValue(xlm);
  vi.spyOn(chain, 'expectedFee').mockImplementation(async (_, resource) => resource);
  vi.spyOn(chain, 'readSiteOperations').mockReturnValue({ call: { contract: encodeContractAddress(new Uint8Array(32).fill(2)), fn: 'go', args: [] }, hostFunction: new Uint8Array(), timeBounds: null, ledgerBounds: null });
  vi.spyOn(chain, 'checkSignedSiteTransaction').mockReturnValue(undefined);
  vi.spyOn(chain, 'recordOpenCall').mockImplementation(async (_, p) => ({ call: p.call, source: FEE_ACCOUNT, account: WALLET, entry: null, recordedAt: 1000, resourceFee, archivedEntries: [], events: [] }));
  const moved = vi.spyOn(chain, 'recordContractCall').mockImplementation(async (_, p) => ({ account: WALLET, ruleId: p.ruleId, digest: new Uint8Array(32).fill(7), nonce: p.replaces?.nonce ?? 5n, expiresAt: 1120, resourceFee: 100_000n }) as unknown as chain.RecordedCall);
  const complete = vi.spyOn(chain, 'completeContractCall').mockResolvedValue({ record: RECORD } as chain.PreparedCall);
  const submit = vi.spyOn(chain, 'submitRecord').mockImplementation(async () => {
    fee.spendable = 80_800_000n;
    return { record: RECORD, outcome: { status: 'confirmed' } } as never;
  });
  return { service, moved, complete, submit, ceremony };
}

describe('a site’s request that costs more than the fee balance has', () => {
  it('costs what it costs while the fee balance covers it', async () => {
    const { service, moved } = asked({ spendable: 7n * XLM });
    expect(await service.prepare(REQUEST)).toMatchObject({ ok: true, review: { fee: 60_800_000n }, topUp: null });
    expect(moved).not.toHaveBeenCalled();
  });

  it('shows one figure for its fee, to the next hundredth, and goes by the exact one', async () => {
    const fee = 61_000_000n;
    // On the review, in the notice and on the top-up's page.
    expect(await asked({ resourceFee: 60_912_345n }).service.prepare(REQUEST)).toMatchObject({ ok: true, review: { fee }, topUp: { forFee: fee } });
    vi.restoreAllMocks();
    // Where the wallet cannot cover it.
    expect(await asked({ resourceFee: 60_912_345n, xlm: 0n }).service.prepare(REQUEST)).toEqual({ ok: false, stop: { kind: 'fee-low', fee } });
    vi.restoreAllMocks();
    // Covered to the stroop; the limit is by what was shown.
    const { service } = asked({ resourceFee: 60_912_345n, spendable: 60_912_345n });
    expect(await service.prepare(REQUEST)).toMatchObject({ ok: true, review: { fee }, topUp: null });
    const complete = vi.spyOn(chain, 'completeFeeOnlyCall').mockRejectedValueOnce(new chain.FeeTooHighError(8n * XLM, 71_000_000n));
    await service.approve();
    expect(complete.mock.calls[0]?.[2]?.maxFee).toBe(71_000_000n);
  });

  it('comes with the top-up it needs, and is not signed before it', async () => {
    const { service, moved, ceremony } = asked();
    expect(await service.prepare(REQUEST)).toMatchObject({ ok: true, topUp: { move: 61_000_000n, forFee: 60_800_000n, feeNow: 20_000_000n, feeAfter: 80_800_000n, walletAfter: 939_000_000n } });
    expect(moved.mock.calls[0]?.[1]).toMatchObject({ source: FEE_ACCOUNT, account: WALLET, ruleId: 7 });
    expect(await service.approve()).toEqual({ ok: false, reason: 'cancelled' });
    expect(ceremony).not.toHaveBeenCalled();
  });

  it('stops when the wallet has too little, or the fee account cannot pay for the top-up', async () => {
    const stop = { ok: false, stop: { kind: 'fee-low', fee: 60_800_000n } };
    expect(await asked({ xlm: 6n * XLM }).service.prepare(REQUEST)).toEqual(stop);
    vi.restoreAllMocks();
    const dear = asked();
    dear.moved.mockResolvedValue({ resourceFee: 3n * XLM } as unknown as chain.RecordedCall);
    expect(await dear.service.prepare(REQUEST)).toEqual(stop);
  });

  it('is topped up for with one confirmation, waits for the network, and is ready after it', async () => {
    const { service, complete, submit, ceremony } = asked();
    await service.prepare(REQUEST);
    const signed = vi.fn(() => expect(submit).not.toHaveBeenCalled());
    expect(await service.topUp(signed)).toEqual({ ok: true });
    expect(signed).toHaveBeenCalledOnce();
    expect(ceremony.mock.calls).toEqual([['now', new Uint8Array(32).fill(7), [PASSKEY_RULE.passkey.credentialId], 'connect top-up']]);
    // 1 XLM over the 0.01 expected.
    expect(complete.mock.calls[0]?.[3]).toMatchObject({ label: 'top-up', maxFee: XLM + 100_000n });
    expect(await service.prepare(REQUEST)).toMatchObject({ ok: true, topUp: null });
  });

  it('asks which passkey first when none is known here', async () => {
    const { service, moved, ceremony } = asked({ twoSteps: true });
    await service.prepare(REQUEST);
    expect(await service.topUp(() => undefined)).toEqual({ ok: true });
    expect(ceremony.mock.calls.map(([how]) => how)).toEqual(['now', 'auto']);
    expect(moved).toHaveBeenCalledTimes(2);
  });

  it('sends no top-up once the page is left', async () => {
    const { service, complete, submit } = asked();
    await service.prepare(REQUEST);
    complete.mockImplementation(async () => {
      service.release();
      return { record: RECORD } as chain.PreparedCall;
    });
    expect(await service.topUp(() => undefined)).toEqual({ ok: false, reason: 'failed' });
    expect(submit).not.toHaveBeenCalled();
  });

  it('puts another top-up in the place of one that was not confirmed', async () => {
    const { service, moved, submit } = asked();
    await service.prepare(REQUEST);
    submit.mockResolvedValueOnce({ record: RECORD, outcome: { status: 'no-answer' } } as never);
    expect(await service.topUp(() => undefined)).toEqual({ ok: false, reason: 'no-answer' });
    await service.prepare(REQUEST);
    expect(moved.mock.lastCall?.[1].replaces).toEqual({ account: WALLET, nonce: 5n, expirationLedger: 1120 });
  });

  it('is not sent for far over the fee shown', async () => {
    const { service } = asked({ resourceFee: 2n * XLM, spendable: 7n * XLM });
    await service.prepare(REQUEST);
    vi.spyOn(chain, 'completeFeeOnlyCall').mockRejectedValueOnce(new chain.FeeTooHighError(4n * XLM, 3n * XLM));
    expect(await service.approve()).toMatchObject({ ok: false, stop: { kind: 'invalid', reason: 'fee-limit' } });
  });
});

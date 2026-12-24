import { describe, expect, it, vi } from 'vitest';
import * as chain from '@manatee/chain';
import { deferred, signedInWallet } from '../../../test/realWallet';
import { MAINNET, TESTNET } from '../../config/networks';
import { NetworkUnavailable } from '../errors';
import { SAMPLE_ACCOUNT, SAMPLE_CONTRACT, WALLET_ADDRESS } from '../mock/fixtures';
import { MockWalletService } from '../mock/MockWalletService';
import * as relay from './relay';
import { SAMPLE_SUBMISSIONS } from './storage/samples';

const emptyLedger = { entries: [], latestLedger: 1000 };

describe('balances in a wallet session', () => {
  it('shares one RPC read, keeps the last success on failure and checks the send separately', async () => {
    const { service } = await signedInWallet();
    const rpc = vi.spyOn(chain.RpcClient.prototype, 'getLedgerEntries').mockResolvedValue(emptyLedger);
    const first = service.getBalances();
    expect(service.getBalances()).toBe(first);
    const balances = await first;
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(service.lastBalances()).toBe(balances);

    rpc.mockRejectedValueOnce(new chain.NetworkError('offline'));
    await expect(service.getBalances()).rejects.toBeInstanceOf(NetworkUnavailable);
    expect(service.lastBalances()).toBe(balances);
    const refresh = service.getBalances();
    await service.prepareSend({ to: SAMPLE_ACCOUNT, amount: '1' });
    expect(rpc).toHaveBeenCalledTimes(4);
    expect(rpc.mock.calls[3]?.[0]).toHaveLength(1);
    const fresh = await refresh;
    expect(service.lastBalances()).toBe(fresh);
  });

  it('separates wallets and networks, even when the previous wallet is still reading', async () => {
    const { service, open } = await signedInWallet();
    const rpc = vi.spyOn(chain.RpcClient.prototype, 'getLedgerEntries').mockResolvedValue(emptyLedger);
    await service.getBalances();
    expect((await signedInWallet({ network: MAINNET })).service.lastBalances()).toBeNull();
    const old = deferred<chain.GetLedgerEntriesResult>();
    rpc.mockReturnValueOnce(old.promise);
    const previous = service.getBalances();
    open(SAMPLE_CONTRACT);
    expect(service.lastBalances()).toBeNull();
    const current = await service.getBalances();
    old.finish(emptyLedger);
    await previous;
    expect(service.lastBalances()).toBe(current);
    expect(rpc).toHaveBeenCalledTimes(3);
  });

  it.each(SAMPLE_SUBMISSIONS)('discards cached and pending balances after a confirmed $ticket.kind without restarting screens', async (submission) => {
    const { service, store } = await signedInWallet();
    const { ticket, record } = submission;
    // The samples hold no real transaction.
    vi.spyOn(chain, 'recordAuthorizations').mockReturnValue([]);
    await store.write('submissions', [{ ...submission, walletAddress: WALLET_ADDRESS }]);
    vi.spyOn(chain, 'submitRecord').mockResolvedValue({
      record, outcome: { status: 'confirmed', hash: ticket.hash, ledger: 1000, feeCharged: 100n, returnValue: null },
    });
    const old = deferred<chain.GetLedgerEntriesResult>();
    const fresh = deferred<chain.GetLedgerEntriesResult>();
    const rpc = vi.spyOn(chain.RpcClient.prototype, 'getLedgerEntries').mockResolvedValue(emptyLedger);
    const source = service.balanceSource.key();
    await service.getBalances();
    rpc.mockReturnValueOnce(old.promise);
    const previous = service.getBalances();
    // The next read will fail. Confirmation must settle and clear the ticket first.
    rpc.mockRejectedValueOnce(new chain.NetworkError('offline'));
    expect(await service.waitForSubmission(ticket)).toEqual({ status: 'confirmed', hash: ticket.hash, fee: 100n });
    expect(await store.read('submissions')).toBeNull();
    expect(service.balanceSource.key()).toBe(source);
    expect(service.lastBalances()).toBeNull();
    await expect(service.getBalances()).rejects.toBeInstanceOf(NetworkUnavailable);
    rpc.mockReturnValueOnce(fresh.promise);
    const current = service.getBalances();
    expect(current).not.toBe(previous);
    old.finish(emptyLedger);
    await previous;
    expect(service.lastBalances()).toBeNull();
    expect(service.getBalances()).toBe(current);
    fresh.finish(emptyLedger);
    const balances = await current;
    expect(service.lastBalances()).toBe(balances);
  });

  it('keeps a Relay send pending until the payment confirms, then reports its hash and all fees', async () => {
    const { service, store } = await signedInWallet();
    const first = SAMPLE_SUBMISSIONS[0]!;
    if (first.ticket.kind !== 'send') throw new Error('expected a send');
    const asset = TESTNET.assets[0]!;
    const ticket = { ...first.ticket, relay: { memo: '123' }, addAsset: true, asset: { id: asset.contract, code: asset.code } };
    const record = { ...first.record, hash: 'cd'.repeat(32), label: 'relay-payment', sorobanData: null, authExpirationLedger: null };
    await store.write('submissions', [{ ...first, walletAddress: WALLET_ADDRESS, ticket, record, relayFee: '300', addFee: '100' }]);
    vi.spyOn(chain, 'submitRecord')
      .mockResolvedValueOnce({ record, outcome: { status: 'no-answer', hash: record.hash, error: 'timeout' } })
      .mockResolvedValueOnce({ record, outcome: { status: 'confirmed', hash: record.hash, ledger: 1001, feeCharged: 120n, returnValue: null } });
    const read = vi.spyOn(chain, 'readBalances').mockRejectedValue(new chain.NetworkError('offline'));

    expect(await service.waitForSubmission(ticket)).toEqual({ status: 'no-answer' });
    expect(await service.getPendingSubmission()).toEqual(ticket);
    expect(await service.waitForSubmission(ticket)).toEqual({ status: 'confirmed', hash: record.hash, fee: 520n });
    expect(await service.getPendingSubmission()).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it('finds a pending submission by its kind, whichever was signed first', async () => {
    const { service, store } = await signedInWallet();
    const mine = SAMPLE_SUBMISSIONS.map((s) => ({ ...s, walletAddress: WALLET_ADDRESS }));
    for (const stored of [mine, [...mine].reverse()]) {
      await store.write('submissions', stored);
      const kinds = stored.map((s) => s.ticket.kind).filter((kind) => kind !== 'account-change');
      expect((await service.getPendingSubmission())?.kind).toBe(kinds[0]);
      for (const kind of ['send', 'swap', 'top-up'] as const) {
        expect(await service.getPendingSubmission(kind)).toEqual(stored.find((s) => s.ticket.kind === kind)?.ticket ?? null);
      }
    }
  });

  it('reports an interrupted send at Relay when only the wallet transfer was confirmed', async () => {
    const { service, store } = await signedInWallet();
    const first = SAMPLE_SUBMISSIONS[0]!;
    if (first.ticket.kind !== 'send') throw new Error('expected a send');
    const ticket = { ...first.ticket, relay: { memo: '123' } };
    await store.write('submissions', [{ ...first, walletAddress: WALLET_ADDRESS, ticket }]);
    vi.spyOn(chain, 'checkRecord').mockResolvedValue({ status: 'confirmed', hash: ticket.hash, ledger: 1000, feeCharged: 300n, returnValue: null });
    expect(await service.waitForSubmission(ticket)).toEqual({ status: 'failed', atRelay: true });
  });

  it('discards the accepted assets and fee balance when a Relay asset is removed', async () => {
    const { service } = await signedInWallet();
    const asset = TESTNET.assets[0]!;
    vi.spyOn(chain, 'readBalances').mockResolvedValue({
      tokens: new Map(), account: null, latestLedger: 1000,
      lines: new Map([[asset.contract, { authorized: true, balance: 0n, room: 100n, lastModified: 900 }]]),
    });
    const { record } = SAMPLE_SUBMISSIONS[0]!;
    // This test stubs transaction construction as well as submission. In jsdom
    // the Node TextEncoder produces bytes outside the SDK's Uint8Array realm.
    vi.spyOn(chain, 'changeTrustOp').mockReturnValue({} as ReturnType<typeof chain.changeTrustOp>);
    vi.spyOn(chain, 'prepareClassic').mockResolvedValue(record);
    vi.spyOn(chain, 'submitRecord').mockResolvedValue({
      record, outcome: { status: 'confirmed', hash: record.hash, ledger: 1001, feeCharged: 100n, returnValue: null },
    });
    await service.getBalances();
    expect(service.lastBalances()?.feeAssets).toHaveLength(1);
    expect(await service.changeRelayAsset(asset.contract, 'remove')).toBe('done');
    expect(service.lastBalances()).toBeNull();
  });

  it('clears the mock balance for a rename and for a passkey removal even if the fee account step stops', async () => {
    const service = new MockWalletService({ speed: 0, setup: { signedIn: true, flags: { operationStopsOnce: true } } });
    service.passkeyPrompt.autoConfirm(2);
    await service.getBalances();
    service.prepare({ kind: 'rename', passkeyId: 'pk-2', name: 'phone' });
    expect((await service.renamePasskey('pk-2', 'phone')).ok).toBe(true);
    expect(service.lastBalances()).toBeNull();
    await service.getBalances();
    service.prepare({ kind: 'remove', passkeyId: 'pk-2' });
    const removal = await service.removePasskey('pk-2');
    if (!removal.ok) throw new Error('expected a pending removal');
    expect(await removal.value.run(() => undefined)).toEqual({ ok: false, stoppedAt: 'fee-account' });
    expect(service.lastBalances()).toBeNull();
  });

  it('starts one automatic Relay return per fresh read and ignores a late response from the old RPC', async () => {
    const { service, feeAccount } = await signedInWallet();
    const asset = TESTNET.assets[0]!;
    const receipt: chain.BalanceRead = {
      tokens: new Map(), accountModified: 900, latestLedger: 1000,
      account: {
        state: 'live', liveUntilLedger: null,
        value: {
          address: feeAccount, balance: 35_000_000n, locked: 15_000_000n, spendable: 20_000_000n,
          sequence: 1n, numSubEntries: 1, sellingLiabilities: 0n, masterWeight: 1,
          thresholds: { low: 1, medium: 1, high: 1 }, signers: [], otherSignerCount: 0,
        },
      },
      lines: new Map([[asset.contract, { authorized: true, balance: 10n, room: 100n, lastModified: 900 }]]),
    };
    const read = vi.spyOn(chain, 'readBalances').mockResolvedValue(receipt);
    const move = vi.spyOn(relay, 'moveReceipts').mockResolvedValue(undefined);
    await Promise.all([service.getBalances(), service.getBalances()]);
    expect(move).toHaveBeenCalledTimes(1);
    expect(move).toHaveBeenCalledWith(expect.objectContaining({ wallet: WALLET_ADDRESS }), TESTNET.assets, receipt);

    const old = deferred<chain.BalanceRead>();
    read.mockReturnValueOnce(old.promise);
    const previous = service.getBalances();
    vi.spyOn(chain.RpcClient.prototype, 'getNetwork').mockResolvedValue({ passphrase: TESTNET.networkPassphrase, protocolVersion: 30 });
    await service.saveNetwork({ mode: 'custom', url: 'https://rpc.example.org' });
    expect(service.lastBalances()).toBeNull();
    old.finish(receipt);
    await previous;
    expect(service.lastBalances()).toBeNull();
    expect(move).toHaveBeenCalledTimes(1);
    await service.getBalances();
    expect(move).toHaveBeenCalledTimes(2);
    await service.saveNetwork({ mode: 'default' });
    expect(service.lastBalances()).toBeNull();
  });

  it('also resets the mock on sign-out, a new session and a saved endpoint', async () => {
    const service = new MockWalletService({ speed: 0, setup: { signedIn: true } });
    const first = service.getBalances();
    expect(service.getBalances()).toBe(first);
    await first;
    service.endSessionForTest();
    expect(service.lastBalances()).toBeNull();
    service.reset({ signedIn: true, balance: 100n });
    await service.getBalances();
    service.passkeyPrompt.autoConfirm(1);
    await service.signIn();
    expect(service.lastBalances()).toBeNull();
    const cached = await service.getBalances();
    await service.saveNetwork({ mode: 'custom', url: 'https://rpc.example.invalid' });
    expect(service.lastBalances()).toBe(cached);
    await service.saveNetwork({ mode: 'custom', url: 'https://rpc.example.org' });
    expect(service.lastBalances()).toBeNull();
  });
});

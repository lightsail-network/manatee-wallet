// A signed send, followed until it settles: from the wallet, through the Relay
// account, and through it with an asset it does not hold yet. What is sent, in
// which order, what is stored by then, and what each end is for the screen.

import { describe, expect, it, vi } from 'vitest';
import * as chain from '@manatee/chain';
import { PASSKEY_RULE, passkeySigns, signedInWallet, watch } from '../../../test/realWallet';
import { TESTNET } from '../../config/networks';
import { XLM_ASSET, assetInfo } from '../../lib/assets';
import { SAMPLE_ACCOUNT, WALLET_ADDRESS } from '../mock/fixtures';
import type { SendReview, SubmissionTicket } from '../types';
import type { StoredSubmission } from './storage/records';
import { SAMPLE_SUBMISSIONS } from './storage/samples';

const XLM = 10_000_000n;
const USDC = TESTNET.assets[0]!;
const DIRECT: SendReview = { to: SAMPLE_ACCOUNT, type: 'G', asset: XLM_ASSET, amount: 5n * XLM, walletAfter: 95n * XLM };
const RELAYED: SendReview = { ...DIRECT, relay: { memo: '123' } };
const RELAYED_USDC: SendReview = { ...RELAYED, asset: assetInfo(USDC) };

/** What each transaction is charged. */
const FEES: Record<string, bigint> = { 'add-relay-asset': 100n, send: 300n, 'relay-payment': 120n };

/** A signed-in wallet, on a network where every transaction is confirmed unless `answers` says otherwise. */
async function wallet() {
  const { service, open, store } = await signedInWallet({ passkeys: [PASSKEY_RULE] });
  passkeySigns(service);
  const net = {
    ledger: 1000,
    /** Whether the Relay account holds USDC. */
    holdsAsset: false,
    /** What the Relay account can spend. */
    spendable: 5n * XLM,
    /** The next answers to a transaction, by its label. */
    answers: {} as Record<string, chain.Outcome['status'][]>,
    /** The steps told to the screen and the transactions sent, by label, in order. */
    log: [] as string[],
    /** Every transaction sent, with the submission stored for it by then. */
    sent: [] as { record: chain.TxRecord; stored: StoredSubmission | undefined }[],
  };
  let made = 0;
  const transaction = (label: string): chain.TxRecord => ({ ...SAMPLE_SUBMISSIONS[0]!.record, label, hash: (made += 1).toString(16).padStart(64, '0') });

  vi.spyOn(chain.RpcClient.prototype, 'getLatestLedger').mockImplementation(async () => ({ sequence: net.ledger }) as never);
  vi.spyOn(chain, 'expectedFee').mockImplementation(async (_, resourceFee) => resourceFee);
  vi.spyOn(chain, 'inclusionFee').mockResolvedValue(100n);
  vi.spyOn(chain, 'recordFee').mockReturnValue(100n);
  vi.spyOn(chain, 'feeAccountStatus').mockReturnValue({ spendable: 5n * XLM } as chain.FeeAccountStatus);
  vi.spyOn(chain, 'readClassicAccount').mockResolvedValue({ state: 'live', liveUntilLedger: null, value: { authRequired: false } } as never);
  const read = vi.spyOn(chain, 'readBalances').mockImplementation(async () => ({
    tokens: new Map(), latestLedger: net.ledger, account: { state: 'live', liveUntilLedger: null, value: { spendable: net.spendable } },
    lines: new Map(net.holdsAsset ? [[USDC.contract, { authorized: true, balance: 0n, room: 1_000n * XLM, lastModified: 900 }]] : []),
  }) as never);
  const recorded = async () => ({ digest: crypto.getRandomValues(new Uint8Array(32)), recordedAt: net.ledger, nonce: 1n, expiresAt: net.ledger + 120, resourceFee: 200_000n, feeAccount: {} }) as unknown as chain.RecordedCall;
  vi.spyOn(chain, 'recordContractCall').mockImplementation(recorded);
  vi.spyOn(chain, 'recordFirstRelayTransfer').mockImplementation(recorded);
  const complete = vi.spyOn(chain, 'completeContractCall').mockImplementation(async (_, _unsigned, _signatures, { label }) => ({ record: transaction(label) }) as chain.PreparedCall);
  // Built by the SDK, which does not take jsdom's bytes.
  vi.spyOn(chain, 'changeTrustOp').mockReturnValue({} as ReturnType<typeof chain.changeTrustOp>);
  const pay = vi.spyOn(chain, 'paymentOp').mockReturnValue({} as ReturnType<typeof chain.paymentOp>);
  const classic = vi.spyOn(chain, 'prepareClassic').mockImplementation(async (_, { label }) => ({ ...transaction(label), sorobanData: null, authExpirationLedger: null }));
  const check = vi.spyOn(chain, 'checkRecord');
  const submit = vi.spyOn(chain, 'submitRecord').mockImplementation(async (_, record) => {
    const { hash, label } = record;
    net.log.push(label);
    net.sent.push({ record, stored: store.readNow('submissions')?.find((s) => s.record.hash === hash) });
    // Long enough for another transaction to come in between, if one could.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const status = net.answers[label]?.shift() ?? 'confirmed';
    if (status === 'confirmed' && label === 'add-relay-asset') net.holdsAsset = true;
    const outcomes: Record<chain.Outcome['status'], chain.Outcome> = {
      confirmed: { status: 'confirmed', hash, ledger: net.ledger, feeCharged: FEES[label]!, returnValue: null },
      failed: { status: 'failed', hash, ledger: net.ledger, codes: ['txFailed'], feeCharged: 100n, events: [] },
      expired: { status: 'expired', hash },
      'no-answer': { status: 'no-answer', hash, error: 'no answer yet' },
    };
    return { record, outcome: outcomes[status] };
  });

  return {
    service, store, net, read, complete, pay, classic, check, submit,
    /** Prepared and confirmed with the passkey. */
    async sign(review: SendReview): Promise<SubmissionTicket> {
      await watch(service.prepare({ kind: 'send', review }));
      const signed = await service.confirmSend(review);
      if (!signed.ok) throw new Error(`not signed: ${signed.reason}`);
      return signed.value;
    },
    follow: (ticket: SubmissionTicket) => service.waitForSubmission(ticket, (step) => net.log.push(`step ${step}`)),
    /** The person signs in again: nothing is left in memory. */
    signInAgain: () => open(WALLET_ADDRESS),
  };
}

describe('a send from the wallet', () => {
  it('is one transaction, stored until it settles, and told as no step', async () => {
    const { service, store, net, sign, follow } = await wallet();
    const ticket = await sign(DIRECT);
    net.answers['send'] = ['no-answer'];
    expect(await follow(ticket)).toEqual({ status: 'no-answer' });
    expect(await service.getPendingSubmission()).toEqual(ticket);
    expect(await follow(ticket)).toEqual({ status: 'confirmed', hash: ticket.hash, fee: 300n });
    expect(net.log).toEqual(['send', 'send']);
    expect(net.sent.map((s) => [s.record.hash, s.stored?.ticket])).toEqual([[ticket.hash, ticket], [ticket.hash, ticket]]);
    expect(store.readNow('submissions')).toBeNull();
    // Settled: known without sending it again.
    expect(await follow(ticket)).toMatchObject({ status: 'confirmed' });
    expect(net.sent).toHaveLength(2);
  });

  it.each(['failed', 'expired'] as const)('ends as the network says: %s', async (status) => {
    const { store, net, sign, follow } = await wallet();
    net.answers['send'] = [status];
    expect(await follow(await sign(DIRECT))).toEqual({ status });
    expect(store.readNow('submissions')).toBeNull();
  });

  it.each([['this one', DIRECT], ['the transfer to the Relay account', RELAYED]])('is stored again when it is rebuilt: %s', async (_, review) => {
    const { store, net, submit, sign, follow } = await wallet();
    const ticket = await sign(review);
    submit.mockImplementationOnce(async (_, record, options) => {
      const rebuilt = { ...record, hash: 'ef'.repeat(32), supersedes: [record.hash] };
      await options?.onRecord?.(rebuilt);
      return { record: rebuilt, outcome: { status: 'no-answer', hash: rebuilt.hash, error: 'no answer yet' } };
    });
    await follow(ticket);
    expect(store.readNow('submissions')).toMatchObject([{ ticket, record: { hash: 'ef'.repeat(32) } }]);
    // And sent as it was rebuilt.
    expect(await follow(ticket)).toMatchObject({ status: 'confirmed' });
    expect(net.sent[0]?.record.hash).toBe('ef'.repeat(32));
  });
});

describe('a send through the Relay account', () => {
  it('is the wallet’s transfer, then the payment, with nothing sent in between', async () => {
    const { store, net, pay, classic, sign, follow } = await wallet();
    const ticket = await sign(RELAYED);
    const other = await sign(DIRECT);
    const [relayed] = await Promise.all([follow(ticket), follow(other)]);
    expect(net.log).toEqual(['step wallet', 'send', 'step payment', 'relay-payment', 'send']);
    expect(net.sent[2]?.record.hash).toBe(other.hash);
    const payment = net.sent[1]!;
    // Followed by the ticket signed, and known by the payment's hash.
    expect(relayed).toEqual({ status: 'confirmed', hash: payment.record.hash, fee: 420n });
    expect(pay).toHaveBeenCalledWith(SAMPLE_ACCOUNT, RELAYED.amount, undefined);
    expect(classic.mock.calls[0]?.[1]).toMatchObject({ memo: '123', maxLedger: 1000 + chain.FEE_RULES.relayWait });
    // Each is stored before it is sent, the payment in the place of the transfer.
    expect(net.sent[0]?.stored).toMatchObject({ ticket, record: { label: 'send' } });
    expect(net.sent[0]?.stored?.relayFee).toBeUndefined();
    expect(payment.stored).toMatchObject({ ticket, record: { label: 'relay-payment' }, relayFee: '300' });
    expect(store.readNow('submissions')).toBeNull();
  });

  it.each(['failed', 'expired'] as const)('makes no payment when the transfer ends as %s', async (status) => {
    const { store, net, sign, follow } = await wallet();
    net.answers['send'] = [status];
    expect(await follow(await sign(RELAYED))).toEqual({ status });
    expect(net.log).toEqual(['step wallet', 'send']);
    expect(store.readNow('submissions')).toBeNull();
  });

  it('goes on from the transfer when that had no answer', async () => {
    const { service, net, sign, follow } = await wallet();
    const ticket = await sign(RELAYED);
    net.answers['send'] = ['no-answer'];
    expect(await follow(ticket)).toEqual({ status: 'no-answer' });
    expect(await service.getPendingSubmission()).toEqual(ticket);
    expect(await follow(ticket)).toMatchObject({ status: 'confirmed', fee: 420n });
    expect(net.log).toEqual(['step wallet', 'send', 'step wallet', 'send', 'step payment', 'relay-payment']);
  });

  it.each(['failed', 'expired'] as const)('leaves the money at the Relay account when the payment ends as %s', async (status) => {
    const { store, net, sign, follow } = await wallet();
    net.answers['relay-payment'] = [status];
    expect(await follow(await sign(RELAYED))).toEqual({ status: 'failed', atRelay: true });
    expect(net.log).toEqual(['step wallet', 'send', 'step payment', 'relay-payment']);
    expect(store.readNow('submissions')).toBeNull();
  });

  it('leaves the money there too when the payment cannot be made', async () => {
    const { store, net, classic, sign, follow } = await wallet();
    classic.mockRejectedValueOnce(new chain.NetworkError('offline'));
    expect(await follow(await sign(RELAYED))).toEqual({ status: 'failed', atRelay: true });
    expect(net.log).toEqual(['step wallet', 'send', 'step payment']);
    expect(store.readNow('submissions')).toBeNull();
  });

  it('sends the same payment again when that had no answer, also after signing in again', async () => {
    const { net, classic, sign, follow, signInAgain } = await wallet();
    const ticket = await sign(RELAYED);
    net.answers['relay-payment'] = ['no-answer', 'no-answer'];
    expect(await follow(ticket)).toEqual({ status: 'no-answer' });
    expect(await follow(ticket)).toEqual({ status: 'no-answer' });
    signInAgain();
    expect(await follow(ticket)).toMatchObject({ status: 'confirmed', fee: 420n });
    expect(net.log).toEqual(['step wallet', 'send', 'step payment', 'relay-payment', 'step payment', 'relay-payment', 'step payment', 'relay-payment']);
    expect(new Set(net.sent.slice(1).map((s) => s.record.hash)).size).toBe(1);
    expect(classic).toHaveBeenCalledTimes(1);
  });

  it('only looks for a transfer it no longer has the approval of, and makes no payment for it', async () => {
    const { net, check, classic, sign, follow, signInAgain } = await wallet();
    const ticket = await sign(RELAYED);
    signInAgain();
    check.mockResolvedValueOnce({ status: 'pending', hash: ticket.hash });
    expect(await follow(ticket)).toEqual({ status: 'no-answer' });
    check.mockResolvedValueOnce({ status: 'confirmed', hash: ticket.hash, ledger: 1000, feeCharged: 300n, returnValue: null });
    expect(await follow(ticket)).toEqual({ status: 'failed', atRelay: true });
    expect(net.log).toEqual(['step wallet', 'step wallet', 'step payment']);
    expect(classic).not.toHaveBeenCalled();
  });
});

describe('a send through a Relay account that does not hold the asset yet', () => {
  it('adds the asset, then goes as any other, with that fee in the total', async () => {
    const { service, store, net, complete, pay, sign, follow } = await wallet();
    const ticket = await sign(RELAYED_USDC);
    expect(ticket).toMatchObject({ addAsset: true, asset: { id: USDC.contract } });
    expect(await service.getPendingSubmission()).toEqual(ticket);
    // Signed, and neither assembled nor stored before the asset is there.
    expect(complete).not.toHaveBeenCalled();
    expect(store.readNow('submissions')).toBeNull();
    const outcome = await follow(ticket);
    expect(net.log).toEqual(['step add', 'add-relay-asset', 'step wallet', 'send', 'step payment', 'relay-payment']);
    expect(outcome).toEqual({ status: 'confirmed', hash: net.sent[2]!.record.hash, fee: 520n });
    expect(net.sent[0]?.stored).toBeUndefined();
    expect(net.sent[1]?.stored).toMatchObject({ ticket, addFee: '100' });
    expect(net.sent[2]?.stored).toMatchObject({ ticket, addFee: '100', relayFee: '300' });
    expect(pay).toHaveBeenCalledWith(SAMPLE_ACCOUNT, RELAYED.amount, USDC);
    expect(await service.getPendingSubmission()).toBeNull();
  });

  it.each(['failed', 'no-answer', 'too little for it'] as const)('fails when adding the asset does not go through: %s', async (why) => {
    const { service, store, net, complete, sign, follow } = await wallet();
    const ticket = await sign(RELAYED_USDC);
    if (why === 'too little for it') net.spendable = 0n;
    else net.answers['add-relay-asset'] = [why];
    expect(await follow(ticket)).toEqual({ status: 'failed' });
    expect(net.log).toEqual(['step add', ...(why === 'too little for it' ? [] : ['add-relay-asset'])]);
    expect(complete).not.toHaveBeenCalled();
    expect(store.readNow('submissions')).toBeNull();
    expect(await service.getPendingSubmission()).toBeNull();
    // Settled, and the same send can be prepared again.
    expect(await follow(ticket)).toEqual({ status: 'failed' });
    expect((await watch(service.prepare({ kind: 'send', review: RELAYED_USDC }))).state()).toBe('ready');
  });

  it('has no answer while the network is not reached to add the asset, and goes on without the passkey', async () => {
    const { service, net, read, sign, follow } = await wallet();
    const ticket = await sign(RELAYED_USDC);
    read.mockRejectedValueOnce(new chain.NetworkError('offline'));
    expect(await follow(ticket)).toEqual({ status: 'no-answer' });
    expect(await service.getPendingSubmission()).toEqual(ticket);
    expect(await follow(ticket)).toMatchObject({ status: 'confirmed', fee: 520n });
    expect(net.log).toEqual(['step add', 'step add', 'add-relay-asset', 'step wallet', 'send', 'step payment', 'relay-payment']);
  });

  it('has no answer when the transfer’s fee comes out too high', async () => {
    const { service, store, net, complete, sign, follow } = await wallet();
    const ticket = await sign(RELAYED_USDC);
    complete.mockRejectedValueOnce(new chain.FeeTooHighError(12_500_000n, 10_200_000n));
    expect(await follow(ticket)).toEqual({ status: 'no-answer' });
    expect(net.log).toEqual(['step add', 'add-relay-asset', 'step wallet']);
    expect(store.readNow('submissions')).toBeNull();
    expect(await service.getPendingSubmission()).toEqual(ticket);
    // The same send can be prepared meanwhile.
    expect((await watch(service.prepare({ kind: 'send', review: RELAYED_USDC }))).state()).toBe('ready');
    // Followed again: the asset is there, and its fee is not in the total.
    expect(await follow(ticket)).toMatchObject({ status: 'confirmed', fee: 420n });
    expect(net.log.slice(3)).toEqual(['step add', 'step wallet', 'send', 'step payment', 'relay-payment']);
    // What was signed, under the limit of the fee shown: 1 XLM over 0.03.
    const [first, again] = complete.mock.calls;
    expect(again?.[1]).toBe(first?.[1]);
    expect([first?.[3].maxFee, again?.[3].maxFee]).toEqual([10_300_000n, 10_300_000n]);
  });

  it('expires with its authorisation, before the asset is added or after', async () => {
    const { service, net, complete, sign, follow } = await wallet();
    const late = await sign(RELAYED_USDC);
    net.ledger = late.authExpiresAtLedger - 2;
    expect(await follow(late)).toEqual({ status: 'expired' });
    expect(net.log).toEqual(['step add']);
    expect(await service.getPendingSubmission()).toBeNull();

    const later = await sign({ ...RELAYED_USDC, amount: XLM });
    complete.mockRejectedValueOnce(new chain.AuthorizationExpiredError(later.authExpiresAtLedger));
    expect(await follow(later)).toEqual({ status: 'expired' });
    expect(net.log.slice(1)).toEqual(['step add', 'add-relay-asset', 'step wallet']);
    expect(await service.getPendingSubmission()).toBeNull();
  });

  it('is forgotten with the session that signed it', async () => {
    const { service, net, sign, follow, signInAgain } = await wallet();
    const ticket = await sign(RELAYED_USDC);
    signInAgain();
    expect(await service.getPendingSubmission()).toBeNull();
    expect(await follow(ticket)).toEqual({ status: 'expired' });
    expect(net.log).toEqual([]);
  });
});

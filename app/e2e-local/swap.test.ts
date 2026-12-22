// A swap through the wallet service on Stellar's testnet, the way the screens
// make it: quoted, prepared, one passkey confirmation, and what the outcome
// says arrived is what the wallet's balance gained. Testnet only
// (npm run test:e2e:testnet): a local network has no swaps. The pools there
// hold little and their prices mean nothing, so a quote is tried for less
// and less until one can be had.

import { TESTNET } from '../src/config/networks';
import { NATIVE } from '../src/lib/assets';
import type { SwapOffer, SwapOrder } from '../src/wallet/types';
import { createDeviceStore } from '../src/wallet/real/storage/DeviceStore';
import { minimumReceived, nonceAlreadyUsed, recordAuthorizations } from '@manatee/chain';
import { describe, expect, it, vi } from 'vitest';
import { CountingPasskeys, Device, Exchange, XLM, cfg, network, onTestnet, typedBack } from './kit';

const USDC = TESTNET.assets.find((a) => a.code === 'USDC')!;
const device = new Device(new CountingPasskeys('swap'));
let exchange: Exchange;

const usdcOf = (balances: { assets: { id: string; balance: bigint }[] }) => balances.assets.find((a) => a.id === USDC.contract)?.balance ?? 0n;

async function offerFor(amounts: readonly bigint[]): Promise<SwapOffer> {
  for (const amountIn of amounts) {
    const quote = await device.service.quoteSwap({ from: NATIVE, to: USDC.contract, amountIn });
    if (quote.ok) return quote.offer;
    console.log(`${amountIn} stroops cannot be swapped now: ${quote.reason}`);
  }
  throw new Error('no amount can be swapped on testnet now');
}

/** The order the review makes of an offer. */
const orderOf = ({ from, to, amountIn, amountOut, path }: SwapOffer): SwapOrder => ({ from, to, amountIn, minOut: minimumReceived(amountOut, device.service.swapMargin()), path });

describe.skipIf(!onTestnet)('a swap on testnet', () => {
  it('needs the network file to list the app’s testnet USDC', () => {
    expect(network.assets.map((a) => a.contract)).toContain(USDC.contract);
    expect(device.service.canSwap).toBe(true);
  });

  it('starts from a new wallet with some XLM', async () => {
    exchange = await Exchange.open();
    expect(await device.tap((s) => s.createPasskey())).toEqual({ ok: true });
    expect(await device.service.confirmNewPasskey()).toEqual({ ok: true });
    expect(await device.service.checkRecoveryCode(await typedBack(device.service, await device.service.getRecoveryCode()))).toEqual({ ok: true });
    expect(await device.service.getActivation()).toMatchObject({ state: 'waiting', minimum: TESTNET.amounts.activationMinimum });
    // As the button on the activation screen does.
    expect(await device.service.getTestXlm()).toEqual({ ok: true });
    const arrived = await device.service.getActivation();
    if (arrived.state !== 'arrived') throw new Error('the test XLM did not arrive');
    const sent = vi.spyOn(cfg.rpc.constructor.prototype as typeof cfg.rpc, 'sendTransaction');
    expect(await device.service.runSetup(() => undefined)).toEqual({ ok: true });
    const hashes = new Set((await Promise.all(sent.mock.results.map((r) => r.value as Promise<{ hash: string }>))).map((r) => r.hash));
    sent.mockRestore();
    const balances = await device.service.getBalances();
    expect(balances.wallet).toBeGreaterThan(10n * XLM);
    console.log(`created with ${arrived.received}: ${arrived.received - balances.wallet - balances.fee - balances.feeLocked} in fees, ${arrived.intoWallet} expected in the wallet, ${balances.wallet} there; ${[...hashes].join(', ')}`);
    expect(balances.fee).toBeGreaterThanOrEqual(TESTNET.feeRules.keepSpendable);
    expect(balances.feeState).toBe('ok');
    expect(usdcOf(balances)).toBe(0n);
  });

  it('brings what its outcome says, for one confirmation', async () => {
    const { service } = device;
    const before = await service.getBalances();
    const offer = await offerFor([5n * XLM, XLM, XLM / 10n]);
    const order = orderOf(offer);
    const { amountIn, minOut, path } = order;
    console.log(`quote: ${amountIn} stroops for ${offer.amountOut} of USDC's, at least ${minOut}, about ${offer.feeEstimate} in fees, impact ${await service.getPriceImpact(offer)}`);
    const ceremonies = device.passkeys.ceremonies;
    const signed = await device.confirm({ kind: 'swap', order }, (s) => s.confirmSwap(order));
    if (!signed.ok) throw new Error(`the swap was not signed: ${signed.reason}`);
    expect(device.passkeys.ceremonies - ceremonies).toBe(1);
    expect(signed.value).toMatchObject({ kind: 'swap', venue: path.venue, from: { code: 'XLM' }, to: { id: USDC.contract, code: 'USDC' }, amountIn: amountIn.toString() });
    expect(await service.getPendingSubmission()).toEqual(signed.value);

    const outcome = await service.waitForSubmission(signed.value);
    console.log('outcome:', outcome);
    if (outcome.status !== 'confirmed' || outcome.received === undefined) throw new Error('not confirmed, or without what arrived');
    // Recorded in the first of its 24 ledgers.
    if (signed.value.kind !== 'swap') throw new Error('not a swap');
    const recorded = signed.value.authExpiresAtLedger - 24;
    const { ledger } = await cfg.rpc.getTransaction(outcome.hash);
    console.log(`recorded at ledger ${recorded}, included in ${ledger}`);
    expect(ledger).toBeLessThan(recorded + 24);
    const after = await service.getBalances();
    expect(outcome.received).toBeGreaterThanOrEqual(minOut);
    expect(usdcOf(after) - usdcOf(before)).toBe(outcome.received);
    expect(before.wallet - after.wallet).toBe(amountIn);
    expect(before.fee - after.fee).toBe(outcome.fee);
    // The estimate is what the review shows: near the truth, and not under it.
    expect(offer.feeEstimate).toBeGreaterThanOrEqual(outcome.fee);
    expect(await service.getPendingSubmission()).toBeNull();
  });

  it('signed twice, goes through once: the second takes over the nonce of the first, which the network then refuses', async () => {
    const { service } = device;
    const store = createDeviceStore(device.backend, 'local');
    const before = await service.getBalances();
    /** Signed through the service, as the screens do, and stored; not sent. */
    const sign = async (amounts: readonly bigint[]) => {
      const offer = await offerFor(amounts);
      const order = orderOf(offer);
      const signed = await device.confirm({ kind: 'swap', order }, (s) => s.confirmSwap(order));
      if (!signed.ok) throw new Error(`the swap was not signed: ${signed.reason}`);
      const record = (await store.read('submissions'))?.find((s) => s.ticket.hash === signed.value.hash)?.record;
      const authorization = record && recordAuthorizations(record)[0];
      if (!record || !authorization) throw new Error('no signed swap in the store');
      expect(await store.read('signedSwaps')).toEqual([{ walletAddress: authorization.account, nonce: authorization.nonce.toString(), expirationLedger: authorization.expirationLedger }]);
      return { ticket: signed.value, record, authorization, amountIn: order.amountIn };
    };
    const first = await sign([2n * XLM, XLM / 5n]);
    const second = await sign([3n * XLM, XLM / 3n]);
    console.log('first:', first.record.hash, first.authorization, 'second:', second.record.hash, second.authorization);
    expect(second.authorization.nonce).toBe(first.authorization.nonce);
    expect(second.authorization.expirationLedger).toBeGreaterThanOrEqual(first.authorization.expirationLedger);

    const landed = await service.waitForSubmission(second.ticket);
    console.log('second landed:', landed, 'in', (await cfg.rpc.getTransaction(second.record.hash)).ledger);
    if (landed.status !== 'confirmed' || landed.received === undefined) throw new Error('the second was not confirmed');
    // Its nonce is used up: nothing for the next one to take over.
    expect(await store.read('signedSwaps')).toBeNull();

    // As it was stored: the Relay account's sequence number has moved on.
    console.log('first, as stored:', (await cfg.rpc.sendTransaction(first.record.envelope)).status);
    // As anyone could send what the passkey signed, while it is still valid.
    expect((await cfg.rpc.getLatestLedger()).sequence).toBeLessThan(first.authorization.expirationLedger - 3);
    const refused = await exchange.resend(first.record);
    console.log('first, sent by another account:', refused.status, refused.hash, 'ledger' in refused ? refused.ledger : null, 'codes' in refused ? refused.codes : null);
    if (refused.status !== 'failed') throw new Error(`the first ended as ${refused.status}`);
    expect(refused.ledger).not.toBeNull();
    expect(nonceAlreadyUsed(refused)).toBe(true);

    const after = await service.getBalances();
    console.log(`XLM ${before.wallet} -> ${after.wallet}, USDC ${usdcOf(before)} -> ${usdcOf(after)}`);
    expect(before.wallet - after.wallet).toBe(second.amountIn);
    expect(usdcOf(after) - usdcOf(before)).toBe(landed.received);
    expect(before.fee - after.fee).toBe(landed.fee);
  });
});

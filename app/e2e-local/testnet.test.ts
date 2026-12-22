// A new wallet on Stellar's testnet with the app's own amounts and fee limits
// for it, funded as the button on the activation screen does, and one send.
// Testnet only (npm run test:e2e:testnet). It says what each cost: rent there
// goes up and down with what the network stores.

import { readTokenBalance } from '@manatee/chain';
import { TESTNET } from '../src/config/networks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CountingPasskeys, Device, Exchange, XLM, cfg, network, onTestnet, typedBack } from './kit';

const device = new Device(new CountingPasskeys('testnet'));

afterEach(() => void vi.restoreAllMocks());

/** The hashes of what `work` submits. */
async function submitted(work: () => Promise<void>): Promise<string[]> {
  const sent = vi.spyOn(cfg.rpc.constructor.prototype as typeof cfg.rpc, 'sendTransaction');
  await work();
  return [...new Set((await Promise.all(sent.mock.results.map((r) => r.value as Promise<{ hash: string }>))).map((r) => r.hash))];
}

describe.skipIf(!onTestnet)('a new wallet at testnet’s prices', () => {
  it('goes by the amounts the app has for testnet', () => {
    expect([network.amounts, network.feeLimits, network.feeRules]).toEqual([TESTNET.amounts, TESTNET.feeLimits, TESTNET.feeRules]);
  });

  it('is created from the faucet’s XLM, and its fee account keeps what it should', async () => {
    const { service } = device;
    expect(await device.tap((s) => s.createPasskey())).toEqual({ ok: true });
    expect(await service.confirmNewPasskey()).toEqual({ ok: true });
    expect(await service.checkRecoveryCode(await typedBack(service, await service.getRecoveryCode()))).toEqual({ ok: true });
    expect(await service.getActivation()).toMatchObject({ state: 'waiting', minimum: TESTNET.amounts.activationMinimum });
    expect(await service.getTestXlm()).toEqual({ ok: true });
    const arrived = await service.getActivation();
    if (arrived.state !== 'arrived') throw new Error('the test XLM did not arrive');
    const hashes = await submitted(async () => expect(await service.runSetup(() => undefined)).toEqual({ ok: true }));
    const balances = await service.getBalances();
    const cost = arrived.received - balances.wallet - balances.fee - balances.feeLocked;
    console.log(`created for ${cost} stroops in fees: ${hashes.join(', ')}`);
    expect(balances.wallet).toBeGreaterThan(0n);
    expect(balances.fee).toBeGreaterThanOrEqual(TESTNET.feeRules.keepSpendable);
    expect(balances.feeState).toBe('ok');
  });

  it('sends XLM to a contract that holds none yet', async () => {
    const { service } = device;
    // Another wallet's address nobody has used: the send creates its balance, which is what costs.
    const to = 'CDLZPFT7V4SEH2KVJ72CEUVW75EFR6ED2LMRUL7JZTEKGR4KXPLH4XWA';
    const held = await readTokenBalance(cfg, cfg.nativeToken, to);
    const prepared = await service.prepareSend({ to, amount: '5' });
    if (!prepared.ok) throw new Error(`the send does not check out: ${JSON.stringify(prepared.errors)}`);
    const signed = await device.confirm({ kind: 'send', review: prepared.review }, (s) => s.confirmSend(prepared.review));
    if (!signed.ok) throw new Error(`the send was not signed: ${signed.reason}`);
    const outcome = await service.waitForSubmission(signed.value);
    console.log('sent:', outcome, `(shown as about ${prepared.review.feeEstimate}); held before: ${held}`);
    expect(outcome.status).toBe('confirmed');
    expect(await readTokenBalance(cfg, cfg.nativeToken, to)).toBe(held + 5n * XLM);
  });

  it('sends XLM to a G account', async () => {
    const { service } = device;
    const exchange = await Exchange.open();
    const prepared = await service.prepareSend({ to: exchange.address, amount: '5' });
    if (!prepared.ok) throw new Error(`the send does not check out: ${JSON.stringify(prepared.errors)}`);
    const signed = await device.confirm({ kind: 'send', review: prepared.review }, (s) => s.confirmSend(prepared.review));
    if (!signed.ok) throw new Error(`the send was not signed: ${signed.reason}`);
    const outcome = await service.waitForSubmission(signed.value);
    console.log('sent:', outcome);
    expect(outcome.status).toBe('confirmed');
  });
});

// The local network's test asset (TEST) through the wallet service, the way
// the screens use it: received at the wallet's address, shown with the
// balances (read in one request), sent to a contract and to a G account with
// a trustline, and refused, before the passkey is asked for, for a G account
// without one.

import { changeTrustOp, prepareClassic, prepareContractCall, readTokenBalance, softwareFeePayer, transferCall } from '@manatee/chain';
import { ed25519KeyPairFromSeed, encodeAccountAddress, muxAddress, secureRandomBytes } from '@manatee/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import localNetworkFile from 'virtual:manatee-local-network';
import type { SendReview } from '../src/wallet/types';
import { testAssetOf, type TestAssetFile } from './testAsset';
import { confirm, CountingPasskeys, Device, Exchange, XLM, cfg, network, newAccountAddress, typedBack } from './kit';

const [TEST] = network.assets;
if (!TEST) throw new Error('app/local-network.json has no test asset: run contracts/scripts/local-network.sh deploy');
const issuer = testAssetOf(localNetworkFile as TestAssetFile);
const issuerPayer = softwareFeePayer(issuer.issuer, issuer.issuerSeed);

let exchange: Exchange;
const device = new Device(new CountingPasskeys('assets'));
let wallet = '';
const methods: string[] = [];
const realFetch = globalThis.fetch;

beforeAll(async () => {
  exchange = await Exchange.open();
  // The RPC methods the wallet calls, to count its balance reads.
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    if (typeof init?.body === 'string') methods.push((JSON.parse(init.body) as { method: string }).method);
    return realFetch(input, init);
  });
});

afterAll(() => {
  vi.restoreAllMocks();
});

/** A G account the exchange creates, with a trustline for TEST when asked. */
async function classicAccount(trustline: boolean): Promise<string> {
  const seed = secureRandomBytes(32);
  const address = encodeAccountAddress(ed25519KeyPairFromSeed(seed).publicKey);
  await exchange.pay(address, 5n * XLM, true);
  if (trustline) {
    const payer = softwareFeePayer(address, seed);
    await confirm(await prepareClassic(cfg, { feePayer: payer, operations: [changeTrustOp(TEST!)], label: 'trustline' }), payer);
  }
  return address;
}

async function review(to: string, amount: string): Promise<SendReview> {
  const prepared = await device.service.prepareSend({ to, amount, asset: TEST!.contract });
  if (!prepared.ok) throw new Error(`send does not check out: ${JSON.stringify(prepared.errors)}`);
  return prepared.review;
}

async function send(to: string, amount: string): Promise<void> {
  const r = await review(to, amount);
  expect(await device.service.checkSend(r)).toEqual({ ok: true });
  const before = device.passkeys.ceremonies;
  const signed = await device.confirm({ kind: 'send', review: r }, (service) => service.confirmSend(r));
  if (!signed.ok) throw new Error('send was not signed');
  expect(device.passkeys.ceremonies - before).toBe(1);
  expect(signed.value).toMatchObject({ kind: 'send', asset: { id: TEST!.contract, code: 'TEST' } });
  const outcome = await device.service.waitForSubmission(signed.value);
  expect(outcome.status).toBe('confirmed');
}

describe('a listed asset in the wallet', () => {
  it('is listed for this network: XLM first, then TEST', () => {
    expect(device.service.listedAssets().map((a) => a.code)).toEqual(['XLM', 'TEST']);
  });

  it('arrives at the wallet address and shows with the balances, read in one request', async () => {
    expect(await device.tap((s) => s.createPasskey())).toEqual({ ok: true });
    expect(await device.service.confirmNewPasskey()).toEqual({ ok: true });
    const words = await device.service.getRecoveryCode();
    expect(await device.service.checkRecoveryCode(await typedBack(device.service, words))).toEqual({ ok: true });
    const { feeAccount } = await device.service.getActivation();
    await exchange.pay(feeAccount, 20n * XLM, true);
    await device.service.getActivation();
    expect(await device.service.runSetup(() => undefined)).toEqual({ ok: true });
    wallet = (await device.service.getSession())?.address ?? '';

    expect((await device.service.getBalances()).assets).toEqual([]);
    // The issuer pays the wallet's C address (a transfer from the issuer mints).
    await confirm((await prepareContractCall(cfg, { feePayer: issuerPayer, call: transferCall(TEST.contract, issuer.issuer, wallet, 100n * XLM), label: 'mint' })).record, issuerPayer);

    methods.length = 0;
    const balances = await device.service.getBalances();
    expect(methods.filter((m) => m === 'getLedgerEntries')).toHaveLength(1);
    expect(methods.filter((m) => m === 'simulateTransaction')).toHaveLength(0);
    expect(balances.assets).toEqual([{ id: TEST.contract, code: 'TEST', domain: 'localhost', icon: null, balance: 100n * XLM }]);
    expect(balances.wallet).toBe(await readTokenBalance(cfg, cfg.nativeToken, wallet));
  });

  it('goes to a contract', async () => {
    // Any contract can hold it (the token contract keeps the balance): here the recovery index.
    const to = cfg.contracts.recoveryIndex;
    const before = await readTokenBalance(cfg, TEST.contract, to);
    await send(to, '10');
    expect(await readTokenBalance(cfg, TEST.contract, to)).toBe(before + 10n * XLM);
    expect((await device.service.getBalances()).assets[0]?.balance).toBe(90n * XLM);
  });

  it('goes to a G account with a trustline, and to an M address over one', async () => {
    const to = await classicAccount(true);
    await send(to, '25');
    expect(await readTokenBalance(cfg, TEST.contract, to)).toBe(25n * XLM);
    await send(muxAddress(to, 4417229n), '5');
    expect(await readTokenBalance(cfg, TEST.contract, to)).toBe(30n * XLM);
  });

  it('is refused for a G account without one, or an M address over it, before the passkey is asked for', async () => {
    const to = await classicAccount(false);
    const before = device.passkeys.ceremonies;
    expect(await device.service.prepareSend({ to, amount: '5', asset: TEST.contract })).toEqual({ ok: false, errors: [{ field: 'to', reason: 'cannot-receive' }] });
    expect(await device.service.prepareSend({ to: muxAddress(to, 1n), amount: '5', asset: TEST.contract })).toEqual({ ok: false, errors: [{ field: 'to', reason: 'cannot-receive' }] });
    // And for one that does not exist at all.
    expect(await device.service.prepareSend({ to: newAccountAddress(), amount: '5', asset: TEST.contract })).toMatchObject({ ok: false });
    expect(device.passkeys.ceremonies).toBe(before);
    expect((await device.service.getBalances()).assets[0]?.balance).toBe(60n * XLM);
  });
});

// The local network's test asset (TEST) through the wallet service, the way
// the screens use it: received at the wallet's address, shown with the
// balances (read in one request), sent to a contract and to a G account with
// a trustline, and refused, before the passkey is asked for, for a G account
// without one.

import { BASE_RESERVE, FEE_RULES, changeTrustOp, readClassicAccount, prepareClassic, prepareContractCall, readTokenBalance, softwareFeePayer, transferCall } from '@manatee/chain';
import { ed25519KeyPairFromSeed, encodeAccountAddress, muxAddress, secureRandomBytes } from '@manatee/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import localNetworkFile from 'virtual:manatee-local-network';
import type { SendReview } from '../src/wallet/types';
import { testAssetOf, type TestAssetFile } from './testAsset';
import { confirm, CountingPasskeys, Device, Exchange, XLM, cfg, network, newAccountAddress, sleep, typedBack } from './kit';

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
async function classicAccount(trustline: boolean, seed = secureRandomBytes(32)): Promise<string> {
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

  it('adds TEST after the one confirmation, then relays it to an M address with a text memo', async () => {
    const recipient = await classicAccount(true);
    const before = await device.service.getBalances();
    const calls = device.passkeys.ceremonies;
    const p = await device.service.prepareSend({ to: muxAddress(recipient, 35n), amount: '4', asset: TEST.contract, relay: { memo: 'Order 132' } });
    if (!p.ok) throw new Error('invalid send');
    const action = { kind: 'send' as const, review: p.review };
    const signed = await device.confirm(action, (s) => s.confirmSend(p.review));
    if (!signed.ok) throw new Error('no ticket');
    expect((await device.service.getBalances()).feeAssets).toHaveLength(0);
    const steps: string[] = [];
    const out = await device.service.waitForSubmission(signed.value, (step) => steps.push(step));
    expect(steps).toEqual(['add', 'wallet', 'payment']);
    expect(out.status).toBe('confirmed');
    if (out.status !== 'confirmed') return;
    expect(await device.service.waitForSubmission(signed.value)).toEqual(out);
    const after = await device.service.getBalances();
    expect(after.feeLocked - before.feeLocked).toBe(BASE_RESERVE);
    expect(after.fee).toBe(before.fee - BASE_RESERVE - out.fee);
    expect(after.feeAssets).toMatchObject([{ code: 'TEST', balance: 0n }]);
    expect(await readTokenBalance(cfg, TEST.contract, recipient)).toBe(4n * XLM);
    expect(device.passkeys.ceremonies - calls).toBe(1);
  });

  it('keeps a failed payment at the relay until the quiet period ends, without sending twice', async () => {
    const { service } = device;
    const seed = secureRandomBytes(32);
    const recipient = await classicAccount(true, seed);
    const payer = softwareFeePayer(recipient, seed);
    const before = await service.getBalances();
    const p = await service.prepareSend({ to: recipient, amount: '2', asset: TEST.contract, relay: { memo: '' } });
    if (!p.ok) throw new Error('invalid send');
    const signed = await device.confirm({ kind: 'send', review: p.review }, (s) => s.confirmSend(p.review));
    if (!signed.ok) throw new Error('no ticket');
    // The receiving account stops taking TEST after the checks, before the classic payment.
    await confirm(await prepareClassic(cfg, { feePayer: payer, operations: [changeTrustOp(TEST, 0n)], label: 'remove' }), payer);
    const steps: string[] = [];
    const result = await service.waitForSubmission(signed.value, (step) => steps.push(step));
    expect(result).toEqual({ status: 'failed', atRelay: true });
    expect(steps).toEqual(['wallet', 'payment']);
    expect(await service.waitForSubmission(signed.value)).toEqual(result);
    const stuck = await service.getBalances();
    expect(stuck.assets[0]?.balance).toBe(before.assets[0]!.balance - 2n * XLM);
    expect(stuck.feeAssets[0]?.balance).toBe(2n * XLM);
    const session = await service.getSession();
    if (!session) throw new Error('no session');
    // A second incoming asset is moved in the same pass, with a fresh sequence.
    await exchange.pay(session.feeAccount, 2n * XLM, false);
    const latest = (await cfg.rpc.getLatestLedger()).sequence;
    while ((await cfg.rpc.getLatestLedger()).sequence < latest + FEE_RULES.relayWait) await sleep(1000);
    for (let i = 0; i < 20 && (await service.getBalances()).incoming !== null; i++) await sleep(1000);
    const after = await service.getBalances();
    expect(after.assets).toEqual(before.assets);
    expect(after.feeAssets[0]?.balance).toBe(0n);
    expect(after.wallet).toBeGreaterThan(before.wallet);
    expect(after.incoming).toBeNull();
  });

  it('moves a received balance before removal, releases 0.5 XLM, then adds it again without prompting', async () => {
    const service = device.service;
    const calls = device.passkeys.ceremonies;
    const session = await service.getSession();
    if (!session) throw new Error('no session');
    const start = await service.getBalances();
    await confirm((await prepareContractCall(cfg, { feePayer: issuerPayer, call: transferCall(TEST.contract, issuer.issuer, session.feeAccount, 12n * XLM), label: 'deposit' })).record, issuerPayer);
    const steps: string[] = [];
    expect(await service.changeRelayAsset(TEST.contract, 'remove', (step) => steps.push(step))).toBe('done');
    expect(steps).toEqual(['move', 'remove']);
    const after = await service.getBalances();
    expect(after.feeAssets).toEqual([]);
    expect(after.feeLocked).toBe(start.feeLocked - BASE_RESERVE);
    expect(after.assets[0]?.balance).toBe(start.assets[0]!.balance + 12n * XLM);
    expect(await service.changeRelayAsset(TEST.contract, 'add')).toBe('done');
    expect(await service.changeRelayAsset(TEST.contract, 'add')).toBe('done');
    expect(await service.changeRelayAsset('native', 'remove')).toBe('stopped');
    expect(device.passkeys.ceremonies).toBe(calls);
  });

  it('keeps what the person chose, on every device, and frees 0.5 XLM when it goes back to 2', async () => {
    const service = device.service;
    const calls = device.passkeys.ceremonies;
    const session = await service.getSession();
    if (!session) throw new Error('no session');
    const start = await service.getBalances();
    expect(start.feeTarget).toBe(2n * XLM);
    expect(await service.changeFeeTarget(10n * XLM)).toBe('done');
    const raised = await service.getBalances();
    expect([raised.feeTarget, raised.feeLocked]).toEqual([10n * XLM, start.feeLocked + BASE_RESERVE]);
    expect(await readClassicAccount(cfg, session.feeAccount)).toMatchObject({ value: { keepSpendable: 10n * XLM } });
    expect((await service.getTopUpQuote(null)).feeAfter).toBe(10n * XLM);
    // 5 XLM more would be excess by the default, and is not by the choice.
    await exchange.pay(session.feeAccount, 5n * XLM, false);
    expect((await service.getBalances()).incoming).toBeNull();
    expect(await service.changeFeeTarget(5n * XLM)).toBe('done');
    expect((await service.getBalances()).feeLocked).toBe(raised.feeLocked);
    expect(await service.changeFeeTarget(2n * XLM)).toBe('done');
    expect(await service.changeFeeTarget(2n * XLM)).toBe('done');
    const back = await service.getBalances();
    expect([back.feeTarget, back.feeLocked]).toEqual([2n * XLM, start.feeLocked]);
    expect(back.incoming).not.toBeNull();
    expect(device.passkeys.ceremonies).toBe(calls);
  });

  it('waits for 24 quiet ledgers, including an issued payment that only touches its own line', async () => {
    const service = device.service;
    const session = await service.getSession();
    if (!session) throw new Error('no session');
    const calls = device.passkeys.ceremonies;
    const before = await service.getBalances();
    const wait = async (ledger: number) => {
      while ((await cfg.rpc.getLatestLedger()).sequence < ledger) await sleep(1000);
    };
    await wait((await cfg.rpc.getLatestLedger()).sequence + FEE_RULES.relayWait);
    const source = await readClassicAccount(cfg, session.feeAccount);
    await confirm((await prepareContractCall(cfg, { feePayer: issuerPayer, call: transferCall(TEST.contract, issuer.issuer, session.feeAccount, 3n * XLM), label: 'deposit' })).record, issuerPayer);
    const ledger = (await cfg.rpc.getLatestLedger()).sequence;
    expect((await service.getBalances()).feeAssets[0]?.balance).toBe(3n * XLM);
    await sleep(3000);
    expect(await readClassicAccount(cfg, session.feeAccount)).toEqual(source);
    expect((await service.getBalances()).feeAssets[0]?.balance).toBe(3n * XLM);
    await wait(ledger + FEE_RULES.relayWait);
    for (let i = 0; i < 20 && (await service.getBalances()).feeAssets[0]?.balance !== 0n; i++) await sleep(1000);
    expect((await service.getBalances()).assets[0]?.balance).toBe(before.assets[0]!.balance + 3n * XLM);
    const steps: string[] = [];
    expect(await service.changeRelayAsset(TEST.contract, 'remove', (step) => steps.push(step))).toBe('done');
    expect(steps).toEqual(['remove']);
    expect(device.passkeys.ceremonies).toBe(calls);
  });
});

// The real wallet service on a network where idle entries are archived
// within seconds (contracts/scripts/archive-network.sh): a wallet left alone
// until its account instance is archived still signs in and sends; the send
// restores what is archived, paid by the fee account. A fee account too low
// for that is caught before the passkey is asked for.

import { paymentOp, prepareClassic, readContract, readWalletAccount, softwareFeePayer } from '@manatee/chain';
import { deriveRecoveryKeys, recoveryCodeToSeed64 } from '@manatee/core';
import { beforeAll, describe, expect, it } from 'vitest';
import type { WalletSession } from '../src/wallet/types';
import { confirm, CountingPasskeys, Device, Exchange, XLM, cfg, network, sleep, taps, typedBack } from '../e2e-local/kit';

let exchange: Exchange;
const passkeys = new CountingPasskeys('archive');
const phone = new Device(passkeys);
let session: WalletSession;

beforeAll(async () => {
  if (!network.rpcUrl.includes(':8131')) throw new Error(`expected the archive network, got ${network.rpcUrl}`);
  exchange = await Exchange.open();
});

/** A wallet created and set up on `device`, with its recovery code words. */
async function newWallet(device: Device): Promise<{ session: WalletSession; words: readonly string[] }> {
  expect(await device.tap((s) => s.createPasskey())).toEqual({ ok: true });
  expect(await device.service.confirmNewPasskey()).toEqual({ ok: true });
  const code = await device.service.getRecoveryCode();
  expect(await device.service.checkRecoveryCode(await typedBack(device.service, code))).toEqual({ ok: true });
  const { feeAccount } = await device.service.getActivation();
  await exchange.pay(feeAccount, 30n * XLM, true);
  await device.service.getActivation();
  expect(await device.service.runSetup(() => undefined)).toEqual({ ok: true });
  const s = await device.service.getSession();
  if (!s) throw new Error('not signed in');
  return { session: s, words: code };
}

async function untilArchived(address: string): Promise<void> {
  for (let i = 0; ; i += 1) {
    const [instance, account] = await Promise.all([readContract(cfg, address), readWalletAccount(cfg, address)]);
    if (instance.state === 'archived' && account.state === 'archived') return;
    if (i > 90) throw new Error('the wallet did not become archived');
    await sleep(2000);
  }
}

describe('a wallet left idle until the network archives it', () => {
  it('is created and set up', async () => {
    ({ session } = await newWallet(phone));
  });

  it('reads as usable once archived, signs in on another device, and sends, restoring what is archived', async () => {
    await untilArchived(session.address);

    const laptop = new Device(passkeys);
    expect(await laptop.tap((s) => s.signIn())).toEqual({ kind: 'signed-in', passkeyName: 'manatee#01' });
    expect((await laptop.service.listRules()).map((r) => r.name)).toEqual(['manatee#01']);
    const before = await laptop.service.getBalances();

    const prepared = await laptop.service.prepareSend({ to: exchange.address, amount: '2' });
    if (!prepared.ok) throw new Error('send does not check out');
    const review = prepared.review;
    expect(await laptop.service.checkSend(review)).toEqual({ ok: true });
    const signed = await laptop.confirm({ kind: 'send', review }, (s) => s.confirmSend(review));
    if (!signed.ok) throw new Error('not signed');
    const outcome = await laptop.service.waitForSubmission(signed.value);
    if (outcome.status !== 'confirmed') throw new Error(`send: ${outcome.status}`);
    expect((await laptop.service.getBalances()).wallet).toBe(before.wallet - 2n * XLM);
    // The fee account paid for the restore too.
    expect(outcome.fee).toBeGreaterThan(0n);
    console.log(`first send of an archived wallet: fee ${outcome.fee} stroops`);
    expect((await readContract(cfg, session.address)).state).toBe('live');
  });

  it('offers the top-up first when the fee account cannot pay for the restore', async () => {
    // Another wallet, its fee account nearly emptied by the recovery code's backup signer, left idle.
    const owner = new CountingPasskeys('archive, low fee');
    const first = new Device(owner);
    const idle = await newWallet(first);
    const backup = deriveRecoveryKeys(recoveryCodeToSeed64(idle.words.join(' '))).backupFeeSigner;
    const payer = softwareFeePayer(idle.session.feeAccount, backup.secretKey);
    const balances = await first.service.getBalances();
    await confirm(await prepareClassic(cfg, { feePayer: payer, operations: [paymentOp(exchange.address, balances.fee - 20_000n)], label: 'drain' }), payer);
    await untilArchived(idle.session.address);

    const device = new Device(owner);
    expect(await device.tap((s) => s.signIn())).toMatchObject({ kind: 'signed-in' });
    const prepared = await device.service.prepareSend({ to: exchange.address, amount: '1' });
    if (!prepared.ok) throw new Error('send does not check out');
    const handle = device.service.prepare({ kind: 'send', review: prepared.review });
    const unsubscribe = handle.subscribe(() => undefined);
    for (let i = 0; handle.state() === 'preparing'; i += 1) {
      if (i > 300) throw new Error('not prepared');
      await sleep(100);
    }
    expect(handle.state()).toBe('fee-short');
    // A tap now starts nothing.
    const before = owner.ceremonies;
    expect(await taps.tap(() => device.service.confirmSend(prepared.review))).toEqual({ ok: false, reason: 'cancelled' });
    expect(owner.ceremonies).toBe(before);

    // XLM arrives at the fee account: the preparation sees it and becomes ready.
    await exchange.pay(idle.session.feeAccount, XLM, false);
    for (let i = 0; handle.state() !== 'ready'; i += 1) {
      if (i > 300) throw new Error(`still ${handle.state()}`);
      await sleep(100);
    }
    unsubscribe();
    handle.release();
    const signed = await device.confirm({ kind: 'send', review: prepared.review }, (s) => s.confirmSend(prepared.review));
    if (!signed.ok) throw new Error('not signed');
    expect((await device.service.waitForSubmission(signed.value)).status).toBe('confirmed');
  });

  it('started every passkey prompt as the direct answer to a tap', () => {
    expect(taps.violations).toEqual([]);
  });
});

// A wallet whose passkeys are ML-DSA (RFC 9964, as 1Password makes them) on
// the local network, driven only through WalletService: created, paying,
// signing in, adding passkeys here and through an add request,
// renaming and removing them. The wallet asks with ML-DSA first (the whole
// list); a password manager that picks P-256 gets a hardened rule instead.

import { readClassicAccount, readRegisteredKey } from '@manatee/chain';
import { PAIRING, mlDsaPublicKeyHash } from '@manatee/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { setMlDsaPin } from '../src/debug/mlDsaPin';
import type { WalletSession } from '../src/wallet/types';
import { CountingPasskeys, Device, Exchange, XLM, cfg, network, taps, typedBack, toActivate } from './kit';

let exchange: Exchange;
/** The phone's password manager makes ML-DSA-87 passkeys. */
const phonePasskeys = new CountingPasskeys('ml-dsa phone', 'ML-DSA-87');
const phone = new Device(phonePasskeys);
/** The tablet's makes ML-DSA-44 ones. */
const tabletPasskeys = new CountingPasskeys('ml-dsa tablet', 'ML-DSA-44');
const tablet = new Device(tabletPasskeys);
let session: WalletSession;
let short = '';

const hasContracts = Boolean(network.contracts.mlDsaPasskeyVerifier && network.contracts.keyRegistry);

beforeAll(async () => {
  exchange = await Exchange.open();
});

async function idOf(name: string): Promise<string> {
  const rule = (await phone.service.listRules()).find((r) => r.name === name);
  if (!rule) throw new Error(`no rule named ${name}`);
  return rule.id;
}

describe.runIf(hasContracts)('a wallet with ML-DSA passkeys', () => {
  it('is created with an ML-DSA-87 passkey, its key registered before its rule', async () => {
    expect(await phone.tap((s) => s.createPasskey())).toEqual({ ok: true });
    expect(await phone.service.confirmNewPasskey()).toEqual({ ok: true });
    const words = await phone.service.getRecoveryCode();
    expect(await phone.service.checkRecoveryCode(await typedBack(phone.service, words))).toEqual({ ok: true });
    const { feeAccount } = await phone.service.getActivation();
    await exchange.pay(feeAccount, toActivate(20n * XLM), true);
    await phone.service.getActivation();
    expect(await phone.service.runSetup(() => undefined)).toEqual({ ok: true });
    // Creating the passkey and checking it: no more confirmations than with P-256.
    expect(phonePasskeys.ceremonies).toBe(2);
    const s = await phone.service.getSession();
    if (!s) throw new Error('not signed in after setup');
    session = s;
    expect(s.passkey).toMatchObject({ name: 'manatee#01', protection: 'post-quantum', key: 'ml-dsa-87', inUse: true });
    short = `${s.address.slice(0, 4)}…${s.address.slice(-4)}`;
    expect(phonePasskeys.userNames()).toEqual([`${short} manatee#01`]);
    expect((await phone.service.getBalances()).wallet).toBeGreaterThan(10n * XLM);
  });

  it('pays with one confirmation', async () => {
    const before = await readClassicAccount(cfg, exchange.address);
    const prepared = await phone.service.prepareSend({ to: exchange.address, amount: '3' });
    if (!prepared.ok) throw new Error('send does not check out');
    const ceremonies = phonePasskeys.ceremonies;
    const signed = await phone.confirm({ kind: 'send', review: prepared.review }, (s) => s.confirmSend(prepared.review));
    if (!signed.ok) throw new Error('not signed');
    expect(phonePasskeys.ceremonies - ceremonies).toBe(1);
    expect((await phone.service.waitForSubmission(signed.value)).status).toBe('confirmed');
    const after = await readClassicAccount(cfg, exchange.address);
    if (before.state !== 'live' || after.state !== 'live') throw new Error('exchange account missing');
    expect(after.value.balance - before.value.balance).toBe(3n * XLM);
  });

  it('signs in on a fresh device with the key read from the registry, and tells the password manager its name again', async () => {
    const laptop = new Device(phonePasskeys);
    expect(await laptop.tap((s) => s.signIn())).toEqual({ kind: 'signed-in', passkeyName: 'manatee#01' });
    expect(await laptop.service.getSession()).toMatchObject({ address: session.address, passkey: { key: 'ml-dsa-87', protection: 'post-quantum' } });
    expect(phonePasskeys.userNames()).toEqual([`${short} manatee#01`]);
    // And signs with it.
    const prepared = await laptop.service.prepareSend({ to: exchange.address, amount: '1' });
    if (!prepared.ok) throw new Error('send does not check out');
    const signed = await laptop.confirm({ kind: 'send', review: prepared.review }, (s) => s.confirmSend(prepared.review));
    if (!signed.ok) throw new Error('not signed');
    expect((await laptop.service.waitForSubmission(signed.value)).status).toBe('confirmed');
  });

  it('adds an ML-DSA-65 passkey on this device, its key registered in the same batch', async () => {
    phonePasskeys.makeKeys('ML-DSA-65');
    phonePasskeys.pickOtherAuthenticatorNext();
    expect(await phone.tap((s) => s.createAdditionalPasskey('manatee#02'))).toEqual({ ok: true, name: 'manatee#02' });
    const approved = await phone.confirm({ kind: 'approve-passkey' }, (s) => s.approveAdditionalPasskey());
    if (!approved.ok) throw new Error('not approved');
    expect(await phone.run(approved.value)).toEqual({ ok: true });
    const rules = await phone.service.listRules();
    expect(rules.map((r) => r.kind === 'passkey' && [r.name, r.key, r.protection])).toEqual([
      ['manatee#01', 'ml-dsa-87', 'post-quantum'],
      ['manatee#02', 'ml-dsa-65', 'post-quantum'],
    ]);
    // Its key is in the registry, under its hash.
    const second = phonePasskeys.credentialIds()[1];
    if (!second) throw new Error('no second passkey');
    const laptop = new Device(phonePasskeys);
    phonePasskeys.pickNext(second);
    expect(await laptop.tap((s) => s.signIn())).toEqual({ kind: 'signed-in', passkeyName: 'manatee#02' });
  });

  it('adds an ML-DSA-44 passkey on another device through an add request', async () => {
    const code = await phone.service.createPairingCode();
    const read = await tablet.service.readPairingCode(code);
    if (!read.ok) throw new Error(`pairing code refused: ${read.reason}`);
    const join = await tablet.tap((s) => s.createJoinRequest(read.pairing));
    if (!join.ok) throw new Error(`no add request: ${join.reason}`);
    // Far too long for one QR code; it is shown as a series of them, or copied and pasted.
    expect(join.request.startsWith(PAIRING.requestPrefix)).toBe(true);
    expect(join.request.length).toBeGreaterThan(2000);

    const check = await phone.service.checkAddRequest(code, join.request);
    if (!check.ok) throw new Error(`add request refused: ${JSON.stringify(check)}`);
    expect(check.checks.every((c) => c.ok)).toBe(true);
    expect(check).toMatchObject({ suggestedName: 'manatee#03', protection: 'post-quantum' });
    expect(tabletPasskeys.userNames()).toEqual([`${short} manatee#03`]);

    const joined = tablet.service.waitForJoin(new AbortController().signal);
    const approved = await phone.confirm({ kind: 'approve-request', request: join.request, name: check.suggestedName }, (s) => s.approveAddRequest(join.request, check.suggestedName));
    if (!approved.ok) throw new Error('not approved');
    expect(await phone.run(approved.value)).toEqual({ ok: true });
    expect(await joined).toMatchObject({ walletAddress: session.address, passkey: { name: 'manatee#03', key: 'ml-dsa-44', inUse: true } });
    expect(await tablet.service.getSession()).toMatchObject({ address: session.address, passkey: { key: 'ml-dsa-44' } });

    // The tablet's key is in the registry byte for byte.
    const key = await readRegisteredKey(cfg, mlDsaPublicKeyHash(tabletPasskeys.publicKeys()[0]?.bytes ?? new Uint8Array()));
    expect(key.state).toBe('live');
    phone.service.forgetPairingCode();
  });

  it('renames a passkey, and the password manager hears the new name', async () => {
    const tabletId = await idOf('manatee#03');
    expect(await phone.confirm({ kind: 'rename', passkeyId: tabletId, name: 'tablet' }, (s) => s.renamePasskey(tabletId, 'tablet'))).toEqual({ ok: true, value: undefined });
    expect((await phone.service.listRules()).map((r) => r.name)).toEqual(['manatee#01', 'manatee#02', 'tablet']);
    const firstId = await idOf('manatee#01');
    expect(await phone.confirm({ kind: 'rename', passkeyId: firstId, name: 'phone' }, (s) => s.renamePasskey(firstId, 'phone'))).toEqual({ ok: true, value: undefined });
    expect(phonePasskeys.userNames()[0]).toBe(`${short} phone`);
  });

  it('removes passkeys; a removed one no longer opens the wallet', async () => {
    for (const name of ['manatee#02', 'tablet']) {
      const id = await idOf(name);
      const removing = await phone.confirm({ kind: 'remove', passkeyId: id }, (s) => s.removePasskey(id));
      if (!removing.ok) throw new Error(`${name} not removed`);
      expect(await phone.run(removing.value)).toEqual({ ok: true });
    }
    expect((await phone.service.listRules()).map((r) => r.name)).toEqual(['phone']);
    expect((await phone.service.getBalances()).feeLocked).toBe(15n * XLM / 10n);
    tablet.reload();
    expect(await tablet.tap((s) => s.signIn())).toEqual({ kind: 'removed' });
  });

  it('offers no post-quantum switch for an ML-DSA passkey', async () => {
    const id = await idOf('phone');
    const handle = phone.service.prepare({ kind: 'protection', passkeyId: id, change: 'on', step: 'step1' });
    const watch = handle.subscribe(() => undefined);
    for (let i = 0; handle.state() === 'preparing' && i < 100; i += 1) await new Promise((r) => setTimeout(r, 100));
    expect(handle.state()).not.toBe('ready');
    watch();
    handle.release();
  });

  it('started every passkey prompt as the direct answer to a tap', () => {
    expect(taps.violations).toEqual([]);
  });
});

describe('a P-256 wallet', () => {
  it('adds an ML-DSA passkey through an add request', async () => {
    if (!hasContracts) return;
    const owner = new CountingPasskeys('p-256 owner');
    const device = new Device(owner);
    expect(await device.tap((s) => s.createPasskey())).toEqual({ ok: true });
    expect(await device.service.confirmNewPasskey()).toEqual({ ok: true });
    const words = await device.service.getRecoveryCode();
    expect(await device.service.checkRecoveryCode(await typedBack(device.service, words))).toEqual({ ok: true });
    const { feeAccount } = await device.service.getActivation();
    await exchange.pay(feeAccount, toActivate(20n * XLM), true);
    await device.service.getActivation();
    expect(await device.service.runSetup(() => undefined)).toEqual({ ok: true });
    // P-256: rule 0 hardened from the start.
    expect((await device.service.getSession())?.passkey).toMatchObject({ key: 'p256', protection: 'post-quantum' });

    const other = new Device(new CountingPasskeys('ml-dsa joiner', 'ML-DSA-87'));
    const code = await device.service.createPairingCode();
    const read = await other.service.readPairingCode(code);
    if (!read.ok) throw new Error('pairing code refused');
    const join = await other.tap((s) => s.createJoinRequest(read.pairing));
    if (!join.ok) throw new Error('no add request');
    const check = await device.service.checkAddRequest(code, join.request);
    if (!check.ok) throw new Error(`refused: ${JSON.stringify(check)}`);
    const joined = other.service.waitForJoin(new AbortController().signal);
    const approved = await device.confirm({ kind: 'approve-request', request: join.request, name: 'laptop' }, (s) => s.approveAddRequest(join.request, 'laptop'));
    if (!approved.ok) throw new Error('not approved');
    expect(await device.run(approved.value)).toEqual({ ok: true });
    expect(await joined).toMatchObject({ passkey: { name: 'laptop', key: 'ml-dsa-87', protection: 'post-quantum' } });
    expect((await device.service.listRules()).map((r) => r.kind === 'passkey' && [r.name, r.key])).toEqual([
      ['manatee#01', 'p256'],
      ['laptop', 'ml-dsa-87'],
    ]);
  });

  it('asks with ML-DSA first; a P-256 pick is hardened from the start, at creation and when added', async () => {
    if (!hasContracts) return;
    const owner = new CountingPasskeys('type picker');
    const device = new Device(owner);
    // As the screen asks: the whole list, ML-DSA first; this password manager picks P-256.
    expect(await device.tap((s) => s.createPasskey('ML-DSA-87'))).toEqual({ ok: true });
    expect(owner.offered.at(-1)).toEqual([-50, -49, -48, -7]);
    expect(await device.service.confirmNewPasskey()).toEqual({ ok: true });
    // No more confirmations than before: the hardening key signs from the same PRF output.
    expect(owner.ceremonies).toBe(2);
    const words = await device.service.getRecoveryCode();
    expect(await device.service.checkRecoveryCode(await typedBack(device.service, words))).toEqual({ ok: true });
    const { feeAccount } = await device.service.getActivation();
    await exchange.pay(feeAccount, toActivate(5n * XLM), true);
    const arrived = await device.service.getActivation();
    // The creation costs a little more, and still fits the 5 XLM: something goes into the wallet.
    if (arrived.state !== 'arrived') throw new Error('not arrived');
    expect(arrived.intoWallet).toBeGreaterThan(XLM / 2n);
    expect(await device.service.runSetup(() => undefined)).toEqual({ ok: true });
    expect(owner.ceremonies).toBe(2);
    expect((await device.service.getSession())?.passkey).toMatchObject({ key: 'p256', protection: 'post-quantum' });
    expect((await device.service.listRules()).map((r) => r.kind === 'passkey' && [r.name, r.key, r.protection])).toEqual([['manatee#01', 'p256', 'post-quantum']]);

    // It pays with both signatures from one confirmation.
    const prepared = await device.service.prepareSend({ to: exchange.address, amount: '0.5' });
    if (!prepared.ok) throw new Error('send does not check out');
    const before = owner.ceremonies;
    const signed = await device.confirm({ kind: 'send', review: prepared.review }, (s) => s.confirmSend(prepared.review));
    if (!signed.ok) throw new Error('not signed');
    expect(owner.ceremonies - before).toBe(1);
    expect((await device.service.waitForSubmission(signed.value)).status).toBe('confirmed');

    // A P-256 passkey added here from the list: hardened in the same batch.
    owner.pickOtherAuthenticatorNext();
    expect(await device.tap((s) => s.createAdditionalPasskey('laptop key', 'ML-DSA-87'))).toEqual({ ok: true, name: 'laptop key' });
    expect(owner.offered.at(-1)).toEqual([-50, -49, -48, -7]);
    let approved = await device.confirm({ kind: 'approve-passkey' }, (s) => s.approveAdditionalPasskey());
    if (!approved.ok) throw new Error('not approved');
    expect(await device.run(approved.value)).toEqual({ ok: true });

    // One that makes ML-DSA-87 picks it from the same list: added as it is.
    owner.makeKeys('ML-DSA-87');
    owner.pickOtherAuthenticatorNext();
    expect(await device.tap((s) => s.createAdditionalPasskey('pq key', 'ML-DSA-87'))).toEqual({ ok: true, name: 'pq key' });
    approved = await device.confirm({ kind: 'approve-passkey' }, (s) => s.approveAdditionalPasskey());
    if (!approved.ok) throw new Error('not approved');
    expect(await device.run(approved.value)).toEqual({ ok: true });
    expect((await device.service.listRules()).map((r) => r.kind === 'passkey' && [r.name, r.key, r.protection])).toEqual([
      ['manatee#01', 'p256', 'post-quantum'],
      ['laptop key', 'p256', 'post-quantum'],
      ['pq key', 'ml-dsa-87', 'post-quantum'],
    ]);

    // The first passkey's protection can still be turned off.
    const id = (await device.service.listRules()).find((r) => r.name === 'manatee#01')?.id ?? '';
    expect(await device.confirm({ kind: 'protection', step: 'step1', passkeyId: id, change: 'off' }, (s) => s.protectionStep1(id, 'off'))).toEqual({ ok: true });
    expect(await device.confirm({ kind: 'protection', step: 'step2', passkeyId: id, change: 'off' }, (s) => s.protectionStep2(id, 'off'))).toEqual({ ok: true });
    expect((await device.service.listRules()).find((r) => r.name === 'manatee#01')).toMatchObject({ key: 'p256', protection: 'standard' });
  });
});

describe.runIf(hasContracts)('a wallet whose first passkey is pinned to ML-DSA-44 with ?mldsa=44', () => {
  it('is created with that one algorithm asked for, and pays', async () => {
    setMlDsaPin('ML-DSA-44');
    try {
      const passkeys = new CountingPasskeys('pinned ml-dsa-44', 'ML-DSA-44');
      const device = new Device(passkeys);
      expect(await device.tap((s) => s.createPasskey('ML-DSA-87'))).toEqual({ ok: true });
      expect(passkeys.offered).toEqual([[-48]]);
      expect(await device.service.confirmNewPasskey()).toEqual({ ok: true });
      const words = await device.service.getRecoveryCode();
      expect(await device.service.checkRecoveryCode(await typedBack(device.service, words))).toEqual({ ok: true });
      const { feeAccount } = await device.service.getActivation();
      await exchange.pay(feeAccount, toActivate(20n * XLM), true);
      await device.service.getActivation();
      expect(await device.service.runSetup(() => undefined)).toEqual({ ok: true });
      expect((await device.service.getSession())?.passkey).toMatchObject({ name: 'manatee#01', key: 'ml-dsa-44', protection: 'post-quantum' });
      const key = await readRegisteredKey(cfg, mlDsaPublicKeyHash(passkeys.publicKeys()[0]?.bytes ?? new Uint8Array()));
      expect(key.state).toBe('live');

      const before = await readClassicAccount(cfg, exchange.address);
      const prepared = await device.service.prepareSend({ to: exchange.address, amount: '2' });
      if (!prepared.ok) throw new Error('send does not check out');
      const signed = await device.confirm({ kind: 'send', review: prepared.review }, (s) => s.confirmSend(prepared.review));
      if (!signed.ok) throw new Error('not signed');
      expect((await device.service.waitForSubmission(signed.value)).status).toBe('confirmed');
      const after = await readClassicAccount(cfg, exchange.address);
      if (before.state !== 'live' || after.state !== 'live') throw new Error('exchange account missing');
      expect(after.value.balance - before.value.balance).toBe(2n * XLM);
    } finally {
      setMlDsaPin(null);
    }
  });
});

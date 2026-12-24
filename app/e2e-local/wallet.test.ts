// One wallet's whole life on the local network, driven only through
// WalletService, the way the screens drive it.

import { readClassicAccount, readTokenBalance, readWalletAccount, signerChangeOps, softwareFeePayer, paymentOp, prepareClassic, lookupRecoveryIndex } from '@manatee/chain';
import { decodeContractAddress, deriveHardeningKeyPair, deriveRecoveryKeys, mlDsaPublicKeyHash, muxAddress, parseAddRequest, recoveryCodeToSeed64, rulesForCredential } from '@manatee/core';
import { beforeAll, describe, expect, it } from 'vitest';
import { toBase64Url } from '../src/lib/base64url';
import type { SendReview, SetupStep, SubmissionTicket, WalletSession } from '../src/wallet/types';
import { confirm, CountingPasskeys, Device, Exchange, XLM, cfg, network, newAccountAddress, sleep, taps } from './kit';

let exchange: Exchange;
/** The phone: creates the wallet. */
const phonePasskeys = new CountingPasskeys('phone');
const phone = new Device(phonePasskeys);
/** The tablet: its own passkeys, added through a pairing code. */
const tabletPasskeys = new CountingPasskeys('tablet');
const tablet = new Device(tabletPasskeys);
let session: WalletSession;
let words: readonly string[] = [];

beforeAll(async () => {
  exchange = await Exchange.open();
});

const firstCredential = () => phonePasskeys.credentialIds()[0] ?? new Uint8Array();
const secondCredential = () => phonePasskeys.credentialIds()[1] ?? new Uint8Array();

async function idOf(name: string): Promise<string> {
  const rule = (await phone.service.listRules()).find((r) => r.name === name);
  if (!rule) throw new Error(`no rule named ${name}`);
  return rule.id;
}

async function review(device: Device, to: string, amount: string): Promise<SendReview> {
  const prepared = await device.service.prepareSend({ to, amount });
  if (!prepared.ok) throw new Error(`send does not check out: ${JSON.stringify(prepared.errors)}`);
  return prepared.review;
}

async function send(device: Device, to: string, amount: string): Promise<SubmissionTicket> {
  const r = await review(device, to, amount);
  expect(await device.service.checkSend(r)).toEqual({ ok: true });
  const before = device.passkeys.ceremonies;
  const signed = await device.confirm({ kind: 'send', review: r }, (service) => service.confirmSend(r));
  if (!signed.ok) throw new Error('send was not signed');
  expect(device.passkeys.ceremonies - before).toBe(1);
  return signed.value;
}

describe('a wallet on the local network', () => {
  it('is created: passkey, recovery code, activation by an exchange, setup', async () => {
    const started = Date.now();
    expect(await phone.service.checkEnvironment()).toEqual({ supported: true });
    expect(await phone.service.getCreation()).toBeNull();
    expect(await phone.tap((service) => service.createPasskey())).toEqual({ ok: true });
    expect(await phone.service.confirmNewPasskey()).toEqual({ ok: true });
    expect(phonePasskeys.ceremonies).toBe(2);
    // The confirmation starts by itself: one tap in all.
    expect(phone.taps).toBe(0);
    expect(await phone.service.getCreation()).toEqual({ stage: 'recovery-code' });

    words = await phone.service.getRecoveryCode();
    expect(words).toHaveLength(24);
    const positions = await phone.service.getRecoveryCheckPositions();
    expect(positions).toHaveLength(3);
    const wrong = await phone.service.checkRecoveryCode(positions.map((p, i) => ({ position: p, value: i === 1 ? 'zzz' : (words[p - 1] ?? '') })));
    expect(wrong).toMatchObject({ ok: false, reason: 'mismatch', position: positions[1] });
    expect(await phone.service.checkRecoveryCode(positions.map((p) => ({ position: p, value: words[p - 1] ?? '' })))).toEqual({ ok: true });
    // The plan is stored before the fee address is shown; the words are gone from memory.
    expect(phone.backend.keys()).toContain('manatee-wallet:local:creation');
    expect(await phone.service.getRecoveryCode()).toEqual([]);
    expect(await phone.service.getCreation()).toEqual({ stage: 'activate' });

    const waiting = await phone.service.getActivation();
    expect(waiting).toMatchObject({ state: 'waiting', received: 0n, minimum: 5n * XLM });
    await exchange.pay(waiting.feeAccount, 2n * XLM, true);
    expect(await phone.service.getActivation()).toMatchObject({ state: 'partial', received: 2n * XLM });
    await exchange.pay(waiting.feeAccount, 3n * XLM, false);
    const arrived = await phone.service.getActivation();
    // The checks are fresh: setup starts by itself.
    expect(arrived).toMatchObject({ state: 'arrived', received: 5n * XLM, setupNeedsYou: false });
    // About: what the fee account keeps and the creation's fee (simulated) come off.
    if (arrived.state !== 'arrived') throw new Error('not arrived');
    expect(arrived.intoWallet).toBeLessThan(15n * XLM / 10n);
    expect(arrived.intoWallet).toBeGreaterThan(XLM);
    expect(await phone.service.getCreation()).toEqual({ stage: 'setup' });

    const steps: SetupStep[] = [];
    expect(await phone.service.runSetup((s) => steps.push(s))).toEqual({ ok: true });
    expect(steps).toEqual(['account', 'check', 'fee-account', 'move']);
    // Two confirmations in all: creating the passkey and checking it.
    expect(phonePasskeys.ceremonies).toBe(2);
    expect(await phone.service.getCreation()).toBeNull();

    const s = await phone.service.getSession();
    if (!s) throw new Error('not signed in after setup');
    session = s;
    expect(s.feeAccount).toBe(waiting.feeAccount);
    // A P-256 first passkey: rule 0 hardened from the start.
    expect(s.passkey).toMatchObject({ name: 'manatee#01', key: 'p256', protection: 'post-quantum', inUse: true });
    expect(s.unknownCode).toBe(false);
    expect(await lookupRecoveryIndex(cfg, deriveRecoveryKeys(recoveryCodeToSeed64(words.join(' '))).lookup.publicKey)).toBe(s.address);

    const balances = await phone.service.getBalances();
    // 2 XLM spendable, plus what the move's fee estimate left over.
    expect(balances.fee).toBeGreaterThanOrEqual(2n * XLM);
    expect(balances.fee).toBeLessThan(201n * XLM / 100n);
    expect(balances.feeLocked).toBe(15n * XLM / 10n);
    expect(balances.feeState).toBe('ok');
    expect(balances.wallet).toBeGreaterThan(XLM);
    expect(balances.wallet).toBeLessThan(2n * XLM);
    console.log(`created and set up in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  });

  it('receives XLM at its wallet address', async () => {
    const before = (await phone.service.getBalances()).wallet;
    await exchange.payContract(session.address, 100n * XLM);
    expect((await phone.service.getBalances()).wallet).toBe(before + 100n * XLM);
  });

  it('sends to a G address, a C address and an M address, one confirmation each', async () => {
    const exchangeBefore = await readClassicAccount(cfg, exchange.address);
    const toG = await send(phone, exchange.address, '10');
    const landed = await phone.service.waitForSubmission(toG);
    expect(landed.status).toBe('confirmed');
    const exchangeAfter = await readClassicAccount(cfg, exchange.address);
    if (exchangeBefore.state !== 'live' || exchangeAfter.state !== 'live') throw new Error('exchange account missing');
    expect(exchangeAfter.value.balance - exchangeBefore.value.balance).toBe(10n * XLM);
    expect(await phone.service.getPendingSubmission()).toBeNull();

    const contract = network.fixtures.thresholdPolicy || network.contracts.recoveryIndex || '';
    const contractBefore = await readTokenBalance(cfg, cfg.nativeToken, contract);
    expect((await phone.service.waitForSubmission(await send(phone, contract, '2.5'))).status).toBe('confirmed');
    expect(await readTokenBalance(cfg, cfg.nativeToken, contract)).toBe(contractBefore + 25n * XLM / 10n);

    // An M address, pasted as the exchange gives it: the payment goes to it, and lands at the account under it.
    const muxed = muxAddress(exchange.address, 4417229n);
    const beforeMuxed = await readClassicAccount(cfg, exchange.address);
    const toM = await send(phone, muxed, '1');
    expect(toM).toMatchObject({ kind: 'send', to: muxed });
    expect((await phone.service.waitForSubmission(toM)).status).toBe('confirmed');
    const afterMuxed = await readClassicAccount(cfg, exchange.address);
    if (beforeMuxed.state !== 'live' || afterMuxed.state !== 'live') throw new Error('exchange account missing');
    expect(afterMuxed.value.balance - beforeMuxed.value.balance).toBe(XLM);
  });

  it('relays XLM with one confirmation, including a fresh account and an M destination', async () => {
    for (const [to, memo] of [[newAccountAddress(), '你好'], [muxAddress(exchange.address, 18n), '4417229']] as const) {
      const start = phonePasskeys.ceremonies;
      const account = to.startsWith('M') ? exchange.address : to;
      const before = await readClassicAccount(cfg, account);
      const source = await readClassicAccount(cfg, session.feeAccount);
      const p = await phone.service.prepareSend({ to, amount: '1', relay: { memo } });
      if (!p.ok || source.state !== 'live') throw new Error('not ready');
      const signed = await phone.confirm({ kind: 'send', review: p.review }, (s) => s.confirmSend(p.review));
      if (!signed.ok) throw new Error('cancelled');
      const steps: string[] = [];
      const result = await phone.service.waitForSubmission(signed.value, (step) => steps.push(step));
      if (result.status !== 'confirmed') throw new Error(result.status);
      expect(result.hash).not.toBe(signed.value.hash);
      expect(steps).toEqual(['wallet', 'payment']);
      expect(await phone.service.waitForSubmission(signed.value)).toEqual(result);
      const after = await readClassicAccount(cfg, account);
      const fee = await readClassicAccount(cfg, session.feeAccount);
      if (after.state !== 'live' || fee.state !== 'live') throw new Error('missing account');
      expect(after.value.balance).toBe((before.state === 'live' ? before.value.balance : 0n) + XLM);
      expect(fee.value.sequence).toBe(source.value.sequence + 2n);
      expect(fee.value.balance).toBe(source.value.balance - result.fee);
      expect(phonePasskeys.ceremonies - start).toBe(1);
    }
  });

  it('refuses a send that cannot go through, before asking for the passkey', async () => {
    const before = phonePasskeys.ceremonies;
    const tooSmall = await review(phone, newAccountAddress(), '0.5');
    expect(await phone.service.checkSend(tooSmall)).toEqual({ ok: false, reason: 'new-account-minimum' });
    const tooMuch = await phone.service.prepareSend({ to: exchange.address, amount: '100000' });
    expect(tooMuch).toMatchObject({ ok: false, errors: [{ field: 'amount', reason: 'over-balance' }] });
    const own = await phone.service.prepareSend({ to: session.feeAccount, amount: '1' });
    expect(own).toMatchObject({ ok: false, errors: [{ field: 'to', reason: 'own-fee-account' }] });
    expect(phonePasskeys.ceremonies).toBe(before);
  });

  it('tops the fee account up when it runs low', async () => {
    // The recovery code's backup signer can spend the fee account; it takes 1.1 XLM out.
    const backup = deriveRecoveryKeys(recoveryCodeToSeed64(words.join(' '))).backupFeeSigner;
    const payer = softwareFeePayer(session.feeAccount, backup.secretKey);
    await confirm(await prepareClassic(cfg, { feePayer: payer, operations: [paymentOp(exchange.address, 11n * XLM / 10n)], label: 'drain' }), payer);
    const low = await phone.service.getBalances();
    expect(low.feeState).toBe('low');

    const quote = await phone.service.getTopUpQuote(null);
    expect(quote.move).toBeGreaterThan(11n * XLM / 10n);
    const before = phonePasskeys.ceremonies;
    const signed = await phone.confirm({ kind: 'top-up', quote }, (service) => service.confirmTopUp(quote));
    if (!signed.ok) throw new Error('top-up not signed');
    expect(phonePasskeys.ceremonies - before).toBe(1);
    expect((await phone.service.waitForSubmission(signed.value)).status).toBe('confirmed');
    const after = await phone.service.getBalances();
    expect(after.feeState).toBe('ok');
    expect(after.fee).toBeGreaterThanOrEqual(2n * XLM);
    expect(after.fee).toBeLessThan(21n * XLM / 10n);
  });

  it('picks a send up again after a reload in the middle of it', async () => {
    const ticket = await send(phone, exchange.address, '3');
    // Reload before anyone waited for it: nothing in memory, the ticket in storage.
    const service = phone.reload();
    expect(await service.getSession()).toBeNull();
    // Stored work belongs to a wallet: it shows once that wallet is signed in again.
    expect(await service.getPendingSubmission()).toBeNull();
    expect(await phone.tap((service) => service.signIn())).toEqual({ kind: 'signed-in', passkeyName: 'manatee#01' });
    expect(await service.getPendingSubmission()).toEqual(ticket);
    const outcome = await service.waitForSubmission(ticket);
    expect(outcome.status).toBe('confirmed');
    expect(await service.getPendingSubmission()).toBeNull();
    expect(await service.waitForSubmission(ticket)).toEqual(outcome);
  });

  it('signs in on another device holding the same synced passkey', async () => {
    const laptop = new Device(phonePasskeys);
    expect(await laptop.service.getSession()).toBeNull();
    expect(await laptop.tap((service) => service.signIn())).toEqual({ kind: 'signed-in', passkeyName: 'manatee#01' });
    const s = await laptop.service.getSession();
    expect(s).toMatchObject({ address: session.address, feeAccount: session.feeAccount, unknownCode: false });
    expect(await laptop.service.getPendingOperation()).toBeNull();
    const balances = await laptop.service.getBalances();
    expect(balances.wallet).toBeGreaterThan(80n * XLM);
  });

  it('moves XLM sent to the fee account into the wallet without asking', async () => {
    await exchange.pay(session.feeAccount, 2n * XLM, false);
    const first = await phone.service.getBalances();
    expect(first.incoming).not.toBeNull();
    await sleep(2500);
    expect((await phone.service.getBalances()).wallet).toBe(first.wallet);
    let balances = first;
    for (let i = 0; i < 55 && (balances.incoming !== null || balances.wallet <= first.wallet); i += 1) {
      await new Promise((r) => setTimeout(r, 1000));
      balances = await phone.service.getBalances();
    }
    expect(balances.incoming).toBeNull();
    expect(balances.wallet).toBeGreaterThan(first.wallet + XLM);
    expect(balances.fee).toBeLessThan(21n * XLM / 10n);
  });

  it('never starts a passkey prompt except as the direct answer to a tap', () => {
    expect(taps.violations).toEqual([]);
  });

  it('keeps secrets out of storage', () => {
    const stored = phone.backend.keys().map((k) => phone.backend.get(k) ?? '');
    for (const word of words) expect(stored.join(' ')).not.toMatch(new RegExp(`\\b${word}\\b`));
    const names = new Set<string>();
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) (names.add(k), walk(x));
    };
    stored.forEach((text) => walk(JSON.parse(text)));
    expect([...names].filter((n) => n !== 'networkPassphrase' && /prf|secret|seed|private|words|phrase/i.test(n))).toEqual([]);
  });

  it('adds a passkey on this device, and finishes adding it after a reload', async () => {
    const before = phonePasskeys.ceremonies;
    // The same password manager refuses a second passkey for the wallet (excludeCredentials) ...
    expect(await phone.tap((service) => service.createAdditionalPasskey('manatee#02'))).toEqual({ ok: false, reason: 'exists' });
    // ... so the person picks a security key in the prompt.
    phonePasskeys.pickOtherAuthenticatorNext();
    expect(await phone.tap((service) => service.createAdditionalPasskey('manatee#02'))).toEqual({ ok: true, name: 'manatee#02' });
    const approved = await phone.confirm({ kind: 'approve-passkey' }, (service) => service.approveAdditionalPasskey());
    if (!approved.ok) throw new Error('not approved');
    // The refused create, the create, its confirmation (a tap on the panel), the approval.
    expect(phonePasskeys.ceremonies - before).toBe(4);
    expect(approved.value.steps).toEqual(['fee-account', 'add']);
    expect(approved.value.doneSteps()).toEqual([]);

    // The page reloads before the steps run: they come back after signing in, signed already.
    const service = phone.reload();
    phonePasskeys.pickNext(firstCredential());
    expect(await phone.tap((service) => service.signIn())).toEqual({ kind: 'signed-in', passkeyName: 'manatee#01' });
    const unfinished = await service.getPendingOperation();
    if (unfinished?.kind !== 'add-passkey') throw new Error(`expected an unfinished add, got ${unfinished?.kind}`);
    expect(unfinished.name).toBe('manatee#02');
    const ran: string[] = [];
    const afterSignIn = phonePasskeys.ceremonies;
    expect(await phone.run(unfinished.operation, (s) => ran.push(s))).toEqual({ ok: true });
    expect(ran).toEqual(['fee-account', 'add']);
    expect(phonePasskeys.ceremonies).toBe(afterSignIn);
    expect(await service.getPendingOperation()).toBeNull();
    const rules = await service.listRules();
    expect(rules.map((r) => r.name)).toEqual(['manatee#01', 'manatee#02']);
    expect(rules.map((r) => r.kind === 'passkey' && r.inUse)).toEqual([true, false]);
    // Its fee key signs for the fee account now: one more signer locked.
    expect((await service.getBalances()).feeLocked).toBe(2n * XLM);
  });

  it('signs in with the added passkey too', async () => {
    const laptop = new Device(phonePasskeys);
    phonePasskeys.pickNext(secondCredential());
    expect(await laptop.tap((service) => service.signIn())).toEqual({ kind: 'signed-in', passkeyName: 'manatee#02' });
    expect((await laptop.service.getSession())?.passkey).toMatchObject({ name: 'manatee#02', inUse: true });
  });

  it('adds another device through a pairing code and an add request', async () => {
    const code = await phone.service.createPairingCode();
    const read = await tablet.service.readPairingCode(code);
    if (!read.ok) throw new Error(`pairing code refused: ${read.reason}`);
    expect(read.pairing.walletAddress).toBe(session.address);
    expect(await tablet.service.readPairingCode(session.address)).toEqual({ ok: false, reason: 'address' });

    const join = await tablet.tap((service) => service.createJoinRequest(read.pairing));
    if (!join.ok) throw new Error(`no add request: ${join.reason}`);
    expect(tabletPasskeys.ceremonies).toBe(2);

    const check = await phone.service.checkAddRequest(code, join.request);
    if (!check.ok) throw new Error(`add request refused: ${JSON.stringify(check)}`);
    expect(check.checks.every((c) => c.ok)).toBe(true);
    // A P-256 passkey's request carries its hardening key's hash: it is added hardened.
    expect(check).toMatchObject({ suggestedName: 'manatee#03', protection: 'post-quantum', confirmWith: 'manatee#01' });

    // A request that did not pass the checks cannot even be prepared for approval.
    const unchecked = phone.service.prepare({ kind: 'approve-request', request: join.request.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')), name: 'x' });
    const watch = unchecked.subscribe(() => undefined);
    for (let i = 0; unchecked.state() === 'preparing' && i < 100; i += 1) await sleep(100);
    expect(unchecked.state()).toBe('refused');
    watch();
    unchecked.release();

    const waiting = new AbortController();
    const joined = tablet.service.waitForJoin(waiting.signal);
    const approved = await phone.confirm({ kind: 'approve-request', request: join.request, name: check.suggestedName }, (service) =>
      service.approveAddRequest(join.request, check.suggestedName),
    );
    if (!approved.ok) throw new Error('not approved');
    expect(await phone.run(approved.value, () => undefined)).toEqual({ ok: true });
    const result = await joined;
    expect(result).toMatchObject({ ok: true, walletAddress: session.address, passkey: { name: 'manatee#03', key: 'p256', protection: 'post-quantum', inUse: true } });
    // On chain: one rule, the passkey and the hardening key the tablet derives from its own PRF output.
    const parsed = parseAddRequest(join.request);
    const account = await readWalletAccount(cfg, session.address);
    if (account.state !== 'live') throw new Error('no account');
    const rules = rulesForCredential(account.value.view, parsed.credentialId);
    expect(rules.map((r) => [r.rule.name, r.kind])).toEqual([['manatee#03', 'p256-hardened']]);
    const own = await taps.tap(() => tabletPasskeys.get({ challenge: new Uint8Array(32), credentialIds: [parsed.credentialId] }));
    if (!own.ok || !own.value.prf) throw new Error('no PRF output');
    const ownHash = mlDsaPublicKeyHash(deriveHardeningKeyPair(own.value.prf, decodeContractAddress(session.address)).publicKey);
    expect(rules[0]?.kind === 'p256-hardened' && rules[0].hardeningKeyHash).toEqual(ownHash);
    expect(parsed.hardeningKeyHash).toEqual(ownHash);
    expect(await tablet.service.getSession()).toMatchObject({ address: session.address, feeAccount: session.feeAccount });
    expect((await tablet.service.getBalances()).wallet).toBeGreaterThan(XLM);
    // A request made against another pairing code fails the pairing check.
    const other = await phone.service.createPairingCode();
    expect(await phone.service.checkAddRequest(other, join.request)).toMatchObject({ ok: false, reason: 'failed-checks' });
    phone.service.forgetPairingCode();
  });

  it('renames a passkey on chain', async () => {
    const tabletId = await idOf('manatee#03');
    const before = phonePasskeys.ceremonies;
    expect(await phone.confirm({ kind: 'rename', passkeyId: tabletId, name: 'tablet' }, (service) => service.renamePasskey(tabletId, 'tablet'))).toEqual({ ok: true, value: undefined });
    expect(phonePasskeys.ceremonies - before).toBe(1);
    expect((await phone.service.listRules()).map((r) => r.name)).toEqual(['manatee#01', 'manatee#02', 'tablet']);
    expect((await tablet.service.listRules()).find((r) => r.kind === 'passkey' && r.inUse)?.name).toBe('tablet');
  });

  it('removes passkeys, never the one in use, and picks a removal up after a reload', async () => {
    const ownId = await idOf('manatee#01');
    expect(await phone.tap((service) => service.removePasskey(ownId))).toEqual({ ok: false, reason: 'in-use' });

    const secondId = await idOf('manatee#02');
    const removing = await phone.confirm({ kind: 'remove', passkeyId: secondId }, (service) => service.removePasskey(secondId));
    if (!removing.ok) throw new Error('not removed');
    expect(removing.value.steps).toEqual(['remove', 'fee-account']);
    const service = phone.reload();
    phonePasskeys.pickNext(firstCredential());
    expect(await phone.tap((service) => service.signIn())).toMatchObject({ kind: 'signed-in' });
    const unfinished = await service.getPendingOperation();
    if (unfinished?.kind !== 'remove-passkey') throw new Error(`expected an unfinished removal, got ${unfinished?.kind}`);
    expect(await phone.run(unfinished.operation, () => undefined)).toEqual({ ok: true });
    // The password manager is told once the passkey is in no rule.
    expect(phonePasskeys.signalled().map((id) => toBase64Url(id))).toContain(secondId);

    const tabletId = await idOf('tablet');
    const removed = await phone.confirm({ kind: 'remove', passkeyId: tabletId }, (service) => service.removePasskey(tabletId));
    if (!removed.ok) throw new Error('not removed');
    expect(await phone.run(removed.value, () => undefined)).toEqual({ ok: true });
    expect((await phone.service.listRules()).map((r) => r.name)).toEqual(['manatee#01']);
    expect((await phone.service.getBalances()).feeLocked).toBe(15n * XLM / 10n);

    // The tablet's passkey no longer opens the wallet.
    tablet.reload();
    expect(await tablet.tap((service) => service.signIn())).toEqual({ kind: 'removed' });
  });

  it('replaces the recovery code in one transaction, and the old one loses the fee account', async () => {
    const fresh = await phone.service.newRecoveryCode();
    expect(fresh).toHaveLength(24);
    expect(await phone.service.newRecoveryCode()).toEqual(fresh);
    const positions = await phone.service.getNewRecoveryCheckPositions();
    expect(await phone.service.checkNewRecoveryCode(positions.map((p) => ({ position: p, value: 'nope' })))).toHaveLength(3);
    expect(await phone.service.checkNewRecoveryCode(positions.map((p) => ({ position: p, value: fresh[p - 1] ?? '' })))).toEqual([]);
    const before = phonePasskeys.ceremonies;
    const approved = await phone.confirm({ kind: 'replace-recovery-code' }, (service) => service.approveNewRecoveryCode());
    if (!approved.ok) throw new Error('not approved');
    expect(phonePasskeys.ceremonies - before).toBe(1);
    const ran: string[] = [];
    expect(await phone.run(approved.value, (s) => ran.push(s))).toEqual({ ok: true });
    // The old code's backup signer off the fee account first, then the batch, then the new one on.
    expect(ran).toEqual(['old-backup', 'replace', 'fee-account']);

    const keysOf = (w: readonly string[]) => deriveRecoveryKeys(recoveryCodeToSeed64(w.join(' ')));
    expect(await lookupRecoveryIndex(cfg, keysOf(fresh).lookup.publicKey)).toBe(session.address);
    const fee = await readClassicAccount(cfg, session.feeAccount);
    if (fee.state !== 'live') throw new Error('no fee account');
    const signers = fee.value.signers.map((x) => toBase64Url(x.publicKey));
    expect(signers).toContain(toBase64Url(keysOf(fresh).backupFeeSigner.publicKey));
    expect(signers).not.toContain(toBase64Url(keysOf(words).backupFeeSigner.publicKey));
    words = fresh;
  });

  it('signs an add whose authorisation expired again on Try again, with one confirmation', async () => {
    phonePasskeys.pickOtherAuthenticatorNext();
    expect(await phone.tap((service) => service.createAdditionalPasskey('manatee#04'))).toMatchObject({ ok: true });
    const approved = await phone.confirm({ kind: 'approve-passkey' }, (service) => service.approveAdditionalPasskey());
    if (!approved.ok) throw new Error('not approved');
    // The person leaves before the steps run, past the authorisation (120 ledgers).
    const start = (await cfg.rpc.getLatestLedger()).sequence;
    while ((await cfg.rpc.getLatestLedger()).sequence <= start + 122) await sleep(2000);
    expect(await phone.run(approved.value)).toEqual({ ok: false, stoppedAt: 'add' });
    expect(approved.value.doneSteps()).toEqual(['fee-account']);
    expect((await phone.service.listRules()).map((r) => r.name)).toEqual(['manatee#01']);

    // Try again: the step is prepared again, and its tap asks for the passkey once.
    const before = phonePasskeys.ceremonies;
    expect(await phone.run(approved.value)).toEqual({ ok: true });
    expect(phonePasskeys.ceremonies - before).toBe(1);
    expect((await phone.service.listRules()).map((r) => r.name)).toEqual(['manatee#01', 'manatee#04']);
  });

  it('asks a passkey whose fee key lost its place to wait for another sign-in, which puts it back', async () => {
    // The recovery code's backup signer takes manatee#04's fee key off the fee account.
    const account = await readWalletAccount(cfg, session.address);
    if (account.state !== 'live') throw new Error('no account');
    const fourth = account.value.view.passkeys.find((p) => p.rule.name === 'manatee#04');
    if (!fourth) throw new Error('no manatee#04');
    const backup = deriveRecoveryKeys(recoveryCodeToSeed64(words.join(' '))).backupFeeSigner;
    const payer = softwareFeePayer(session.feeAccount, backup.secretKey);
    await confirm(await prepareClassic(cfg, { feePayer: payer, operations: signerChangeOps({ remove: [fourth.passkey.feePublicKey] }), label: 'take off' }), payer);

    const laptop = new Device(phonePasskeys);
    phonePasskeys.pickNext(fourth.passkey.credentialId);
    expect(await laptop.tap((service) => service.signIn())).toEqual({ kind: 'fee-key-missing' });
    expect(await laptop.service.getSession()).toBeNull();

    // Another passkey signs in: the missing signer is a fee account change, finished without a passkey.
    phonePasskeys.pickNext(firstCredential());
    expect(await laptop.tap((service) => service.signIn())).toMatchObject({ kind: 'signed-in' });
    const before = phonePasskeys.ceremonies;
    const unfinished = await laptop.service.getPendingOperation();
    if (unfinished?.kind !== 'fee-account') throw new Error(`expected a fee account change, got ${unfinished?.kind}`);
    expect(await laptop.run(unfinished.operation)).toEqual({ ok: true });
    expect(phonePasskeys.ceremonies).toBe(before);

    const again = new Device(phonePasskeys);
    phonePasskeys.pickNext(fourth.passkey.credentialId);
    expect(await again.tap((service) => service.signIn())).toEqual({ kind: 'signed-in', passkeyName: 'manatee#04' });

    // Back to one passkey for what follows.
    const id = toBase64Url(fourth.passkey.credentialId);
    const removing = await phone.confirm({ kind: 'remove', passkeyId: id }, (service) => service.removePasskey(id));
    if (!removing.ok) throw new Error('not removed');
    expect(await phone.run(removing.value)).toEqual({ ok: true });
    expect((await phone.service.listRules()).map((r) => r.name)).toEqual(['manatee#01']);
  });

  it('turns post-quantum protection off: a P-256 first passkey is created with it on', async () => {
    expect((await phone.service.listRules()).map((r) => r.kind === 'passkey' && r.protection)).toEqual(['post-quantum']);
    const id = await idOf('manatee#01');
    expect(await phone.confirm({ kind: 'protection', step: 'step1', passkeyId: id, change: 'off' }, (service) => service.protectionStep('step1', id, 'off'))).toEqual({ ok: true });
    // Turning off: Standard as soon as step 1 lands.
    expect((await phone.service.listRules()).map((r) => r.kind === 'passkey' && r.protection)).toEqual(['standard']);
    expect(await phone.confirm({ kind: 'protection', step: 'step2', passkeyId: id, change: 'off' }, (service) => service.protectionStep('step2', id, 'off'))).toEqual({ ok: true });
    expect((await phone.service.listRules()).map((r) => r.kind === 'passkey' && r.protection)).toEqual(['standard']);
    expect(await phone.service.getPendingOperation()).toBeNull();
    const ticket = await send(phone, exchange.address, '1');
    expect((await phone.service.waitForSubmission(ticket)).status).toBe('confirmed');
  });

  it('turns post-quantum protection on, stops after step 1, and undoes it', async () => {
    const id = await idOf('manatee#01');
    const before = phonePasskeys.ceremonies;
    expect(await phone.confirm({ kind: 'protection', step: 'step1', passkeyId: id, change: 'on' }, (service) => service.protectionStep('step1', id, 'on'))).toEqual({ ok: true });
    expect(phonePasskeys.ceremonies - before).toBe(1);
    // Turning on: still Standard until step 2 lands.
    expect((await phone.service.listRules()).map((r) => r.kind === 'passkey' && r.protection)).toEqual(['standard']);

    // The person leaves; signing in again finds the switch half done.
    const service = phone.reload();
    phonePasskeys.pickNext(firstCredential());
    expect(await phone.tap((service) => service.signIn())).toEqual({ kind: 'protection-half-done', passkeyId: id, passkeyName: 'manatee#01', change: 'on' });
    expect(await service.getPendingOperation()).toEqual({ kind: 'protection', passkeyId: id, passkeyName: 'manatee#01', change: 'on' });
    expect(await phone.confirm({ kind: 'protection', step: 'undo', passkeyId: id, change: 'on' }, (s) => s.protectionStep('undo', id, 'on'))).toEqual({ ok: true });
    expect(await service.getPendingOperation()).toBeNull();
    expect((await service.listRules()).map((r) => r.kind === 'passkey' && r.protection)).toEqual(['standard']);
  });

  it('turns post-quantum protection on in two confirmations, and signs with it', async () => {
    const id = await idOf('manatee#01');
    const before = phonePasskeys.ceremonies;
    expect(await phone.confirm({ kind: 'protection', step: 'step1', passkeyId: id, change: 'on' }, (service) => service.protectionStep('step1', id, 'on'))).toEqual({ ok: true });
    expect(await phone.confirm({ kind: 'protection', step: 'step2', passkeyId: id, change: 'on' }, (service) => service.protectionStep('step2', id, 'on'))).toEqual({ ok: true });
    expect(phonePasskeys.ceremonies - before).toBe(2);
    expect(await phone.service.getPendingOperation()).toBeNull();
    expect((await phone.service.listRules()).map((r) => r.kind === 'passkey' && r.protection)).toEqual(['post-quantum']);
    expect((await phone.service.getSession())?.passkey.protection).toBe('post-quantum');

    // A send now carries the passkey's signature and the ML-DSA signature from the same confirmation.
    const ticket = await send(phone, exchange.address, '1');
    expect((await phone.service.waitForSubmission(ticket)).status).toBe('confirmed');

    // Another device signs in: the PRF output there gives the same hardening key.
    const laptop = new Device(phonePasskeys);
    phonePasskeys.pickNext(firstCredential());
    expect(await laptop.tap((service) => service.signIn())).toEqual({ kind: 'signed-in', passkeyName: 'manatee#01' });
    expect((await laptop.service.getSession())?.passkey.protection).toBe('post-quantum');
  });

  it('started every passkey prompt in all of the above as the direct answer to a tap', () => {
    expect(taps.violations).toEqual([]);
  });
});

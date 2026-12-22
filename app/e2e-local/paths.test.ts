// Paths the wallet's life does not go through on its own: a PRF output that
// changes, pre-signed checks that expired or went missing before setup, a
// wallet with a rule the wallet does not know and one running code it does
// not know, and a custom RPC endpoint.

import {
  externalFeePayer,
  lookupRecoveryIndex,
  prepareBatch,
  prepareDeployment,
  readClassicAccount,
  readWalletAccount,
  recoveryCodeAccountSigner,
  softwareFeePayer,
  submitRecord,
  walletContracts,
  type CreationPlan,
} from '@manatee/chain';
import { addRequestChallenge, buildAddRequest, decodeAccountAddress, deriveRecoveryKeys, parsePairingCode, recoveryCodeToSeed64, recoverySigner, rulesForCredential, type Op } from '@manatee/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import accountWasm from '../../contracts/target/wasm32v1-none/release/manatee_account.wasm?inline';
import { toBase64Url } from '../src/lib/base64url';
import { memoryBackend } from '../src/wallet/real/storage/DeviceStore';
import { STORE_VERSION } from '../src/wallet/real/storage/records';
import type { SetupStep } from '../src/wallet/types';
import { CountingPasskeys, Device, Exchange, XLM, cfg, network, onTestnet, sleep, taps, typedBack, toActivate } from './kit';

let exchange: Exchange;
beforeAll(async () => {
  exchange = await Exchange.open();
});

/** Creation up to the activation screen; the words as the person saved them. */
async function startCreation(device: Device): Promise<{ feeAccount: string; words: readonly string[] }> {
  expect(await device.tap((s) => s.createPasskey())).toEqual({ ok: true });
  expect(await device.service.confirmNewPasskey()).toEqual({ ok: true });
  const words = await device.service.getRecoveryCode();
  expect(await device.service.checkRecoveryCode(await typedBack(device.service, words))).toEqual({ ok: true });
  return { feeAccount: (await device.service.getActivation()).feeAccount, words };
}

/** From the recovery code on: checked, funded, set up. */
async function finishCreation(device: Device): Promise<{ feeAccount: string }> {
  const words = await device.service.getRecoveryCode();
  expect(await device.service.checkRecoveryCode(await typedBack(device.service, words))).toEqual({ ok: true });
  const { feeAccount } = await device.service.getActivation();
  await exchange.pay(feeAccount, toActivate(6n * XLM), true);
  await device.service.getActivation();
  expect(await device.service.runSetup(() => undefined)).toEqual({ ok: true });
  return { feeAccount };
}

/** A whole wallet: created, funded, set up. */
async function newWallet(device: Device) {
  const started = await startCreation(device);
  await exchange.pay(started.feeAccount, toActivate(20n * XLM), true);
  await device.service.getActivation();
  expect(await device.service.runSetup(() => undefined)).toEqual({ ok: true });
  const session = await device.service.getSession();
  if (!session) throw new Error('not signed in');
  return { ...started, session };
}

async function untilLedger(sequence: number): Promise<void> {
  while ((await cfg.rpc.getLatestLedger()).sequence <= sequence) await sleep(1000);
}

describe('a PRF output that changes', () => {
  it("goes on when creation's PRF value differs but two confirmations agree, with one more prompt", async () => {
    const passkeys = new CountingPasskeys('prf at creation');
    const device = new Device(passkeys);
    passkeys.twistCreationPrfOnce();
    expect(await device.tap((s) => s.createPasskey())).toEqual({ ok: true });
    expect(await device.service.confirmNewPasskey()).toEqual({ ok: true });
    // Create, confirm, and the extra confirmation: three prompts, the last two started by the wallet itself.
    expect(passkeys.ceremonies).toBe(3);
    expect(device.taps).toBe(0);
    const { feeAccount } = await finishCreation(device);
    // The wallet works with the confirmations' value: a fresh sign-in elsewhere finds its fee key on the account.
    const other = new Device(passkeys);
    expect(await other.tap((s) => s.signIn())).toEqual({ kind: 'signed-in', passkeyName: 'manatee#01' });
    expect((await other.service.getSession())?.feeAccount).toBe(feeAccount);
  });

  it('stops creation when two confirmations give different PRF values, and cleans the passkey up', async () => {
    const passkeys = new CountingPasskeys('prf varies');
    const device = new Device(passkeys);
    passkeys.twistCreationPrfOnce();
    passkeys.varyPrfPerGet(true);
    expect(await device.tap((s) => s.createPasskey())).toEqual({ ok: true });
    const credential = passkeys.credentialIds()[0];
    expect(await device.service.confirmNewPasskey()).toEqual({ ok: false, reason: 'unsupported' });
    expect(passkeys.signalled()).toEqual([credential]);
    expect(await device.service.getCreation()).toBeNull();
  });

  it('falls back to a tap on the panel when the browser refuses a confirmation started without one', async () => {
    const passkeys = new CountingPasskeys('refuses untapped');
    passkeys.outsideTap = 'refuse';
    const device = new Device(passkeys);
    passkeys.twistCreationPrfOnce();
    expect(await device.tap((s) => s.createPasskey())).toEqual({ ok: true });
    expect(await device.service.confirmNewPasskey()).toEqual({ ok: true });
    // Both further confirmations were refused without a tap, then shown after one on the panel.
    expect(passkeys.refusedOutsideTap).toBe(2);
    expect(passkeys.ceremonies).toBe(3);
    expect(device.taps).toBe(2);
  });

  it("uses the confirmation's value when creation gives none, with no extra prompt", async () => {
    const passkeys = new CountingPasskeys('prf at get only');
    passkeys.withoutPrfAtCreation();
    const device = new Device(passkeys);
    expect(await device.tap((s) => s.createPasskey())).toEqual({ ok: true });
    expect(await device.service.confirmNewPasskey()).toEqual({ ok: true });
    expect(passkeys.ceremonies).toBe(2);
  });

  it('refuses a sign-in where the same passkey gives another PRF output, and lets it in when it gives the first again', async () => {
    const passkeys = new CountingPasskeys('prf across devices');
    const phone = new Device(passkeys);
    await newWallet(phone);
    // Another device, the same synced passkey, a PRF output that differs.
    passkeys.twistPrf('another device');
    const other = new Device(passkeys);
    expect(await other.tap((s) => s.signIn())).toEqual({ kind: 'unsupported' });
    expect(await other.service.getSession()).toBeNull();
    passkeys.twistPrf(null);
    expect(await other.tap((s) => s.signIn())).toEqual({ kind: 'signed-in', passkeyName: 'manatee#01' });
  });
});

describe('adding a passkey on this device, with a PRF value that changes', () => {
  it("goes on when creation's PRF value differs but two confirmations agree, and stops when they differ too", async () => {
    const passkeys = new CountingPasskeys('add here');
    const phone = new Device(passkeys);
    await newWallet(phone);

    passkeys.pickOtherAuthenticatorNext();
    passkeys.twistCreationPrfOnce();
    const before = passkeys.ceremonies;
    expect(await phone.tap((s) => s.createAdditionalPasskey('laptop'))).toEqual({ ok: true, name: 'laptop' });
    // Create, confirm, confirm once more.
    expect(passkeys.ceremonies - before).toBe(3);
    const approved = await phone.confirm({ kind: 'approve-passkey' }, (s) => s.approveAdditionalPasskey());
    if (!approved.ok) throw new Error('not approved');
    expect(await phone.run(approved.value)).toEqual({ ok: true });
    // The added passkey signs in: its fee key is the confirmations' one.
    passkeys.pickNext(passkeys.credentialIds()[1] ?? new Uint8Array());
    expect(await new Device(passkeys).tap((s) => s.signIn())).toEqual({ kind: 'signed-in', passkeyName: 'laptop' });

    passkeys.pickOtherAuthenticatorNext();
    passkeys.twistCreationPrfOnce();
    passkeys.varyPrfPerGet(true);
    expect(await phone.tap((s) => s.createAdditionalPasskey('tablet'))).toEqual({ ok: false, reason: 'unsupported' });
    passkeys.varyPrfPerGet(false);
  });
});

describe('pre-signed checks that cannot be used at setup', () => {
  it('signs the passkey check again when they expired, with one confirmation, and never asks for the recovery code', async () => {
    const passkeys = new CountingPasskeys('expired checks');
    const device = new Device(passkeys, undefined, { checkValidForLedgers: 12 });
    const latest = (await cfg.rpc.getLatestLedger()).sequence;
    const { feeAccount } = await startCreation(device);
    await untilLedger(latest + 14);
    await exchange.pay(feeAccount, toActivate(6n * XLM), true);

    // The page was reloaded meanwhile: the words are gone; signing in brings the fee key back.
    const service = device.reload();
    expect(await device.tap((s) => s.signIn({ credential: 'pending-creation' }))).toMatchObject({ kind: 'unfinished', feeAccount });
    // Setup will need the passkey: it waits for a tap.
    expect(await service.getActivation()).toMatchObject({ state: 'arrived', setupNeedsYou: true });
    const before = passkeys.ceremonies;
    const steps: SetupStep[] = [];
    // The recovery code signs no check: the account's rules are compared with the plan, byte for byte.
    expect(await service.runSetup((s) => steps.push(s))).toEqual({ ok: true });
    expect(steps).toEqual(['account', 'check', 'fee-account', 'move']);
    expect(passkeys.ceremonies - before).toBe(1);
    expect(await service.getSession()).toMatchObject({ feeAccount });
  });

  it('stops when the stored plan is not the account on chain, and goes on once it is', async () => {
    const passkeys = new CountingPasskeys('plan check');
    const device = new Device(passkeys, undefined, { checkValidForLedgers: 12 });
    const latest = (await cfg.rpc.getLatestLedger()).sequence;
    const { feeAccount } = await startCreation(device);
    await untilLedger(latest + 14);
    await exchange.pay(feeAccount, toActivate(6n * XLM), true);
    await device.service.getActivation();
    // The recovery code signs no check: the account is compared with the plan. The plan's lookup key
    // here is not the code's, so the recovery index does not find the account with it, and setup
    // stops at once, at the account.
    const key = 'manatee-wallet:local:creation';
    const stored = JSON.parse(device.backend.get(key) ?? '{}') as { data: { plan: { lookupPublicKey: string } } };
    const lookup = stored.data.plan.lookupPublicKey;
    stored.data.plan.lookupPublicKey = lookup.replace(/^./, (c) => (c === '0' ? '1' : '0'));
    device.backend.set(key, JSON.stringify(stored));
    expect(await device.service.runSetup(() => undefined)).toEqual({ ok: false, stoppedAt: 'account' });

    stored.data.plan.lookupPublicKey = lookup;
    const now = JSON.parse(device.backend.get(key) ?? '{}') as { data: { plan: { lookupPublicKey: string } } };
    now.data.plan.lookupPublicKey = lookup;
    device.backend.set(key, JSON.stringify(now));
    const before = passkeys.ceremonies;
    expect(await device.service.runSetup(() => undefined)).toEqual({ ok: true });
    // Only the passkey's check is signed again: one confirmation, no recovery code.
    expect(passkeys.ceremonies - before).toBe(1);
  });
});

describe('replacing the recovery code, interrupted', () => {
  const keysOf = (w: readonly string[]) => deriveRecoveryKeys(recoveryCodeToSeed64(w.join(' ')));
  const backupOf = (w: readonly string[]) => toBase64Url(keysOf(w).backupFeeSigner.publicKey);
  async function signers(feeAccount: string): Promise<string[]> {
    const fee = await readClassicAccount(cfg, feeAccount);
    if (fee.state !== 'live') throw new Error('no fee account');
    return fee.value.signers.filter((x) => x.weight > 0).map((x) => toBase64Url(x.publicKey));
  }
  async function approve(device: Device) {
    const fresh = await device.service.newRecoveryCode();
    const approved = await device.confirm({ kind: 'replace-recovery-code' }, (s) => s.approveNewRecoveryCode());
    if (!approved.ok) throw new Error('not approved');
    return { fresh, operation: approved.value };
  }
  /** The page closes as the step starts. */
  const closeAt = (step: string) => (s: string) => {
    if (s === step) throw new Error('the page was closed');
  };
  async function finish(device: Device): Promise<string[]> {
    const service = device.reload();
    expect(await device.tap((s) => s.signIn())).toMatchObject({ kind: 'signed-in' });
    const pending = await service.getPendingOperation();
    if (pending?.kind !== 'replace-recovery-code') throw new Error('no replacement to finish');
    const ran: string[] = [];
    expect(await device.run(pending.operation, (s) => ran.push(s))).toEqual({ ok: true });
    return ran;
  }

  it('after the old backup signer came off: the old code does not get the fee account back, also when another device puts it back meanwhile', async () => {
    const passkeys = new CountingPasskeys('replace, closed after step 1');
    const phone = new Device(passkeys);
    const { words, feeAccount, session } = await newWallet(phone);
    expect(await signers(feeAccount)).toContain(backupOf(words));
    const { fresh, operation } = await approve(phone);
    await expect(phone.run(operation, closeAt('replace'))).rejects.toThrow('the page was closed');
    expect(await signers(feeAccount)).not.toContain(backupOf(words));

    // Another device signs in meanwhile: the rule still names the old code, so it puts the old backup signer back.
    const laptop = new Device(passkeys);
    expect(await laptop.tap((s) => s.signIn())).toMatchObject({ kind: 'signed-in' });
    const fix = await laptop.service.getPendingOperation();
    if (fix?.kind !== 'fee-account') throw new Error('the laptop found nothing to put right');
    expect(await laptop.run(fix.operation)).toEqual({ ok: true });
    expect(await signers(feeAccount)).toContain(backupOf(words));

    // The phone, reloaded, finishes: the batch, then the stale backup signer off and the new one on.
    expect(await finish(phone)).toEqual(['replace', 'fee-account']);
    const after = await signers(feeAccount);
    expect(after).not.toContain(backupOf(words));
    expect(after).toContain(backupOf(fresh));
    expect(await lookupRecoveryIndex(cfg, keysOf(fresh).lookup.publicKey)).toBe(session.address);
  });

  it('after the batch: neither backup signer is on the fee account until the last step puts the new one on', async () => {
    const passkeys = new CountingPasskeys('replace, closed after the batch');
    const phone = new Device(passkeys);
    const { words, feeAccount, session } = await newWallet(phone);
    const { fresh, operation } = await approve(phone);
    await expect(phone.run(operation, closeAt('fee-account'))).rejects.toThrow('the page was closed');
    const between = await signers(feeAccount);
    expect(between).not.toContain(backupOf(words));
    expect(between).not.toContain(backupOf(fresh));
    expect(await lookupRecoveryIndex(cfg, keysOf(fresh).lookup.publicKey)).toBe(session.address);

    expect(await finish(phone)).toEqual(['fee-account']);
    const after = await signers(feeAccount);
    expect(after).not.toContain(backupOf(words));
    expect(after).toContain(backupOf(fresh));
  });
});

describe('a wallet with a rule and code the wallet does not know', () => {
  const passkeys = new CountingPasskeys('custom');
  const phone = new Device(passkeys);
  let wallet: Awaited<ReturnType<typeof newWallet>>;

  /** A batch signed with the recovery code (a full-power rule), paid by its backup signer. */
  async function withRecoveryCode(ops: Op[], label: string): Promise<void> {
    const keys = deriveRecoveryKeys(recoveryCodeToSeed64(wallet.words.join(' ')));
    const account = await readWalletAccount(cfg, wallet.session.address);
    if (account.state !== 'live') throw new Error('no account');
    const rule = account.value.view.recoveryRules[0];
    if (!rule) throw new Error('no recovery rule');
    const signer = recoverySigner(walletContracts(cfg), {
      publicKey: keys.signing.publicKey,
      backupFeeSignerPublicKey: keys.backupFeeSigner.publicKey,
      feeAccountPublicKey: decodeAccountAddress(wallet.session.feeAccount),
    });
    const payer = softwareFeePayer(wallet.session.feeAccount, keys.backupFeeSigner.secretKey);
    const prepared = await prepareBatch(cfg, {
      feePayer: payer,
      authorization: { account: wallet.session.address, ruleId: rule.rule.id, sign: recoveryCodeAccountSigner(signer, keys.signing) },
      ops,
      label,
    });
    const { outcome } = await submitRecord(cfg, prepared.record, { feePayer: payer });
    if (outcome.status !== 'confirmed') throw new Error(`${label}: ${outcome.status}`);
  }

  beforeAll(async () => {
    wallet = await newWallet(phone);
  });

  it('lists a rule it does not recognise as custom, and does not offer to change it', async () => {
    await withRecoveryCode(
      [{ op: 'AddRule', contextType: { type: 'Default' }, name: 'team', validUntil: null, signers: [{ type: 'Delegated', address: exchange.address }], policies: [] }],
      'custom rule',
    );
    const rules = await phone.service.listRules();
    expect(rules.map((r) => [r.kind, r.name])).toEqual([
      ['passkey', 'manatee#01'],
      ['custom', 'team'],
    ]);
    // Signing in on another device is not disturbed by it.
    const other = new Device(passkeys);
    expect(await other.tap((s) => s.signIn())).toEqual({ kind: 'signed-in', passkeyName: 'manatee#01' });
  });

  it('warns about account code it does not know, and still works', async () => {
    // The same code with a custom section added: another hash, the same behaviour.
    const base = Uint8Array.from(atob(accountWasm.split(',')[1] ?? ''), (c) => c.charCodeAt(0));
    const note = new TextEncoder().encode(`variant ${Date.now()}`);
    const name = new TextEncoder().encode('note');
    const variant = Uint8Array.from([...base, 0, 1 + name.length + note.length, name.length, ...name, ...note]);
    await exchange.upload(variant);
    const wasmHash = new Uint8Array(await crypto.subtle.digest('SHA-256', variant));
    await withRecoveryCode([{ op: 'Upgrade', wasmHash }], 'upgrade');

    const other = new Device(passkeys);
    expect(await other.tap((s) => s.signIn())).toEqual({ kind: 'signed-in', passkeyName: 'manatee#01' });
    expect(await other.service.getSession()).toMatchObject({ unknownCode: true });
    expect((await other.service.getBalances()).wallet).toBeGreaterThan(XLM);
  });
});

describe('a custom RPC endpoint', () => {
  const realFetch = globalThis.fetch;
  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  it('is checked again when read back, and never takes a URL with credentials', async () => {
    for (const url of ['http://rpc.example.org', 'not a url', 'https://user:secret@rpc.example.org']) {
      const stored = memoryBackend({ [`manatee-wallet:${network.id}:rpc`]: JSON.stringify({ v: STORE_VERSION, data: { mode: 'custom', url } }) });
      const device = new Device(new CountingPasskeys('stored rpc'), stored);
      expect({ url, current: (await device.service.getNetwork()).current }).toEqual({ url, current: { mode: 'default' } });
    }
    const device = new Device(new CountingPasskeys('rpc credentials'));
    expect(await device.service.saveNetwork({ mode: 'custom', url: 'https://user:secret@rpc.example.org' })).toEqual({ ok: false, reason: 'not-https' });
  });

  it('is checked before it is saved: it must answer, and for this network', async () => {
    const passkeys = new CountingPasskeys('rpc');
    const device = new Device(passkeys);
    await newWallet(device);

    // A server that answers for another network than this one.
    const elsewhere = 'http://localhost:1/rpc';
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith(elsewhere)) {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { passphrase: onTestnet ? 'Public Global Stellar Network ; September 2015' : 'Test SDF Network ; September 2015', protocolVersion: 23 } }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      return realFetch(input, init);
    }) as typeof fetch;
    expect(await device.service.saveNetwork({ mode: 'custom', url: elsewhere })).toEqual({ ok: false, reason: 'other-network' });
    globalThis.fetch = realFetch;

    expect(await device.service.saveNetwork({ mode: 'custom', url: 'ftp://localhost/rpc' })).toEqual({ ok: false, reason: 'not-https' });
    expect(await device.service.saveNetwork({ mode: 'custom', url: 'http://127.0.0.1:9/rpc' })).toEqual({ ok: false, reason: 'no-answer' });
    expect((await device.service.getNetwork()).current).toEqual({ mode: 'default' });

    // The same local network under another address: saved, used, and still there after a reload.
    const url = network.rpcUrl.replace('localhost', '127.0.0.1');
    expect(await device.service.saveNetwork({ mode: 'custom', url })).toEqual({ ok: true, checked: true });
    expect((await device.service.getNetwork()).current).toEqual({ mode: 'custom', url });
    expect((await device.service.getBalances()).wallet).toBeGreaterThan(XLM);
    const service = device.reload();
    expect((await service.getNetwork()).current).toEqual({ mode: 'custom', url });
    expect(await device.tap((s) => s.signIn())).toMatchObject({ kind: 'signed-in' });
    expect(await service.saveNetwork({ mode: 'default' })).toEqual({ ok: true, checked: false });
    expect((await service.getNetwork()).current).toEqual({ mode: 'default' });
  });

  it('started every passkey prompt as the direct answer to a tap', () => {
    expect(taps.violations).toEqual([]);
  });
});

describe('a passkey stopped half way through a protection switch', () => {
  it('is renamed and removed whole from another passkey: both of its rules, and its fee key', async () => {
    const passkeys = new CountingPasskeys('half-switched');
    const phone = new Device(passkeys);
    const { session } = await newWallet(phone);
    passkeys.pickOtherAuthenticatorNext();
    expect(await phone.tap((s) => s.createAdditionalPasskey('laptop'))).toEqual({ ok: true, name: 'laptop' });
    const approved = await phone.confirm({ kind: 'approve-passkey' }, (s) => s.approveAdditionalPasskey());
    if (!approved.ok) throw new Error('not approved');
    expect(await phone.run(approved.value)).toEqual({ ok: true });

    // The laptop (added hardened, as every P-256 passkey) turns post-quantum protection off and stops after step 1: two rules for one passkey.
    const laptopCredential = passkeys.credentialIds()[1];
    if (!laptopCredential) throw new Error('no laptop passkey');
    const id = toBase64Url(laptopCredential);
    passkeys.pickNext(laptopCredential);
    const laptop = new Device(passkeys);
    expect(await laptop.tap((s) => s.signIn())).toMatchObject({ kind: 'signed-in', passkeyName: 'laptop' });
    expect(await laptop.confirm({ kind: 'protection', step: 'step1', passkeyId: id, change: 'off' }, (s) => s.protectionStep1(id, 'off'))).toEqual({ ok: true });
    const rulesOnChain = async () => {
      const account = await readWalletAccount(cfg, session.address);
      if (account.state !== 'live') throw new Error('no account');
      return rulesForCredential(account.value.view, laptopCredential);
    };
    expect(await rulesOnChain()).toHaveLength(2);

    // The phone renames it: both rules.
    expect(await phone.confirm({ kind: 'rename', passkeyId: id, name: 'old laptop' }, (s) => s.renamePasskey(id, 'old laptop'))).toEqual({ ok: true, value: undefined });
    expect((await rulesOnChain()).map((r) => r.rule.name)).toEqual(['old laptop', 'old laptop']);

    // The phone removes it: both rules, then its fee key.
    const feeSigners = async () => {
      const fee = await readClassicAccount(cfg, session.feeAccount);
      if (fee.state !== 'live') throw new Error('no fee account');
      return fee.value.signers.filter((x) => x.weight > 0).length;
    };
    const signersBefore = await feeSigners();
    const removing = await phone.confirm({ kind: 'remove', passkeyId: id }, (s) => s.removePasskey(id));
    if (!removing.ok) throw new Error('not removed');
    expect(await phone.run(removing.value)).toEqual({ ok: true });
    expect(await rulesOnChain()).toEqual([]);
    expect(await feeSigners()).toBe(signersBefore - 1);
    // In no rule at all now, so the password manager is told it is gone.
    expect(passkeys.signalled().map((x) => toBase64Url(x))).toContain(id);
  });
});

describe('new recovery words not used', () => {
  it('leave memory when the replacement is left, and new ones come next time', async () => {
    const device = new Device(new CountingPasskeys('replacement left'));
    await newWallet(device);
    const first = await device.service.newRecoveryCode();
    expect(await device.service.newRecoveryCode()).toEqual(first);
    device.service.forgetNewRecoveryCode();
    expect(await device.service.getNewRecoveryCheckPositions()).toEqual([]);
    expect(await device.service.newRecoveryCode()).not.toEqual(first);
  });
});

describe('an action signed and not sent', () => {
  it('holds back that action on its own wallet only', async () => {
    const passkeys = new CountingPasskeys('held');
    const device = new Device(passkeys);
    await newWallet(device);
    const realFetch = globalThis.fetch;
    const replace = async () => {
      const fresh = await device.service.newRecoveryCode();
      const positions = await device.service.getNewRecoveryCheckPositions();
      expect(await device.service.checkNewRecoveryCode(positions.map((p) => ({ position: p, value: fresh[p - 1] ?? '' })))).toEqual([]);
    };
    // Wallet A: the passkey signs, then the network drops before the call is assembled.
    await replace();
    let dropNext = false;
    const get = passkeys.get.bind(passkeys);
    passkeys.get = async (options) => {
      const result = await get(options);
      dropNext = true;
      return result;
    };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (dropNext && typeof init?.body === 'string' && init.body.includes('simulateTransaction')) {
        dropNext = false;
        throw new TypeError('network dropped');
      }
      return realFetch(input, init);
    }) as typeof fetch;
    try {
      expect(await device.confirm({ kind: 'replace-recovery-code' }, (s) => s.approveNewRecoveryCode())).toEqual({ ok: false, reason: 'network' });
    } finally {
      globalThis.fetch = realFetch;
      passkeys.get = get;
    }
    const heldState = async () => {
      const handle = device.service.prepare({ kind: 'replace-recovery-code' });
      const watch = handle.subscribe(() => undefined);
      for (let i = 0; handle.state() === 'preparing' && i < 600; i += 1) await sleep(100);
      const state = { state: handle.state(), problem: handle.problem?.() ?? null };
      watch();
      handle.release();
      return state;
    };
    expect(await heldState()).toMatchObject({ state: 'refused', problem: { kind: 'signed-not-sent' } });

    // Wallet B, created on the same page: the same action is its own, not held.
    await newWallet(device);
    await replace();
    expect(await heldState()).toEqual({ state: 'ready', problem: null });
  });
});

describe('two wallets on one device', () => {
  it("never lets one wallet's unfinished work touch the other", async () => {
    const passkeys = new CountingPasskeys('two wallets');
    const device = new Device(passkeys);
    const a = await newWallet(device);
    // Wallet A starts adding a passkey and the page closes before its first step.
    passkeys.pickOtherAuthenticatorNext();
    expect(await device.tap((s) => s.createAdditionalPasskey('laptop'))).toEqual({ ok: true, name: 'laptop' });
    const approved = await device.confirm({ kind: 'approve-passkey' }, (s) => s.approveAdditionalPasskey());
    if (!approved.ok) throw new Error('not approved');
    await expect(
      device.run(approved.value, (step) => {
        if (step === 'fee-account') throw new Error('the page was closed');
      }),
    ).rejects.toThrow('the page was closed');
    const feeSignersOf = async (feeAccount: string) => {
      const fee = await readClassicAccount(cfg, feeAccount);
      if (fee.state !== 'live') throw new Error('no fee account');
      return fee.value.signers.filter((x) => x.weight > 0).map((x) => toBase64Url(x.publicKey));
    };

    // Wallet B is created on the same device: it sees nothing of A's.
    device.reload();
    const b = await newWallet(device);
    expect(b.session.address).not.toBe(a.session.address);
    const bSigners = await feeSignersOf(b.session.feeAccount);
    expect(await device.service.getPendingOperation()).toBeNull();
    expect(await device.service.getPendingSubmission()).toBeNull();
    expect(await feeSignersOf(b.session.feeAccount)).toEqual(bSigners);

    // Back in wallet A, its addition is still there to finish.
    device.reload();
    passkeys.pickNext(passkeys.credentialIds()[0] ?? new Uint8Array());
    expect(await device.tap((s) => s.signIn())).toMatchObject({ kind: 'signed-in', passkeyName: 'manatee#01' });
    const pending = await device.service.getPendingOperation();
    expect(pending?.kind).toBe('add-passkey');
  });
});

describe('a creation transaction that expired before it landed', () => {
  it('is built again on Try again instead of being asked about forever', async () => {
    const passkeys = new CountingPasskeys('expired deploy');
    const device = new Device(passkeys);
    const { feeAccount } = await startCreation(device);
    await exchange.pay(feeAccount, toActivate(6n * XLM), true);
    await device.service.getActivation();
    // The deployment was stored, the page closed, and it expired unsent.
    const key = 'manatee-wallet:local:creation';
    const stored = JSON.parse(device.backend.get(key) ?? '{}') as { data: { plan: CreationPlan; pending: unknown } };
    const deploy = await prepareDeployment(cfg, stored.data.plan, externalFeePayer(feeAccount));
    stored.data.pending = { ...deploy.record, maxLedger: 2 };
    device.backend.set(key, JSON.stringify(stored));
    const service = device.reload();
    expect(await device.tap((s) => s.signIn({ credential: 'pending-creation' }))).toMatchObject({ kind: 'unfinished' });
    await service.getActivation();
    expect(await service.runSetup(() => undefined)).toEqual({ ok: false, stoppedAt: 'account' });
    // Try again: a new deployment, and the wallet is made.
    expect(await service.runSetup(() => undefined)).toEqual({ ok: true });
  });
});

describe('a pairing code', () => {
  it('takes one request, for 10 minutes, while it is shown; never a passkey already in the wallet', async () => {
    const phonePasskeys = new CountingPasskeys('pairing phone');
    const phone = new Device(phonePasskeys);
    await newWallet(phone);
    const join = async (code: string) => {
      const tablet = new Device(new CountingPasskeys(`pairing tablet ${Math.random()}`));
      const read = await tablet.service.readPairingCode(code);
      if (!read.ok) throw new Error(`pairing code refused: ${read.reason}`);
      const made = await tablet.tap((s) => s.createJoinRequest(read.pairing));
      if (!made.ok) throw new Error('no add request');
      return made.request;
    };
    const pairingOk = (check: Awaited<ReturnType<typeof phone.service.checkAddRequest>>) =>
      check.ok || (check.reason === 'failed-checks' && check.checks.find((c) => c.id === 'pairing')?.ok === true);

    // Older than 10 minutes: refused.
    const code = await phone.service.createPairingCode();
    const request = await join(code);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 11 * 60 * 1000);
    expect(pairingOk(await phone.service.checkAddRequest(code, request))).toBe(false);
    clock.mockRestore();

    // No longer shown: refused.
    phone.service.forgetPairingCode();
    expect(pairingOk(await phone.service.checkAddRequest(code, request))).toBe(false);

    // Shown and fresh: one request is approved; a second one with the same code is refused.
    const fresh = await phone.service.createPairingCode();
    const first = await join(fresh);
    const second = await join(fresh);
    const check = await phone.service.checkAddRequest(fresh, first);
    if (!check.ok) throw new Error(`refused: ${JSON.stringify(check)}`);
    const approved = await phone.confirm({ kind: 'approve-request', request: first, name: check.suggestedName }, (s) => s.approveAddRequest(first, check.suggestedName));
    if (!approved.ok) throw new Error('not approved');
    expect(await phone.run(approved.value)).toEqual({ ok: true });
    expect(pairingOk(await phone.service.checkAddRequest(fresh, second))).toBe(false);

    // A request for a passkey already in the wallet (here the phone's own, signed for the new code): refused as such.
    const again = await phone.service.createPairingCode();
    const account = await readWalletAccount(cfg, (await phone.service.getSession())?.address ?? '');
    if (account.state !== 'live') throw new Error('no account');
    const ownRule = account.value.view.passkeys[0];
    if (ownRule?.kind !== 'p256-hardened') throw new Error('expected a hardened P-256 passkey');
    const own = ownRule.passkey;
    const passkey = { publicKey: { algorithm: 'P-256' as const, bytes: own.publicKey }, hardeningKeyHash: ownRule.hardeningKeyHash, credentialId: own.credentialId, feePublicKey: own.feePublicKey };
    const signed = await phonePasskeys.get({ challenge: addRequestChallenge(parsePairingCode(again), passkey), credentialIds: [own.credentialId] });
    if (!signed.ok) throw new Error('not signed');
    const replay = buildAddRequest(passkey, signed.value);
    expect(await phone.service.checkAddRequest(again, replay)).toEqual({ ok: false, reason: 'already-added' });
  });
});

describe('an approval prepared under a pairing code', () => {
  it('is refused at the tap, with no prompt, once the code is replaced, forgotten or older than 10 minutes', async () => {
    const phonePasskeys = new CountingPasskeys('approval phone');
    const phone = new Device(phonePasskeys);
    await newWallet(phone);
    /** A request checked against a fresh code, with its approval prepared and ready. */
    const ready = async () => {
      const code = await phone.service.createPairingCode();
      const tablet = new Device(new CountingPasskeys(`approval tablet ${Math.random()}`));
      const read = await tablet.service.readPairingCode(code);
      if (!read.ok) throw new Error('pairing code refused');
      const made = await tablet.tap((s) => s.createJoinRequest(read.pairing));
      if (!made.ok) throw new Error('no add request');
      const check = await phone.service.checkAddRequest(code, made.request);
      if (!check.ok) throw new Error('refused');
      const handle = phone.service.prepare({ kind: 'approve-request', request: made.request, name: check.suggestedName });
      const watch = handle.subscribe(() => undefined);
      for (let i = 0; handle.state() !== 'ready'; i += 1) {
        if (i > 600) throw new Error('not prepared');
        await sleep(100);
      }
      return { request: made.request, name: check.suggestedName, done: () => (watch(), handle.release()) };
    };
    const tapApprove = async (r: { request: string; name: string }) => {
      const before = phonePasskeys.ceremonies;
      const result = await taps.tap(() => phone.service.approveAddRequest(r.request, r.name));
      return { result, prompts: phonePasskeys.ceremonies - before };
    };

    for (const change of ['replaced', 'forgotten', 'expired'] as const) {
      const r = await ready();
      if (change === 'replaced') await phone.service.createPairingCode();
      if (change === 'forgotten') phone.service.forgetPairingCode();
      const clock = change === 'expired' ? vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 11 * 60 * 1000) : null;
      expect({ change, ...(await tapApprove(r)) }).toEqual({ change, result: { ok: false, reason: 'cancelled' }, prompts: 0 });
      clock?.mockRestore();
      r.done();
    }
    // Not a request at all: refused before any prompt, not after.
    expect(await tapApprove({ request: 'MANATEE-ADD-1.nonsense', name: 'x' })).toEqual({ result: { ok: false, reason: 'cancelled' }, prompts: 0 });
  });
});

describe('a passkey added on this device whose confirmation does not verify', () => {
  it('is refused and the password manager told to forget it', async () => {
    const passkeys = new CountingPasskeys('bad confirmation');
    const phone = new Device(passkeys);
    await newWallet(phone);
    passkeys.pickOtherAuthenticatorNext();
    const signalledBefore = passkeys.signalled().length;
    const adding = phone.tap((s) => s.createAdditionalPasskey('laptop'));
    passkeys.corruptSignatureNext();
    expect(await adding).toEqual({ ok: false, reason: 'unsupported' });
    expect(passkeys.signalled()).toHaveLength(signalledBefore + 1);
  });
});

describe('a passkey made and then given up', () => {
  it('is forgotten by the password manager: a creation started again, a confirmation cancelled', async () => {
    /** Every confirmation after the next creation is dismissed (the one that starts by itself, and the panel's); gives the made passkey's id. */
    const dismissConfirmation = (passkeys: CountingPasskeys) => {
      const made: { id: string | null } = { id: null };
      const create = passkeys.create.bind(passkeys);
      const get = passkeys.get.bind(passkeys);
      passkeys.create = async (options) => {
        const result = await create(options);
        if (result.ok) made.id = toBase64Url(result.value.credentialId);
        passkeys.create = create;
        passkeys.get = async () => ({ ok: false, reason: 'cancelled' });
        return result;
      };
      return { made, restore: () => (passkeys.get = get) };
    };
    const passkeys = new CountingPasskeys('given up');
    const device = new Device(passkeys);
    const signalled = (p: CountingPasskeys) => p.signalled().map((id) => toBase64Url(id));

    // Creation started again from the start: the first passkey is no one's.
    expect(await device.tap((s) => s.createPasskey())).toEqual({ ok: true });
    const abandoned = toBase64Url(passkeys.credentialIds()[0] ?? new Uint8Array());
    expect(await device.tap((s) => s.createPasskey())).toEqual({ ok: true });
    expect(signalled(passkeys)).toEqual([abandoned]);
    expect(await device.service.confirmNewPasskey()).toEqual({ ok: true });
    await finishCreation(device);

    // Adding a passkey here, its confirmation dismissed: the new passkey is no one's.
    passkeys.pickOtherAuthenticatorNext();
    const extra = dismissConfirmation(passkeys);
    expect(await device.tap((s) => s.createAdditionalPasskey('laptop'))).toEqual({ ok: false, reason: 'cancelled' });
    extra.restore();
    expect(extra.made.id).not.toBeNull();
    expect(signalled(passkeys)).toEqual([abandoned, extra.made.id]);

    // Joining from another device, the add request's confirmation dismissed: the same there.
    const tabletPasskeys = new CountingPasskeys('given up tablet');
    const tablet = new Device(tabletPasskeys);
    const read = await tablet.service.readPairingCode(await device.service.createPairingCode());
    if (!read.ok) throw new Error('pairing code refused');
    const joined = dismissConfirmation(tabletPasskeys);
    expect(await tablet.tap((s) => s.createJoinRequest(read.pairing))).toEqual({ ok: false, reason: 'cancelled' });
    joined.restore();
    expect(signalled(tabletPasskeys)).toEqual([joined.made.id]);
  });

  it('is forgotten when it turns out to give no PRF (saved where PRF is not offered, like a Chrome profile)', async () => {
    const passkeys = new CountingPasskeys('no prf', 'P-256', 'none');
    const device = new Device(passkeys);
    expect(await device.tap((s) => s.createPasskey())).toEqual({ ok: true });
    const made = toBase64Url(passkeys.credentialIds()[0] ?? new Uint8Array());
    expect(await device.service.confirmNewPasskey()).toEqual({ ok: false, reason: 'unsupported' });
    expect(passkeys.signalled().map((id) => toBase64Url(id))).toEqual([made]);
  });
});

describe("the passkey's name in the password manager", () => {
  it('is the short address and the rule name, kept in step after sign-in, rename and joining', async () => {
    const passkeys = new CountingPasskeys('usernames');
    const phone = new Device(passkeys);
    const { session } = await newWallet(phone);
    const short = `${session.address.slice(0, 4)}…${session.address.slice(-4)}`;
    expect(passkeys.userNames()).toEqual([`${short} manatee#01`]);

    // Signing in tells it again; renaming tells it the new name.
    const again = new Device(passkeys);
    expect(await again.tap((s) => s.signIn())).toMatchObject({ kind: 'signed-in' });
    expect(passkeys.userNames()).toEqual([`${short} manatee#01`]);
    const id = toBase64Url(passkeys.credentialIds()[0] ?? new Uint8Array());
    expect(await again.confirm({ kind: 'rename', passkeyId: id, name: 'phone' }, (s) => s.renamePasskey(id, 'phone'))).toEqual({ ok: true, value: undefined });
    expect(passkeys.userNames()).toEqual([`${short} phone`]);

    // Joining: the new device names its passkey with the next free name before the other device decides,
    // and is put right once it has (here the other device chose "laptop").
    const tabletPasskeys = new CountingPasskeys('usernames tablet');
    const tablet = new Device(tabletPasskeys);
    const code = await again.service.createPairingCode();
    const read = await tablet.service.readPairingCode(code);
    if (!read.ok) throw new Error('pairing code refused');
    const join = await tablet.tap((s) => s.createJoinRequest(read.pairing));
    if (!join.ok) throw new Error('no add request');
    const check = await again.service.checkAddRequest(code, join.request);
    if (!check.ok) throw new Error('refused');
    // The same next free name the other device suggests (here manatee#01 again: the first passkey is "phone" now).
    expect(tabletPasskeys.userNames()).toEqual([`${short} ${check.suggestedName}`]);
    const waiting = new AbortController();
    const joined = tablet.service.waitForJoin(waiting.signal);
    const approved = await again.confirm({ kind: 'approve-request', request: join.request, name: 'laptop' }, (s) => s.approveAddRequest(join.request, 'laptop'));
    if (!approved.ok) throw new Error('not approved');
    expect(await again.run(approved.value)).toEqual({ ok: true });
    await joined;
    expect(tabletPasskeys.userNames()).toEqual([`${short} laptop`]);
  });
});

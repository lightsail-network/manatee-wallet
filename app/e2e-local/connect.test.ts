// The authorisation page's wallet against the local network: a site's
// operation sent by the wallet once the site acknowledged where to find its
// outcome (the outcome then found there), a call that only needs the fee, a
// site's preimage signed for an entry the site sends, and the refusals that
// must come before any passkey. Nothing but what the site asked for ever
// uses the fee account's sequence number.

import {
  type AuthEntry,
  base64Decode,
  base64Encode,
  bytesToHex,
  decodeScVal,
  encodeXdr,
  deriveRecoveryKeys,
  recoveryCodeToSeed64,
  encodeAccountAddress,
  ed25519KeyPairFromSeed,
  scAddressFromStrKey,
  scvAddress,
  scvVec,
  secureRandomBytes,
} from '@manatee/core';
import {
  type ContractCall,
  prepareClassic,
  readWalletAccount,
  signerChangeOps,
  batchCall,
  buildSiteOperation,
  prepareContractCall,
  readClassicAccount,
  readMinTemporaryTtl,
  readTokenBalance,
  recordAuthorization,
  sitePreimageOf,
  softwareFeePayer,
  submitRecord,
  transferCall,
} from '@manatee/chain';
import { beforeAll, describe, expect, it } from 'vitest';
import localNetworkFile from 'virtual:manatee-local-network';
import type { NetworkFile } from '@manatee/chain';
import type { HandOver } from '../src/connect/protocol';
import { RealConnectService } from '../src/connect/real/RealConnectService';
import type { Approval, Prepared, SigningRequest } from '../src/connect/service';
import { createDeviceStore, memoryBackend, type KeyValueBackend } from '../src/wallet/real/storage/DeviceStore';
import type { WalletSession } from '../src/wallet/types';
import { CountingPasskeys, Device, Exchange, XLM, cfg, network, sleep, taps, typedBack, toActivate } from './kit';
import { mintTestAsset, testAssetOf, type TestAssetFile } from './testAsset';

const passkeys = new CountingPasskeys('connect');
const phone = new Device(passkeys);
let session: WalletSession;
/** The first wallet's recovery code: its backup signer changes the fee account's signers. */
let recoveryWords: readonly string[] = [];
let exchange: Exchange;
/** A site's own funded account, for a site that pays (signAuthEntry). */
const siteSeed = secureRandomBytes(32);
const site = encodeAccountAddress(ed25519KeyPairFromSeed(siteSeed).publicKey);
const sitePayer = softwareFeePayer(site, siteSeed);

/** The page, over a device's storage (or none), with the panel tapped whenever a ceremony waits for it. `listed`: the network lists its assets. */
function page(backend: KeyValueBackend = phone.backend, listed = true): RealConnectService {
  const service = new RealConnectService({ network: listed ? network : { ...network, assets: [] }, passkeys, store: createDeviceStore(backend, 'local') });
  passkeys.prompts.push(service.passkeyPrompt);
  service.passkeyPrompt.subscribe(() => {
    const state = service.passkeyPrompt.state();
    if (state.waiting && state.needsTap) setTimeout(() => taps.tap(() => service.passkeyPrompt.activate()), 0);
  });
  return service;
}

async function prepared(service: RealConnectService, request: SigningRequest): Promise<Extract<Prepared, { ok: true }>> {
  const p = await service.prepare(request);
  if (!p.ok) throw new Error(`refused: ${JSON.stringify(p.stop)}`);
  return p;
}

async function approved(service: RealConnectService): Promise<Extract<Approval, { ok: true }>['signed']> {
  const a = await taps.tap(() => service.approve());
  if (!a.ok) throw new Error(`not approved: ${JSON.stringify(a)}`);
  return a.signed;
}

async function landed(hash: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    const r = await cfg.rpc.getTransaction(hash);
    if (r.status === 'SUCCESS') return;
    if (r.status === 'FAILED') throw new Error(`transaction ${hash} failed`);
    await sleep(500);
  }
  throw new Error(`transaction ${hash} did not land`);
}

const sequenceOf = async (address: string) => {
  const a = await readClassicAccount(cfg, address);
  if (a.state !== 'live') throw new Error('no account');
  return a.value.sequence;
};
const xlmOf = (holder: string) => readTokenBalance(cfg, cfg.nativeToken, holder);
const send = (to: string, amount: bigint): ContractCall => transferCall(cfg.nativeToken, session.address, to, amount);
/** What the page gets for a site's submitOperations with this call. */
const asked = (call: ContractCall, preconditions?: string): SigningRequest => ({ kind: 'operations', operations: [buildSiteOperation({ call })], memo: undefined, preconditions, account: session.address });

/** Sends what was approved, the site acknowledging every hand-over at once: what it was handed. */
async function sent(service: RealConnectService): Promise<HandOver[]> {
  const handed: HandOver[] = [];
  expect(await service.sendOperations(async (d) => void handed.push(d))).toEqual({ status: 'accepted' });
  return handed;
}

beforeAll(async () => {
  exchange = await Exchange.open();
  await exchange.pay(site, 100n * XLM, true);
  // A wallet, the way the screens make one.
  expect(await phone.tap((s) => s.createPasskey())).toEqual({ ok: true });
  expect(await phone.service.confirmNewPasskey()).toEqual({ ok: true });
  const words = await phone.service.getRecoveryCode();
  recoveryWords = [...words];
  expect(await phone.service.checkRecoveryCode(await typedBack(phone.service, words))).toEqual({ ok: true });
  const waiting = await phone.service.getActivation();
  await exchange.pay(waiting.feeAccount, toActivate(5n * XLM), true);
  await phone.service.getActivation();
  expect(await phone.service.runSetup(() => undefined)).toEqual({ ok: true });
  const s = await phone.service.getSession();
  if (!s) throw new Error('no session');
  session = s;
  await exchange.payContract(session.address, 20n * XLM);
});

describe('the authorisation page on the local network', () => {
  it('gives the wallet used last here, its address alone, without a passkey', async () => {
    const service = page();
    const before = passkeys.ceremonies;
    expect(service.lastWallet()).toBe(session.address);
    expect(await service.walletAddress(session.address)).toEqual({ ok: true, address: session.address });
    expect(passkeys.ceremonies).toBe(before);
  });

  it('sends a site’s operation (submitOperations) once the site acknowledged where to find it, done when the network took it; the outcome is found there', async () => {
    const service = page();
    const sequence = await sequenceOf(session.feeAccount);
    const walletBefore = await xlmOf(session.address);
    const review = (await prepared(service, asked(send(site, XLM)))).review;
    expect(review).toMatchObject({ kind: 'transaction', inner: [], call: { fn: 'transfer', contract: cfg.nativeToken } });
    expect(review.fee).toBeGreaterThan(0n);
    const before = passkeys.ceremonies;
    expect(await approved(service)).toEqual({ kind: 'transaction' });
    expect(passkeys.ceremonies - before).toBe(1);
    const handed = await sent(service);
    const last = handed.at(-1) as HandOver;
    expect(last.hashes[0]).toBe(last.txHash);
    expect(JSON.stringify(handed)).not.toContain('signedTxXdr');
    const a = last.authorization;
    if (!a) throw new Error('no authorisation handed over');
    expect(Object.keys(a).sort()).toEqual(['conclusiveUntilLedger', 'expirationLedger', 'nonceKey']);
    // Signed at S, valid until S + 60 (no bounds from the site): conclusive until S + minTemporaryTTL - 1.
    const signedAt = a.expirationLedger - 60;
    expect(a.conclusiveUntilLedger).toBe(signedAt + (await readMinTemporaryTtl(cfg)) - 1);
    expect(signedAt).toBeLessThanOrEqual(last.firstLedger);
    await landed(last.txHash);
    const found = await cfg.rpc.getTransaction(last.txHash);
    // The ledger it is in lies where the site was told to look, and within the authorisation's life.
    expect(found.ledger).toBeGreaterThanOrEqual(last.firstLedger);
    expect(found.ledger).toBeLessThan(last.maxLedger);
    expect(found.ledger).toBeLessThanOrEqual(a.expirationLedger);
    // The nonce entry is there, written in that ledger; the envelope carries, byte for byte, what a site makes of
    // the hand-over: the nonce key's ScAddress (bytes 4 to 40) and nonce (44 to 52), then the expiration ledger.
    const nonce = await cfg.rpc.getLedgerEntries([a.nonceKey]);
    expect(nonce.entries).toHaveLength(1);
    expect(nonce.entries?.[0]?.lastModifiedLedgerSeq).toBe(found.ledger);
    const key = base64Decode(a.nonceKey);
    const pattern = bytesToHex(key.slice(4, 40)) + bytesToHex(key.slice(44, 52)) + a.expirationLedger.toString(16).padStart(8, '0');
    expect(bytesToHex(base64Decode(found.envelopeXdr as string))).toContain(pattern);
    // Only it used the fee account's sequence number; the wallet paid what the call moved.
    expect(await sequenceOf(session.feeAccount)).toBe(sequence + 1n);
    expect(walletBefore - (await xlmOf(session.address))).toBe(XLM);
  });

  it('for submitOperations with the site’s last ledger: the authorisation ends in the ledger before it', async () => {
    const service = page();
    const latest = (await cfg.rpc.getLatestLedger()).sequence;
    const last = latest + 30;
    // PRECOND_V2: no time bounds, ledger bounds [0, last), nothing else.
    const preconditions = base64Encode(encodeXdr((w) => w.u32(2).u32(0).u32(1).u32(0).u32(last).u32(0).i64(0n).u32(0).u32(0)));
    await prepared(service, asked(send(site, XLM), preconditions));
    await approved(service);
    const h = (await sent(service)).at(-1) as HandOver;
    expect(h.authorization?.expirationLedger).toBe(last - 1);
    expect(h.maxLedger).toBeLessThanOrEqual(last);
    await landed(h.txHash);
  });

  it('sends nothing for submitOperations when the site does not acknowledge', async () => {
    const service = page();
    const sequence = await sequenceOf(session.feeAccount);
    await prepared(service, asked(send(site, XLM)));
    await approved(service);
    expect(await service.sendOperations(() => Promise.reject(new Error('no acknowledgement')))).toEqual({ status: 'unreachable' });
    await sleep(2_000);
    expect(await sequenceOf(session.feeAccount)).toBe(sequence);
  });

  it('refuses for submitOperations, before any passkey, what it does not take', async () => {
    const service = page();
    const before = passkeys.ceremonies;
    const operation = buildSiteOperation({ call: send(site, XLM) });
    const stop = async (operations: unknown) => {
      const p = await service.prepare({ kind: 'operations', operations, memo: undefined, preconditions: undefined, account: session.address });
      if (p.ok) throw new Error('prepared');
      return p.stop;
    };
    expect(await stop([operation, operation])).toMatchObject({ kind: 'invalid', code: -5, reason: 'unsupported-option' });
    expect(await stop(Array.from({ length: 101 }, () => 'not base64!'))).toMatchObject({ kind: 'invalid', code: -5, reason: 'unsupported-option' });
    expect(await stop([])).toMatchObject({ kind: 'invalid', code: -3, reason: 'invalid-xdr' });
    expect(await stop([buildSiteOperation({ call: batchCall(session.address, [], 0) })])).toEqual({ kind: 'refused' });
    // As SEP-43's submitOperations says: an entry acting as the payer breaks its rules; one signed already is another path.
    const root = { function: { type: 'contractFn' as const, contract: scAddressFromStrKey(cfg.nativeToken), functionName: 'transfer', args: send(site, XLM).args }, subInvocations: [] };
    expect(await stop([buildSiteOperation({ call: send(site, XLM), auth: [{ credentials: { type: 'sourceAccount' }, rootInvocation: root }] })])).toMatchObject({ kind: 'invalid', code: -3, reason: 'invalid-transaction' });
    const signed: AuthEntry = { credentials: { type: 'address', address: scAddressFromStrKey(session.address), nonce: 1n, signatureExpirationLedger: 1_000_000, signature: scvVec([]) }, rootInvocation: root };
    expect(await stop([buildSiteOperation({ call: send(site, XLM), auth: [signed] })])).toMatchObject({ kind: 'invalid', code: -5, reason: 'unsupported-option' });
    expect(passkeys.ceremonies).toBe(before);
  });

  it('shows a token call on XLM, or on a listed asset, as what it does', async () => {
    const xlm = (await prepared(page(), asked(send(site, XLM)))).review;
    expect(xlm.token).toMatchObject({ fn: 'transfer', title: 'send', asset: { code: 'XLM', domain: 'Stellar', issuer: null }, amount: { kind: 'exact', stroops: XLM }, parts: [{ role: 'to', address: { address: site, muxed: null }, mine: false }] });
    const test = testAssetOf(localNetworkFile as TestAssetFile);
    await mintTestAsset(localNetworkFile as TestAssetFile & NetworkFile, session.address, 5n * XLM);
    // To the issuer, which takes its own asset without a trustline.
    const listed = (await prepared(page(), asked(transferCall(test.contract, session.address, test.issuer, XLM)))).review;
    expect(listed.token).toMatchObject({ title: 'send', asset: { code: test.code, domain: test.domain, issuer: null } });
    // Not a token call: as it is.
    const balance: ContractCall = { contract: cfg.nativeToken, fn: 'balance', args: [scvAddress(session.address)] };
    expect((await prepared(page(), asked(balance))).review.token).toBeNull();
  });

  it('proves an asset it does not list from the ledger: the Stellar Asset Contract, its code and issuer', async () => {
    // The same network without its list: TEST is only a Stellar Asset Contract the ledger proves.
    const test = testAssetOf(localNetworkFile as TestAssetFile);
    const review = (await prepared(page(phone.backend, false), asked(transferCall(test.contract, session.address, test.issuer, XLM)))).review;
    expect(review.token).toMatchObject({ title: 'send', asset: { code: test.code, issuer: test.issuer, domain: null, icon: null } });
  });

  it('pays for a call that needs nothing from the wallet', async () => {
    const service = page();
    const call: ContractCall = { contract: cfg.nativeToken, fn: 'balance', args: [scvAddress(session.address)] };
    await prepared(service, asked(call));
    await approved(service);
    const last = (await sent(service)).at(-1) as HandOver;
    // Nothing from the account: nothing about an authorisation to hand over.
    expect(last).not.toHaveProperty('authorization');
    await landed(last.txHash);
  });

  it('finds the passkey in two steps on a device that has no record of it', async () => {
    const service = page(memoryBackend());
    expect(service.lastWallet()).toBeNull();
    await prepared(service, asked(send(site, XLM)));
    const before = passkeys.ceremonies;
    await approved(service);
    expect(passkeys.ceremonies - before).toBe(2);
    await landed(((await sent(service)).at(-1) as HandOver).txHash);
    // Remembered: one passkey next time.
    expect(service.lastWallet()).toBe(session.address);
  });

  it('refuses before any passkey: the fee account paying for someone, the wallet itself, a call that would fail', async () => {
    const service = page();
    const before = passkeys.ceremonies;
    const sequence = await sequenceOf(session.feeAccount);
    const stop = async (call: ContractCall) => {
      const p = await service.prepare(asked(call));
      if (p.ok) throw new Error('prepared');
      return p.stop;
    };
    // The fee account's signature on the envelope would authorise this: source-account credentials.
    expect(await stop(transferCall(cfg.nativeToken, session.feeAccount, site, XLM))).toMatchObject({ kind: 'invalid', reason: 'foreign-authorization' });
    expect(await stop(batchCall(session.address, [], 0))).toEqual({ kind: 'refused' });
    expect(await stop(send(site, 10_000n * XLM))).toMatchObject({ kind: 'would-fail' });
    expect(passkeys.ceremonies).toBe(before);
    expect(await sequenceOf(session.feeAccount)).toBe(sequence);
  });

  for (const kind of ['address', 'addressV2'] as const) {
    it(`signs a site's preimage (${kind}); the site puts the signature in and pays`, async () => {
      const service = page();
      const call = send(site, XLM);
      const recorded = (await recordAuthorization(cfg, { source: site, call })).find((e) => e.credentials.type !== 'sourceAccount');
      if (!recorded || recorded.credentials.type === 'sourceAccount') throw new Error('no entry for the wallet');
      const latest = (await cfg.rpc.getLatestLedger()).sequence;
      const entry: AuthEntry = { ...recorded, credentials: { ...recorded.credentials, type: kind, signatureExpirationLedger: latest + 100 } };
      const review = (await prepared(service, { kind: 'entry', preimage: sitePreimageOf(network.networkPassphrase, entry), account: session.address })).review;
      expect(review).toMatchObject({ kind: 'entry', fee: null, call: { fn: 'transfer' } });
      expect(review.minutes).toBeGreaterThanOrEqual(7);
      const signed = await approved(service);
      if (signed.kind !== 'entry') throw new Error('not an entry');
      expect(signed.signerAddress).toBe(session.address);
      const signature = decodeScVal(base64Decode(signed.signedAuthEntry));
      const filled: AuthEntry = { ...entry, credentials: { ...entry.credentials, signature } as AuthEntry['credentials'] };
      const before = await xlmOf(site);
      const done = await prepareContractCall(cfg, { feePayer: sitePayer, call, presignedEntries: [filled], label: 'site pays' });
      const { outcome } = await submitRecord(cfg, done.record, { feePayer: sitePayer });
      expect(outcome.status).toBe('confirmed');
      expect((await xlmOf(site)) - before).toBe(XLM - (outcome.status === 'confirmed' ? outcome.feeCharged : 0n));
    });
  }

  it('refuses a preimage for another network, or that lasts too long', async () => {
    const service = page();
    const call = send(site, XLM);
    const recorded = (await recordAuthorization(cfg, { source: site, call }))[0] as AuthEntry;
    const latest = (await cfg.rpc.getLatestLedger()).sequence;
    const at = (expiry: number): AuthEntry => ({ ...recorded, credentials: { ...(recorded.credentials as Extract<AuthEntry['credentials'], { type: 'address' }>), signatureExpirationLedger: expiry } });
    const p1 = await service.prepare({ kind: 'entry', preimage: sitePreimageOf('Some Other Network', at(latest + 100)), account: session.address });
    expect(p1).toMatchObject({ ok: false, stop: { reason: 'network-mismatch' } });
    const p2 = await service.prepare({ kind: 'entry', preimage: sitePreimageOf(network.networkPassphrase, at(latest + 1000)), account: session.address });
    expect(p2).toMatchObject({ ok: false, stop: { reason: 'expiry-too-long' } });
  });

  it('connects another wallet than the one used last here, and remembers it', async () => {
    // A second wallet, made with a passkey of the same password manager on another device.
    const tablet = new Device(passkeys);
    expect(await tablet.tap((s) => s.createPasskey())).toEqual({ ok: true });
    expect(await tablet.service.confirmNewPasskey()).toEqual({ ok: true });
    const second = passkeys.credentialIds().at(-1) as Uint8Array;
    const words = await tablet.service.getRecoveryCode();
    expect(await tablet.service.checkRecoveryCode(await typedBack(tablet.service, words))).toEqual({ ok: true });
    const waiting = await tablet.service.getActivation();
    await exchange.pay(waiting.feeAccount, toActivate(5n * XLM), true);
    await tablet.service.getActivation();
    expect(await tablet.service.runSetup(() => undefined)).toEqual({ ok: true });
    const other = await tablet.service.getSession();
    if (!other) throw new Error('no second wallet');

    const service = page();
    expect(service.lastWallet()).toBe(session.address);
    passkeys.pickNext(second);
    const before = passkeys.ceremonies;
    expect(await taps.tap(() => service.signIn())).toEqual({ ok: true, address: other.address });
    expect(passkeys.ceremonies - before).toBe(1);
    // The next request on this device finds it.
    expect(page().lastWallet()).toBe(other.address);
  });

  it('stops for a passkey whose wallet is not set up', async () => {
    const unfinished = new Device(passkeys);
    expect(await unfinished.tap((s) => s.createPasskey())).toEqual({ ok: true });
    expect(await unfinished.service.confirmNewPasskey()).toEqual({ ok: true });
    const service = page();
    passkeys.pickNext(passkeys.credentialIds().at(-1) as Uint8Array);
    expect(await taps.tap(() => service.signIn())).toEqual({ ok: false, reason: 'not-ready' });
  });

  // Last: it takes the passkey's fee key off the fee account.
  it('does not let another passkey sign whose fee key is not a signer of the fee account', async () => {
    const backup = deriveRecoveryKeys(recoveryCodeToSeed64(recoveryWords.join(' '))).backupFeeSigner;
    const payer = softwareFeePayer(session.feeAccount, backup.secretKey);
    const first = passkeys.credentialIds()[0] as Uint8Array;
    const account = await readWalletAccount(cfg, session.address);
    if (account.state === 'missing') throw new Error('no account');
    const rule = account.value.view.passkeys.find((p) => p.passkey.credentialId.every((b, i) => b === first[i]));
    if (!rule) throw new Error('no rule for the first passkey');
    const off = await prepareClassic(cfg, { feePayer: payer, operations: signerChangeOps({ remove: [rule.passkey.feePublicKey] }, session.feeAccount), label: 'take off' });
    expect((await submitRecord(cfg, off, { feePayer: payer })).outcome.status).toBe('confirmed');

    // A device with no record of the passkey: nothing is known to check before the tap.
    const service = page(memoryBackend());
    await prepared(service, asked(send(site, XLM)));
    passkeys.pickNext(first);
    expect(await taps.tap(() => service.choosePasskey(session.address))).toEqual({ ok: false, reason: 'not-ready' });
  });

  it('started every passkey prompt from a tap', () => {
    expect(taps.violations).toEqual([]);
  });
});


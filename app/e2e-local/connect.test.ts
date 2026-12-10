// The authorisation page's wallet against the local network: a site's bare
// transaction signed and handed back, sent by the wallet, a call that only
// needs the fee, a site's preimage signed for an entry the site sends, and
// the refusals that must come before any passkey. Nothing but what the site
// asked for ever uses the fee account's sequence number.

import {
  type AuthEntry,
  base64Decode,
  decodeScVal,
  deriveRecoveryKeys,
  recoveryCodeToSeed64,
  encodeAccountAddress,
  ed25519KeyPairFromSeed,
  scvAddress,
  secureRandomBytes,
} from '@manatee/core';
import {
  type ContractCall,
  prepareClassic,
  readWalletAccount,
  signerChangeOps,
  batchCall,
  buildSiteTransaction,
  prepareContractCall,
  readClassicAccount,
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
import { RealConnectService } from '../src/connect/real/RealConnectService';
import type { Approval, Prepared, SigningRequest } from '../src/connect/service';
import { createDeviceStore, memoryBackend, type KeyValueBackend } from '../src/wallet/real/storage/DeviceStore';
import type { WalletSession } from '../src/wallet/types';
import { CountingPasskeys, Device, Exchange, XLM, cfg, network, sleep, taps, typedBack } from './kit';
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
const bare = (call: ContractCall, source = session.feeAccount) => buildSiteTransaction(network.networkPassphrase, { source, call, timeoutSeconds: 300 });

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
  await exchange.pay(waiting.feeAccount, 5n * XLM, true);
  await phone.service.getActivation();
  expect(await phone.service.runSetup(() => undefined)).toEqual({ ok: true });
  const s = await phone.service.getSession();
  if (!s) throw new Error('no session');
  session = s;
  await exchange.payContract(session.address, 20n * XLM);
});

describe('the authorisation page on the local network', () => {
  it('gives the wallet used last here and its fee account, without a passkey', async () => {
    const service = page();
    const before = passkeys.ceremonies;
    expect(service.lastWallet()).toBe(session.address);
    expect(await service.walletAddress(session.address)).toEqual({ ok: true, address: session.address, feeAccount: session.feeAccount });
    expect(passkeys.ceremonies).toBe(before);
  });

  it('signs a bare transaction and hands it back; the site sends it; only it uses the sequence number', async () => {
    const service = page();
    const sequence = await sequenceOf(session.feeAccount);
    const walletBefore = await xlmOf(session.address);
    const review = (await prepared(service, { kind: 'transaction', xdr: bare(send(site, XLM)), submit: false, account: session.address })).review;
    expect(review).toMatchObject({ kind: 'transaction', feeOnly: false, inner: [], call: { fn: 'transfer', contract: cfg.nativeToken } });
    expect(review.fee).toBeGreaterThan(0n);
    const before = passkeys.ceremonies;
    const signed = await approved(service);
    expect(passkeys.ceremonies - before).toBe(1);
    if (signed.kind !== 'transaction') throw new Error('not a transaction');
    expect(signed.signerAddress).toBe(session.address);
    expect(signed.txHash).toMatch(/^[0-9a-f]{64}$/);
    // The site sends it, as it was handed back.
    const sent = await cfg.rpc.sendTransaction(signed.signedTxXdr);
    expect(sent.status).toBe('PENDING');
    await landed(signed.txHash);
    expect(await sequenceOf(session.feeAccount)).toBe(sequence + 1n);
    expect(walletBefore - (await xlmOf(session.address))).toBe(XLM);
  });

  it('takes a fully prepared transaction too, and sets the sequence number and fee itself', async () => {
    const service = page();
    const sequence = await sequenceOf(session.feeAccount);
    // A site that read a sequence number long gone and put in a fee of its own.
    const full = buildSiteTransaction(network.networkPassphrase, { source: session.feeAccount, call: send(site, XLM), sequence: sequence - 5n, timeoutSeconds: 300 });
    await prepared(service, { kind: 'transaction', xdr: full, submit: false, account: session.address });
    const signed = await approved(service);
    if (signed.kind !== 'transaction') throw new Error('not a transaction');
    expect((await cfg.rpc.sendTransaction(signed.signedTxXdr)).status).toBe('PENDING');
    await landed(signed.txHash);
    expect(await sequenceOf(session.feeAccount)).toBe(sequence + 1n);
  });

  it('sends it itself when asked, handing every envelope over first, and answers once it is on the ledger', async () => {
    const service = page();
    await prepared(service, { kind: 'transaction', xdr: bare(send(site, XLM)), submit: true, account: session.address });
    await approved(service);
    const handed: string[] = [];
    const out = await service.send((d) => void handed.push(d.txHash));
    expect(out.status).toBe('success');
    if (out.status !== 'success') return;
    expect(handed.at(-1)).toBe(out.txHash);
    // Already final: the RPC has it.
    expect((await cfg.rpc.getTransaction(out.txHash)).status).toBe('SUCCESS');
  });

  it('shows a token call on XLM, or on a listed asset, as what it does', async () => {
    const xlm = (await prepared(page(), { kind: 'transaction', xdr: bare(send(site, XLM)), submit: false, account: session.address })).review;
    expect(xlm.token).toMatchObject({ fn: 'transfer', title: 'send', asset: { code: 'XLM', domain: 'Stellar', issuer: null }, amount: { kind: 'exact', stroops: XLM }, parts: [{ role: 'to', address: { address: site, muxed: null }, mine: false }] });
    const test = testAssetOf(localNetworkFile as TestAssetFile);
    await mintTestAsset(localNetworkFile as TestAssetFile & NetworkFile, session.address, 5n * XLM);
    // To the issuer, which takes its own asset without a trustline.
    const listed = (await prepared(page(), { kind: 'transaction', xdr: bare(transferCall(test.contract, session.address, test.issuer, XLM)), submit: false, account: session.address })).review;
    expect(listed.token).toMatchObject({ title: 'send', asset: { code: test.code, domain: test.domain, issuer: null } });
    // Not a token call: as it is.
    const balance: ContractCall = { contract: cfg.nativeToken, fn: 'balance', args: [scvAddress(session.address)] };
    expect((await prepared(page(), { kind: 'transaction', xdr: bare(balance), submit: false, account: session.address })).review.token).toBeNull();
  });

  it('proves an asset it does not list from the ledger: the Stellar Asset Contract, its code and issuer', async () => {
    // The same network without its list: TEST is only a Stellar Asset Contract the ledger proves.
    const test = testAssetOf(localNetworkFile as TestAssetFile);
    const review = (await prepared(page(phone.backend, false), { kind: 'transaction', xdr: bare(transferCall(test.contract, session.address, test.issuer, XLM)), submit: false, account: session.address })).review;
    expect(review.token).toMatchObject({ title: 'send', asset: { code: test.code, issuer: test.issuer, domain: null, icon: null } });
  });

  it('pays for a call that needs nothing from the wallet', async () => {
    const service = page();
    const call: ContractCall = { contract: cfg.nativeToken, fn: 'balance', args: [scvAddress(session.address)] };
    const review = (await prepared(service, { kind: 'transaction', xdr: bare(call), submit: true, account: session.address })).review;
    expect(review.feeOnly).toBe(true);
    await approved(service);
    const out = await service.send(() => undefined);
    expect(out.status).toBe('success');
    if (out.status !== 'success') return;
    await landed(out.txHash);
  });

  it('finds the passkey in two steps on a device that has no record of it', async () => {
    const service = page(memoryBackend());
    expect(service.lastWallet()).toBeNull();
    await prepared(service, { kind: 'transaction', xdr: bare(send(site, XLM)), submit: true, account: session.address });
    const before = passkeys.ceremonies;
    await approved(service);
    expect(passkeys.ceremonies - before).toBe(2);
    const out = await service.send(() => undefined);
    expect(out.status).toBe('success');
    if (out.status === 'success') await landed(out.txHash);
    // Remembered: one passkey next time.
    expect(service.lastWallet()).toBe(session.address);
  });

  it('refuses before any passkey: the fee account paying for someone, the wallet itself, another source, a call that would fail', async () => {
    const service = page();
    const before = passkeys.ceremonies;
    const sequence = await sequenceOf(session.feeAccount);
    const stop = async (xdr: string) => {
      const p = await service.prepare({ kind: 'transaction', xdr, submit: false, account: session.address });
      if (p.ok) throw new Error('prepared');
      return p.stop;
    };
    // The fee account's signature on the envelope would authorise this: source-account credentials.
    expect(await stop(bare(transferCall(cfg.nativeToken, session.feeAccount, site, XLM)))).toMatchObject({ kind: 'invalid', reason: 'foreign-authorization' });
    expect(await stop(bare(batchCall(session.address, [], 0)))).toEqual({ kind: 'refused' });
    expect(await stop(bare(send(site, XLM), site))).toMatchObject({ kind: 'invalid', code: -5, reason: 'unsupported-source' });
    expect(await stop(bare(send(site, 10_000n * XLM)))).toMatchObject({ kind: 'would-fail' });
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
    await exchange.pay(waiting.feeAccount, 5n * XLM, true);
    await tablet.service.getActivation();
    expect(await tablet.service.runSetup(() => undefined)).toEqual({ ok: true });
    const other = await tablet.service.getSession();
    if (!other) throw new Error('no second wallet');

    const service = page();
    expect(service.lastWallet()).toBe(session.address);
    passkeys.pickNext(second);
    const before = passkeys.ceremonies;
    expect(await taps.tap(() => service.signIn())).toEqual({ ok: true, address: other.address, feeAccount: other.feeAccount });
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
    await prepared(service, { kind: 'transaction', xdr: bare(send(site, XLM)), submit: false, account: session.address });
    passkeys.pickNext(first);
    expect(await taps.tap(() => service.choosePasskey(session.address))).toEqual({ ok: false, reason: 'not-ready' });
  });

  it('started every passkey prompt from a tap', () => {
    expect(taps.violations).toEqual([]);
  });
});


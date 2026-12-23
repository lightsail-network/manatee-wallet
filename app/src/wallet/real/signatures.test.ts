// What a passkey's confirmation signs with each kind of rule, from the wallet
// and from the authorisation page, and where the two answer differently. The
// passkeys are software ones, and every signature is checked.
//
// Without a page, as in operations.test.ts: a software passkey does not sign in jsdom.
// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as chain from '@manatee/chain';
import * as core from '@manatee/core';
import { ruleOf } from '../../../test/accountNetwork';
import { signedInWallet } from '../../../test/realWallet';
import { TESTNET } from '../../config/networks';
import { RealConnectService } from '../../connect/real/RealConnectService';
import { WALLET_ADDRESS } from '../mock/fixtures';
import { chainConfigFor } from './chainConfig';
import type { PasskeyAssertion, PasskeyProvider } from './passkeys/PasskeyProvider';
import { SoftPasskeyProvider } from './passkeys/SoftPasskeyProvider';
import { lateAssertion, signaturesFor, signersOf } from './signatures';
import { createDeviceStore, memoryBackend } from './storage/DeviceStore';

type Kind = core.PasskeyRule['kind'];
const KINDS: readonly Kind[] = ['p256', 'p256-hardened', 'ml-dsa-passkey'];

const cfg = chainConfigFor(TESTNET, TESTNET.rpcUrl)!;
const contracts = chain.walletContracts(cfg);
const contractId = core.decodeContractAddress(WALLET_ADDRESS);
const digest = new Uint8Array(32).fill(7);
const wiped = (bytes: Uint8Array) => bytes.every((b) => b === 0);

/** A passkey with a rule of `kind`, and its confirmation of `digest`. */
async function passkeyOf(kind: Kind, seed = 4) {
  const algorithm = kind === 'ml-dsa-passkey' ? 'ML-DSA-87' : 'P-256';
  const passkeys = new SoftPasskeyProvider({ relyingParty: { id: TESTNET.rpId, name: 'Manatee Wallet', origin: TESTNET.origin }, seed: new Uint8Array(32).fill(seed), algorithm, algorithms: [core.COSE_ALGORITHM[algorithm]] });
  const created = await passkeys.create({ userId: core.buildUserId(contractId), userName: 'manatee#01', challenge: new Uint8Array(32) });
  if (!created.ok || !created.value.prf) throw new Error('no passkey');
  const { credentialId, publicKey, prf } = created.value;
  const hardeningKey = core.deriveHardeningKeyPair(prf, contractId).publicKey;
  const op = core.addPasskeyRuleOp({
    contracts,
    name: 'manatee#01',
    passkey: { credentialId, publicKey, feePublicKey: core.deriveFeeKeyPair(prf, contractId).publicKey },
    ...(kind === 'p256-hardened' ? { hardeningKeyHash: core.mlDsaPublicKeyHash(hardeningKey) } : {}),
  });
  const rule = core.accountView([ruleOf(1, op as Extract<core.Op, { op: 'AddRule' }>)], chain.knownVerifiers(cfg)).passkeys[0];
  if (rule?.kind !== kind) throw new Error(`not a ${kind} rule`);
  const confirm = async (): Promise<PasskeyAssertion> => {
    const result = await passkeys.get({ challenge: digest });
    if (!result.ok) throw new Error('not confirmed');
    return result.value;
  };
  return { rule, publicKey, hardeningKey, confirm };
}
type Passkey = Awaited<ReturnType<typeof passkeyOf>>;

/** The rule as it is with the signers on one verifier gone. */
function without(rule: core.PasskeyRule, verifier: string): core.PasskeyRule {
  return { ...rule, rule: { ...rule.rule, signers: rule.rule.signers.filter((s) => s.type !== 'External' || s.verifier !== verifier) } };
}

/** Each signature is its signer's over `digest`, in the order of the rule's signers. */
function expectSigned(signatures: readonly core.SignerSignature[], { rule, publicKey, hardeningKey }: Passkey, a: PasskeyAssertion): void {
  expect(signatures.map((s) => s.signer)).toEqual(rule.rule.signers);
  const [own, hardening] = signatures;
  expect(core.verifyPasskeyAssertion(publicKey, a)).toBe(true);
  expect(own?.sigData).toEqual(core.passkeyAssertionSigData(publicKey, a));
  if (rule.kind !== 'p256-hardened') return expect(hardening).toBeUndefined();
  expect(hardening?.sigData.slice(0, hardeningKey.length)).toEqual(hardeningKey);
  expect(core.mlDsaVerifyAuthDigest(hardening!.sigData.slice(hardeningKey.length), digest, hardeningKey)).toBe(true);
}

/** The wallet, signed in with a passkey of this key, asked to sign with `rule`. */
async function walletSigns(rule: core.PasskeyRule, passkeyKey: core.PasskeyPublicKey, a: PasskeyAssertion) {
  const { service } = await signedInWallet();
  const session = service['session']!;
  session.passkeyKey = passkeyKey;
  return service['verifiedSignatures'](session, { rule, unsigned: { digest } } as Parameters<(typeof service)['verifiedSignatures']>[1], Promise.resolve({ ok: true, value: a }));
}

/** The authorisation page asked for the same; `passkeyKey` null: not read yet. */
function pageSigns(rule: core.PasskeyRule, passkeyKey: core.PasskeyPublicKey | null, a: PasskeyAssertion) {
  const service = new RealConnectService({ network: TESTNET, passkeys: {} as PasskeyProvider, store: createDeviceStore(memoryBackend(), TESTNET.id) });
  const pending = { wallet: { contractId } } as Parameters<(typeof service)['signWith']>[1];
  return service['signWith'](cfg, pending, { rule, credentialId: a.credentialId, passkeyKey }, digest, a);
}

/** The keys derived from PRF outputs since the passkeys were made. */
function watchKeys() {
  const hardening = vi.spyOn(core, 'deriveHardeningKeyPair');
  const fee = vi.spyOn(core, 'deriveFeeSeed');
  return {
    hardening: () => hardening.mock.results.map((r) => (r.value as core.MlDsaKeyPair).secretKey),
    fee: () => fee.mock.results.map((r) => r.value as Uint8Array),
  };
}

describe('the signers of a rule, and their signatures', () => {
  it.each(KINDS)('%s: signs with every signer of the rule, and leaves the PRF output to the caller', async (kind) => {
    const passkey = await passkeyOf(kind);
    const a = await passkey.confirm();
    const prf = a.prf.slice();
    const keys = watchKeys();
    const { passkey: own, hardening } = signersOf(cfg, passkey.rule);
    expect([own, hardening]).toEqual([passkey.rule.rule.signers[0], passkey.rule.rule.signers[1] ?? null]);
    const passkeyKey = kind === 'ml-dsa-passkey' ? passkey.publicKey : undefined;
    expectSigned(signaturesFor({ passkey: own!, hardening }, a, { passkeyKey, contractId, digest }), passkey, a);
    expect(a.prf).toEqual(prf);
    expect(keys.hardening().every(wiped)).toBe(true);
  });

  it('has null for a signer the rule should have and does not, and signs with the passkey alone when told to', async () => {
    const passkey = await passkeyOf('p256-hardened');
    const a = await passkey.confirm();
    const signers = signersOf(cfg, without(passkey.rule, contracts.mlDsaVerifier));
    expect(signers).toEqual({ passkey: passkey.rule.rule.signers[0], hardening: null });
    expect(signersOf(cfg, without(passkey.rule, contracts.p256Verifier))).toEqual({ passkey: null, hardening: passkey.rule.rule.signers[1] });
    expect(signaturesFor({ passkey: signers.passkey!, hardening: null }, a, { passkeyKey: undefined, contractId, digest })).toHaveLength(1);
  });

  it('refuses another PRF output than the hardening key came from, and wipes the key it gave', async () => {
    const passkey = await passkeyOf('p256-hardened');
    const a = { ...(await passkey.confirm()), prf: new Uint8Array(32).fill(9) };
    const [own, hardening] = passkey.rule.rule.signers;
    const keys = watchKeys();
    expect(() => signaturesFor({ passkey: own!, hardening: hardening! }, a, { passkeyKey: undefined, contractId, digest })).toThrow(chain.SignerMismatchError);
    expect(keys.hardening().map(wiped)).toEqual([true]);
  });

  it('refuses an ML-DSA passkey without its key, or with another one', async () => {
    const passkey = await passkeyOf('ml-dsa-passkey');
    const a = await passkey.confirm();
    const signers = { passkey: passkey.rule.rule.signers[0]!, hardening: null };
    for (const passkeyKey of [undefined, (await passkeyOf('ml-dsa-passkey', 5)).publicKey]) {
      expect(() => signaturesFor(signers, a, { passkeyKey, contractId, digest })).toThrow(chain.SignerMismatchError);
    }
  });

  it('wipes the PRF output of an assertion nobody waits for any more', async () => {
    const a = await (await passkeyOf('p256')).confirm();
    lateAssertion({ ok: true, value: a });
    expect(wiped(a.prf)).toBe(true);
    expect(() => lateAssertion({ ok: false, reason: 'cancelled' })).not.toThrow();
  });
});

describe.each(KINDS)('a confirmation with a rule of kind %s', (kind) => {
  let passkey: Passkey;
  let a: PasskeyAssertion;
  let keys: ReturnType<typeof watchKeys>;
  beforeEach(async () => {
    passkey = await passkeyOf(kind);
    a = await passkey.confirm();
    keys = watchKeys();
  });
  const hardeningKeysMade = kind === 'p256-hardened' ? 1 : 0;

  it('signs in the wallet, and leaves no PRF output and no hardening key', async () => {
    const signed = await walletSigns(passkey.rule, passkey.publicKey, a);
    if (!signed.ok) throw new Error(signed.reason);
    expectSigned(signed.signatures, passkey, a);
    expect(wiped(a.prf)).toBe(true);
    expect(keys.hardening().map(wiped)).toEqual(Array(hardeningKeysMade).fill(true));
  });

  it('signs in the authorisation page the same, and gives it the fee key’s seed', async () => {
    const seed = core.hkdfSeed(a.prf, core.feeInfo(contractId));
    const signed = await pageSigns(passkey.rule, passkey.publicKey, a);
    if (!signed.ok) throw new Error(signed.reason);
    expectSigned(signed.signatures, passkey, a);
    expect(signed.feeSeed).toEqual(seed);
    expect(wiped(a.prf)).toBe(true);
    expect(keys.hardening().map(wiped)).toEqual(Array(hardeningKeysMade).fill(true));
  });

  it('is as good as cancelled in both when another passkey made it', async () => {
    const other = await (await passkeyOf(kind, 5)).confirm();
    // The right PRF output, so that only the passkey's own signature is wrong.
    const mixed = () => ({ ...other, prf: a.prf.slice() });
    expect(await walletSigns(passkey.rule, passkey.publicKey, mixed())).toEqual({ ok: false, reason: 'cancelled' });
    expect(await pageSigns(passkey.rule, passkey.publicKey, mixed())).toEqual({ ok: false, reason: 'cancelled' });
  });

  it('throws from the wallet without the passkey’s signer, and is as good as cancelled in the page', async () => {
    const rule = without(passkey.rule, kind === 'ml-dsa-passkey' ? contracts.mlDsaPasskeyVerifier! : contracts.p256Verifier);
    const again = { ...a, prf: a.prf.slice() };
    const refused = await walletSigns(rule, passkey.publicKey, a).catch((error: unknown) => error);
    expect(refused).toEqual(new Error('a passkey rule without a passkey signer'));
    expect(refused).not.toBeInstanceOf(chain.SignerMismatchError);
    expect(await pageSigns(rule, passkey.publicKey, again)).toEqual({ ok: false, reason: 'cancelled' });
    expect([a.prf, again.prf, ...keys.fee()].map(wiped)).toEqual([true, true, true]);
  });
});

describe('a confirmation the two take differently', () => {
  it('a hardened rule without its ML-DSA signer: the wallet signs with the passkey alone, the page does not sign', async () => {
    const passkey = await passkeyOf('p256-hardened');
    const rule = without(passkey.rule, contracts.mlDsaVerifier);
    const [a, b] = [await passkey.confirm(), await passkey.confirm()];
    const keys = watchKeys();
    expect(await walletSigns(rule, passkey.publicKey, a)).toEqual({ ok: true, signatures: [{ signer: rule.rule.signers[0], sigData: core.passkeySigData(a) }] });
    expect(await pageSigns(rule, passkey.publicKey, b)).toEqual({ ok: false, reason: 'cancelled' });
    expect(keys.hardening()).toEqual([]);
    expect([a.prf, b.prf, ...keys.fee()].map(wiped)).toEqual([true, true, true]);
  });

  it('another PRF output than the rule’s keys came from: the page never signs, the wallet only with a rule that needs none', async () => {
    const other = new Uint8Array(32).fill(9);
    for (const kind of KINDS) {
      const passkey = await passkeyOf(kind);
      const [a, b] = [{ ...(await passkey.confirm()), prf: other.slice() }, { ...(await passkey.confirm()), prf: other.slice() }];
      expect(await walletSigns(passkey.rule, passkey.publicKey, a)).toMatchObject(kind === 'p256-hardened' ? { ok: false, reason: 'cancelled' } : { ok: true });
      expect(await pageSigns(passkey.rule, passkey.publicKey, b)).toEqual({ ok: false, reason: 'cancelled' });
      expect([a.prf, b.prf].map(wiped)).toEqual([true, true]);
    }
  });

  it('an ML-DSA passkey’s key not read yet: the page reads it, and does not sign without it', async () => {
    const passkey = await passkeyOf('ml-dsa-passkey');
    const read = vi.spyOn(chain, 'passkeyKeyOf');
    const signs = async () => {
      const a = await passkey.confirm();
      const signed = await pageSigns(passkey.rule, null, a);
      expect(wiped(a.prf)).toBe(true);
      return signed;
    };
    read.mockResolvedValueOnce({ state: 'ok', publicKey: passkey.publicKey });
    expect(await signs()).toMatchObject({ ok: true });
    read.mockResolvedValueOnce({ state: 'not-registered' });
    expect(await signs()).toEqual({ ok: false, reason: 'cancelled' });
    read.mockRejectedValueOnce(new chain.NetworkError('offline'));
    expect(await signs()).toEqual({ ok: false, reason: 'network' });
  });
});

it('a signature that is no signature at all throws from both', async () => {
  const passkey = await passkeyOf('p256-hardened');
  const broken = async () => ({ ...(await passkey.confirm()), signature: new Uint8Array(8) });
  await expect(walletSigns(passkey.rule, passkey.publicKey, await broken())).rejects.toThrow(core.ManateeError);
  await expect(pageSigns(passkey.rule, passkey.publicKey, await broken())).rejects.toThrow(core.ManateeError);
});

// Creating a wallet, without a network: what is stored before what, and when
// each secret goes. The passkeys are software ones; the network's answers are
// each test's.
//
// Without a page, as in operations.test.ts: a software passkey does not sign in jsdom.
// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as chain from '@manatee/chain';
import * as core from '@manatee/core';
import { TESTNET } from '../../config/networks';
import { forgetDeployKey, setDeployKey, suppliedDeployKey } from '../../debug/deployKey';
import { fromBase64Url } from '../../lib/base64url';
import { SETUP_STEPS, type SetupStep } from '../types';
import { chainConfigFor } from './chainConfig';
import type { CeremonyResult } from './passkeys/PasskeyProvider';
import { SoftPasskeyProvider } from './passkeys/SoftPasskeyProvider';
import { RealWalletService } from './RealWalletService';
import { createDeviceStore, memoryBackend } from './storage/DeviceStore';
import { SAMPLE_SUBMISSIONS } from './storage/samples';

const XLM = 10_000_000n;
const cfg = chainConfigFor(TESTNET, TESTNET.rpcUrl)!;
const wiped = (bytes: Uint8Array) => bytes.every((b) => b === 0);
const transaction = (label: string, digit: string): chain.TxRecord => ({ ...SAMPLE_SUBMISSIONS[0]!.record, label, hash: digit.repeat(64) });

beforeEach(() => {
  vi.stubGlobal('fetch', async () => {
    throw new TypeError('no network in unit tests');
  });
  vi.spyOn(chain.RpcClient.prototype, 'getLatestLedger').mockResolvedValue({ sequence: 1000 } as never);
  vi.spyOn(chain, 'lookupRecoveryIndex').mockResolvedValue(null);
});

afterEach(() => forgetDeployKey());

/** A browser: its passkeys and its storage, and the secrets made on it. */
function browser() {
  const passkeys = new SoftPasskeyProvider({ relyingParty: { id: TESTNET.rpId, name: 'Manatee Wallet', origin: TESTNET.origin }, seed: new Uint8Array(32).fill(4) });
  const store = createDeviceStore(memoryBackend(), TESTNET.id);
  const made = vi.spyOn(passkeys, 'create');
  const asked = vi.spyOn(passkeys, 'get');
  const deployKeys = vi.spyOn(core, 'generateEphemeralKeyPair');
  const feeSeeds = vi.spyOn(core, 'deriveFeeSeed');
  const hardeningKeys = vi.spyOn(core, 'deriveHardeningKeyPair');
  const recoveryKeys = vi.spyOn(core, 'deriveRecoveryKeys');
  return {
    passkeys,
    store,
    asked,
    load: () => new RealWalletService({ network: TESTNET, passkeys, store }),
    deployKeys: () => deployKeys.mock.results.map((r) => (r.value as core.Ed25519KeyPair).secretKey),
    /** What a ceremony or a recovery code gave, and the keys derived from it. */
    async otherSecrets(): Promise<Uint8Array[]> {
      const ended = await Promise.all([...made.mock.results, ...asked.mock.results].map((r) => r.value as Promise<CeremonyResult<{ prf: Uint8Array | null }>>));
      return [
        ...ended.flatMap((r) => (r.ok && r.value.prf ? [r.value.prf] : [])),
        ...feeSeeds.mock.results.map((r) => r.value as Uint8Array),
        ...hardeningKeys.mock.results.map((r) => (r.value as core.MlDsaKeyPair).secretKey),
        ...recoveryKeys.mock.results.flatMap((r) => {
          const keys = r.value as core.RecoveryKeys;
          return [keys.signing.secretKey, keys.lookup.secretKey, keys.backupFeeSigner.secretKey];
        }),
      ];
    },
  };
}

/** Up to the recovery code shown: its words, and the asked ones as typed back. */
async function toRecoveryCode(service: RealWalletService) {
  expect(await service.createPasskey('P-256')).toEqual({ ok: true });
  expect(await service.confirmNewPasskey()).toEqual({ ok: true });
  const words = await service.getRecoveryCode();
  const entries = (await service.getRecoveryCheckPositions()).map((position) => ({ position, value: words[position - 1]! }));
  return { words, entries };
}

describe('a wallet being created', () => {
  it('stores the plan before the fee address can be shown, and lets the deploy key and the words go only then', async () => {
    const { store, load, deployKeys, otherSecrets } = browser();
    const service = load();
    const { words, entries } = await toRecoveryCode(service);
    expect(words).toHaveLength(24);
    expect(await service.getCreation()).toEqual({ stage: 'recovery-code' });
    vi.spyOn(chain, 'readClassicAccount').mockResolvedValue({ state: 'missing' });

    vi.spyOn(store, 'write').mockRejectedValueOnce(new Error('storage is full'));
    await expect(service.checkRecoveryCode(entries)).rejects.toThrow('storage is full');
    await expect(service.getActivation()).rejects.toThrow('no wallet is being created');
    // Kept, so the check can be made again.
    expect(await service.getRecoveryCode()).toEqual(words);
    expect(deployKeys().map(wiped)).toEqual([false]);

    expect(await service.checkRecoveryCode(entries)).toEqual({ ok: true });
    const stored = store.readNow('creation');
    expect(stored).toMatchObject({ stage: 'awaiting-funds', passkey: { algorithm: 'P-256', name: 'manatee#01' }, pending: null, setupDone: [] });
    expect((await service.getActivation()).feeAccount).toBe(stored?.plan.feeAccount);
    expect(await service.getCreation()).toEqual({ stage: 'activate' });
    expect(await service.getRecoveryCode()).toEqual([]);
    expect(await service.getCreationAddress()).toBeNull();
    expect(deployKeys().map(wiped)).toEqual([true]);
    const secrets = await otherSecrets();
    expect(secrets.length).toBeGreaterThan(0);
    expect(secrets.every(wiped)).toBe(true);
  });

  it('takes a supplied deploy key for its address, once', async () => {
    const { store, load, deployKeys } = browser();
    const service = load();
    const key = new Uint8Array(32).fill(9);
    setDeployKey(key);
    const free = vi.spyOn(chain, 'readContract').mockResolvedValue({ state: 'missing' });
    const { entries } = await toRecoveryCode(service);
    const address = chain.creationAddress(cfg, key);
    expect(await service.getCreationAddress()).toBe(address);
    expect(free).toHaveBeenCalledWith(expect.anything(), address);
    // None was made here, and the supplied one stays until the plan is stored.
    expect(deployKeys()).toEqual([]);
    expect(suppliedDeployKey()).toEqual(key);

    vi.spyOn(chain, 'readClassicAccount').mockResolvedValue({ state: 'missing' });
    expect(await service.checkRecoveryCode(entries)).toEqual({ ok: true });
    expect(store.readNow('creation')?.plan.account).toBe(address);
    expect(suppliedDeployKey()).toBeNull();
    // The next wallet in this tab gets a key of its own.
    expect(await service.createPasskey('P-256')).toEqual({ ok: true });
    expect(await service.getCreationAddress()).not.toBe(address);
    expect(deployKeys()).toHaveLength(1);
  });

  it('makes no wallet with a supplied deploy key whose address has one already', async () => {
    const { passkeys, load, otherSecrets } = browser();
    const service = load();
    setDeployKey(new Uint8Array(32).fill(9));
    vi.spyOn(chain, 'readContract').mockResolvedValue({ state: 'live', value: {} as never, liveUntilLedger: null });
    expect(await service.createPasskey('P-256')).toEqual({ ok: true });
    const [made] = passkeys.credentialIds();
    expect(await service.confirmNewPasskey()).toEqual({ ok: false, reason: 'unsupported' });
    // Before the recovery code, and before any address to send XLM to.
    expect(passkeys.signalled()).toEqual([made]);
    expect(await service.getCreationAddress()).toBeNull();
    expect(await service.getRecoveryCode()).toEqual([]);
    expect(suppliedDeployKey()).toBeNull();
    expect((await otherSecrets()).every(wiped)).toBe(true);
  });

  it('waits for the network to say whether a supplied deploy key’s address is free', async () => {
    const { load } = browser();
    const service = load();
    const key = new Uint8Array(32).fill(9);
    setDeployKey(key);
    vi.spyOn(chain, 'readContract').mockRejectedValueOnce(new chain.NetworkError('offline')).mockResolvedValue({ state: 'missing' });
    expect(await service.createPasskey('P-256')).toEqual({ ok: true });
    expect(await service.confirmNewPasskey()).toEqual({ ok: false, reason: 'network' });
    expect(await service.confirmNewPasskey()).toEqual({ ok: true });
    expect(await service.getCreationAddress()).toBe(chain.creationAddress(cfg, key));
  });

  it('given up for another one: its deploy key goes, and the password manager forgets its passkey', async () => {
    const { passkeys, load, deployKeys, otherSecrets } = browser();
    const service = load();
    await toRecoveryCode(service);
    const [first] = passkeys.credentialIds();
    // Dismissed: the earlier one is given up all the same, and the new key goes at once.
    passkeys.cancelNext();
    expect(await service.createPasskey('P-256')).toEqual({ ok: false, reason: 'cancelled' });
    expect(passkeys.signalled()).toEqual([first]);
    expect(deployKeys().map(wiped)).toEqual([true, true]);
    expect((await otherSecrets()).every(wiped)).toBe(true);
    expect(await service.getRecoveryCode()).toEqual([]);
    expect(await service.getCreation()).toBeNull();
  });

  it('stops with a passkey whose PRF output changes, and keeps nothing of it', async () => {
    const { passkeys, load, deployKeys, otherSecrets } = browser();
    const service = load();
    expect(await service.createPasskey('P-256')).toEqual({ ok: true });
    const [made] = passkeys.credentialIds();
    passkeys.varyPrfPerGet(true);
    expect(await service.confirmNewPasskey()).toEqual({ ok: false, reason: 'unsupported' });
    expect(passkeys.signalled()).toEqual([made]);
    expect([...deployKeys(), ...(await otherSecrets())].every(wiped)).toBe(true);
    expect(await service.getCreationAddress()).toBeNull();
  });

  it('continues after a reload with its own passkey, asked for from the tap', async () => {
    const { store, load, asked } = browser();
    const first = load();
    await first.checkRecoveryCode((await toRecoveryCode(first)).entries);
    const { plan, passkey } = store.readNow('creation')!;
    vi.spyOn(chain, 'readClassicAccount').mockResolvedValue({ state: 'missing' });

    const service = load();
    expect(await service.getCreation()).toEqual({ stage: 'resume' });
    asked.mockClear();
    const signing = service.signIn({ credential: 'pending-creation' });
    // Nothing awaited before the ceremony: it started within the call.
    expect(asked.mock.calls.map(([options]) => options.credentialIds)).toEqual([[fromBase64Url(passkey.credentialId)]]);
    expect(await signing).toEqual({ kind: 'unfinished', feeAccount: plan.feeAccount, received: 0n, minimum: TESTNET.amounts.activationMinimum });
    expect(await service.getCreation()).toEqual({ stage: 'activate' });
  });
});

describe('setting up a wallet that has its XLM', () => {
  /** A creation whose XLM arrived, on a network that answers for it. `sent`: each submission, with the transaction stored at that moment. */
  async function funded() {
    const { store, load } = browser();
    const service = load();
    await service.checkRecoveryCode((await toRecoveryCode(service)).entries);
    const { plan } = store.readNow('creation')!;
    const network = { deployed: false, outcome: 'confirmed' as 'confirmed' | 'expired', sent: [] as { label: string; stored: string | undefined }[] };
    vi.spyOn(chain, 'inclusionFee').mockResolvedValue(100n);
    vi.spyOn(chain, 'readClassicAccount').mockResolvedValue({ state: 'live', liveUntilLedger: null, value: { balance: 7n * XLM } as chain.ClassicAccount });
    vi.spyOn(chain, 'verifyCreation').mockImplementation(async () => (network.deployed ? { state: 'created', rules: [] } : { state: 'missing' }));
    vi.spyOn(chain, 'prepareDeployment').mockResolvedValue({ record: transaction('create-wallet', 'a'), resourceFee: 1n * XLM } as chain.PreparedCall);
    vi.spyOn(chain, 'runPresignedChecks').mockResolvedValue({ passkey: { ok: true }, recovery: { ok: true } });
    vi.spyOn(chain, 'prepareAddBackupSigner').mockResolvedValue(transaction('fee-account-backup-signer', 'b'));
    vi.spyOn(chain, 'prepareMoveExcess').mockResolvedValue(null);
    vi.spyOn(chain, 'submitRecord').mockImplementation(async (_, record) => {
      network.sent.push({ label: record.label, stored: store.readNow('creation')?.pending?.hash });
      if (network.outcome === 'expired') return { outcome: { status: 'expired', hash: record.hash }, record };
      if (record.label === 'create-wallet') network.deployed = true;
      return { outcome: { status: 'confirmed', hash: record.hash, ledger: 1000, feeCharged: 100n, returnValue: null }, record };
    });
    const signInData = vi.spyOn(chain, 'signInData').mockResolvedValue({
      state: 'ready', account: plan.account, wallet: { view: core.accountView([], chain.knownVerifiers(cfg)) }, knownCode: true, rules: [], publicKey: null,
    } as unknown as chain.SignInData);
    expect(await service.getActivation()).toMatchObject({ state: 'arrived', received: 7n * XLM, setupNeedsYou: false });
    expect(await service.getCreation()).toEqual({ stage: 'setup' });
    return { service, store, plan, network, signInData };
  }

  it('stores each transaction before it is sent, and opens the wallet before its creation is removed', async () => {
    const { service, store, plan, network } = await funded();
    const remove = store.remove;
    const opened: (string | undefined)[] = [];
    vi.spyOn(store, 'remove').mockImplementation(async (name) => {
      opened.push(name, (await service.getSession())?.address, store.readNow('lastAccount')?.walletAddress);
      return remove(name);
    });
    const steps: SetupStep[] = [];
    expect(await service.runSetup((step) => steps.push(step))).toEqual({ ok: true });
    expect(steps).toEqual(SETUP_STEPS);
    expect(network.sent).toEqual([
      { label: 'create-wallet', stored: 'a'.repeat(64) },
      { label: 'fee-account-backup-signer', stored: 'b'.repeat(64) },
    ]);
    expect(opened).toEqual(['creation', plan.account, plan.account]);
    expect(await service.getSession()).toMatchObject({ address: plan.account, feeAccount: plan.feeAccount, unknownCode: false });
    expect(await service.getCreation()).toBeNull();
  });

  it('lets a transaction that expired go, so the next try makes another one', async () => {
    const { service, store, network } = await funded();
    network.outcome = 'expired';
    expect(await service.runSetup(() => undefined)).toEqual({ ok: false, stoppedAt: 'account' });
    expect(store.readNow('creation')).toMatchObject({ stage: 'awaiting-funds', pending: null, setupDone: [] });
    expect(await service.getSession()).toBeNull();

    network.outcome = 'confirmed';
    expect(await service.runSetup(() => undefined)).toEqual({ ok: true });
    expect(vi.mocked(chain.prepareDeployment)).toHaveBeenCalledTimes(3);
  });

  it('keeps the creation when only reading the wallet back failed, and repeats no step', async () => {
    const { service, store, signInData } = await funded();
    signInData.mockRejectedValueOnce(new chain.NetworkError('offline'));
    expect(await service.runSetup(() => undefined)).toEqual({ ok: false, stoppedAt: 'move' });
    expect(store.readNow('creation')).toMatchObject({ stage: 'deployed', setupDone: SETUP_STEPS });
    expect(await service.getSession()).toBeNull();

    const steps: SetupStep[] = [];
    expect(await service.runSetup((step) => steps.push(step))).toEqual({ ok: true });
    expect(steps).toEqual([]);
  });
});

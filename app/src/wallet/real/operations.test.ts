// Account changes of several transactions (adding and removing a passkey,
// replacing the recovery code, post-quantum protection), on the real wallet:
// what is stored at each point, and what becomes of a change that stops.
//
// Without a page: in jsdom, what Node's TextEncoder gives is not an instance of
// the page's Uint8Array, and a software passkey's signature cannot be encoded.
// @vitest-environment node

import { describe, expect, it, vi } from 'vitest';
import * as chain from '@manatee/chain';
import { deriveRecoveryKeys, recoveryCodeToSeed64 } from '@manatee/core';
import { OLD_BACKUP, accountNetwork, browser } from '../../../test/accountNetwork';
import { unwatch, watch } from '../../../test/realWallet';
import { TESTNET } from '../../config/networks';
import { fromBase64Url } from '../../lib/base64url';
import { SAMPLE_CONTRACT, WALLET_ADDRESS } from '../mock/fixtures';
import type { PendingOperation, PreparedAction, PromptWhat, StepOutcome } from '../types';
import { SoftPasskeyProvider } from './passkeys/SoftPasskeyProvider';
import { RealWalletService } from './RealWalletService';
import { createDeviceStore, memoryBackend } from './storage/DeviceStore';
import { SAMPLE_OPERATIONS } from './storage/samples';

/** Past the ledger any transaction or authorisation made so far is good for. */
const LONG = 200;

/** A wallet with a passkey of each name, signed in to with the first. */
async function opened(...names: string[]) {
  const network = accountNetwork();
  const device = browser(network);
  const ids = await device.wallet(WALLET_ADDRESS, 'manatee#01', ...names);
  const service = await device.load(ids[0]!);
  device.asked.mockClear();
  /** The stored changes: the steps done, and the steps signed and not known to have landed. */
  const stored = () => (device.store.readNow('operations') ?? []).map((op) => ('pending' in op ? { kind: op.kind, done: op.doneSteps, signed: op.pending.map((p) => p.step) } : { kind: op.kind }));
  return { network, device, ids, service, stored, reload: () => device.load(ids[0]!) };
}
type Opened = Awaited<ReturnType<typeof opened>>;

/** A button as the screens have it: its tap waits until what it needs is prepared. */
async function tap<T>(prepared: PreparedAction | null, handler: () => Promise<T>): Promise<T> {
  if (prepared) await watch(prepared);
  const answer = handler();
  unwatch();
  return answer;
}

const run = <S extends string>(operation: PendingOperation<S>, onStep: (step: S) => void = () => undefined): Promise<StepOutcome<S>> => tap(operation.prepareRetry(), () => operation.run(onStep));

function approvedOf<T>(result: { ok: true; value: T } | { ok: false; reason: string }): T {
  if (!result.ok) throw new Error(`not approved: ${result.reason}`);
  return result.value;
}

/** manatee#02 made on this device and approved; no step has run. */
async function adding({ device, service }: Opened) {
  device.passkeys.pickOtherAuthenticatorNext();
  expect(await service.createAdditionalPasskey('manatee#02')).toEqual({ ok: true, name: 'manatee#02' });
  const operation = approvedOf(await tap(service.prepare({ kind: 'approve-passkey' }), () => service.approveAdditionalPasskey()));
  device.asked.mockClear();
  return operation;
}

async function removing({ device, service }: Opened, id: string) {
  const result = await tap(service.prepare({ kind: 'remove', passkeyId: id }), () => service.removePasskey(id));
  device.asked.mockClear();
  return approvedOf(result);
}

/** A new recovery code approved; no step has run. */
async function replacing({ device, service }: Opened) {
  const words = await service.newRecoveryCode();
  const operation = approvedOf(await tap(service.prepare({ kind: 'replace-recovery-code' }), () => service.approveNewRecoveryCode()));
  device.asked.mockClear();
  return { words, operation, backup: deriveRecoveryKeys(recoveryCodeToSeed64(words.join(' '))).backupFeeSigner.publicKey };
}

/** The change of a kind left unfinished, as the wallet offers it. */
async function unfinished<K extends 'add-passkey' | 'remove-passkey' | 'replace-recovery-code' | 'fee-account'>(service: RealWalletService, kind: K): Promise<PendingOperation<string>> {
  const pending = await service.getPendingOperation();
  if (pending === null || pending.kind !== kind || !('operation' in pending)) throw new Error(`expected ${kind}, got ${pending?.kind}`);
  return pending.operation as PendingOperation<string>;
}

describe('an account change that goes through', () => {
  it('adds a passkey: its fee key first, then its rule, each stored before it is sent and dropped at the end', async () => {
    const wallet = await opened();
    const { network, stored, service, device } = wallet;
    const operation = await adding(wallet);
    expect(operation.steps).toEqual(['fee-account', 'add']);
    // Stored with the step the passkey signed, before any step runs.
    expect(stored()).toEqual([{ kind: 'add-passkey', done: [], signed: ['add'] }]);
    expect(network.submitted).toEqual([]);

    const sent: unknown[] = [];
    network.onSubmit = (record) => sent.push([record.label, ...stored()]);
    const steps: string[] = [];
    expect(await run(operation, (step) => steps.push(step))).toEqual({ ok: true });
    expect(steps).toEqual(['fee-account', 'add']);
    expect(sent).toEqual([
      ['fee-account-signers', { kind: 'add-passkey', done: [], signed: ['add', 'fee-account'] }],
      ['add-passkey', { kind: 'add-passkey', done: ['fee-account'], signed: ['add'] }],
    ]);
    expect(operation.doneSteps()).toEqual(['fee-account', 'add']);
    expect(device.store.readNow('operations')).toBeNull();
    expect(await service.getPendingOperation()).toBeNull();
    // The approval was the one confirmation.
    expect(device.asked).not.toHaveBeenCalled();
    expect(network.ruleNames(WALLET_ADDRESS)).toEqual(['recovery', 'manatee#01', 'manatee#02']);
    expect(network.signersMatchRules(WALLET_ADDRESS)).toBe(true);
  });

  it('adds a passkey made on another device the same way, one for each pairing code', async () => {
    const { service, network, stored, device } = await opened();
    const relyingParty = { id: TESTNET.rpId, name: 'Manatee Wallet', origin: TESTNET.origin };
    const code = await service.createPairingCode();
    const requests: string[] = [];
    for (const seed of [5, 6]) {
      const tablet = new RealWalletService({ network: TESTNET, passkeys: new SoftPasskeyProvider({ relyingParty, seed: new Uint8Array(32).fill(seed) }), store: createDeviceStore(memoryBackend(), TESTNET.id) });
      const made = await tablet.createJoinRequest({ code, walletAddress: WALLET_ADDRESS }, 'P-256');
      if (!made.ok) throw new Error(made.reason);
      expect(await service.checkAddRequest(code, made.request)).toMatchObject({ ok: true });
      requests.push(made.request);
    }
    const [request, second] = requests as [string, string];
    await watch(service.prepare({ kind: 'approve-request', request, name: 'tablet' }));
    const approving = service.approveAddRequest(request, 'tablet');
    // In the tap itself, as for every other change (below).
    expect(device.asked).toHaveBeenCalledTimes(1);
    unwatch();
    const operation = approvedOf(await approving);
    expect(stored()).toEqual([{ kind: 'add-passkey', done: [], signed: ['add'] }]);
    // Good a moment ago; the code has had its one request.
    expect(await service.checkAddRequest(code, second)).toMatchObject({ ok: false, reason: 'failed-checks' });
    expect(await run(operation)).toEqual({ ok: true });
    expect(stored()).toEqual([]);
    expect(network.ruleNames(WALLET_ADDRESS)).toEqual(['recovery', 'manatee#01', 'tablet']);
    expect(network.signersMatchRules(WALLET_ADDRESS)).toBe(true);
  });

  it('removes a passkey: its rule first, then its fee key, and tells the password manager', async () => {
    const wallet = await opened('manatee#02');
    const { network, stored, device, ids } = wallet;
    const operation = await removing(wallet, ids[1]!);
    expect(stored()).toEqual([{ kind: 'remove-passkey', done: [], signed: ['remove'] }]);
    const sent: unknown[] = [];
    network.onSubmit = (record) => sent.push([record.label, ...stored(), device.passkeys.signalled().length]);
    expect(await run(operation)).toEqual({ ok: true });
    expect(sent).toEqual([
      ['remove-rule', { kind: 'remove-passkey', done: [], signed: ['remove'] }, 0],
      ['fee-account-signers', { kind: 'remove-passkey', done: ['remove'], signed: ['fee-account'] }, 1],
    ]);
    expect(stored()).toEqual([]);
    expect(device.passkeys.signalled()).toEqual([fromBase64Url(ids[1]!)]);
    expect(network.ruleNames(WALLET_ADDRESS)).toEqual(['recovery', 'manatee#01']);
    expect(network.signersMatchRules(WALLET_ADDRESS)).toBe(true);
  });

  it('never starts removing the passkey in use', async () => {
    const { service, stored, device, ids } = await opened('manatee#02');
    expect(await tap(service.prepare({ kind: 'remove', passkeyId: ids[0]! }), () => service.removePasskey(ids[0]!))).toEqual({ ok: false, reason: 'in-use' });
    expect(device.asked).not.toHaveBeenCalled();
    expect(stored()).toEqual([]);
  });

  it('replaces the recovery code: the old backup signer off, the rules, the new one on; the words are kept until then', async () => {
    const wallet = await opened();
    const { network, stored, service } = wallet;
    const { words, operation, backup } = await replacing(wallet);
    expect(stored()).toEqual([{ kind: 'replace-recovery-code', done: [], signed: ['replace'] }]);
    // Leaving the screen while it is under way.
    service.forgetNewRecoveryCode();
    expect(await service.newRecoveryCode()).toEqual(words);

    const sent: unknown[] = [];
    network.onSubmit = (record) => sent.push([record.label, network.hasBackup(WALLET_ADDRESS, OLD_BACKUP), ...stored()]);
    expect(await run(operation)).toEqual({ ok: true });
    expect(sent).toEqual([
      ['fee-account-old-backup', true, { kind: 'replace-recovery-code', done: [], signed: ['replace', 'old-backup'] }],
      ['replace-recovery-code', false, { kind: 'replace-recovery-code', done: ['old-backup'], signed: ['replace'] }],
      ['fee-account-signers', false, { kind: 'replace-recovery-code', done: ['old-backup', 'replace'], signed: ['fee-account'] }],
    ]);
    expect(stored()).toEqual([]);
    expect(network.hasBackup(WALLET_ADDRESS, backup)).toBe(true);
    expect(network.signersMatchRules(WALLET_ADDRESS)).toBe(true);
    expect(await service.getNewRecoveryCheckPositions()).toEqual([]);
    expect(await service.newRecoveryCode()).not.toEqual(words);
  });

  it('puts the fee account’s signers right one transaction at a time, until none is left to change', async () => {
    const { network, reload, device, stored } = await opened('manatee#02');
    // Left by a change cut off elsewhere: a signer no rule names, and one missing.
    const account = network.account(WALLET_ADDRESS);
    account.signers = [new Uint8Array(32).fill(9), OLD_BACKUP];
    const service = await reload();
    device.asked.mockClear();
    const operation = await unfinished(service, 'fee-account');
    const sent: unknown[] = [];
    network.onSubmit = () => sent.push(stored());
    expect(await run(operation)).toEqual({ ok: true });
    expect(sent).toEqual([[{ kind: 'fee-account', done: [], signed: ['fee-account'] }], [{ kind: 'fee-account', done: [], signed: ['fee-account'] }]]);
    expect(network.signersMatchRules(WALLET_ADDRESS)).toBe(true);
    expect(stored()).toEqual([]);
    expect(device.asked).not.toHaveBeenCalled();
  });

  it.each(['checkPasskeyRule', 'checkRecoveryRule'] as const)('is not called done when its rule is not on the account as computed (%s)', async (check) => {
    const wallet = await opened();
    const operation: PendingOperation<string> = check === 'checkPasskeyRule' ? await adding(wallet) : (await replacing(wallet)).operation;
    vi.mocked(chain[check]).mockResolvedValue({ state: 'missing' });
    await expect(run(operation)).rejects.toThrow('not as computed: missing');
    expect(wallet.stored()).toHaveLength(1);
  });
});

describe('a step that stops', () => {
  it('without an answer: goes on from there with the same transaction, and repeats nothing before it', async () => {
    const wallet = await opened();
    const { network, stored, device } = wallet;
    const operation = await adding(wallet);
    network.answers = { 'add-passkey': 'no-answer' };
    expect(await run(operation)).toEqual({ ok: false, stoppedAt: 'add' });
    expect(operation.doneSteps()).toEqual(['fee-account']);
    expect(stored()).toEqual([{ kind: 'add-passkey', done: ['fee-account'], signed: ['add'] }]);

    network.answers = {};
    // Nothing to sign again: Try again waits for nothing.
    expect(operation.prepareRetry()).toBeNull();
    const steps: string[] = [];
    expect(await run(operation, (step) => steps.push(step))).toEqual({ ok: true });
    expect(steps).toEqual(['add']);
    expect(network.labels()).toEqual(['fee-account-signers', 'add-passkey', 'add-passkey']);
    expect(network.submitted[2]!.hash).toBe(network.submitted[1]!.hash);
    expect(device.asked).not.toHaveBeenCalled();
    expect(stored()).toEqual([]);
  });

  it('without an answer at a fee account step: the same transaction again, not another one', async () => {
    const wallet = await opened();
    const { network, stored } = wallet;
    const operation = await adding(wallet);
    network.answers = { 'fee-account-signers': 'no-answer' };
    expect(await run(operation)).toEqual({ ok: false, stoppedAt: 'fee-account' });
    expect(stored()).toEqual([{ kind: 'add-passkey', done: [], signed: ['add', 'fee-account'] }]);
    network.answers = {};
    expect(await run(operation)).toEqual({ ok: true });
    expect(network.labels()).toEqual(['fee-account-signers', 'fee-account-signers', 'add-passkey']);
    expect(network.submitted[1]!.hash).toBe(network.submitted[0]!.hash);
  });

  it('after landing, the account not read back: is found landed and not done twice', async () => {
    const wallet = await opened();
    const { network, stored } = wallet;
    const operation = await adding(wallet);
    network.onSubmit = ({ label }) => {
      network.offline = label === 'add-passkey';
    };
    expect(await run(operation)).toEqual({ ok: false, stoppedAt: 'add' });
    expect(stored()).toEqual([{ kind: 'add-passkey', done: ['fee-account'], signed: ['add'] }]);
    network.offline = false;
    network.onSubmit = () => undefined;
    expect(await run(operation)).toEqual({ ok: true });
    expect(network.ruleNames(WALLET_ADDRESS)).toEqual(['recovery', 'manatee#01', 'manatee#02']);
  });

  it('after its transaction was built again: goes on with the one that took its place', async () => {
    const wallet = await opened('manatee#02');
    const { network, device, ids, reload } = wallet;
    const operation = await removing(wallet, ids[1]!);
    const rebuilt = 'f'.repeat(64);
    vi.mocked(chain.submitRecord).mockImplementationOnce(async (_, record, options) => {
      const replacement = { ...record, hash: rebuilt, supersedes: [record.hash] };
      await options?.onRecord?.(replacement);
      return { record: replacement, outcome: { status: 'no-answer', hash: rebuilt, error: 'no answer yet' } };
    });
    expect(await run(operation)).toEqual({ ok: false, stoppedAt: 'remove' });
    expect(device.store.readNow('operations')).toMatchObject([{ doneSteps: [], pending: [{ step: 'remove', record: { hash: rebuilt } }] }]);
    await run(await unfinished(await reload(), 'remove-passkey'));
    expect(network.submitted[0]!.hash).toBe(rebuilt);
  });

  it('expired: is signed again with one confirmation asked for in the tap itself, and goes on from there', async () => {
    const wallet = await opened();
    const { network, stored, device } = wallet;
    const operation = await adding(wallet);
    network.onSubmit = ({ label }) => {
      if (label === 'add-passkey') network.ledger += LONG;
    };
    expect(await run(operation)).toEqual({ ok: false, stoppedAt: 'add' });
    expect(stored()).toEqual([{ kind: 'add-passkey', done: ['fee-account'], signed: [] }]);
    network.onSubmit = () => undefined;

    // A tap ahead of the preparation asks for nothing and loses nothing.
    expect(await operation.run(() => undefined)).toEqual({ ok: false, stoppedAt: 'add' });
    expect(device.asked).not.toHaveBeenCalled();

    // The person dismisses the prompt: stopped as before.
    device.passkeys.cancelNext();
    expect(await run(operation)).toEqual({ ok: false, stoppedAt: 'add' });
    expect(stored()).toEqual([{ kind: 'add-passkey', done: ['fee-account'], signed: [] }]);
    device.asked.mockClear();

    await watch(operation.prepareRetry()!);
    const steps: string[] = [];
    const running = operation.run((step) => steps.push(step));
    // Nothing was awaited yet: browsers show the prompt only in direct answer to the tap.
    expect(device.asked).toHaveBeenCalledTimes(1);
    unwatch();
    expect(await running).toEqual({ ok: true });
    expect([...new Set(steps)]).toEqual(['add']);
    expect(device.asked).toHaveBeenCalledTimes(1);
    expect(network.labels()).toEqual(['fee-account-signers', 'add-passkey', 'add-passkey']);
    expect(network.submitted[2]!.hash).not.toBe(network.submitted[1]!.hash);
    expect(network.ruleNames(WALLET_ADDRESS)).toEqual(['recovery', 'manatee#01', 'manatee#02']);
    expect(stored()).toEqual([]);
  });

  it.each(['expired', 'refused'])('%s at a fee account step: is made anew on the next try, without a passkey', async (how) => {
    const wallet = await opened('manatee#02');
    const { network, stored, device, ids } = wallet;
    const operation = await removing(wallet, ids[1]!);
    if (how === 'refused') network.answers = { 'fee-account-signers': 'failed' };
    else network.onSubmit = ({ label }) => {
      if (label === 'fee-account-signers') network.ledger += LONG;
    };
    expect(await run(operation)).toEqual({ ok: false, stoppedAt: 'fee-account' });
    expect(stored()).toEqual([{ kind: 'remove-passkey', done: ['remove'], signed: [] }]);
    network.answers = {};
    network.onSubmit = () => undefined;
    expect(operation.prepareRetry()).toBeNull();
    expect(await run(operation)).toEqual({ ok: true });
    expect(network.submitted[2]!.hash).not.toBe(network.submitted[1]!.hash);
    expect(device.asked).not.toHaveBeenCalled();
    expect(network.signersMatchRules(WALLET_ADDRESS)).toBe(true);
  });
});

describe('a step refused for good', () => {
  it('ends the change, and leaves the fee account’s signers to be put right', async () => {
    const wallet = await opened();
    const { network, stored, service, device } = wallet;
    const operation = await adding(wallet);
    network.answers = { 'add-passkey': 'failed' };
    expect(await run(operation)).toEqual({ ok: false, stoppedAt: 'add', gone: true });
    // The new passkey's fee key signs for the fee account, and its rule never came.
    expect(network.signersMatchRules(WALLET_ADDRESS)).toBe(false);
    expect(stored()).toEqual([{ kind: 'fee-account', done: [], signed: [] }]);
    expect(await run(await unfinished(service, 'fee-account'))).toEqual({ ok: true });
    expect(network.signersMatchRules(WALLET_ADDRESS)).toBe(true);
    expect(network.ruleNames(WALLET_ADDRESS)).toEqual(['recovery', 'manatee#01']);
    expect(device.asked).not.toHaveBeenCalled();
    expect(stored()).toEqual([]);
  });

  it('leaves nothing behind when nothing had changed yet', async () => {
    const wallet = await opened('manatee#02');
    const { network, stored, service, device, ids } = wallet;
    const operation = await removing(wallet, ids[1]!);
    network.answers = { 'remove-rule': 'failed' };
    expect(await run(operation)).toEqual({ ok: false, stoppedAt: 'remove', gone: true });
    expect(stored()).toEqual([]);
    expect(await service.getPendingOperation()).toBeNull();
    expect(network.labels()).toEqual(['remove-rule']);
    // The passkey is still on the account.
    expect(device.passkeys.signalled()).toEqual([]);
  });

  it('ends the change also when the network is gone by then; signing in finds what is left', async () => {
    const wallet = await opened();
    const { network, stored, reload } = wallet;
    const operation = await adding(wallet);
    network.answers = { 'add-passkey': 'failed' };
    network.onSubmit = ({ label }) => {
      network.offline = label === 'add-passkey';
    };
    expect(await run(operation)).toEqual({ ok: false, stoppedAt: 'add', gone: true });
    expect(stored()).toEqual([]);
    network.offline = false;
    await unfinished(await reload(), 'fee-account');
  });

  it('gives the old recovery code its place at the fee account back', async () => {
    const wallet = await opened();
    const { network, service } = wallet;
    const { operation } = await replacing(wallet);
    network.answers = { 'replace-recovery-code': 'failed' };
    expect(await run(operation)).toEqual({ ok: false, stoppedAt: 'replace', gone: true });
    expect(network.hasBackup(WALLET_ADDRESS, OLD_BACKUP)).toBe(false);
    expect(await run(await unfinished(service, 'fee-account'))).toEqual({ ok: true });
    expect(network.hasBackup(WALLET_ADDRESS, OLD_BACKUP)).toBe(true);
  });

  it('lets the new recovery words go once the screen is left', async () => {
    const wallet = await opened();
    const { network, service } = wallet;
    const { operation, words } = await replacing(wallet);
    network.answers = { 'replace-recovery-code': 'failed' };
    expect(await run(operation)).toMatchObject({ gone: true });
    service.forgetNewRecoveryCode();
    expect(await service.newRecoveryCode()).not.toEqual(words);
  });
});

describe('after a reload', () => {
  it('a change goes on where it stopped, with the signature already given', async () => {
    const wallet = await opened();
    const { network, device, reload, stored } = wallet;
    network.answers = { 'add-passkey': 'no-answer' };
    await run(await adding(wallet));
    network.answers = {};
    const service = await reload();
    device.asked.mockClear();
    expect(await service.getPendingOperation()).toMatchObject({ kind: 'add-passkey', name: 'manatee#02' });
    const operation = await unfinished(service, 'add-passkey');
    expect(operation.doneSteps()).toEqual(['fee-account']);
    expect(operation.prepareRetry()).toBeNull();
    const steps: string[] = [];
    expect(await run(operation, (step) => steps.push(step))).toEqual({ ok: true });
    expect(steps).toEqual(['add']);
    expect(network.submitted[2]!.hash).toBe(network.submitted[1]!.hash);
    expect(device.asked).not.toHaveBeenCalled();
    expect(network.ruleNames(WALLET_ADDRESS)).toEqual(['recovery', 'manatee#01', 'manatee#02']);
    expect(stored()).toEqual([]);
  });

  it('a passkey whose step expired is added as it was first, with post-quantum protection', async () => {
    const wallet = await opened();
    const { network, reload, device } = wallet;
    await adding(wallet);
    network.ledger += LONG;
    const operation = await unfinished(await reload(), 'add-passkey');
    expect(await run(operation)).toEqual({ ok: false, stoppedAt: 'add' });
    device.asked.mockClear();
    expect(await run(operation)).toEqual({ ok: true });
    expect(device.asked).toHaveBeenCalledTimes(1);
    expect(network.view(WALLET_ADDRESS).passkeys.map((p) => [p.rule.name, p.kind])).toEqual([['manatee#01', 'p256'], ['manatee#02', 'p256-hardened']]);
  });

  it('a recovery code signed for already is replaced without its words', async () => {
    const wallet = await opened();
    const { network, reload, device } = wallet;
    const { backup } = await replacing(wallet);
    const operation = await unfinished(await reload(), 'replace-recovery-code');
    device.asked.mockClear();
    expect(await run(operation)).toEqual({ ok: true });
    expect(device.asked).not.toHaveBeenCalled();
    // Compared with the new code's public keys, which are stored.
    expect(chain.checkRecoveryRule).toHaveBeenCalledTimes(1);
    expect(network.hasBackup(WALLET_ADDRESS, backup)).toBe(true);
    expect(network.hasBackup(WALLET_ADDRESS, OLD_BACKUP)).toBe(false);
  });

  it('a recovery code whose signature expired cannot be signed for again without its words: the change ends', async () => {
    const wallet = await opened();
    const { network, reload, device, stored } = wallet;
    await replacing(wallet);
    network.ledger += LONG;
    const service = await reload();
    device.asked.mockClear();
    expect(await run(await unfinished(service, 'replace-recovery-code'))).toEqual({ ok: false, stoppedAt: 'replace', gone: true });
    expect(device.asked).not.toHaveBeenCalled();
    // The old code still opens the wallet, and gets its backup signer back.
    expect(stored()).toEqual([{ kind: 'fee-account', done: [], signed: [] }]);
    expect(await run(await unfinished(service, 'fee-account'))).toEqual({ ok: true });
    expect(network.hasBackup(WALLET_ADDRESS, OLD_BACKUP)).toBe(true);
  });

  it('a recovery code whose signature was already found expired ends the same way', async () => {
    const wallet = await opened();
    const { network, reload, stored } = wallet;
    const { operation } = await replacing(wallet);
    network.onSubmit = ({ label }) => {
      if (label === 'replace-recovery-code') network.ledger += LONG;
    };
    expect(await run(operation)).toEqual({ ok: false, stoppedAt: 'replace' });
    network.onSubmit = () => undefined;
    expect(stored()).toEqual([{ kind: 'replace-recovery-code', done: ['old-backup'], signed: [] }]);
    expect(await run(await unfinished(await reload(), 'replace-recovery-code'))).toEqual({ ok: false, stoppedAt: 'replace', gone: true });
  });
});

describe('two wallets on one device', () => {
  /** One wallet with an unfinished addition, and another signed in to on the same page. */
  async function both() {
    const wallet = await opened();
    const { device, service } = wallet;
    const [other] = await device.wallet(SAMPLE_CONTRACT, 'other');
    const operation = await adding(wallet);
    expect(await device.signIn(service, other!)).toEqual({ kind: 'signed-in', passkeyName: 'other' });
    device.asked.mockClear();
    return { ...wallet, other: other!, operation };
  }

  it('a change is offered to its own wallet only, and is still there after the other one’s', async () => {
    const { service, device, network, ids, stored } = await both();
    expect(await service.getPendingOperation()).toBeNull();
    // The other wallet makes a change of its own, start to end.
    await service.newRecoveryCode();
    const own = approvedOf(await tap(service.prepare({ kind: 'replace-recovery-code' }), () => service.approveNewRecoveryCode()));
    expect(stored().map((op) => op.kind)).toEqual(['add-passkey', 'replace-recovery-code']);
    await unfinished(service, 'replace-recovery-code');
    expect(await run(own)).toEqual({ ok: true });
    expect(stored().map((op) => op.kind)).toEqual(['add-passkey']);
    expect(network.ruleNames(SAMPLE_CONTRACT)).toEqual(['other', 'recovery']);
    expect(network.ruleNames(WALLET_ADDRESS)).toEqual(['recovery', 'manatee#01']);

    await device.signIn(service, ids[0]!);
    expect(await run(await unfinished(service, 'add-passkey'))).toEqual({ ok: true });
    expect(network.ruleNames(WALLET_ADDRESS)).toEqual(['recovery', 'manatee#01', 'manatee#02']);
  });

  it('a change held by a screen from before does nothing once the other wallet is signed in to', async () => {
    const { operation, network } = await both();
    await run(operation).catch(() => undefined);
    expect(network.submitted).toEqual([]);
  });

  it('a change under way stops at its next step once the other wallet is signed in to, and goes on with its own', async () => {
    const wallet = await opened();
    const { service, device, network, ids, stored } = wallet;
    const [other] = await device.wallet(SAMPLE_CONTRACT, 'other');
    const operation = await adding(wallet);
    const submit = vi.mocked(chain.submitRecord).getMockImplementation()!;
    vi.mocked(chain.submitRecord).mockImplementationOnce(async (...args) => {
      await device.signIn(service, other!);
      return submit(...args);
    });
    expect(await run(operation)).toEqual({ ok: false, stoppedAt: 'add' });
    expect(network.labels()).toEqual(['fee-account-signers']);
    expect(stored()).toEqual([{ kind: 'add-passkey', done: ['fee-account'], signed: ['add'] }]);
    expect(network.signersMatchRules(SAMPLE_CONTRACT)).toBe(true);

    await device.signIn(service, ids[0]!);
    expect(await run(await unfinished(service, 'add-passkey'))).toEqual({ ok: true });
    expect(network.ruleNames(WALLET_ADDRESS)).toEqual(['recovery', 'manatee#01', 'manatee#02']);
  });

  it('a change to sign again is not signed with the other wallet’s passkey', async () => {
    const wallet = await opened();
    const { service, device, network } = wallet;
    const [other] = await device.wallet(SAMPLE_CONTRACT, 'other');
    const operation = await adding(wallet);
    network.ledger += LONG;
    expect(await run(operation)).toEqual({ ok: false, stoppedAt: 'add' });
    const sent = network.submitted.length;
    await device.signIn(service, other!);
    device.asked.mockClear();
    expect(await run(operation)).toEqual({ ok: false, stoppedAt: 'add' });
    expect(device.asked).not.toHaveBeenCalled();
    expect(network.submitted).toHaveLength(sent);
  });

  it('a change stored without its wallet is offered to none, and stays', async () => {
    const { service, device } = await opened();
    const unowned = SAMPLE_OPERATIONS.filter((op) => op.id === 'op-2');
    expect(unowned).toMatchObject([{ kind: 'remove-passkey' }]);
    await device.store.write('operations', unowned);
    expect(await service.getPendingOperation()).toBeNull();
    expect(device.store.readNow('operations')).toEqual(unowned);
  });
});

describe('the passkey', () => {
  it('is asked for in the tap itself, before anything is awaited', async () => {
    const wallet = await opened('manatee#02');
    const { service, device, ids } = wallet;
    device.passkeys.pickOtherAuthenticatorNext();
    await service.createAdditionalPasskey('manatee#03');
    await service.newRecoveryCode();
    const taps = [
      [{ kind: 'approve-passkey' }, () => service.approveAdditionalPasskey()],
      [{ kind: 'remove', passkeyId: ids[1]! }, () => service.removePasskey(ids[1]!)],
      [{ kind: 'replace-recovery-code' }, () => service.approveNewRecoveryCode()],
      [{ kind: 'protection', step: 'step1', passkeyId: ids[0]!, change: 'on' }, () => service.protectionStep('step1', ids[0]!, 'on')],
    ] as const;
    for (const [action, handler] of taps) {
      await watch(service.prepare(action));
      device.asked.mockClear();
      const answer = handler();
      expect(device.asked, action.kind).toHaveBeenCalledTimes(1);
      expect(device.asked.mock.calls[0]![0].start, action.kind).toBe('now');
      unwatch();
      await answer;
    }
  });

  it('is tried without a tap for one added on this device: refused, nothing begins or waits, and a tap goes on from there', async () => {
    const { service, device, stored } = await opened();
    device.passkeys.pickOtherAuthenticatorNext();
    await service.createAdditionalPasskey('manatee#02');
    device.asked.mockClear();
    const asked: unknown[] = [];
    service.passkeyPrompt.subscribe(() => asked.push(service.passkeyPrompt.state()));

    device.passkeys.cancelNext();
    expect(await tap(service.prepare({ kind: 'approve-passkey' }), () => service.approveAdditionalPasskey({ untapped: true }))).toEqual({ ok: false, reason: 'cancelled' });
    expect(device.asked.mock.calls.map(([options]) => options.start)).toEqual(['try']);
    expect(asked).toEqual([{ waiting: true, needsTap: false, what: { kind: 'confirm', passkey: 'current', name: 'manatee#01' } }, { waiting: false }]);
    expect(stored()).toEqual([]);

    approvedOf(await tap(service.prepare({ kind: 'approve-passkey' }), () => service.approveAdditionalPasskey()));
    expect(device.asked.mock.calls.map(([options]) => options.start)).toEqual(['try', 'now']);
    expect(stored()).toEqual([{ kind: 'add-passkey', done: [], signed: ['add'] }]);
  });

  /** What the panel is told of each prompt from here on, in order: null where it is told nothing. */
  function told({ passkeyPrompt }: RealWalletService) {
    const seen: (PromptWhat | null)[] = [];
    passkeyPrompt.subscribe(() => {
      const state = passkeyPrompt.state();
      if (state.waiting) seen.push(state.what ?? null);
    });
    return seen;
  }
  const NEW = { kind: 'confirm', passkey: 'new', name: 'manatee#02' };
  const CURRENT = { kind: 'confirm', passkey: 'current', name: 'manatee#01' };

  it('is told apart when one is added on this device: the new one made, confirming, then the one signed in with', async () => {
    const wallet = await opened();
    const seen = told(wallet.service);
    await adding(wallet);
    expect(seen).toEqual([{ kind: 'create', name: 'manatee#02' }, NEW, CURRENT]);
  });

  it('is the new one again when it must confirm twice', async () => {
    const wallet = await opened();
    const seen = told(wallet.service);
    wallet.device.passkeys.twistCreationPrfOnce();
    await adding(wallet);
    expect(seen).toEqual([{ kind: 'create', name: 'manatee#02' }, NEW, NEW, CURRENT]);
  });

  it('is the one signed in with when a passkey of another device is added', async () => {
    const { service } = await opened();
    const relyingParty = { id: TESTNET.rpId, name: 'Manatee Wallet', origin: TESTNET.origin };
    const code = await service.createPairingCode();
    const tablet = new RealWalletService({ network: TESTNET, passkeys: new SoftPasskeyProvider({ relyingParty, seed: new Uint8Array(32).fill(5) }), store: createDeviceStore(memoryBackend(), TESTNET.id) });
    const made = await tablet.createJoinRequest({ code, walletAddress: WALLET_ADDRESS }, 'P-256');
    if (!made.ok) throw new Error(made.reason);
    await service.checkAddRequest(code, made.request);
    const seen = told(service);
    approvedOf(await tap(service.prepare({ kind: 'approve-request', request: made.request, name: 'tablet' }), () => service.approveAddRequest(made.request, 'tablet')));
    expect(seen).toEqual([CURRENT]);
  });

  it('is not named for anything else', async () => {
    const wallet = await opened('manatee#02');
    const { service, device, ids } = wallet;
    const seen = told(service);
    await tap(service.prepare({ kind: 'rename', passkeyId: ids[1]!, name: 'laptop' }), () => service.renamePasskey(ids[1]!, 'laptop'));
    await removing(wallet, ids[1]!);
    await replacing(wallet);
    await tap(service.prepare({ kind: 'protection', step: 'step1', passkeyId: ids[0]!, change: 'on' }), () => service.protectionStep('step1', ids[0]!, 'on'));
    await device.signIn(service, ids[0]!);
    expect(seen).toEqual([null, null, null, null, null]);
  });

  it('dismissed, or not asked for because nothing was prepared: no change begins', async () => {
    const { service, device, network, stored, ids } = await opened('manatee#02');
    expect(await service.removePasskey(ids[1]!)).toEqual({ ok: false, reason: 'cancelled' });
    expect(device.asked).not.toHaveBeenCalled();
    device.passkeys.cancelNext();
    expect(await tap(service.prepare({ kind: 'remove', passkeyId: ids[1]! }), () => service.removePasskey(ids[1]!))).toEqual({ ok: false, reason: 'cancelled' });
    expect(device.asked).toHaveBeenCalledTimes(1);
    expect(stored()).toEqual([]);
    expect(network.submitted).toEqual([]);
  });
});

describe('switching post-quantum protection', () => {
  const kinds = ({ network }: Opened) => network.view(WALLET_ADDRESS).passkeys.map((p) => p.kind);
  type Step = 'step1' | 'step2' | 'undo';
  /** One step, the way its screen takes it. */
  const step = (service: RealWalletService, id: string, which: Step, change: 'on' | 'off' = 'on') =>
    tap(service.prepare({ kind: 'protection', step: which, passkeyId: id, change }), () => service.protectionStep(which, id, change));

  it.each([
    { change: 'on', half: ['p256', 'p256-hardened'], after: ['p256-hardened'] },
    { change: 'off', half: ['p256-hardened', 'p256'], after: ['p256'] },
  ] as const)('$change: is stored from before step 1 is sent until step 2 lands', async ({ change, half, after }) => {
    const wallet = await opened();
    const { service, network, stored, ids } = wallet;
    const id = ids[0]!;
    if (change === 'off') {
      await step(service, id, 'step1', 'on');
      await step(service, id, 'step2', 'on');
    }
    const sent: unknown[] = [];
    network.onSubmit = (record) => sent.push([record.label, stored()]);
    expect(await step(service, id, 'step1', change)).toEqual({ ok: true });
    expect(kinds(wallet)).toEqual(half);
    expect(await service.getPendingOperation()).toEqual({ kind: 'protection', passkeyId: id, passkeyName: 'manatee#01', change });
    expect(await step(service, id, 'step2', change)).toEqual({ ok: true });
    expect(kinds(wallet)).toEqual(after);
    expect(sent).toEqual([[`protection-${change}-1`, [{ kind: 'protection' }]], [`protection-${change}-2`, [{ kind: 'protection' }]]]);
    expect(stored()).toEqual([]);
  });

  it('stopped at step 2 stays to be finished; undone, it is gone', async () => {
    const wallet = await opened();
    const { service, network, stored, ids } = wallet;
    await step(service, ids[0]!, 'step1');
    network.answers = { 'protection-on-2': 'failed' };
    expect(await step(service, ids[0]!, 'step2')).toEqual({ ok: false, reason: 'failed' });
    expect(stored()).toEqual([{ kind: 'protection' }]);
    expect(await step(service, ids[0]!, 'undo')).toEqual({ ok: true });
    expect(kinds(wallet)).toEqual(['p256']);
    expect(stored()).toEqual([]);
  });

  it('half done is found when signing in, on this device or on one that knows nothing of it', async () => {
    const wallet = await opened();
    const { service, device, reload, ids } = wallet;
    await step(service, ids[0]!, 'step1');
    const half = { kind: 'protection', passkeyId: ids[0]!, passkeyName: 'manatee#01', change: 'on' };
    expect(await (await reload()).getPendingOperation()).toEqual(half);
    expect(device.store.readNow('operations')).toHaveLength(1);
    await device.store.clear();
    expect(await (await reload()).getPendingOperation()).toEqual(half);
  });

  it('is forgotten once the passkey has one rule, and kept while that cannot be read', async () => {
    const { service, network, stored, ids } = await opened();
    // Step 1 refused: nothing changed on the account.
    network.answers = { 'protection-on-1': 'failed' };
    expect(await step(service, ids[0]!, 'step1')).toEqual({ ok: false, reason: 'failed' });
    network.offline = true;
    expect(await service.getPendingOperation()).toMatchObject({ kind: 'protection' });
    network.offline = false;
    expect(await service.getPendingOperation()).toBeNull();
    expect(stored()).toEqual([]);
  });
});

/**
 * Replacing the recovery code: the new code's rule is read back and compared
 * after the first batch confirms, and the new code signs nothing until that
 * comparison passed. The chain calls are stubbed; nothing goes to a network.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveRecoveryKeys, ed25519KeyPairFromSeed, encodeAccountAddress, encodeContractAddress, generateRecoveryCode, recoveryCodeToSeed64, secureRandomBytes } from '@manatee/core';

const chain = vi.hoisted(() => ({
  prepareBatch: vi.fn(),
  checkRecoveryRule: vi.fn(),
  findWalletByRecoveryCode: vi.fn(),
  prepareFeeSignerChange: vi.fn(),
  prepareContractCall: vi.fn(),
  readClassicAccount: vi.fn(),
  recordFee: vi.fn((r: { fee: bigint }) => r.fee),
}));

vi.mock('@manatee/chain', async (original) => ({
  ...(await original<typeof import('@manatee/chain')>()),
  ...chain,
  recoveryAuthorization: () => ({ account: 'stub', ruleId: 0, sign: async () => new Uint8Array() }),
}));

const { replaceCodeTask, feeAccountPayer, takeBackTask } = await import('../src/tasks.ts');
type Session = Parameters<typeof replaceCodeTask>[0];

const contract = () => encodeContractAddress(secureRandomBytes(32));
const feeAccountPublicKey = secureRandomBytes(32);
const account = contract();
const session = (): Session =>
  ({
    cfg: { contracts: { deployer: contract(), recoveryIndex: contract(), mlDsaVerifier: contract(), p256Verifier: contract() } },
    found: { account, rule: { rule: { id: 1 }, feeAccountPublicKey }, keys: {} },
  }) as unknown as Session;
const payer = {} as never;
const record = { label: 'stub' };

describe('replacing the recovery code', () => {
  const words = generateRecoveryCode();
  const keys = deriveRecoveryKeys(recoveryCodeToSeed64(words));

  beforeEach(() => {
    vi.clearAllMocks();
    chain.prepareBatch.mockResolvedValue({ record });
  });

  it('compares the new rule after the first batch, and only then lets the new code sign', async () => {
    const task = replaceCodeTask(session(), words, false);
    const [add, remove] = task.steps as [(typeof task.steps)[number], (typeof task.steps)[number]];
    expect(add.name).toBe('addRecovery');
    expect(remove.name).toBe('removeOldRecovery');

    // The removal is refused before the new rule was compared.
    await expect(remove.prepare(payer, [])).rejects.toThrow('not checked');

    expect(await add.prepare(payer, [])).toBe(record);
    expect(chain.prepareBatch).toHaveBeenCalledTimes(1);
    expect(chain.prepareBatch.mock.calls[0]?.[1].ops.map((o: { op: string }) => o.op)).toEqual(['AddRule', 'Call']);

    // A rule that differs from the one computed: the task stops, the new code signs nothing.
    chain.checkRecoveryRule.mockResolvedValueOnce({ state: 'different', ruleId: 2, reason: 'key-data' });
    await expect(add.confirmed?.()).rejects.toThrow('not on the wallet as it should be');
    await expect(remove.prepare(payer, [])).rejects.toThrow('not checked');
    expect(chain.findWalletByRecoveryCode).not.toHaveBeenCalled();
    expect(chain.prepareBatch).toHaveBeenCalledTimes(1);

    // The rule as computed: the comparison used the new code's public keys and the wallet's fee account.
    chain.checkRecoveryRule.mockResolvedValueOnce({ state: 'ok', ruleId: 2 });
    await add.confirmed?.();
    const [, params] = chain.checkRecoveryRule.mock.calls[1] as [unknown, { account: string; recovery: Record<string, Uint8Array> }];
    expect(params.account).toBe(account);
    expect(params.recovery['publicKey']).toEqual(keys.signing.publicKey);
    expect(params.recovery['backupFeeSignerPublicKey']).toEqual(keys.backupFeeSigner.publicKey);
    expect(params.recovery['feeAccountPublicKey']).toEqual(feeAccountPublicKey);

    chain.findWalletByRecoveryCode.mockResolvedValueOnce({ state: 'found', keys: { signing: { secretKey: new Uint8Array(1) }, lookup: { secretKey: new Uint8Array(1) }, backup: { secretKey: new Uint8Array(1) } } });
    expect(await remove.prepare(payer, [])).toBe(record);
    expect(chain.prepareBatch.mock.calls[1]?.[1].ops).toEqual([{ op: 'RemoveRule', ruleId: 1 }]);
  });

  it('the missing rule stops the task too', async () => {
    const task = replaceCodeTask(session(), words, false);
    const add = task.steps[0] as (typeof task.steps)[number];
    await add.prepare(payer, []);
    chain.checkRecoveryRule.mockResolvedValueOnce({ state: 'missing' });
    await expect(add.confirmed?.()).rejects.toThrow();
    await expect((task.steps[1] as (typeof task.steps)[number]).prepare(payer, [])).rejects.toThrow('not checked');
  });
});

describe('replacing the code with the fee account', () => {
  const words = generateRecoveryCode();
  const keys = deriveRecoveryKeys(recoveryCodeToSeed64(words));

  it('puts the new backup signer on the fee account before the old code is removed', async () => {
    vi.clearAllMocks();
    chain.prepareBatch.mockResolvedValue({ record });
    chain.prepareFeeSignerChange.mockResolvedValue(record);
    const task = replaceCodeTask(session(), words, true);
    expect(task.steps.map((x) => x.name)).toEqual(['addRecovery', 'addBackupSigner', 'removeOldRecovery', 'feeSigners']);
    const [add, backup] = task.steps as [(typeof task.steps)[number], (typeof task.steps)[number]];
    expect(backup.payer).toBe('fee-account');
    await add.prepare(payer, []);
    chain.checkRecoveryRule.mockResolvedValueOnce({ state: 'ok', ruleId: 2 });
    await add.confirmed?.();
    expect(await backup.prepare(payer, [])).toBe(record);
    expect(chain.prepareFeeSignerChange.mock.calls[0]?.[1].change).toEqual({ add: [keys.backupFeeSigner.publicKey] });
  });

  it("pays the fee account steps after the switch with the new code's backup key", async () => {
    vi.clearAllMocks();
    chain.prepareBatch.mockResolvedValue({ record });
    const s = session();
    const oldBackup = ed25519KeyPairFromSeed(secureRandomBytes(32));
    (s.found as unknown as { keys: unknown; feeAccount: string }).keys = { signing: { secretKey: new Uint8Array(1) }, lookup: { secretKey: new Uint8Array(1) }, backup: oldBackup };
    (s.found as unknown as { feeAccount: string }).feeAccount = 'GFEE';
    expect(feeAccountPayer(s).signerPublicKey).toEqual(oldBackup.publicKey);
    const task = replaceCodeTask(s, words, true);
    const remove = task.steps[2] as (typeof task.steps)[number];
    chain.findWalletByRecoveryCode.mockResolvedValueOnce({
      state: 'found',
      feeAccount: 'GFEE',
      keys: { signing: { secretKey: new Uint8Array(1) }, lookup: { secretKey: new Uint8Array(1) }, backup: { publicKey: keys.backupFeeSigner.publicKey, secretKey: keys.backupFeeSigner.secretKey.slice() } },
    });
    await remove.confirmed?.();
    expect(feeAccountPayer(s).signerPublicKey).toEqual(keys.backupFeeSigner.publicKey);
  });
});

describe('taking back the fee account into a contract', () => {
  it('sizes the amount from a pass nobody signs, and again if the signed one costs more', async () => {
    vi.clearAllMocks();
    const s = session();
    const feeAccount = encodeAccountAddress(secureRandomBytes(32));
    (s.found as unknown as { feeAccount: string }).feeAccount = feeAccount;
    (s as unknown as { cfg: { nativeToken: string } }).cfg.nativeToken = contract();
    chain.readClassicAccount.mockResolvedValue({ state: 'live', value: { spendable: 10_000n } });
    const payers: unknown[] = [];
    const fees = [100n, 150n, 150n];
    chain.prepareContractCall.mockImplementation(async (_cfg: unknown, o: { feePayer: { sign?: unknown }; call: { args: { value: bigint }[] } }) => {
      payers.push(o.feePayer.sign);
      return { record: { fee: fees.shift(), amount: o.call.args[2]!.value } };
    });
    const step = takeBackTask(s, { to: contract() }).steps[0]!;
    const signer = { address: feeAccount, signerPublicKey: new Uint8Array(32), sign: async () => new Uint8Array(64) };
    const r = (await step.prepare(signer, [])) as unknown as { amount: bigint };
    expect(payers[0]).toBeUndefined();
    expect(r.amount).toBe(10_000n - 150n);
  });
});

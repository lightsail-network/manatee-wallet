/**
 * Replacing the recovery code: the new code's rule is read back and compared
 * after the first batch confirms, and the new code signs nothing until that
 * comparison passed. The chain calls are stubbed; nothing goes to a network.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAINNET_ASSETS } from '@manatee/chain';
import { deriveRecoveryKeys, ed25519KeyPairFromSeed, encodeAccountAddress, encodeContractAddress, generateRecoveryCode, recoveryCodeToSeed64, secureRandomBytes } from '@manatee/core';

const chain = vi.hoisted(() => ({
  prepareBatch: vi.fn(),
  prepareAddPasskey: vi.fn(),
  checkPasskeyRule: vi.fn(),
  checkRecoveryRule: vi.fn(),
  findWalletByRecoveryCode: vi.fn(),
  prepareFeeSignerChange: vi.fn(),
  prepareContractCall: vi.fn(),
  readClassicAccount: vi.fn(),
  recordFee: vi.fn((r: { fee: bigint }) => r.fee),
  readBalances: vi.fn(),
  prepareRecoveryTransfers: vi.fn(),
  canReceiveAsset: vi.fn(),
  readContract: vi.fn(),
  readWalletAccount: vi.fn(),
  recoveryFeeSources: vi.fn(),
}));

vi.mock('@manatee/chain', async (original) => ({
  ...(await original<typeof import('@manatee/chain')>()),
  ...chain,
  recoveryAuthorization: () => ({ account: 'stub', ruleId: 0, sign: async () => new Uint8Array() }),
}));

const { replaceCodeTask, addPasskeyTask, feeAccountPayer, takeBackTask, moveAllTask, planMoveAll, loadWallet, NothingToMoveError } = await import('../src/tasks.ts');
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

describe('adding a passkey from an add request', () => {
  it('adds a P-256 passkey hardened, with the request’s hardening hash, and checks both signers', async () => {
    vi.clearAllMocks();
    chain.prepareAddPasskey.mockResolvedValue({ record });
    chain.checkPasskeyRule.mockResolvedValue({ state: 'ok', ruleId: 2 });
    const hardeningKeyHash = secureRandomBytes(32);
    const passkey = { publicKey: { algorithm: 'P-256' as const, bytes: new Uint8Array(65) }, hardeningKeyHash, feePublicKey: secureRandomBytes(32), credentialId: secureRandomBytes(16) };
    const step = addPasskeyTask(session(), passkey, 'manatee#02', false).steps[0]!;
    expect(await step.prepare(payer, [])).toBe(record);
    expect(chain.prepareAddPasskey.mock.calls[0]?.[1]).toMatchObject({ name: 'manatee#02', passkey, hardeningKeyHash });
    await step.confirmed?.();
    expect(chain.checkPasskeyRule.mock.calls[0]?.[1]).toMatchObject({ passkey, hardeningKeyHash });
    chain.checkPasskeyRule.mockResolvedValue({ state: 'different', ruleId: 2, reason: 'signers' });
    await expect(step.confirmed?.()).rejects.toThrow('not on the wallet as it should be');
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

// ------------------------------------------------------------------ moving every listed asset

const USDC = MAINNET_ASSETS.find((a) => a.code === 'USDC')!;
const EURC = MAINNET_ASSETS.find((a) => a.code === 'EURC')!;
const BTC = MAINNET_ASSETS.find((a) => a.code === 'BTC')!;
const XLM_TOKEN = contract();
const withAssets = () => {
  const s = session();
  (s as unknown as { cfg: { nativeToken: string } }).cfg.nativeToken = XLM_TOKEN;
  (s as unknown as { assets: unknown }).assets = MAINNET_ASSETS;
  (s.found as unknown as { feeAccount: string }).feeAccount = encodeAccountAddress(secureRandomBytes(32));
  return s;
};
const balances = (amounts: Record<string, bigint>) => ({ tokens: new Map(Object.entries(amounts).map(([k, v]) => [k, { amount: v, archived: false }])), account: null, latestLedger: 1 });

describe('reading the wallet', () => {
  it('reads XLM, every listed asset and the fee account in one request, and lists what is held in our order', async () => {
    vi.clearAllMocks();
    const s = withAssets();
    chain.readWalletAccount.mockResolvedValue({ state: 'live', value: {} });
    chain.recoveryFeeSources.mockResolvedValue({});
    chain.readBalances.mockResolvedValue(balances({ [XLM_TOKEN]: 5n, [EURC.contract]: 7n, [USDC.contract]: 3n, [BTC.contract]: 0n }));
    const info = await loadWallet(s);
    expect(chain.readBalances).toHaveBeenCalledTimes(1);
    const [, params] = chain.readBalances.mock.calls[0] as [unknown, { tokens: string[]; account: string }];
    expect(params.tokens).toEqual([XLM_TOKEN, ...MAINNET_ASSETS.map((a) => a.contract)]);
    expect(params.account).toBe(s.found.feeAccount);
    expect(info.holdings.map((h) => [h.code, h.amount])).toEqual([['XLM', 5n], ['USDC', 3n], ['EURC', 7n]]);
    expect(info.balance).toBe(5n);
  });
});

describe('moving everything out', () => {
  const holdings = [
    { token: XLM_TOKEN, code: 'XLM', asset: null, amount: 30n },
    { token: USDC.contract, code: 'USDC', asset: USDC, amount: 20n },
    { token: EURC.contract, code: 'EURC', asset: EURC, amount: 10n },
  ];

  it('moves every asset held, as many in each transaction as the limits allow, until nothing is left', async () => {
    vi.clearAllMocks();
    const s = withAssets();
    const dest = contract();
    const task = moveAllTask(s, { to: dest, holdings });
    const [step] = task.steps;
    expect(step?.repeat).toBe(3);
    // Round 1: all three held; two fit in one transaction.
    chain.readBalances.mockResolvedValueOnce(balances({ [XLM_TOKEN]: 30n, [USDC.contract]: 20n, [EURC.contract]: 10n }));
    chain.prepareRecoveryTransfers.mockResolvedValueOnce({ prepared: { record: 'r1' }, count: 2 });
    expect(await step?.prepare(payer, [])).toBe('r1');
    expect(chain.prepareRecoveryTransfers.mock.calls[0]?.[1].transfers).toEqual([
      { token: XLM_TOKEN, amount: 30n },
      { token: USDC.contract, amount: 20n },
      { token: EURC.contract, amount: 10n },
    ]);
    // Round 2: the rest.
    chain.readBalances.mockResolvedValueOnce(balances({ [XLM_TOKEN]: 0n, [USDC.contract]: 0n, [EURC.contract]: 10n }));
    chain.prepareRecoveryTransfers.mockResolvedValueOnce({ prepared: { record: 'r2' }, count: 1 });
    expect(await step?.prepare(payer, [])).toBe('r2');
    expect(chain.prepareRecoveryTransfers.mock.calls[1]?.[1].transfers).toEqual([{ token: EURC.contract, amount: 10n }]);
    // Round 3: nothing left.
    chain.readBalances.mockResolvedValueOnce(balances({ [XLM_TOKEN]: 0n, [USDC.contract]: 0n, [EURC.contract]: 0n }));
    expect(await step?.prepare(payer, [])).toBeNull();
    expect(chain.prepareRecoveryTransfers).toHaveBeenCalledTimes(2);
    // Several assets are not one call: nothing to export.
    expect(task.exportCall).toBeUndefined();
    expect(moveAllTask(s, { to: dest, holdings: holdings.slice(0, 1) }).exportCall?.fn).toBe('transfer');
  });

  it('says so when there is nothing to move at all', async () => {
    vi.clearAllMocks();
    const [step] = moveAllTask(withAssets(), { to: contract(), holdings }).steps;
    chain.readBalances.mockResolvedValueOnce(balances({}));
    await expect(step?.prepare(payer, [])).rejects.toBeInstanceOf(NothingToMoveError);
  });

  it('leaves behind, before anything is signed, what a G account cannot receive', async () => {
    vi.clearAllMocks();
    const s = withAssets();
    const to = encodeAccountAddress(secureRandomBytes(32));
    chain.readClassicAccount.mockResolvedValue({ state: 'live', value: {} });
    chain.canReceiveAsset.mockImplementation(async (_cfg: unknown, p: { asset: { code: string } }) => p.asset.code === 'USDC');
    const plan = await planMoveAll(s, to, holdings);
    expect(plan.moving.map((h) => h.code)).toEqual(['XLM', 'USDC']);
    expect(plan.staying.map((h) => h.code)).toEqual(['EURC']);
    // An account that does not exist yet: only XLM, and only 1 XLM or more.
    chain.readClassicAccount.mockResolvedValue({ state: 'missing' });
    expect((await planMoveAll(s, to, holdings)).moving).toEqual([]);
    expect((await planMoveAll(s, to, [{ ...holdings[0]!, amount: 10_000_000n }, holdings[1]!])).moving.map((h) => h.code)).toEqual(['XLM']);
    expect(chain.prepareRecoveryTransfers).not.toHaveBeenCalled();
  });

  it('takes everything to a contract, saying whether one is there', async () => {
    vi.clearAllMocks();
    chain.readContract.mockResolvedValue({ state: 'missing' });
    const plan = await planMoveAll(withAssets(), contract(), holdings);
    expect(plan.moving).toEqual(holdings);
    expect(plan.contractExists).toBe(false);
    expect(chain.canReceiveAsset).not.toHaveBeenCalled();
    await expect(planMoveAll(withAssets(), account, holdings)).rejects.toThrow('the wallet itself');
  });
});

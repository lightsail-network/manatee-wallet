/**
 * The tool's tasks with the chain calls stubbed; nothing goes to a network.
 * Reading the wallet and its Relay account, choosing who pays, moving what
 * is in the Relay account into the wallet, adding and removing passkeys.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_FEE_RULES, MAINNET_ASSETS } from '@manatee/chain';
import { encodeAccountAddress, encodeContractAddress, secureRandomBytes } from '@manatee/core';

const chain = vi.hoisted(() => ({
  prepareAddPasskey: vi.fn(),
  prepareRemoveRule: vi.fn(),
  checkPasskeyRule: vi.fn(),
  prepareFeeSignerChange: vi.fn(),
  prepareContractCall: vi.fn(),
  prepareMoveExcess: vi.fn(),
  readClassicAccount: vi.fn(),
  readBalances: vi.fn(),
  readWalletAccount: vi.fn(),
  recoveryFeeSources: vi.fn(),
  feeSignerHousekeeping: vi.fn(),
}));

vi.mock('@manatee/chain', async (original) => ({
  ...(await original<typeof import('@manatee/chain')>()),
  ...chain,
  recoveryAuthorization: () => ({ account: 'stub', ruleId: 0, sign: async () => new Uint8Array() }),
}));

const { addPasskeyTask, removePasskeyTask, intoWalletTask, loadWallet, payment, NothingToMoveError } = await import('../src/tasks.ts');
type Session = Parameters<typeof loadWallet>[0];
type Info = Awaited<ReturnType<typeof loadWallet>>;

const XLM = 10_000_000n;
const contract = () => encodeContractAddress(secureRandomBytes(32));
const account = contract();
const relay = encodeAccountAddress(secureRandomBytes(32));
const XLM_TOKEN = contract();
const backup = { publicKey: secureRandomBytes(32), secretKey: secureRandomBytes(32) };
const session = (): Session =>
  ({
    cfg: { nativeToken: XLM_TOKEN, contracts: { deployer: contract(), recoveryIndex: contract(), mlDsaVerifier: contract(), p256Verifier: contract() } },
    found: { account, feeAccount: relay, rule: { rule: { id: 1 } }, keys: { backup } },
    assets: MAINNET_ASSETS,
  }) as unknown as Session;
const payer = { address: relay, signerPublicKey: backup.publicKey } as never;
const record = { label: 'stub' };

const USDC = MAINNET_ASSETS.find((a) => a.code === 'USDC')!;
const EURC = MAINNET_ASSETS.find((a) => a.code === 'EURC')!;
const BTC = MAINNET_ASSETS.find((a) => a.code === 'BTC')!;

/** A classic account as the chain reads it: `balance` with `locked` held back. */
const classic = (balance: bigint, locked: bigint) => ({ address: relay, balance, locked, spendable: balance > locked ? balance - locked : 0n, signers: [] });
const line = (balance: bigint, authorized = true) => ({ balance, authorized, room: 10n ** 15n, lastModified: 1 });
const source = (address: string, account: unknown, usable: boolean, signs = true) => ({ payer: { address }, account, usable, signs });

describe('reading the wallet', () => {
  beforeEach(() => vi.clearAllMocks());

  it('reads the wallet, every listed asset and the Relay account with its lines in one request', async () => {
    const s = session();
    const fee = classic(15n * XLM, 2n * XLM);
    chain.readWalletAccount.mockResolvedValue({ state: 'live', value: { view: {} } });
    chain.recoveryFeeSources.mockResolvedValue({ walletFeeAccount: source(relay, fee, true), ownAccount: source('GOWN', null, false, false) });
    chain.feeSignerHousekeeping.mockReturnValue(null);
    chain.readBalances.mockResolvedValue({
      tokens: new Map([
        [XLM_TOKEN, { amount: 5n, archived: false }],
        [EURC.contract, { amount: 7n, archived: false }],
        [USDC.contract, { amount: 3n, archived: false }],
        [BTC.contract, { amount: 0n, archived: false }],
      ]),
      account: { state: 'live', value: fee },
      lines: new Map([
        [USDC.contract, line(250n * XLM)],
        [EURC.contract, line(0n)],
        [BTC.contract, line(4n, false)],
      ]),
      latestLedger: 1,
    });
    const info = await loadWallet(s);
    expect(chain.readBalances).toHaveBeenCalledTimes(1);
    const [, params] = chain.readBalances.mock.calls[0] as [unknown, { tokens: string[]; account: string; accountAssets: unknown[] }];
    expect(params.tokens).toEqual([XLM_TOKEN, ...MAINNET_ASSETS.map((a) => a.contract)]);
    expect(params.account).toBe(relay);
    expect(params.accountAssets).toBe(MAINNET_ASSETS);
    expect(info.holdings.map((h) => [h.code, h.amount])).toEqual([['XLM', 5n], ['USDC', 3n], ['EURC', 7n]]);
    expect(info.balance).toBe(5n);
    // In the Relay account: the listed assets with an authorised balance, then XLM above what it keeps (2 XLM spendable).
    expect(info.relay.items.map((i) => [i.code, i.amount])).toEqual([['USDC', 250n * XLM], ['XLM', 11n * XLM]]);
    expect(info.relay.feeBalance).toBe(DEFAULT_FEE_RULES.keepSpendable);
    expect(info.relay.change).toBeNull();
    // Its signers are compared with the wallet's keys, the backup signer being the one that signs.
    expect(chain.feeSignerHousekeeping.mock.calls[0]?.[2]).toBe(backup.publicKey);
  });

  it('shows the whole spendable balance as the fee balance when there is nothing above it, and no Relay account as none', async () => {
    chain.readWalletAccount.mockResolvedValue({ state: 'live', value: { view: {} } });
    chain.readBalances.mockResolvedValue({ tokens: new Map(), account: null, lines: new Map(), latestLedger: 1 });
    chain.feeSignerHousekeeping.mockReturnValue({ add: [secureRandomBytes(32)] });
    chain.recoveryFeeSources.mockResolvedValue({ walletFeeAccount: source(relay, classic((35n * XLM) / 10n, 2n * XLM), true), ownAccount: source('GOWN', null, false, false) });
    const low = await loadWallet(session());
    expect(low.relay.feeBalance).toBe((15n * XLM) / 10n);
    expect(low.relay.items).toEqual([]);
    expect(low.relay.change).not.toBeNull();
    chain.recoveryFeeSources.mockResolvedValue({ walletFeeAccount: source(relay, null, false, false), ownAccount: source('GOWN', null, false, false) });
    const gone = await loadWallet(session());
    expect(gone.relay.account).toBeNull();
    expect(gone.relay.feeBalance).toBe(0n);
    expect(gone.relay.change).toBeNull();
  });
});

describe('who pays', () => {
  const info = (walletFeeAccount: unknown, ownAccount: unknown) => ({ sources: { walletFeeAccount, ownAccount } }) as unknown as Info;
  const live = classic(3n * XLM, XLM);

  it('the Relay account; a few XLM to it first when it holds too little', () => {
    expect(payment(info(source(relay, live, true), source('GOWN', live, true)), false)).toMatchObject({ kind: 'pay', relay: true });
    expect(payment(info(source(relay, live, false), source('GOWN', live, true)), false)).toEqual({ kind: 'fund', address: relay, relay: true });
    expect(payment(info(source(relay, live, false), source('GOWN', live, true)), true)).toEqual({ kind: 'fund', address: relay, relay: true });
  });

  it("the backup signer's own account only when there is no Relay account it can use", () => {
    expect(payment(info(source(relay, null, false, false), source('GOWN', live, true)), false)).toMatchObject({ kind: 'pay', relay: false, payer: { address: 'GOWN' } });
    expect(payment(info(source(relay, null, false, false), source('GOWN', null, false, false)), false)).toEqual({ kind: 'fund', address: 'GOWN', relay: false });
    expect(payment(info(source(relay, live, false, false), source('GOWN', live, true)), false)).toMatchObject({ kind: 'pay', relay: false });
    // The Relay account's own transactions cannot be paid by anyone else.
    expect(payment(info(source(relay, null, false, false), source('GOWN', live, true)), true)).toEqual({ kind: 'none' });
  });
});

describe('moving what is in the Relay account into the wallet', () => {
  beforeEach(() => vi.clearAllMocks());

  it('moves each asset by the amount shown, from the Relay account to the wallet, one transaction each', async () => {
    chain.prepareContractCall.mockResolvedValue({ record });
    const task = intoWalletTask(session(), [
      { code: 'USDC', asset: USDC, amount: 250n * XLM, label: 'usdc' },
      { code: 'EURC', asset: EURC, amount: 3n, label: 'eurc' },
    ]);
    expect(task.steps.map((st) => [st.label, st.payer])).toEqual([['usdc', 'relay'], ['eurc', 'relay']]);
    expect(await task.steps[0]!.prepare(payer)).toBe(record);
    const { call } = chain.prepareContractCall.mock.calls[0]?.[1] as { call: { contract: string; fn: string; args: { type: string; value: unknown }[] } };
    expect(call.contract).toBe(USDC.contract);
    expect(call.fn).toBe('transfer');
    expect(call.args[2]).toEqual({ type: 'i128', value: 250n * XLM });
    expect(chain.prepareMoveExcess).not.toHaveBeenCalled();
  });

  it('moves the XLM above the fee balance less its own fee, and says so when nothing is left', async () => {
    chain.prepareMoveExcess.mockResolvedValueOnce({ record });
    const [step] = intoWalletTask(session(), [{ code: 'XLM', asset: null, amount: 11n * XLM, label: 'xlm' }]).steps;
    expect(await step!.prepare(payer)).toBe(record);
    expect(chain.prepareMoveExcess.mock.calls[0]?.[1]).toMatchObject({ feePayer: payer, wallet: account });
    chain.prepareMoveExcess.mockResolvedValueOnce(null);
    await expect(step!.prepare(payer)).rejects.toBeInstanceOf(NothingToMoveError);
  });
});

describe('passkeys', () => {
  beforeEach(() => vi.clearAllMocks());

  it('adds a P-256 passkey hardened, with the request’s hardening hash, and checks both signers', async () => {
    chain.prepareAddPasskey.mockResolvedValue({ record });
    chain.checkPasskeyRule.mockResolvedValue({ state: 'ok', ruleId: 2 });
    const hardeningKeyHash = secureRandomBytes(32);
    const passkey = { publicKey: { algorithm: 'P-256' as const, bytes: new Uint8Array(65) }, hardeningKeyHash, feePublicKey: secureRandomBytes(32), credentialId: secureRandomBytes(16) };
    const task = addPasskeyTask(session(), { passkey, name: 'manatee#02', label: 'add', relay: null });
    expect(task.steps).toHaveLength(1);
    const step = task.steps[0]!;
    expect(await step.prepare(payer)).toBe(record);
    expect(chain.prepareAddPasskey.mock.calls[0]?.[1]).toMatchObject({ name: 'manatee#02', passkey, hardeningKeyHash });
    await step.confirmed?.();
    expect(chain.checkPasskeyRule.mock.calls[0]?.[1]).toMatchObject({ passkey, hardeningKeyHash });
    chain.checkPasskeyRule.mockResolvedValue({ state: 'different', ruleId: 2, reason: 'signers' });
    await expect(step.confirmed?.()).rejects.toThrow('not on the wallet as it should be');
  });

  it("with the Relay account, the new passkey's fee key joins it first, paid by it", async () => {
    chain.prepareFeeSignerChange.mockResolvedValue(record);
    const passkey = { publicKey: { algorithm: 'P-256' as const, bytes: new Uint8Array(65) }, hardeningKeyHash: secureRandomBytes(32), feePublicKey: secureRandomBytes(32), credentialId: secureRandomBytes(16) };
    const task = addPasskeyTask(session(), { passkey, name: 'manatee#02', label: 'add', relay: 'relay' });
    expect(task.steps.map((st) => [st.label, st.payer])).toEqual([['relay', 'relay'], ['add', 'chosen']]);
    await task.steps[0]!.prepare(payer);
    expect(chain.prepareFeeSignerChange.mock.calls[0]?.[1].change).toEqual({ add: [passkey.feePublicKey] });
  });

  it('removes a passkey, then brings the Relay account in line with what is left', async () => {
    chain.prepareRemoveRule.mockResolvedValue({ record });
    chain.readWalletAccount.mockResolvedValue({ state: 'live', value: { view: {} } });
    chain.readClassicAccount.mockResolvedValue({ state: 'live', value: classic(3n * XLM, XLM) });
    chain.feeSignerHousekeeping.mockReturnValueOnce({ remove: [secureRandomBytes(32)] }).mockReturnValueOnce(null);
    chain.prepareFeeSignerChange.mockResolvedValue(record);
    const task = removePasskeyTask(session(), { ruleId: 3, label: 'remove', relay: 'relay' });
    expect(task.steps.map((st) => [st.label, st.payer])).toEqual([['remove', 'chosen'], ['relay', 'relay']]);
    expect(await task.steps[0]!.prepare(payer)).toBe(record);
    expect(chain.prepareRemoveRule.mock.calls[0]?.[1]).toMatchObject({ ruleId: 3 });
    expect(await task.steps[1]!.prepare(payer)).toBe(record);
    expect(await task.steps[1]!.prepare(payer)).toBeNull();
    expect(removePasskeyTask(session(), { ruleId: 3, label: 'remove', relay: null }).steps).toHaveLength(1);
  });
});

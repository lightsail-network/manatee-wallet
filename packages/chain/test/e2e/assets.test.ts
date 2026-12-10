// The local network's test asset (TEST, issued by contracts/scripts/local-network.sh):
// held by a wallet, read in one request, sent to a G account only when it has a
// trustline, and moved out with XLM by the recovery code in one transaction.
import { describe, expect, it } from 'vitest';
import { Asset, Keypair, Operation } from '@stellar/stellar-sdk/base';
import {
  type ClassicAsset,
  canReceiveAsset,
  findWalletByRecoveryCode,
  listedAssetsFromJson,
  prepareClassic,
  prepareContractCall,
  prepareRecoveryTransfers,
  prepareSend,
  RpcClient,
  readBalances,
  readStellarAsset,
  readTokenBalance,
  readTransactionLimits,
  recoveryFeeSources,
  softwareFeePayer,
  transferCall,
} from '../../src/index.ts';
import { cfg, network } from './env.ts';
import { XLM, confirm, fundWallet, passkeyAuthorization, sendFromExchange, settledTestWallet } from './kit.ts';

const file = network as unknown as { assets?: unknown; fixtures: { testAssetIssuerSecret?: string } };
const [test] = listedAssetsFromJson(file.assets, cfg.networkPassphrase);
const issuerSecret = file.fixtures.testAssetIssuerSecret;
if (test === undefined || issuerSecret === undefined) throw new Error('app/local-network.json has no test asset: run contracts/scripts/local-network.sh deploy');
const issuer = Keypair.fromSecret(issuerSecret);
const issuerPayer = softwareFeePayer(issuer.publicKey(), new Uint8Array(issuer.rawSecretKey()));
const asset: ClassicAsset = { code: test.code, issuer: test.issuer };

/** The issuer pays `amount` of TEST to any address (a transfer from the issuer mints). */
async function mint(to: string, amount: bigint): Promise<void> {
  const prepared = await prepareContractCall(cfg, { feePayer: issuerPayer, call: transferCall(test!.contract, issuer.publicKey(), to, amount), label: 'mint' });
  await confirm(prepared.record, issuerPayer);
}

/** A new G account, funded with XLM, with a trustline for TEST when asked. */
async function classicAccount(trustline: boolean): Promise<string> {
  const kp = Keypair.random();
  await sendFromExchange(kp.publicKey(), 5n * XLM);
  if (trustline) {
    const payer = softwareFeePayer(kp.publicKey(), new Uint8Array(kp.rawSecretKey()));
    const op = Operation.changeTrust({ asset: new Asset(asset.code, asset.issuer) });
    await confirm(await prepareClassic(cfg, { feePayer: payer, operations: [op], label: 'trustline' }), payer);
  }
  return kp.publicKey();
}

describe('a listed asset on the local network', () => {
  it('is its own Stellar Asset Contract, and the issuer is a classic account', () => {
    expect(test.contract).toMatch(/^C/);
    expect(test.issuer).toBe(issuer.publicKey());
  });

  it('is proven a Stellar Asset Contract from its instance; XLM\'s too, and nothing else', async () => {
    expect(await readStellarAsset(cfg, test.contract)).toEqual(asset);
    expect(await readStellarAsset(cfg, cfg.nativeToken)).toBe('native');
    // Wasm code, and an address with nothing at it.
    expect(await readStellarAsset(cfg, cfg.contracts.deployer)).toBeNull();
    expect(await readStellarAsset(cfg, listedAssetsFromJson([{ code: 'NONE', issuer: issuer.publicKey() }], cfg.networkPassphrase)[0]!.contract)).toBeNull();
  });

  it('is read with XLM and the fee account in one request', async () => {
    const w = await settledTestWallet();
    await fundWallet(w.account, 3n * XLM);
    await mint(w.account, 250n * XLM);
    const methods: string[] = [];
    const counting = { ...cfg, rpc: new RpcClient({ url: network.rpcUrl, fetch: (url, init) => (methods.push(JSON.parse(init.body).method), globalThis.fetch(url, init)) }) };
    const read = await readBalances(counting, { holder: w.account, tokens: [cfg.nativeToken, test.contract], account: w.plan.feeAccount });
    expect(methods).toEqual(['getLedgerEntries']);
    expect(read.tokens.get(test.contract)).toEqual({ amount: 250n * XLM, archived: false });
    expect(read.tokens.get(cfg.nativeToken)?.amount).toBe(await readTokenBalance(cfg, cfg.nativeToken, w.account));
    expect(read.account?.state).toBe('live');
    // A token never held reads 0.
    const none = await readBalances(cfg, { holder: w.account, tokens: [listedAssetsFromJson([{ code: 'NONE', issuer: issuer.publicKey() }], cfg.networkPassphrase)[0]!.contract] });
    expect([...none.tokens.values()]).toEqual([{ amount: 0n, archived: false }]);
  });

  it('goes to a G account with a trustline, and is refused before signing for one without', async () => {
    const w = await settledTestWallet();
    await mint(w.account, 100n * XLM);
    // One after the other: the exchange pays both.
    const withLine = await classicAccount(true);
    const withoutLine = await classicAccount(false);
    expect(await canReceiveAsset(cfg, { account: withLine, asset, amount: 10n * XLM })).toBe(true);
    expect(await canReceiveAsset(cfg, { account: withoutLine, asset, amount: 10n * XLM })).toBe(false);
    expect(await canReceiveAsset(cfg, { account: Keypair.random().publicKey(), asset, amount: 10n * XLM })).toBe(false);

    const { authorization, counter } = passkeyAuthorization(w);
    const refused = await prepareSend(cfg, { feePayer: w.feePayer, authorization, to: withoutLine, amount: 10n * XLM, asset });
    expect(refused.ok).toBe(false);
    expect(refused.check.problems).toEqual(['cannot-receive']);
    expect(counter.calls).toBe(0);

    const sent = await prepareSend(cfg, { feePayer: w.feePayer, authorization, to: withLine, amount: 10n * XLM, asset });
    if (!sent.ok) throw new Error(sent.check.problems.join());
    await confirm(sent.prepared.record, w.feePayer);
    expect(await readTokenBalance(cfg, test.contract, withLine)).toBe(10n * XLM);
    expect(await readTokenBalance(cfg, test.contract, w.account)).toBe(90n * XLM);
  });

  it('leaves with XLM in one transaction when the recovery code moves everything', async () => {
    const w = await settledTestWallet();
    await fundWallet(w.account, 4n * XLM);
    await mint(w.account, 75n * XLM);
    const to = await settledTestWallet();
    const found = await findWalletByRecoveryCode(cfg, w.recovery.words);
    if (found.state !== 'found') throw new Error(found.state);
    const sources = await recoveryFeeSources(cfg, found);
    const before = await readBalances(cfg, { holder: w.account, tokens: [cfg.nativeToken, test.contract] });
    const transfers = [...before.tokens.entries()].map(([token, b]) => ({ token, amount: b.amount }));
    const limits = await readTransactionLimits(cfg);
    expect(limits.writeEntries).toBeGreaterThan(4);
    const { prepared, count } = await prepareRecoveryTransfers(cfg, { found, feePayer: sources.walletFeeAccount.payer, to: to.account, transfers });
    expect(count).toBe(2);
    await confirm(prepared.record, sources.walletFeeAccount.payer);
    const after = await readBalances(cfg, { holder: w.account, tokens: [cfg.nativeToken, test.contract] });
    expect([...after.tokens.values()].map((b) => b.amount)).toEqual([0n, 0n]);
    expect(await readTokenBalance(cfg, test.contract, to.account)).toBe(75n * XLM);
  });
});

import { describe, expect, it } from 'vitest';
import { type ContractExecutable, NETWORK_PASSPHRASE, type ScMapEntry, decodeAccountAddress, encodeContractAddress, scvAddress, scvBool, scvBytes, scvI128, scvMap, scvSymbol, scvVec } from '@manatee/core';
import { Address, Asset, Keypair, xdr } from '@stellar/stellar-sdk/base';
import {
  type ChainConfig,
  type FetchLike,
  MAINNET_ASSETS,
  MAX_LEDGER_KEYS,
  NetworkError,
  RpcClient,
  RpcError,
  TESTNET_ASSETS,
  accountLedgerKey,
  byOrder,
  canReceiveAsset,
  checkSend,
  contractInstanceLedgerKey,
  nativeTokenAddress,
  listedAssetsFromJson,
  readBalances,
  readStellarAsset,
  stellarAssetContract,
  toSdkScVal,
  tokenBalanceLedgerKey,
  trustlineLedgerKey,
} from '../../src/index.ts';
import { accountEntryXdr } from './fake-chain.ts';

const PASSPHRASE = NETWORK_PASSPHRASE.testnet;

describe('the listed assets', () => {
  it('has the 18 reviewed mainnet assets, each with the contract its code and issuer give', () => {
    expect(MAINNET_ASSETS).toHaveLength(18);
    for (const a of MAINNET_ASSETS) expect(a.contract, a.code).toBe(stellarAssetContract(a, NETWORK_PASSPHRASE.mainnet));
    const byCode = Object.fromEntries(MAINNET_ASSETS.map((a) => [a.code, a.contract]));
    expect(byCode['USDC']).toBe('CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75');
    expect(byCode['EURC']).toBe('CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV');
    expect(new Set(MAINNET_ASSETS.map((a) => a.contract)).size).toBe(18);
  });

  it("has Circle's testnet USDC and EURC, with their contracts", () => {
    expect(TESTNET_ASSETS.map((a) => [a.code, a.issuer, a.contract])).toEqual([
      ['USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5', 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'],
      ['EURC', 'GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO', 'CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ'],
    ]);
    for (const a of TESTNET_ASSETS) expect(a.contract).toBe(stellarAssetContract(a, PASSPHRASE));
  });

  it('is kept in our order, 1 to 18, and byOrder sorts by it with ties in list order', () => {
    expect(MAINNET_ASSETS.map((a) => `${a.order} ${a.code} ${a.domain}`)).toEqual([
      '1 USDC circle.com', '2 EURC circle.com', '3 PYUSD paxos.com', '4 AQUA aqua.network', '5 yXLM ultracapital.xyz', '6 yUSDC ultracapital.xyz',
      '7 BTC ultracapital.xyz', '8 ETH ultracapital.xyz', '9 XRP fchain.io', '10 BLND blend.capital', '11 XRF reflector.network', '12 USDGLO glodollar.org',
      '13 USDY ondo.finance', '14 CETES etherfuse.com', '15 USTRY etherfuse.com', '16 ARST latamex.com', '17 AUDD audd.digital', '18 NGNC ngnc.online',
    ]);
    expect(TESTNET_ASSETS.map((a) => `${a.order} ${a.code}`)).toEqual(['1 USDC', '2 EURC']);
    expect(byOrder(MAINNET_ASSETS)).toEqual(MAINNET_ASSETS);
    const sorted = byOrder([
      { code: 'B', order: 9 },
      { code: 'A', order: 2 },
      { code: 'C', order: 9 },
      { code: 'D', order: 1 },
    ]);
    expect(sorted.map((a) => a.code)).toEqual(['D', 'A', 'B', 'C']);
  });

  it('reads a network file\'s assets, refusing a contract that is not the asset\'s own', () => {
    const issuer = Keypair.random().publicKey();
    const contract = stellarAssetContract({ code: 'TEST', issuer }, PASSPHRASE);
    expect(listedAssetsFromJson([{ code: 'TEST', issuer, domain: 'localhost', order: 1, contract, icon: null }], PASSPHRASE)).toEqual([
      { code: 'TEST', issuer, domain: 'localhost', order: 1, contract, icon: null },
    ]);
    expect(listedAssetsFromJson(undefined, PASSPHRASE)).toEqual([]);
    expect(() => listedAssetsFromJson([{ code: 'TEST', issuer, contract: encodeContractAddress(new Uint8Array(32)) }], PASSPHRASE)).toThrow(/not this asset/);
    expect(() => listedAssetsFromJson([{ code: 'TEST', issuer: 'GNOPE' }], PASSPHRASE)).toThrow(/issuer/);
    expect(() => listedAssetsFromJson([{ code: 'TOO-LONG-CODE!', issuer }], PASSPHRASE)).toThrow(/code/);
    // An icon name that is not a plain file name is dropped.
    expect(listedAssetsFromJson([{ code: 'TEST', issuer, icon: '../x.png' }], PASSPHRASE)[0]?.icon).toBeNull();
    expect(listedAssetsFromJson([{ code: 'TEST', issuer, icon: '..' }], PASSPHRASE)[0]?.icon).toBeNull();
    expect(listedAssetsFromJson([{ code: 'TEST', issuer, icon: 'TEST.png' }], PASSPHRASE)[0]?.icon).toBe('TEST.png');
  });
});

// ------------------------------------------------------------------ a small RPC holding ledger entries

interface Entry {
  xdr: string;
  liveUntilLedgerSeq?: number;
}

function rpc(entries: Map<string, Entry>, latest = 1000) {
  const requests: string[][] = [];
  const fetch: FetchLike = async (_url, init) => {
    const body = JSON.parse(init.body) as { id: number; method: string; params: { keys: string[] } };
    if (body.method !== 'getLedgerEntries') throw new Error(`unexpected ${body.method}`);
    requests.push(body.params.keys);
    const found = body.params.keys.flatMap((key) => {
      const e = entries.get(key);
      return e === undefined ? [] : [{ key, xdr: e.xdr, lastModifiedLedgerSeq: 1, ...(e.liveUntilLedgerSeq === undefined ? {} : { liveUntilLedgerSeq: e.liveUntilLedgerSeq }) }];
    });
    return { ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { entries: found, latestLedger: latest } }) };
  };
  const cfg: ChainConfig = {
    rpc: new RpcClient({ url: 'http://fake', fetch }),
    networkPassphrase: PASSPHRASE,
    nativeToken: stellarAssetContract({ code: 'XLM', issuer: Keypair.random().publicKey() }, PASSPHRASE),
    contracts: { deployer: '', recoveryIndex: '', mlDsaVerifier: '', p256Verifier: '' },
    accountWasmHash: new Uint8Array(32),
    knownAccountWasmHashes: [],
  };
  return { cfg, requests };
}

const asLedgerEntryData = (o: unknown) => (xdr.LedgerEntryData as unknown as { fromXdrObject(o: unknown): { toXDR(f: 'base64'): string } }).fromXdrObject(o).toXDR('base64');

/** A Stellar Asset Contract balance entry: `{ amount, authorized, clawback }` under `["Balance", holder]`. */
function balanceEntry(token: string, holder: string, amount: bigint): string {
  const key = xdr.LedgerKey.fromXDR(tokenBalanceLedgerKey(token, holder), 'base64').toXdrObject() as unknown as { contractData: { contract: unknown; key: unknown } };
  const val = toSdkScVal(
    scvMap([
      { key: scvSymbol('amount'), val: scvI128(amount) },
      { key: scvSymbol('authorized'), val: scvBool(true) },
      { key: scvSymbol('clawback'), val: scvBool(false) },
    ]),
  );
  return asLedgerEntryData({ type: 6, contractData: { ext: { v: 0 }, contract: key.contractData.contract, key: key.contractData.key, durability: 1, val: val.toXdrObject() } });
}

function trustlineEntry(account: string, asset: { code: string; issuer: string }, t: { balance?: bigint; limit?: bigint; flags?: number; buying?: bigint }): string {
  const key = xdr.LedgerKey.fromXDR(trustlineLedgerKey(account, asset), 'base64').toXdrObject() as unknown as { trustLine: { accountId: unknown; asset: unknown } };
  return asLedgerEntryData({
    type: 1,
    trustLine: {
      accountId: key.trustLine.accountId,
      asset: key.trustLine.asset,
      balance: t.balance ?? 0n,
      limit: t.limit ?? 9_223_372_036_854_775_807n,
      flags: t.flags ?? 1,
      ext: t.buying === undefined ? { v: 0 } : { v: 1, v1: { liabilities: { buying: t.buying, selling: 0n }, ext: { v: 0 } } },
    },
  });
}

const wallet = encodeContractAddress(Keypair.random().rawPublicKey());

describe('reading balances', () => {
  const tokens = MAINNET_ASSETS.slice(0, 5).map((a) => a.contract);

  it('reads every token and the fee account in one request: missing is 0, archived still counts', async () => {
    const fee = Keypair.random().publicKey();
    const entries = new Map<string, Entry>([
      [tokenBalanceLedgerKey(tokens[0]!, wallet), { xdr: balanceEntry(tokens[0]!, wallet, 2_500_000_000n), liveUntilLedgerSeq: 5000 }],
      [tokenBalanceLedgerKey(tokens[2]!, wallet), { xdr: balanceEntry(tokens[2]!, wallet, 41_250n), liveUntilLedgerSeq: 0 }],
      [accountLedgerKey(fee), { xdr: accountEntryXdr(fee, { balance: 30_000_000n, sequence: 1n }) }],
    ]);
    const { cfg, requests } = rpc(entries);
    const read = await readBalances(cfg, { holder: wallet, tokens, account: fee });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toHaveLength(6);
    expect([...read.tokens.entries()]).toEqual([
      [tokens[0], { amount: 2_500_000_000n, archived: false }],
      [tokens[1], { amount: 0n, archived: false }],
      [tokens[2], { amount: 41_250n, archived: true }],
      [tokens[3], { amount: 0n, archived: false }],
      [tokens[4], { amount: 0n, archived: false }],
    ]);
    expect(read.account?.state).toBe('live');
    expect(read.account?.state === 'live' && read.account.value.balance).toBe(30_000_000n);
  });

  it('includes empty and funded relay assets in that same read and checks their ledger keys', async () => {
    const fee = Keypair.random().publicKey();
    const [a, b, c] = MAINNET_ASSETS;
    const entries = new Map<string, Entry>([
      [accountLedgerKey(fee), { xdr: accountEntryXdr(fee, { balance: 30_000_000n, sequence: 1n }) }],
      [trustlineLedgerKey(fee, a!), { xdr: trustlineEntry(fee, a!, { balance: 123n, limit: 500n, buying: 7n }) }],
      [trustlineLedgerKey(fee, b!), { xdr: trustlineEntry(fee, b!, { flags: 0 }) }],
    ]);
    const { cfg, requests } = rpc(entries);
    const params = { holder: wallet, tokens, account: fee, accountAssets: [a!, b!, c!] };
    const read = await readBalances(cfg, params);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toHaveLength(9);
    expect(read.accountModified).toBe(1);
    expect(read.lines.get(a!.contract)).toEqual({ balance: 123n, room: 370n, authorized: true, lastModified: 1 });
    expect(read.lines.get(b!.contract)).toMatchObject({ balance: 0n, authorized: false });
    expect(read.lines.has(c!.contract)).toBe(false);
    entries.set(trustlineLedgerKey(fee, c!), { xdr: trustlineEntry(fee, b!, {}) });
    await expect(readBalances(cfg, params)).rejects.toThrow(/not this trustline/);
  });

  it('reports a missing fee account, and asks for nothing more than it needs', async () => {
    const { cfg, requests } = rpc(new Map());
    const read = await readBalances(cfg, { holder: wallet, tokens: [tokens[0]!, tokens[0]!], account: Keypair.random().publicKey() });
    expect(read.account).toEqual({ state: 'missing' });
    expect(requests[0]).toHaveLength(2);
  });

  it('refuses more than 200 keys before asking', async () => {
    const { cfg, requests } = rpc(new Map());
    const many = Array.from({ length: MAX_LEDGER_KEYS }, () => encodeContractAddress(Keypair.random().rawPublicKey()));
    await expect(readBalances(cfg, { holder: wallet, tokens: many, account: Keypair.random().publicKey() })).rejects.toThrow(/at most 200/);
    expect(requests).toHaveLength(0);
    expect((await readBalances(cfg, { holder: wallet, tokens: many })).tokens.size).toBe(200);
  });

  it('refuses an entry that is not the balance asked for', async () => {
    const other = encodeContractAddress(Keypair.random().rawPublicKey());
    const entries = new Map<string, Entry>([[tokenBalanceLedgerKey(tokens[0]!, wallet), { xdr: balanceEntry(tokens[0]!, other, 1n) }]]);
    const { cfg } = rpc(entries);
    await expect(readBalances(cfg, { holder: wallet, tokens })).rejects.toThrow(/not this balance/);
  });
});

describe('sending another asset to a G account', () => {
  const usdc = { code: 'USDC', issuer: Keypair.random().publicKey() };
  const token = stellarAssetContract(usdc, PASSPHRASE);
  const to = Keypair.random().publicKey();

  function chain(line: Parameters<typeof trustlineEntry>[2] | null, accountExists = true) {
    const entries = new Map<string, Entry>([[tokenBalanceLedgerKey(token, wallet), { xdr: balanceEntry(token, wallet, 1_000_000_000n) }]]);
    if (accountExists) entries.set(accountLedgerKey(to), { xdr: accountEntryXdr(to, { balance: 50_000_000n, sequence: 1n }) });
    if (line !== null) entries.set(trustlineLedgerKey(to, usdc), { xdr: trustlineEntry(to, usdc, line) });
    return rpc(entries);
  }

  // checkSend reads the balance by simulation; here only the receiving side is under test.
  it('needs the account, a trustline, its authorisation and room under its limit', async () => {
    const amount = 100_000_000n;
    expect(await canReceiveAsset(chain({}).cfg, { account: to, asset: usdc, amount })).toBe(true);
    expect(await canReceiveAsset(chain(null).cfg, { account: to, asset: usdc, amount })).toBe(false);
    expect(await canReceiveAsset(chain({}, false).cfg, { account: to, asset: usdc, amount })).toBe(false);
    expect(await canReceiveAsset(chain({ flags: 0 }).cfg, { account: to, asset: usdc, amount })).toBe(false);
    // Authorised to keep what it has, not to receive more.
    expect(await canReceiveAsset(chain({ flags: 2 }).cfg, { account: to, asset: usdc, amount })).toBe(false);
    expect(await canReceiveAsset(chain({ balance: 50n, limit: amount + 50n }).cfg, { account: to, asset: usdc, amount })).toBe(true);
    expect(await canReceiveAsset(chain({ balance: 51n, limit: amount + 50n }).cfg, { account: to, asset: usdc, amount })).toBe(false);
    expect(await canReceiveAsset(chain({ buying: 1n, limit: amount }).cfg, { account: to, asset: usdc, amount })).toBe(false);
  });

  it('asks in one request, and lets the issuer receive its own asset without one', async () => {
    const { cfg, requests } = chain(null);
    expect(await canReceiveAsset(cfg, { account: usdc.issuer, asset: usdc, amount: 1n })).toBe(true);
    expect(requests).toHaveLength(0);
    await canReceiveAsset(cfg, { account: to, asset: usdc, amount: 1n });
    expect(requests).toEqual([[accountLedgerKey(to), trustlineLedgerKey(to, usdc)]]);
  });

  it('is refused by checkSend before anything is signed, to G and M alike; a token that is not the asset throws', async () => {
    const { cfg } = chain(null);
    // The balance read by simulation: answer 10 USDC.
    (cfg.rpc as unknown as { simulateTransaction: () => Promise<unknown> }).simulateTransaction = async () => ({
      latestLedger: 1000,
      results: [{ auth: [], xdr: toSdkScVal(scvI128(1_000_000_000n)).toXDR('base64') }],
    });
    const check = await checkSend(cfg, { from: wallet, to, amount: 100_000_000n, asset: usdc });
    expect(check.problems).toEqual(['cannot-receive']);
    expect(check.destinationCanReceive).toBe(false);
    // To a contract nothing more is asked.
    (cfg.rpc as unknown as { getLedgerEntries: () => Promise<unknown> }).getLedgerEntries = async () => ({ entries: [], latestLedger: 1000 });
    const toContract = await checkSend(cfg, { from: wallet, to: encodeContractAddress(Keypair.random().rawPublicKey()), amount: 1n, asset: usdc });
    expect(toContract.destinationCanReceive).toBeNull();
    expect(toContract.problems).toEqual([]);
    await expect(checkSend(cfg, { from: wallet, to, amount: 1n, asset: usdc, token: cfg.nativeToken })).rejects.toThrow(/not the contract/);
  });
});

describe('ledger keys', () => {
  it('derive contracts and trustline keys as @stellar/stellar-base does', () => {
    const issuer = Keypair.random().publicKey();
    const account = Keypair.random().publicKey();
    for (const code of ['USDC', 'USDGLO']) {
      const asset = new Asset(code, issuer);
      expect(stellarAssetContract({ code, issuer }, PASSPHRASE)).toBe(asset.contractId(PASSPHRASE));
      const key = xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({ accountId: Keypair.fromPublicKey(account).xdrAccountId(), asset: asset.toTrustLineXDRObject() }));
      expect(trustlineLedgerKey(account, { code, issuer })).toBe(key.toXDR('base64'));
    }
  });

  it("are the Stellar Asset Contract's persistent balance entry", () => {
    const token = MAINNET_ASSETS[3]!.contract;
    const key = xdr.LedgerKey.fromXDR(tokenBalanceLedgerKey(token, wallet), 'base64');
    const expected = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: Address.fromString(token).toScAddress(),
        key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Balance'), toSdkScVal(scvAddress(wallet))]),
        durability: xdr.ContractDataDurability.persistent,
      }),
    );
    expect(key.toXDR('base64')).toBe(expected.toXDR('base64'));
  });
});

// ------------------------------------------------------------------ which asset a contract is

/** A contract's instance entry, with what its storage holds. */
function instanceEntry(contract: string, executable: ContractExecutable, storage: readonly ScMapEntry[]): string {
  const key = xdr.LedgerKey.fromXDR(contractInstanceLedgerKey(contract), 'base64').toXdrObject() as unknown as { contractData: { contract: unknown; key: unknown } };
  const val = toSdkScVal({ type: 'contractInstance', executable, storage });
  return asLedgerEntryData({ type: 6, contractData: { ext: { v: 0 }, contract: key.contractData.contract, key: key.contractData.key, durability: 1, val: val.toXdrObject() } });
}

/** `["AssetInfo"]` as the host writes it: the code's 4 or 12 bytes, zero-padded, and the issuer's key. */
function assetInfo(kind: string, code: string | Uint8Array, issuer: string, width = code.length <= 4 ? 4 : 12): ScMapEntry {
  const padded = new Uint8Array(width);
  padded.set((typeof code === 'string' ? new TextEncoder().encode(code) : code).slice(0, width));
  return {
    key: scvVec([scvSymbol('AssetInfo')]),
    val: scvVec([scvSymbol(kind), scvMap([{ key: scvSymbol('asset_code'), val: { type: 'string', value: padded } }, { key: scvSymbol('issuer'), val: scvBytes(decodeAccountAddress(issuer)) }])]),
  };
}

/** What else a Stellar Asset Contract keeps in its instance (as observed on protocol 30). */
const metadata = (name: string): ScMapEntry => ({ key: scvSymbol('METADATA'), val: scvMap([{ key: scvSymbol('name'), val: { type: 'string', value: new TextEncoder().encode(name) } }]) });

describe('which asset a contract is', () => {
  const issuer = Keypair.random().publicKey();
  const SAC: ContractExecutable = { type: 'stellarAsset' };
  const asset = (code: string) => ({ code, issuer, contract: stellarAssetContract({ code, issuer }, PASSPHRASE) });

  it('reads a Stellar Asset Contract\'s asset from its instance, in one request for one key', async () => {
    for (const code of ['TEST', 'A', 'CORAL', 'LONGCODE1234']) {
      const a = asset(code);
      const { cfg, requests } = rpc(new Map([[contractInstanceLedgerKey(a.contract), { xdr: instanceEntry(a.contract, SAC, [metadata(`${code}:${issuer}`), assetInfo(code.length <= 4 ? 'AlphaNum4' : 'AlphaNum12', code, issuer)]) }]]));
      expect(await readStellarAsset(cfg, a.contract)).toEqual({ code, issuer });
      expect(requests).toEqual([[contractInstanceLedgerKey(a.contract)]]);
    }
  });

  it('reads XLM\'s contract as native', async () => {
    const native = nativeTokenAddress(PASSPHRASE);
    const { cfg } = rpc(new Map([[contractInstanceLedgerKey(native), { xdr: instanceEntry(native, SAC, [{ key: scvVec([scvSymbol('AssetInfo')]), val: scvVec([scvSymbol('Native')]) }]) }]]));
    expect(await readStellarAsset(cfg, native)).toBe('native');
  });

  it('still reads an archived instance: what the contract is does not change', async () => {
    const a = asset('USDC');
    const { cfg } = rpc(new Map([[contractInstanceLedgerKey(a.contract), { xdr: instanceEntry(a.contract, SAC, [assetInfo('AlphaNum4', 'USDC', issuer)]), liveUntilLedgerSeq: 0 }]]));
    expect(await readStellarAsset(cfg, a.contract)).toEqual({ code: 'USDC', issuer });
  });

  it('proves nothing for an asset that derives to another address, or Wasm code storing the same', async () => {
    const usdc = asset('USDC');
    const other = encodeContractAddress(Keypair.random().rawPublicKey());
    const info = [assetInfo('AlphaNum4', 'USDC', issuer)];
    for (const [contract, executable] of [
      [other, SAC],
      [other, { type: 'wasm', hash: new Uint8Array(32) }],
      [usdc.contract, { type: 'wasm', hash: new Uint8Array(32) }],
    ] as const) {
      const { cfg } = rpc(new Map([[contractInstanceLedgerKey(contract), { xdr: instanceEntry(contract, executable, info) }]]));
      expect(await readStellarAsset(cfg, contract)).toBeNull();
    }
    // XLM's AssetInfo at another contract.
    const { cfg } = rpc(new Map([[contractInstanceLedgerKey(other), { xdr: instanceEntry(other, SAC, [{ key: scvVec([scvSymbol('AssetInfo')]), val: scvVec([scvSymbol('Native')]) }]) }]]));
    expect(await readStellarAsset(cfg, other)).toBeNull();
  });

  it('proves nothing from an instance of another shape', async () => {
    const coral = asset('CORAL');
    const shapes: ScMapEntry[][] = [
      [],
      [metadata(`CORAL:${issuer}`)],
      // The code unpadded, padded to the other width, or under the other kind.
      [assetInfo('AlphaNum12', 'CORAL', issuer, 5)],
      [assetInfo('AlphaNum4', 'CORAL', issuer, 4)],
      [assetInfo('AlphaNum4', 'CORAL', issuer, 12)],
      [assetInfo('Native', 'CORAL', issuer)],
      [{ key: scvVec([scvSymbol('AssetInfo')]), val: scvVec([scvSymbol('AlphaNum12'), scvMap([{ key: scvSymbol('asset_code'), val: { type: 'string', value: new TextEncoder().encode('CORAL\0\0\0\0\0\0\0') } }])]) }],
      [{ key: scvVec([scvSymbol('AssetInfo')]), val: scvSymbol('AlphaNum12') }],
    ];
    for (const storage of shapes) {
      const { cfg } = rpc(new Map([[contractInstanceLedgerKey(coral.contract), { xdr: instanceEntry(coral.contract, SAC, storage) }]]));
      expect(await readStellarAsset(cfg, coral.contract)).toBeNull();
    }
    // A code with a zero byte inside it.
    const odd = asset('AB');
    const inner = assetInfo('AlphaNum4', new Uint8Array([0x41, 0, 0x42, 0]), issuer);
    const { cfg } = rpc(new Map([[contractInstanceLedgerKey(odd.contract), { xdr: instanceEntry(odd.contract, SAC, [inner]) }]]));
    expect(await readStellarAsset(cfg, odd.contract)).toBeNull();
  });

  it('proves nothing without an instance, or from an entry that is not the one asked for', async () => {
    const a = asset('USDC');
    const b = asset('EURC');
    expect(await readStellarAsset(rpc(new Map()).cfg, a.contract)).toBeNull();
    // An RPC that answers the key with another contract's instance.
    const { cfg } = rpc(new Map([[contractInstanceLedgerKey(a.contract), { xdr: instanceEntry(b.contract, SAC, [assetInfo('AlphaNum4', 'EURC', issuer)]) }]]));
    expect(await readStellarAsset(cfg, a.contract)).toBeNull();
  });

  it('asks nothing for what is not a contract address', async () => {
    const { cfg, requests } = rpc(new Map());
    expect(await readStellarAsset(cfg, issuer)).toBeNull();
    expect(await readStellarAsset(cfg, 'CNOPE')).toBeNull();
    expect(requests).toEqual([]);
  });

  it('throws when the network cannot be read', async () => {
    const a = asset('USDC');
    const failing = (fetch: FetchLike): ChainConfig => ({ ...rpc(new Map()).cfg, rpc: new RpcClient({ url: 'http://fake', fetch }) });
    await expect(readStellarAsset(failing(async () => Promise.reject(new TypeError('offline'))), a.contract)).rejects.toBeInstanceOf(NetworkError);
    const rpcError: FetchLike = async (_url, init) => ({ ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: (JSON.parse(init.body) as { id: number }).id, error: { code: -32603, message: 'internal' } }) });
    await expect(readStellarAsset(failing(rpcError), a.contract)).rejects.toBeInstanceOf(RpcError);
  });
});

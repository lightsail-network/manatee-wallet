/**
 * The assets the wallet lists, per network, and reading what a wallet holds
 * of them.
 *
 * Every listed asset is a classic Stellar asset (a code and an issuer); its
 * token contract is the Stellar Asset Contract, whose address follows from
 * the code, the issuer and the network (`stellarAssetContract`). The lists
 * carry that address, and a unit test derives it again, so it cannot drift.
 *
 * Balances are read in one `getLedgerEntries` request: each token's
 * persistent `["Balance", Address(holder)]` entry, which the Stellar Asset
 * Contract keeps for contract holders. A missing entry is a balance of 0. An
 * archived entry still reads with its value; a transaction that spends it
 * restores it itself (invoke.ts), as with the wallet's own entries.
 */
import {
  ManateeError,
  PUBLIC_KEY_TYPE_ED25519,
  base64Encode,
  classicAssetXdr,
  concatBytes,
  decodeAccountAddress,
  decodeContractAddress,
  type ScVal,
  decodeScVal,
  encodeAccountAddress,
  encodeContractAddress,
  scvAddress,
  scvSymbol,
  scvVec,
  stellarAssetContractId,
} from '@manatee/core';
import { Address, xdr } from '@stellar/stellar-sdk/base';
import { type ChainConfig, nativeTokenAddress } from './config.ts';
import { type ClassicAccount, type EntryState, accountLedgerKey, classicAccountFromEntry, contractInstanceFromEntry, contractInstanceLedgerKey, entryFor } from './read.ts';
import { toSdkScVal } from './sdk.ts';

/** A classic Stellar asset. */
export interface ClassicAsset {
  readonly code: string;
  readonly issuer: string;
}

/** An asset the wallet lists on a network. */
export interface ListedAsset extends ClassicAsset {
  /** The issuer's home domain, shown under the code. */
  readonly domain: string;
  /** Where the wallet shows it, 1 first: our own order, by importance. XLM always comes before the list. */
  readonly order: number;
  /** Its token contract (the Stellar Asset Contract). */
  readonly contract: string;
  /** The bundled icon's file name; null for none (the wallet draws the code's first letter). */
  readonly icon: string | null;
}

/** The address of a classic asset's Stellar Asset Contract on a network. */
export function stellarAssetContract(asset: ClassicAsset, networkPassphrase: string): string {
  return encodeContractAddress(stellarAssetContractId(networkPassphrase, asset.code, asset.issuer));
}

/**
 * Mainnet: the reviewed list, in our own order, by importance.
 * `scripts/refresh-assets.ts` refreshes domains and icons for review (run by hand); it keeps this order.
 */
export const MAINNET_ASSETS: readonly ListedAsset[] = [
  { code: 'USDC', issuer: 'GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN', domain: 'circle.com', order: 1, contract: 'CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75', icon: 'USDC.svg' },
  { code: 'EURC', issuer: 'GDHU6WRG4IEQXM5NZ4BMPKOXHW76MZM4Y2IEMFDVXBSDP6SJY4ITNPP2', domain: 'circle.com', order: 2, contract: 'CDTKPWPLOURQA2SGTKTUQOWRCBZEORB4BWBOMJ3D3ZTQQSGE5F6JBQLV', icon: 'EURC.png' },
  { code: 'PYUSD', issuer: 'GDQE7IXJ4HUHV6RQHIUPRJSEZE4DRS5WY577O2FY6YQ5LVWZ7JZTU2V5', domain: 'paxos.com', order: 3, contract: 'CCCRWH6Q3FNP3I2I57BDLM5AFAT7O6OF6GKQOC6SSJNDAVRZ57SPHGU2', icon: 'PYUSD.png' },
  { code: 'AQUA', issuer: 'GBNZILSTVQZ4R7IKQDGHYGY2QXL5QOFJYQMXPKWRRM5PAV7Y4M67AQUA', domain: 'aqua.network', order: 4, contract: 'CAUIKL3IYGMERDRUN6YSCLWVAKIFG5Q4YJHUKM4S4NJZQIA3BAS6OJPK', icon: 'AQUA.png' },
  { code: 'yXLM', issuer: 'GARDNV3Q7YGT4AKSDF25LT32YSCCW4EV22Y2TV3I2PU2MMXJTEDL5T55', domain: 'ultracapital.xyz', order: 5, contract: 'CBZVSNVB55ANF24QVJL2K5QCLOAB6XITGTGXYEAF6NPTXYKEJUYQOHFC', icon: 'yXLM.png' },
  { code: 'yUSDC', issuer: 'GDGTVWSM4MGS4T7Z6W4RPWOCHE2I6RDFCIFZGS3DOA63LWQTRNZNTTFF', domain: 'ultracapital.xyz', order: 6, contract: 'CDOFW7HNKLUZRLFZST4EW7V3AV4JI5IHMT6BPXXSY2IEFZ4NE5TWU2P4', icon: 'yUSDC.png' },
  { code: 'BTC', issuer: 'GDPJALI4AZKUU2W426U5WKMAT6CN3AJRPIIRYR2YM54TL2GDWO5O2MZM', domain: 'ultracapital.xyz', order: 7, contract: 'CAO7DDJNGMOYQPRYDY5JVZ5YEK4UQBSMGLAEWRCUOTRMDSBMGWSAATDZ', icon: 'BTC.png' },
  { code: 'ETH', issuer: 'GBFXOHVAS43OIWNIO7XLRJAHT3BICFEIKOJLZVXNT572MISM4CMGSOCC', domain: 'ultracapital.xyz', order: 8, contract: 'CBH4M45TQBLDPXOK6L7VYKMEJWFITBOL64BN3WDAIIDT4LNUTWTTOCKF', icon: 'ETH.png' },
  { code: 'XRP', issuer: 'GBXRPL45NPHCVMFFAYZVUVFFVKSIZ362ZXFP7I2ETNQ3QKZMFLPRDTD5', domain: 'fchain.io', order: 9, contract: 'CAAV3AE3VKD2P4TY7LWTQMMJHIJ4WOCZ5ANCIJPC3NRSERKVXNHBU2W7', icon: 'XRP.png' },
  { code: 'BLND', issuer: 'GDJEHTBE6ZHUXSWFI642DCGLUOECLHPF3KSXHPXTSTJ7E3JF6MQ5EZYY', domain: 'blend.capital', order: 10, contract: 'CD25MNVTZDL4Y3XBCPCJXGXATV5WUHHOWMYFF4YBEGU5FCPGMYTVG5JY', icon: 'BLND.png' },
  { code: 'XRF', issuer: 'GCHI6I3X62ND5XUMWINNNKXS2HPYZWKFQBZZYBSMHJ4MIP2XJXSZTXRF', domain: 'reflector.network', order: 11, contract: 'CBLLEW7HD2RWATVSMLAGWM4G3WCHSHDJ25ALP4DI6LULV5TU35N2CIZA', icon: 'XRF.svg' },
  { code: 'USDGLO', issuer: 'GBBS25EGYQPGEZCGCFBKG4OAGFXU6DSOQBGTHELLJT3HZXZJ34HWS6XV', domain: 'glodollar.org', order: 12, contract: 'CB226ZOEYXTBPD3QEGABTJYSKZVBP2PASEISLG3SBMTN5CE4QZUVZ3CE', icon: 'USDGLO.png' },
  { code: 'USDY', issuer: 'GAJMPX5NBOG6TQFPQGRABJEEB2YE7RFRLUKJDZAZGAD5GFX4J7TADAZ6', domain: 'ondo.finance', order: 13, contract: 'CB3YA656OYIHU57657I5KGSBRHE5I3OZU4VFC22PYAOANFZHEWNYGAGP', icon: 'USDY.png' },
  { code: 'CETES', issuer: 'GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC', domain: 'etherfuse.com', order: 14, contract: 'CAL6ER2TI6CTRAY6BFXWNWA7WTYXUXTQCHUBCIBU5O6KM3HJFG6Z6VXV', icon: 'CETES.png' },
  { code: 'USTRY', issuer: 'GCRYUGD5NVARGXT56XEZI5CIFCQETYHAPQQTHO2O3IQZTHDH4LATMYWC', domain: 'etherfuse.com', order: 15, contract: 'CBLV4ATSIWU67CFSQU2NVRKINQIKUZ2ODSZBUJTJ43VJVRSBTZYOPNUR', icon: 'USTRY.png' },
  { code: 'ARST', issuer: 'GCSAZVWXZKWS4XS223M5F54H2B6XPIIXZZGP7KEAIU6YSL5HDRGCI3DG', domain: 'latamex.com', order: 16, contract: 'CCRPYMVKZLWGZHEDZ23FOE22E3T3HOCNP5Y2EFZFVRUVIXU5NJ7UNGV2', icon: 'ARST.png' },
  { code: 'AUDD', issuer: 'GDC7X2MXTYSAKUUGAIQ7J7RPEIM7GXSAIWFYWWH4GLNFECQVJJLB2EEU', domain: 'audd.digital', order: 17, contract: 'CACXKRVCW7I6CWX6RS6ANFDKVCOUI2PB6LTDUROL3J3FMJCRZ4ZLQRF6', icon: 'AUDD.png' },
  { code: 'NGNC', issuer: 'GASBV6W7GGED66MXEVC7YZHTWWYMSVYEY35USF2HJZBLABLYIFQGXZY6', domain: 'ngnc.online', order: 18, contract: 'CBYFV4W2LTMXYZ3XWFX5BK2BY255DU2DSXNAE4FJ5A5VYUWGIBJDOIGG', icon: 'NGNC.png' },
];

/** Testnet: Circle's test USDC and EURC. */
export const TESTNET_ASSETS: readonly ListedAsset[] = [
  { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5', domain: 'circle.com', order: 1, contract: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA', icon: 'USDC.svg' },
  { code: 'EURC', issuer: 'GB3Q6QDZYTHWT7E5PVS3W7FUT5GVAFC5KSZFFLPU25GO7VTC3NM2ZTVO', domain: 'circle.com', order: 2, contract: 'CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ', icon: 'EURC.png' },
];

/** In the wallet's order, 1 first; the same order keeps the list's. */
export function byOrder<T extends { readonly order: number }>(assets: readonly T[]): T[] {
  return assets.map((a, i) => ({ a, i })).sort((x, y) => x.a.order - y.a.order || x.i - y.i).map((x) => x.a);
}

/**
 * Listed assets from untrusted JSON (a network file), each checked: a code
 * of 1 to 12 letters and digits, a `G…` issuer, a `C…` contract that is the
 * asset's own on this network. Anything else is refused.
 */
export function listedAssetsFromJson(value: unknown, networkPassphrase: string): ListedAsset[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new ManateeError('invalid-value', 'assets is not a list');
  return value.map((v: unknown) => {
    const o = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
    const { code, issuer, domain, order, contract, icon } = o;
    if (typeof code !== 'string' || !/^[A-Za-z0-9]{1,12}$/.test(code)) throw new ManateeError('invalid-value', 'an asset code is not valid');
    if (typeof issuer !== 'string' || !isAccountAddress(issuer)) throw new ManateeError('invalid-value', 'an asset issuer is not valid');
    const asset = { code, issuer };
    const own = stellarAssetContract(asset, networkPassphrase);
    if (contract !== undefined && contract !== own) throw new ManateeError('invalid-value', `${code}: the contract is not this asset's`);
    return {
      ...asset,
      domain: typeof domain === 'string' ? domain : '',
      order: typeof order === 'number' && Number.isFinite(order) ? order : Number.MAX_SAFE_INTEGER,
      contract: own,
      icon: typeof icon === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(icon) ? icon : null,
    };
  });
}

function isAccountAddress(text: string): boolean {
  try {
    decodeAccountAddress(text);
    return true;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ which asset a contract is

/**
 * The asset a Stellar Asset Contract's instance names, from the instance
 * storage entry the host writes when it creates the contract:
 * `["AssetInfo"]` → `["Native"]`, or `["AlphaNum4" | "AlphaNum12", { asset_code:
 * String, issuer: BytesN<32> }]`, where `asset_code` is the classic code's
 * 4 or 12 bytes, zero-padded ("CORAL" is `CORAL\0\0\0\0\0\0\0`; observed on
 * protocol 30). Null for an instance without one, or with one of another shape. On its own this proves nothing (a Wasm contract can
 * store the same): `readStellarAsset` checks it against the address.
 */
export function assetInfoOf(instance: Extract<ScVal, { type: 'contractInstance' }>): ClassicAsset | 'native' | null {
  const info = instance.storage?.find((e) => e.key.type === 'vec' && e.key.value?.length === 1 && e.key.value[0]?.type === 'symbol' && e.key.value[0].value === 'AssetInfo')?.val;
  if (info?.type !== 'vec' || info.value === null) return null;
  const [kind, body, ...rest] = info.value;
  if (kind?.type !== 'symbol' || rest.length > 0) return null;
  if (kind.value === 'Native') return body === undefined ? 'native' : null;
  if ((kind.value !== 'AlphaNum4' && kind.value !== 'AlphaNum12') || body?.type !== 'map' || body.value === null || body.value.length !== 2) return null;
  const field = (name: string) => body.value?.find((e) => e.key.type === 'symbol' && e.key.value === name)?.val;
  const code = field('asset_code');
  const issuer = field('issuer');
  const four = kind.value === 'AlphaNum4';
  // The code as the classic asset holds it: 4 or 12 bytes, padded with zeros at the end.
  if (code?.type !== 'string' || code.value.length !== (four ? 4 : 12) || issuer?.type !== 'bytes' || issuer.value.length !== 32) return null;
  const text = String.fromCharCode(...code.value).replace(/\0+$/, '');
  if (!/^[A-Za-z0-9]{1,12}$/.test(text) || four !== text.length <= 4) return null;
  return { code: text, issuer: encodeAccountAddress(issuer.value) };
}

/**
 * Which asset a contract is the Stellar Asset Contract of, proven from the
 * ledger in one `getLedgerEntries` request: the asset its instance names
 * (`assetInfoOf`), accepted only when that asset's own contract address, as
 * derived from its code, its issuer and the network, is `contract`. A
 * contract address is the hash of how it was created, so no other contract
 * can pass. Null for anything not proven: not a contract address, no
 * instance, Wasm code, an instance of another shape, an asset that derives
 * to another address.
 * Throws `NetworkError` or `RpcError` when the network cannot be read.
 */
export async function readStellarAsset(cfg: ChainConfig, contract: string): Promise<ClassicAsset | 'native' | null> {
  let key: string;
  try {
    decodeContractAddress(contract);
    key = contractInstanceLedgerKey(contract);
  } catch {
    return null;
  }
  const r = await cfg.rpc.getLedgerEntries([key]);
  const entry = entryFor(r.entries ?? [], key);
  if (entry === null) return null;
  let asset: ClassicAsset | 'native' | null;
  try {
    const instance = contractInstanceFromEntry(entry.xdr, contract);
    if (instance.executable.type !== 'stellarAsset') return null;
    asset = assetInfoOf(instance);
  } catch {
    return null;
  }
  if (asset === null) return null;
  const own = asset === 'native' ? nativeTokenAddress(cfg.networkPassphrase) : stellarAssetContract(asset, cfg.networkPassphrase);
  return own === contract ? asset : null;
}

// ------------------------------------------------------------------ balances

/** The most keys one `getLedgerEntries` request may ask for. */
export const MAX_LEDGER_KEYS = 200;

/** The base64 `LedgerKey` of a holder's balance in a Stellar Asset Contract: persistent `["Balance", Address(holder)]`. */
export function tokenBalanceLedgerKey(token: string, holder: string): string {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(token).toScAddress(),
      key: toSdkScVal(scvVec([scvSymbol('Balance'), scvAddress(holder)])),
      durability: xdr.ContractDataDurability.persistent,
    }),
  ).toXDR('base64');
}

export interface TokenBalance {
  /** In the token's smallest unit (stroops for every classic asset). */
  readonly amount: bigint;
  /** The entry is archived: it still counts; the next transaction that spends it restores it. */
  readonly archived: boolean;
}

/** An existing classic asset balance, even when empty. */
export interface AssetLine {
  readonly authorized: boolean;
  readonly balance: bigint;
  readonly room: bigint;
  readonly lastModified: number;
}

export interface BalanceRead {
  /** By token contract, every token asked for: a missing entry is 0. */
  readonly tokens: ReadonlyMap<string, TokenBalance>;
  /** The classic account asked for, read in the same request; null when none was asked for. */
  readonly account: EntryState<ClassicAccount> | null;
  readonly accountModified?: number;
  /** Existing lines keyed by the listed token contract. */
  readonly lines: ReadonlyMap<string, AssetLine>;
  readonly latestLedger: number;
}

/**
 * A contract holder's balances in Stellar Asset Contracts, and optionally a
 * classic account (the fee account), in one `getLedgerEntries` request. At
 * most `MAX_LEDGER_KEYS` keys in all. Only for Stellar Asset Contracts: other
 * token contracts keep balances their own way (`readTokenBalance`).
 */
export async function readBalances(
  cfg: ChainConfig,
  params: { readonly holder: string; readonly tokens: readonly string[]; readonly account?: string; readonly accountAssets?: readonly ListedAsset[] },
): Promise<BalanceRead> {
  const tokens = [...new Set(params.tokens)];
  const keys = tokens.map((t) => tokenBalanceLedgerKey(t, params.holder));
  const accountKey = params.account === undefined ? null : accountLedgerKey(params.account);
  const all = accountKey === null ? keys : [...keys, accountKey];
  const lineKeys = new Map<string, string>();
  for (const asset of params.accountAssets ?? []) {
    if (!params.account) throw new Error('no account for asset balances');
    const key = trustlineLedgerKey(params.account, asset);
    lineKeys.set(asset.contract, key);
    all.push(key);
  }
  if (all.length > MAX_LEDGER_KEYS) throw new RangeError(`at most ${MAX_LEDGER_KEYS} ledger keys in one request, not ${all.length}`);
  const r = all.length === 0 ? { entries: [], latestLedger: 0 } : await cfg.rpc.getLedgerEntries(all);
  const entries = r.entries ?? [];
  const out = new Map<string, TokenBalance>();
  tokens.forEach((token, i) => {
    const key = keys[i] as string;
    const entry = entryFor(entries, key);
    if (entry === null) return void out.set(token, { amount: 0n, archived: false });
    const until = entry.liveUntilLedgerSeq;
    out.set(token, { amount: balanceFromEntry(entry.xdr, key), archived: until !== undefined && until < r.latestLedger });
  });
  let account: EntryState<ClassicAccount> | null = null;
  let accountModified: number | undefined;
  if (accountKey !== null && params.account !== undefined) {
    const entry = entryFor(entries, accountKey);
    accountModified = entry?.lastModifiedLedgerSeq;
    account = entry === null ? { state: 'missing' } : { state: 'live', liveUntilLedger: null, value: classicAccountFromEntry(params.account, entry.xdr) };
  }
  const lines = new Map<string, AssetLine>();
  for (const [token, key] of lineKeys) {
    const line = entryFor(entries, key);
    if (line) lines.set(token, assetLine(key, line));
  }
  return { tokens: out, account, lines, latestLedger: r.latestLedger, ...(accountModified === undefined ? {} : { accountModified }) };
}

/** The amount in a Stellar Asset Contract's balance entry (`{ amount: i128, authorized, clawback }`), checked to be the entry of `key`. */
function balanceFromEntry(entryXdr: string, key: string): bigint {
  const data = xdr.LedgerEntryData.fromXDR(entryXdr, 'base64').toXdrObject();
  if (data.type !== 6) throw new ManateeError('invalid-value', 'not a contract data entry');
  const own = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: xdr.ScAddress.fromXdrObject(data.contractData.contract),
      key: xdr.ScVal.fromXdrObject(data.contractData.key),
      durability: xdr.ContractDataDurability.fromXdrObject(data.contractData.durability),
    }),
  ).toXDR('base64');
  if (own !== key) throw new ManateeError('invalid-value', 'the entry is not this balance');
  const val = decodeScVal(xdr.ScVal.fromXdrObject(data.contractData.val).toXDR());
  if (val.type !== 'map' || val.value === null) throw new ManateeError('invalid-value', 'a balance entry is not a map');
  const amount = val.value.find((e) => e.key.type === 'symbol' && e.key.value === 'amount')?.val;
  if (amount?.type !== 'i128' || amount.value < 0n) throw new ManateeError('invalid-value', 'a balance entry has no amount');
  return amount.value;
}

// ------------------------------------------------------------------ receiving

/** `LedgerEntryType` of a trustline. */
const TRUSTLINE = 1;

/** The base64 `LedgerKey` of an account's trustline for a classic asset (a credit asset's `TrustLineAsset` is its `Asset`). */
export function trustlineLedgerKey(account: string, asset: ClassicAsset): string {
  return base64Encode(concatBytes(u32be(TRUSTLINE), u32be(PUBLIC_KEY_TYPE_ED25519), decodeAccountAddress(account), classicAssetXdr(asset.code, asset.issuer)));
}

function u32be(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n);
  return b;
}

/** `AUTHORIZED_FLAG`: the issuer lets the trustline hold and receive the asset. */
const AUTHORIZED = 1;
/** The largest amount a trustline holds (int64). */
const INT64_MAX = 2n ** 63n - 1n;

/**
 * Whether a classic account (`G…`) can receive `amount` of a classic asset:
 * it exists and has a trustline for it that the issuer authorised, with room
 * for the amount under its limit. The issuer receives its own asset without
 * one. One `getLedgerEntries` request.
 */
export async function canReceiveAsset(cfg: ChainConfig, params: { readonly account: string; readonly asset: ClassicAsset; readonly amount: bigint }): Promise<boolean> {
  if (params.account === params.asset.issuer) return true;
  const accountKey = accountLedgerKey(params.account);
  const lineKey = trustlineLedgerKey(params.account, params.asset);
  const r = await cfg.rpc.getLedgerEntries([accountKey, lineKey]);
  const entries = r.entries ?? [];
  if (entryFor(entries, accountKey) === null) return false;
  const line = entryFor(entries, lineKey);
  if (line === null) return false;
  const { authorized, room } = assetLine(lineKey, line);
  return authorized && params.amount <= room;
}

function assetLine(lineKey: string, line: { xdr: string; lastModifiedLedgerSeq: number }): AssetLine {
  const data = xdr.LedgerEntryData.fromXDR(line.xdr, 'base64').toXdrObject();
  if (data.type !== 1) throw new ManateeError('invalid-value', 'not a trustline entry');
  const t = data.trustLine;
  const own = (xdr.LedgerKey as unknown as { fromXdrObject(o: unknown): { toXDR(f: 'base64'): string } })
    .fromXdrObject({ type: 1, trustLine: { accountId: t.accountId, asset: t.asset } })
    .toXDR('base64');
  if (own !== lineKey) throw new ManateeError('invalid-value', 'the entry is not this trustline');
  const authorized = (t.flags & AUTHORIZED) !== 0;
  const balance = BigInt(t.balance);
  const limit = BigInt(t.limit);
  const buying = t.ext.v === 1 ? BigInt(t.ext.v1.liabilities.buying) : 0n;
  if (balance < 0n || limit < 0n || buying < 0n || limit > INT64_MAX) throw new ManateeError('invalid-value', 'the trustline has a negative balance, limit or liability');
  return { balance, room: limit - balance - buying, authorized, lastModified: line.lastModifiedLedgerSeq };
}

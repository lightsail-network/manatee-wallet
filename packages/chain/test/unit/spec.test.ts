import { describe, expect, it } from 'vitest';
import { type ContractExecutable, NETWORK_PASSPHRASE, encodeContractAddress } from '@manatee/core';
import { Keypair, hash, xdr } from '@stellar/stellar-sdk/base';
import {
  type ChainConfig,
  type FetchLike,
  RpcClient,
  contractCodeLedgerKey,
  contractFunctionsFromWasm,
  contractInstanceLedgerKey,
  readContractFunctions,
  toSdkScVal,
} from '../../src/index.ts';

const s = (text: string) => new xdr.XdrString(text);
type TypeWire = xdr.ScSpecTypeDefWire;
const T = {
  val: { type: 0 },
  bool: { type: 1 },
  u32: { type: 4 },
  i128: { type: 11 },
  bytes: { type: 14 },
  address: { type: 19 },
  muxed: { type: 20 },
  option: (valueType: TypeWire): TypeWire => ({ type: 1000, option: { valueType } }),
  vec: (elementType: TypeWire): TypeWire => ({ type: 1002, vec: { elementType } }),
  result: { type: 1001, result: { okType: { type: 2 }, errorType: { type: 3 } } },
  bytesN: (n: number): TypeWire => ({ type: 1006, bytesN: { n } }),
  udt: (name: string): TypeWire => ({ type: 2000, udt: { name: s(name) } }),
} satisfies Record<string, TypeWire | ((...a: never[]) => TypeWire)>;

const fn = (name: string, inputs: [string, TypeWire][]): xdr.ScSpecEntryWire => ({
  kind: 0,
  functionV0: { doc: s('what it does'), name: s(name), inputs: inputs.map(([n, type]) => ({ doc: s(''), name: s(n), type })), outputs: [] },
});
const struct = (name: string): xdr.ScSpecEntryWire => ({ kind: 1, udtStructV0: { doc: s(''), lib: s(''), name: s(name), fields: [{ doc: s(''), name: s('a'), type: T.u32 }] } });
const union = (name: string): xdr.ScSpecEntryWire => ({ kind: 2, udtUnionV0: { doc: s(''), lib: s(''), name: s(name), cases: [{ kind: 0, voidCase: { doc: s(''), name: s('A') } }] } });
const enumOf = (name: string): xdr.ScSpecEntryWire => ({ kind: 3, udtEnumV0: { doc: s(''), lib: s(''), name: s(name), cases: [{ doc: s(''), name: s('A'), value: 1 }] } });

/** The entries as a `contractspecv0` section holds them: one after another. */
const stream = (entries: xdr.ScSpecEntryWire[]): Uint8Array => concat(entries.map((e) => xdr.ScSpecEntry.fromXdrObject(e).toXDR()));

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function leb(n: number): Uint8Array {
  const out: number[] = [];
  do {
    const byte = n & 0x7f;
    n = Math.floor(n / 128);
    out.push(n > 0 ? byte | 0x80 : byte);
  } while (n > 0);
  return new Uint8Array(out);
}

/** A Wasm module of custom sections only, plus a type section (id 1) to step over. */
function wasm(sections: [string, Uint8Array][]): Uint8Array {
  const header = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
  const types = new Uint8Array([0x01, 0x04, 0x01, 0x60, 0x00, 0x00]);
  return concat([
    header,
    types,
    ...sections.map(([name, payload]) => {
      const n = new TextEncoder().encode(name);
      const body = concat([leb(n.length), n, payload]);
      return concat([new Uint8Array([0]), leb(body.length), body]);
    }),
  ]);
}

describe('a contract interface read from its Wasm', () => {
  it('reads each function\'s inputs in order, with the ScVal types each may be', () => {
    const fns = contractFunctionsFromWasm(
      wasm([
        ['contractenvmetav0', new Uint8Array([1, 2, 3])],
        [
          'contractspecv0',
          stream([
            struct('Order'),
            union('Kind'),
            enumOf('Side'),
            fn('deposit', [['from', T.address], ['amount', T.i128], ['min', T.option(T.i128)]]),
            fn('place', [['order', T.udt('Order')], ['kind', T.udt('Kind')], ['side', T.option(T.udt('Side'))], ['what', T.udt('Missing')]]),
            fn('misc', [['to', T.muxed], ['hash', T.bytesN(32)], ['any', T.val], ['maybe', T.option(T.val)], ['list', T.vec(T.u32)], ['r', T.result]]),
            fn('ping', []),
          ]),
        ],
      ]),
    );
    expect(fns && Object.fromEntries(fns)).toEqual({
      deposit: [
        { name: 'from', accepts: ['address'] },
        { name: 'amount', accepts: ['i128'] },
        { name: 'min', accepts: ['void', 'i128'] },
      ],
      place: [
        { name: 'order', accepts: ['map', 'vec'] },
        { name: 'kind', accepts: ['vec'] },
        { name: 'side', accepts: ['void', 'u32'] },
        { name: 'what', accepts: [] },
      ],
      misc: [
        { name: 'to', accepts: ['address'] },
        { name: 'hash', accepts: ['bytes'] },
        { name: 'any', accepts: 'any' },
        { name: 'maybe', accepts: 'any' },
        { name: 'list', accepts: ['vec'] },
        { name: 'r', accepts: [] },
      ],
      ping: [],
    });
  });

  it('leaves out a function described twice', () => {
    const fns = contractFunctionsFromWasm(wasm([['contractspecv0', stream([fn('pay', [['to', T.address]]), fn('pay', [['amount', T.i128]]), fn('ok', [])])]]));
    expect(fns && [...fns.keys()]).toEqual(['ok']);
  });

  it('gives nothing, and never throws, for no description, two, or bytes that do not read', () => {
    const good = stream([fn('ping', [])]);
    const cases: Uint8Array[] = [
      new Uint8Array(0),
      new Uint8Array([0x00, 0x61, 0x73, 0x6d]),
      new TextEncoder().encode('not a wasm module at all'),
      wasm([]),
      wasm([['contractspecv1', good]]),
      wasm([['contractspecv0', good], ['contractspecv0', good]]),
      // Entries that do not decode, or end halfway.
      wasm([['contractspecv0', new Uint8Array([0, 0, 0, 9, 1, 2, 3])]]),
      wasm([['contractspecv0', good.subarray(0, good.length - 1)]]),
      // A section longer than the module, a name longer than its section, a size that never ends.
      concat([wasm([]), new Uint8Array([0x00, 0xff, 0xff, 0x03, 0x00])]),
      concat([wasm([]), new Uint8Array([0x00, 0x02, 0x09, 0x41])]),
      concat([wasm([]), new Uint8Array([0x00, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01])]),
      concat([wasm([]), new Uint8Array([0x00])]),
    ];
    for (const bytes of cases) expect(contractFunctionsFromWasm(bytes)).toBeNull();
  });
});

describe('a contract interface read from the ledger', () => {
  const PASSPHRASE = NETWORK_PASSPHRASE.testnet;
  const contract = encodeContractAddress(Keypair.random().rawPublicKey());
  const code = wasm([['contractspecv0', stream([fn('deposit', [['from', T.address], ['amount', T.i128]])])]]);

  function instanceEntry(executable: ContractExecutable): string {
    const key = xdr.LedgerKey.fromXDR(contractInstanceLedgerKey(contract), 'base64').toXdrObject() as unknown as { contractData: { contract: unknown; key: unknown } };
    const val = toSdkScVal({ type: 'contractInstance', executable, storage: null });
    return asLedgerEntryData({ type: 6, contractData: { ext: { v: 0 }, contract: key.contractData.contract, key: key.contractData.key, durability: 1, val: val.toXdrObject() } });
  }
  const codeEntry = (bytes: Uint8Array, wasmHash = hash(bytes)) => asLedgerEntryData({ type: 7, contractCode: { ext: { v: 0 }, hash: wasmHash, code: bytes } });

  function rpc(entries: Map<string, string>) {
    const requests: string[][] = [];
    const fetch: FetchLike = async (_url, init) => {
      const body = JSON.parse(init.body) as { id: number; method: string; params: { keys: string[] } };
      requests.push(body.params.keys);
      const found = body.params.keys.flatMap((key) => {
        const e = entries.get(key);
        return e === undefined ? [] : [{ key, xdr: e, lastModifiedLedgerSeq: 1 }];
      });
      return { ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { entries: found, latestLedger: 1000 } }) };
    };
    const cfg: ChainConfig = {
      rpc: new RpcClient({ url: 'http://fake', fetch }),
      networkPassphrase: PASSPHRASE,
      nativeToken: contract,
      contracts: { deployer: '', recoveryIndex: '', mlDsaVerifier: '', p256Verifier: '' },
      accountWasmHash: new Uint8Array(32),
      knownAccountWasmHashes: [],
    };
    return { cfg, requests };
  }

  it('reads the instance, then the code it names', async () => {
    const wasmHash = hash(code);
    const { cfg, requests } = rpc(new Map([[contractInstanceLedgerKey(contract), instanceEntry({ type: 'wasm', hash: wasmHash })], [contractCodeLedgerKey(wasmHash), codeEntry(code)]]));
    const fns = await readContractFunctions(cfg, contract);
    expect(fns !== null && fns !== 'stellar-asset' && fns.get('deposit')?.map((i) => i.name)).toEqual(['from', 'amount']);
    expect(requests).toEqual([[contractInstanceLedgerKey(contract)], [contractCodeLedgerKey(wasmHash)]]);
  });

  it('says so for a Stellar Asset Contract, in one request', async () => {
    const { cfg, requests } = rpc(new Map([[contractInstanceLedgerKey(contract), instanceEntry({ type: 'stellarAsset' })]]));
    expect(await readContractFunctions(cfg, contract)).toBe('stellar-asset');
    expect(requests).toHaveLength(1);
  });

  it('gives nothing without an instance, without its code, or for code that is not what the instance names', async () => {
    const wasmHash = hash(code);
    const other = wasm([['contractspecv0', stream([fn('deposit', [['to', T.address], ['amount', T.i128]])])]]);
    for (const entries of [
      new Map<string, string>(),
      new Map([[contractInstanceLedgerKey(contract), instanceEntry({ type: 'wasm', hash: wasmHash })]]),
      new Map([[contractInstanceLedgerKey(contract), instanceEntry({ type: 'wasm', hash: wasmHash })], [contractCodeLedgerKey(wasmHash), codeEntry(other, wasmHash)]]),
    ]) {
      expect(await readContractFunctions(rpc(entries).cfg, contract)).toBeNull();
    }
    expect(await readContractFunctions(rpc(new Map()).cfg, 'not an address')).toBeNull();
  });
});

const asLedgerEntryData = (o: unknown) => (xdr.LedgerEntryData as unknown as { fromXdrObject(o: unknown): { toXDR(f: 'base64'): string } }).fromXdrObject(o).toXDR('base64');

/**
 * A fake RPC for unit tests: classic accounts held in memory, and scripted
 * answers to simulateTransaction, sendTransaction and getTransaction. What a
 * malicious or confused RPC could answer is up to each test.
 */
import {
  type AuthEntry,
  type ScVal,
  type SignerSignature,
  base64Encode,
  encodeAccountAddress,
  encodeAuthEntry,
  encodeContractAddress,
  scvVoid,
} from '@manatee/core';
import { Address, Keypair, SorobanDataBuilder, TransactionBuilder, xdr } from '@stellar/stellar-sdk/base';
import { type ChainConfig, type FeePayer, type FetchLike, KEEP_ENTRY, RpcClient, keepLedgerKey, softwareFeePayer, toSdkScVal } from '../../src/index.ts';

export const PASSPHRASE = 'Test SDF Network ; September 2015';

export interface FakeAccount {
  balance: bigint;
  sequence: bigint;
  masterWeight?: number;
  thresholds?: [number, number, number];
  signers?: { publicKey: Uint8Array; weight: number }[];
  /** The value of its data entry with what it keeps. */
  keep?: string;
  numSubEntries?: number;
  /** Written in the account's extensions when any is given (what a confused or malicious RPC could say). */
  selling?: bigint;
  sponsored?: number;
  sponsoring?: number;
}

/** What a simulation was asked: the transaction, and the auth entries already in its operation. */
export interface SimulateRequest {
  readonly envelope: string;
  readonly auth: readonly string[];
  readonly authMode: string | undefined;
}

export interface FakeChain {
  cfg: ChainConfig;
  accounts: Map<string, FakeAccount>;
  /** Contracts by address: their Wasm hash. */
  contracts: Map<string, Uint8Array>;
  /** Authorisation nonces used on the ledger, as `account:nonce`. */
  usedNonces: Set<string>;
  /** Other contract data entries, by base64 `LedgerKey`: their value (base64 `ScVal` XDR). */
  data: Map<string, string>;
  latest: number;
  oldest: number;
  /** Answers simulateTransaction, at `latest` unless it says otherwise; default: no auth, resource fee 50 000 stroops. */
  simulate: (req: SimulateRequest) => unknown;
  send: (envelope: string) => unknown;
  getTransaction: (hash: string) => unknown;
  feeStats: () => unknown;
  /** Envelopes sent, in order. */
  sent: string[];
  authModes: (string | undefined)[];
  /** Called before every request; throw to fail it. */
  before: (method: string) => void;
  calls: string[];
}

export function accountEntryXdr(address: string, a: FakeAccount): string {
  const signers = (a.signers ?? []).map((s) => ({ key: { type: 0, ed25519: s.publicKey }, weight: s.weight }));
  const t = a.thresholds ?? [0, 0, 0];
  const data = (xdr.LedgerEntryData as unknown as { fromXdrObject(o: unknown): { toXDR(f: 'base64'): string } }).fromXdrObject({
    type: 0,
    account: {
      accountId: { type: 0, ed25519: Keypair.fromPublicKey(address).rawPublicKey() },
      balance: a.balance,
      seqNum: a.sequence,
      numSubEntries: a.numSubEntries ?? signers.length,
      inflationDest: null,
      flags: 0,
      homeDomain: new Uint8Array(0),
      thresholds: new Uint8Array([a.masterWeight ?? 1, ...t]),
      signers,
      ext:
        a.selling === undefined && a.sponsored === undefined && a.sponsoring === undefined
          ? { v: 0 }
          : {
              v: 1,
              v1: {
                liabilities: { buying: 0n, selling: a.selling ?? 0n },
                ext: { v: 2, v2: { numSponsored: a.sponsored ?? 0, numSponsoring: a.sponsoring ?? 0, signerSponsoringIDs: signers.map(() => null), ext: { v: 0 } } },
              },
            },
    },
  });
  return data.toXDR('base64');
}

/** Transaction data with a resource fee; `readWrite` keys (base64) of which `archived` are listed as archived. */
export function sorobanData(resourceFee: bigint, archived: number[] = [], readWrite: string[] = []): string {
  const b = new SorobanDataBuilder().setResourceFee(resourceFee).setReadWrite(readWrite.map((k) => xdr.LedgerKey.fromXDR(k, 'base64')));
  const data = b.build();
  if (archived.length > 0) {
    const raw = data.toXdrObject() as unknown as Record<string, unknown>;
    raw['ext'] = { v: 1, resourceExt: { archivedSorobanEntries: archived } };
    return (xdr.SorobanTransactionData as unknown as { fromXdrObject(o: unknown): { toXDR(f: 'base64'): string } }).fromXdrObject(raw).toXDR('base64');
  }
  return data.toXDR('base64');
}

export const simResult = (params: {
  auth?: readonly AuthEntry[];
  resourceFee?: bigint;
  readWrite?: string[];
  archived?: number[];
}) => ({
  minResourceFee: String(params.resourceFee ?? 50_000n),
  transactionData: sorobanData(params.resourceFee ?? 50_000n, params.archived ?? [], params.readWrite ?? []),
  results: [{ auth: (params.auth ?? []).map((e) => base64Encode(encodeAuthEntry(e))), xdr: 'AAAAAQ==' /* SCV_VOID */ }],
});

/** A `TransactionResult` refusing an envelope: `txBadSeq` (-5) or `txInsufficientFee` (-9). */
export function refusal(code: 'txBadSeq' | 'txInsufficientFee'): string {
  const b = new Uint8Array(16);
  const v = new DataView(b.buffer);
  v.setBigInt64(0, 0n);
  v.setInt32(8, code === 'txBadSeq' ? -5 : -9);
  return base64Encode(b);
}

export function randomContract(): string {
  return encodeContractAddress(Keypair.random().rawPublicKey());
}

/** What a signer of the account answers, for a chain that does not check it. */
export const SIGNATURES: readonly SignerSignature[] = [
  { signer: { type: 'External', verifier: randomContract(), keyData: new Uint8Array(33) }, sigData: new Uint8Array(64) },
];

/** A new fee account holding `balance` (default 100 XLM), and its key. */
export function fundedFeePayer(chain: FakeChain, balance = 1_000_000_000n): FeePayer {
  const fee = Keypair.random();
  chain.accounts.set(fee.publicKey(), { balance, sequence: 10n });
  return softwareFeePayer(fee.publicKey(), new Uint8Array(fee.rawSecretKey()));
}

/**
 * The base64 diagnostic event of an error, as the host writes it. `error`: an
 * `SCError`, by the numbers of its XDR. `type`: 2 is the host's own
 * diagnostic, 1 an event a contract emits.
 */
export function errorEvent(params: {
  readonly error: { readonly type: 0; readonly contractCode: number } | { readonly type: number; readonly code: number };
  readonly contract?: string;
  readonly type?: number;
  readonly data?: ScVal;
}): string {
  return (xdr.DiagnosticEvent as unknown as { fromXdrObject(o: unknown): { toXDR(f: 'base64'): string } })
    .fromXdrObject({
      inSuccessfulContractCall: false,
      event: {
        ext: { v: 0 },
        contractId: Address.fromString(params.contract ?? randomContract()).toBuffer(),
        type: params.type ?? 2,
        body: { v: 0, v0: { topics: [{ type: 15, sym: 'error' }, { type: 2, error: params.error }], data: toSdkScVal(params.data ?? scvVoid).toXdrObject() } },
      },
    })
    .toXDR('base64');
}

export function fakeChain(overrides: Partial<ChainConfig> = {}): FakeChain {
  const chain: FakeChain = {
    cfg: undefined as unknown as ChainConfig,
    accounts: new Map(),
    contracts: new Map(),
    usedNonces: new Set(),
    data: new Map(),
    latest: 1000,
    oldest: 1,
    simulate: () => simResult({}),
    send: () => ({ status: 'PENDING', hash: '00', latestLedger: chain.latest }),
    getTransaction: () => ({ status: 'NOT_FOUND', latestLedger: chain.latest, oldestLedger: chain.oldest }),
    feeStats: () => ({ sorobanInclusionFee: { p50: '100', p70: '100', p90: '100' }, inclusionFee: { p50: '100', p70: '100', p90: '100' }, latestLedger: chain.latest }),
    before: () => {},
    calls: [],
    sent: [],
    authModes: [],
  };
  const fetch: FetchLike = async (_url, init) => {
    const body = JSON.parse(init.body) as { id: number; method: string; params?: Record<string, unknown> };
    chain.calls.push(body.method);
    chain.before(body.method);
    if (body.method === 'simulateTransaction') chain.authModes.push(body.params?.['authMode'] as string | undefined);
    const reply = (result: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: body.id, result }) });
    switch (body.method) {
      case 'getLatestLedger':
        return reply({ id: 'x', protocolVersion: 23, sequence: chain.latest });
      case 'getLedgerEntries': {
        const keys = body.params?.['keys'] as string[];
        const entries = keys.flatMap((key) => {
          const k = xdr.LedgerKey.fromXDR(key, 'base64');
          const raw = k.toXdrObject() as unknown as {
            type: number;
            account?: { accountId: { ed25519: Uint8Array } };
            contractData?: { contract: { type: number; contractId: Uint8Array }; key: { type: number } };
          };
          const stored = chain.data.get(key);
          if (stored !== undefined && raw.type === 6 && raw.contractData !== undefined) {
            const entry = (xdr.LedgerEntryData as unknown as { fromXdrObject(o: unknown): { toXDR(f: 'base64'): string } }).fromXdrObject({
              type: 6,
              contractData: { ext: { v: 0 }, contract: raw.contractData.contract, key: raw.contractData.key, durability: 1, val: xdr.ScVal.fromXDR(stored, 'base64').toXdrObject() },
            });
            return [{ key, xdr: entry.toXDR('base64'), lastModifiedLedgerSeq: 1, liveUntilLedgerSeq: chain.latest + 1000 }];
          }
          if (raw.type === 6 && raw.contractData !== undefined && raw.contractData.key.type === 21) {
            const c = raw.contractData as unknown as { contract: { contractId: Uint8Array }; key: { nonceKey: { nonce: bigint } } };
            const account = encodeContractAddress(new Uint8Array(c.contract.contractId));
            if (!chain.usedNonces.has(`${account}:${BigInt(c.key.nonceKey.nonce)}`)) return [];
            const entry = (xdr.LedgerEntryData as unknown as { fromXdrObject(o: unknown): { toXDR(f: 'base64'): string } }).fromXdrObject({
              type: 6,
              contractData: { ext: { v: 0 }, contract: raw.contractData.contract, key: raw.contractData.key, durability: 0, val: { type: 1 } },
            });
            return [{ key, xdr: entry.toXDR('base64'), lastModifiedLedgerSeq: 1, liveUntilLedgerSeq: chain.latest + 1000 }];
          }
          if (raw.type === 6 && raw.contractData !== undefined && raw.contractData.key.type === 20) {
            const id = new Uint8Array(raw.contractData.contract.contractId);
            const hash = chain.contracts.get(encodeContractAddress(id));
            if (hash === undefined) return [];
            const entry = (xdr.LedgerEntryData as unknown as { fromXdrObject(o: unknown): { toXDR(f: 'base64'): string } }).fromXdrObject({
              type: 6,
              contractData: {
                ext: { v: 0 },
                contract: { type: 1, contractId: id },
                key: { type: 20 },
                durability: 1,
                val: { type: 19, instance: { executable: { type: 0, wasmHash: hash }, storage: null } },
              },
            });
            return [{ key, xdr: entry.toXDR('base64'), lastModifiedLedgerSeq: 1, liveUntilLedgerSeq: chain.latest + 1000 }];
          }
          if (raw.type === 3) {
            const [address, a] = [...chain.accounts].find(([at]) => keepLedgerKey(at) === key) ?? [];
            if (address === undefined || a?.keep === undefined) return [];
            const data = new xdr.DataEntry({ accountId: Keypair.fromPublicKey(address).xdrAccountId(), dataName: KEEP_ENTRY, dataValue: new TextEncoder().encode(a.keep), ext: xdr.DataEntryExt.v0() });
            return [{ key, xdr: xdr.LedgerEntryData.data(data).toXDR('base64'), lastModifiedLedgerSeq: 1 }];
          }
          if (raw.type !== 0 || raw.account === undefined) return [];
          const address = encodeAccountAddress(new Uint8Array(raw.account.accountId.ed25519));
          const a = chain.accounts.get(address);
          return a === undefined ? [] : [{ key, xdr: accountEntryXdr(address, a), lastModifiedLedgerSeq: 1 }];
        });
        return reply({ entries, latestLedger: chain.latest });
      }
      case 'simulateTransaction': {
        const envelope = body.params?.['transaction'] as string;
        const tx = TransactionBuilder.fromXDR(envelope, PASSPHRASE);
        const op = 'operations' in tx ? tx.operations[0] : undefined;
        const auth = op !== undefined && 'auth' in op && Array.isArray(op.auth) ? op.auth.map((a: xdr.SorobanAuthorizationEntry) => a.toXDR('base64')) : [];
        const answer = chain.simulate({ envelope, auth, authMode: body.params?.['authMode'] as string | undefined });
        return reply({ latestLedger: chain.latest, ...(answer as object) });
      }
      case 'sendTransaction':
        chain.sent.push(body.params?.['transaction'] as string);
        return reply(chain.send(body.params?.['transaction'] as string));
      case 'getTransaction':
        return reply(chain.getTransaction(body.params?.['hash'] as string));
      case 'getFeeStats':
        return reply(chain.feeStats());
      default:
        throw new Error(`unexpected ${body.method}`);
    }
  };
  chain.cfg = {
    rpc: new RpcClient({ url: 'http://fake', fetch }),
    networkPassphrase: PASSPHRASE,
    nativeToken: randomContract(),
    contracts: { deployer: randomContract(), recoveryIndex: randomContract(), mlDsaVerifier: randomContract(), p256Verifier: randomContract() },
    accountWasmHash: new Uint8Array(32),
    knownAccountWasmHashes: [new Uint8Array(32)],
    ...overrides,
  };
  return chain;
}

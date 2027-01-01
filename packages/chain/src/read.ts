/**
 * Reading the network: contracts, accounts, balances, rules, the recovery index.
 *
 * Every read tells "does not exist" (`missing`) from "could not be read"
 * (a thrown `NetworkError` or `RpcError`).
 *
 * Archived entries, as observed on RPC 30.0.1 / protocol 30 (see
 * contracts/scripts/archive-network.sh):
 * - `getLedgerEntries` still returns an archived entry, with its value and
 *   `liveUntilLedgerSeq` 0 (below the latest ledger). Such an entry is
 *   reported as `archived`.
 * - A read-only simulation still returns the value: it reads archived entries
 *   and lists them in its `transactionData` (`archivedSorobanEntries`), which
 *   is how `simulateReadDetailed` counts them.
 * - A transaction that writes or reads them restores them itself when its
 *   footprint lists them that way (see invoke.ts).
 */
import {
  type AccountView,
  type ContextRule,
  ManateeError,
  type ScVal,
  accountView,
  decodeAccountAddress,
  decodeContractAddress,
  decodeScVal,
  bytesToHex,
  equalBytes,
  expectType,
  hexToBytes,
  rulePageFromScVal,
  rulesFromPages,
  scvAddress,
  scvBytes,
  scvSymbol,
  scvVec,
  mlDsaPublicKeyHash,
  scvU32,
} from '@manatee/core';
import { Account, Address, Keypair, Operation, TransactionBuilder, xdr } from '@stellar/stellar-sdk/base';
import { type ChainConfig, KEEP_CHOICES, knownVerifiers } from './config.ts';
import type { LedgerEntryResult } from './rpc.ts';
import { fromSdkScVal, toSdkScVal } from './sdk.ts';

export type EntryState<T> =
  | { readonly state: 'missing' }
  | { readonly state: 'live'; readonly value: T; readonly liveUntilLedger: number | null }
  | { readonly state: 'archived'; readonly value: T; readonly liveUntilLedger: number };

/** A contract call that ran but returned an error (the contract or host refused). */
export class ContractCallError extends Error {
  /** The simulation's error text. */
  readonly detail: string;
  /** Base64 diagnostic events, where the reason usually is. */
  readonly events: readonly string[];
  constructor(fn: string, detail: string, events: readonly string[]) {
    super(`${fn}: ${detail.split('\n')[0] ?? detail}`);
    this.name = 'ContractCallError';
    this.detail = detail;
    this.events = events;
  }

  /** Errors reported in the diagnostic events, innermost (first raised) first. */
  get errors(): EventError[] {
    return eventErrors(this.events);
  }

  /**
   * The first contract error code: the root cause when an error travels up
   * through other contracts (which the host reports as `Error(Context, InvalidAction)`).
   */
  get contractErrorCode(): number | null {
    const m = /Error\(Contract, #(\d+)\)/.exec(this.detail);
    return firstContractError(this.errors) ?? (m ? Number(m[1]) : null);
  }
}

export interface EventError {
  /** The contract that raised it, or null for the host. */
  readonly contract: string | null;
  /** `SCErrorType`: 0 contract, 2 context, 9 auth, … */
  readonly errorType: number;
  readonly code: number;
  /** What the event says in words, or null when it says nothing that can be read. */
  readonly message: string | null;
  /** Whether it is the host's own diagnostic event: a contract can cause only `log` ones of those, never an `error`. */
  readonly byHost: boolean;
}

/** The errors in base64 diagnostic events (topics `["error", Error(…)]`), in order. */
export function eventErrors(events: readonly string[]): EventError[] {
  return events.map(errorOfEvent).filter((e) => e !== null);
}

/** The error a base64 `DiagnosticEvent` reports, or null when it reports none or cannot be read. */
function errorOfEvent(b64: string): EventError | null {
  let event;
  try {
    event = xdr.DiagnosticEvent.fromXDR(b64, 'base64').toXdrObject().event;
  } catch {
    return null;
  }
  if (event.body.v !== 0) return null;
  const { topics, data } = event.body.v0;
  const [first, second] = topics.map((t) => decodeScVal(xdr.ScVal.fromXdrObject(t).toXDR()));
  if (first?.type !== 'symbol' || first.value !== 'error' || second?.type !== 'error') return null;
  const id = event.contractId;
  return {
    contract: id === null ? null : Address.contract(id as unknown as Uint8Array).toString(),
    errorType: second.errorType,
    code: second.code,
    message: messageOf(xdr.ScVal.fromXdrObject(data)),
    byHost: event.type === DIAGNOSTIC_EVENT,
  };
}

/** `ContractEventType` diagnostic. */
const DIAGNOSTIC_EVENT = 2;

/** The words of an error event: its data, or the first of them when values follow. */
function messageOf(data: xdr.ScVal): string | null {
  try {
    const said = decodeScVal(data.toXDR());
    const words = said.type === 'vec' ? said.value?.[0] : said;
    return words?.type === 'string' ? new TextDecoder().decode(words.value) : null;
  } catch {
    return null;
  }
}

/** The diagnostic events a failure carries: a `ContractCallError`, or a `failed` outcome. */
function eventsOf(failure: unknown): readonly string[] {
  const events = typeof failure === 'object' && failure !== null ? (failure as { readonly events?: unknown }).events : undefined;
  return Array.isArray(events) ? (events as readonly string[]) : [];
}

const firstContractError = (errors: readonly EventError[]): number | null => errors.find((e) => e.errorType === 0)?.code ?? null;

/**
 * The contract error code a call failed with, from its `ContractCallError` or
 * a `failed` outcome. Null for any other failure, and for an outcome without
 * diagnostic events, which not every RPC gives.
 */
export function contractErrorCodeOf(failure: unknown): number | null {
  return failure instanceof ContractCallError ? failure.contractErrorCode : firstContractError(eventErrors(eventsOf(failure)));
}

// ------------------------------------------------------------------ ledger keys

export function accountLedgerKey(address: string): string {
  return xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(address).xdrAccountId() })).toXDR(
    'base64',
  );
}

export function contractInstanceLedgerKey(contract: string): string {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(contract).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent,
    }),
  ).toXDR('base64');
}

/** The entry for exactly `key` (compared as XDR, not as text), or null. Entries for other keys are ignored. */
async function readEntry(cfg: ChainConfig, key: string): Promise<{ entry: LedgerEntryResult | null; latestLedger: number }> {
  const r = await cfg.rpc.getLedgerEntries([key]);
  return { entry: entryFor(r.entries ?? [], key), latestLedger: r.latestLedger };
}

/** Of the entries an RPC returned, the one for exactly `key` (compared as XDR, not as text), or null. */
export function entryFor(entries: readonly LedgerEntryResult[], key: string): LedgerEntryResult | null {
  const want = base64ToBytes(key);
  return (
    entries.find((e) => {
      try {
        return typeof e.key === 'string' && typeof e.xdr === 'string' && equalBytes(base64ToBytes(e.key), want);
      } catch {
        return false;
      }
    }) ?? null
  );
}

const base64ToBytes = (b64: string): Uint8Array => xdr.LedgerKey.fromXDR(b64, 'base64').toXDR() as unknown as Uint8Array;

/** Whether a base64 `LedgerKey` is contract code. */
export function isContractCodeKey(key: string): boolean {
  return xdr.LedgerKey.fromXDR(key, 'base64').toXdrObject().type === 7;
}

function withTtl<T>(entry: LedgerEntryResult, latestLedger: number, value: T): EntryState<T> {
  const until = entry.liveUntilLedgerSeq;
  if (until !== undefined && until < latestLedger) return { state: 'archived', value, liveUntilLedger: until };
  return { state: 'live', value, liveUntilLedger: until ?? null };
}

/** The ledger key of an address's authorisation nonce: a temporary entry of that address, written when the nonce is used. */
export function nonceLedgerKey(address: string, nonce: bigint): string {
  const contract =
    address.startsWith('C')
      ? { type: 1, contractId: decodeContractAddress(address) }
      : { type: 0, accountId: { type: 0, ed25519: decodeAccountAddress(address) } };
  return (xdr.LedgerKey as unknown as { fromXdrObject(o: unknown): { toXDR(f: 'base64'): string } })
    .fromXdrObject({ type: 6, contractData: { contract, key: { type: 21, nonceKey: { nonce } }, durability: 0 } })
    .toXDR('base64');
}

/**
 * Whether a signed authorisation was used, from its nonce entry (temporary,
 * kept until the authorisation's expiration ledger):
 * - `used`: the nonce entry is there; the authorisation took effect once and
 *   never will again;
 * - `unused`: not yet, and it still could until `expirationLedger`;
 * - `expired`: past that ledger, it can no longer be used; whether it was is
 *   no longer known from the nonce (the entry may be gone), only from the
 *   transaction.
 */
export async function nonceState(
  cfg: ChainConfig,
  authorization: { readonly account: string; readonly nonce: bigint; readonly expirationLedger: number },
): Promise<'used' | 'unused' | 'expired'> {
  const { entry, latestLedger } = await readEntry(cfg, nonceLedgerKey(authorization.account, authorization.nonce));
  if (entry !== null) return 'used';
  return latestLedger > authorization.expirationLedger ? 'expired' : 'unused';
}

/** `SCErrorType` auth, `SCErrorCode` existing value: also what the host gives for an address asked twice in one call. */
const AUTH_ERROR = 9;
const EXISTING_VALUE = 4;
/** The host's own words, which tell the two apart. */
const NONCE_EXISTS = 'nonce already exists for address';

/**
 * Whether a call failed because its authorisation's nonce was used before:
 * where it took over the nonce of another (`replaces`), the other one was
 * applied. From the `ContractCallError` of `completeContractCall`, or from a
 * `failed` outcome. Only the host's own diagnostic events count, not what a
 * contract emits. False for any other failure, and without diagnostic events,
 * which not every RPC gives: `nonceState` answers then too.
 */
export function nonceAlreadyUsed(failure: unknown): boolean {
  return eventErrors(eventsOf(failure)).some((e) => e.byHost && e.errorType === AUTH_ERROR && e.code === EXISTING_VALUE && e.message === NONCE_EXISTS);
}

// ------------------------------------------------------------------ contracts

export interface ContractInstance {
  /** The Wasm hash, or null for a built-in (Stellar asset) contract. */
  readonly wasmHash: Uint8Array | null;
}

/** Whether a contract exists at `address`, and the hash of its code. */
export async function readContract(cfg: ChainConfig, address: string): Promise<EntryState<ContractInstance>> {
  const { entry, latestLedger } = await readEntry(cfg, contractInstanceLedgerKey(address));
  if (entry === null) return { state: 'missing' };
  const instance = contractInstanceFromEntry(entry.xdr, address);
  const wasmHash = instance.executable.type === 'wasm' ? instance.executable.hash : null;
  return withTtl(entry, latestLedger, { wasmHash });
}

/** A contract's instance (`SCV_CONTRACT_INSTANCE`) from its ledger entry, checked to be the instance of `address`. */
export function contractInstanceFromEntry(entryXdr: string, address: string): Extract<ScVal, { type: 'contractInstance' }> {
  const data = xdr.LedgerEntryData.fromXDR(entryXdr, 'base64').toXdrObject();
  if (data.type !== 6) throw new ManateeError('invalid-value', 'not a contract data entry');
  // The entry must be the one asked for: this contract's instance.
  const sameKey = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: xdr.ScAddress.fromXdrObject(data.contractData.contract),
      key: xdr.ScVal.fromXdrObject(data.contractData.key),
      durability: xdr.ContractDataDurability.fromXdrObject(data.contractData.durability),
    }),
  ).toXDR('base64');
  if (sameKey !== contractInstanceLedgerKey(address)) throw new ManateeError('invalid-value', 'the entry is not this contract\'s instance');
  const val = decodeScVal(xdr.ScVal.fromXdrObject(data.contractData.val).toXDR());
  return expectType(val, 'contractInstance', 'contract instance');
}

/** The ledger key of a key registry entry: the registry's persistent `["Key", Bytes(hash)]` (section 11). */
export function registryKeyLedgerKey(registry: string, hash: Uint8Array): string {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(registry).toScAddress(),
      key: toSdkScVal(scvVec([scvSymbol('Key'), scvBytes(hash)])),
      durability: xdr.ContractDataDurability.persistent,
    }),
  ).toXDR('base64');
}

/** The registry entry is not the bytes of its hash: the network or RPC cannot be trusted. */
export class RegistryKeyMismatchError extends Error {
  constructor() {
    super('the key registry returned bytes that do not hash to the key asked for');
    this.name = 'RegistryKeyMismatchError';
  }
}

/**
 * An ML-DSA passkey's key from the key registry by its SHA-256 hash, read with
 * `getLedgerEntries` (an archived entry is returned too, as `archived`).
 * The bytes are checked against the hash: `RegistryKeyMismatchError`
 * otherwise. `missing` when it was never registered, or the network has no
 * registry.
 */
export async function readRegisteredKey(cfg: ChainConfig, hash: Uint8Array): Promise<EntryState<Uint8Array>> {
  const registry = cfg.contracts.keyRegistry;
  if (!registry) return { state: 'missing' };
  const key = registryKeyLedgerKey(registry, hash);
  const { entry, latestLedger } = await readEntry(cfg, key);
  if (entry === null) return { state: 'missing' };
  const data = xdr.LedgerEntryData.fromXDR(entry.xdr, 'base64').toXdrObject();
  if (data.type !== 6) throw new ManateeError('invalid-value', 'not a contract data entry');
  const val = decodeScVal(xdr.ScVal.fromXdrObject(data.contractData.val).toXDR());
  const bytes = expectType(val, 'bytes', 'registered key').value;
  // The wallet reads only ML-DSA passkey keys here: bytes of another length are not the key either.
  let actual: Uint8Array;
  try {
    actual = mlDsaPublicKeyHash(bytes);
  } catch {
    throw new RegistryKeyMismatchError();
  }
  if (!equalBytes(actual, hash)) throw new RegistryKeyMismatchError();
  return withTtl(entry, latestLedger, bytes);
}

/** Whether a wasm hash is one the wallet knows. */
export function isKnownAccountCode(cfg: ChainConfig, wasmHash: Uint8Array | null): boolean {
  return wasmHash !== null && cfg.knownAccountWasmHashes.some((h) => equalBytes(h, wasmHash));
}

// ------------------------------------------------------------------ simulated reads

/** Any address works as the source of a read-only simulation, even one that does not exist. */
const READ_SOURCE = Keypair.fromRawEd25519Seed(new Uint8Array(32)).publicKey();

export interface ReadResult {
  readonly value: ScVal;
  /** Base64 `LedgerKey`s of the archived entries the call read (restored by the next transaction that touches them). */
  readonly archivedEntries: readonly string[];
  /** What the simulation says its resources would cost in a transaction, stroops; absent when the RPC gave none. */
  readonly resourceFee?: bigint;
}

/** The archived entries a simulation lists: `archivedSorobanEntries` are indices into the read-write footprint. */
export function archivedEntriesOf(transactionData: string | undefined): string[] {
  if (transactionData === undefined) return [];
  const data = xdr.SorobanTransactionData.fromXDR(transactionData, 'base64').toXdrObject();
  // ext v0 lists none (a restorePreamble's data, which restores its whole footprint, is refused elsewhere).
  if (data.ext.v !== 1) return [];
  const rw = data.resources.footprint.readWrite;
  const indices = data.ext.resourceExt.archivedSorobanEntries;
  if (new Set(indices).size !== indices.length || indices.some((i) => !Number.isInteger(i) || i < 0 || i >= rw.length)) {
    throw new ManateeError('invalid-value', 'archived entries outside the footprint');
  }
  return indices.map((i) => xdr.LedgerKey.fromXdrObject(rw[i]!).toXDR('base64'));
}

/** Calls a contract function in simulation. Archived entries are read too, and listed. Throws `ContractCallError` if it fails. */
export async function simulateReadDetailed(cfg: ChainConfig, contract: string, fn: string, args: readonly ScVal[]): Promise<ReadResult> {
  const tx = new TransactionBuilder(new Account(READ_SOURCE, '0'), { fee: '100', networkPassphrase: cfg.networkPassphrase })
    .addOperation(
      Operation.invokeHostFunction({
        func: xdr.HostFunction.hostFunctionTypeInvokeContract(
          new xdr.InvokeContractArgs({
            contractAddress: Address.fromString(contract).toScAddress(),
            functionName: fn,
            args: args.map(toSdkScVal),
          }),
        ),
        auth: [],
      }),
    )
    .setTimeout(0)
    .build();
  const sim = await cfg.rpc.simulateTransaction(tx.toXDR());
  const result = sim.results?.[0];
  if (sim.error !== undefined || result === undefined) throw new ContractCallError(fn, sim.error ?? 'no result', sim.events ?? []);
  return {
    value: fromSdkScVal(xdr.ScVal.fromXDR(result.xdr, 'base64')),
    archivedEntries: archivedEntriesOf(sim.transactionData ?? sim.restorePreamble?.transactionData),
    ...(/^\d{1,19}$/.test(sim.minResourceFee ?? '') ? { resourceFee: BigInt(sim.minResourceFee as string) } : {}),
  };
}

/** Calls a contract function in simulation and returns its result. Throws `ContractCallError` if it fails. */
export async function simulateRead(cfg: ChainConfig, contract: string, fn: string, args: readonly ScVal[]): Promise<ScVal> {
  return (await simulateReadDetailed(cfg, contract, fn, args)).value;
}

/**
 * Every rule of an account, read with `get_context_rules` page by page: 32
 * per page (the contract's maximum), halved down to 1 whenever a page goes
 * over a network limit. A wallet's own rules are small; an account the owner
 * gave many large custom rules (up to 15 signers and 5 policies each) can
 * make a page of 32 read too many entries or bytes.
 */
export async function readRules(cfg: ChainConfig, account: string): Promise<ContextRule[]> {
  return (await readRulesDetailed(cfg, account)).rules;
}

/** The most rules `get_context_rules` returns at once. */
const RULES_PER_PAGE = 32;
/** Pages read at a reduced size before the size is doubled again. */
const SMALL_PAGES_BEFORE_GROWING = 4;

/**
 * A simulation refused for going over a network limit rather than by the
 * contract: too many ledger entries in the footprint (observed on RPC 30:
 * "the simulation read more than 400 ledger entries, the most a
 * transaction's footprint may hold"), or the host's budget (instructions,
 * memory: "Error(Budget, ExceededLimit)").
 */
export function isOverNetworkLimit(error: unknown): boolean {
  return error instanceof ContractCallError && /ledger entries|footprint|ExceededLimit|exceed/i.test(error.detail);
}

async function readRulesDetailed(cfg: ChainConfig, account: string): Promise<{ rules: ContextRule[]; archivedEntries: string[] }> {
  const pages = [];
  const archived = new Set<string>();
  let start = 0;
  let limit = RULES_PER_PAGE;
  let smallPages = 0;
  for (let i = 0; i < 1000; i++) {
    let r: ReadResult;
    try {
      r = await simulateReadDetailed(cfg, account, 'get_context_rules', [scvU32(start), scvU32(limit)]);
    } catch (e) {
      if (!isOverNetworkLimit(e) || limit === 1) throw e;
      limit = Math.max(1, Math.floor(limit / 2));
      smallPages = 0;
      continue;
    }
    for (const k of r.archivedEntries) archived.add(k);
    const page = rulePageFromScVal(r.value);
    pages.push({ startId: start, page });
    if (page.nextId >= page.endId) return { rules: rulesFromPages(pages), archivedEntries: [...archived] };
    // A page that does not move forward would be asked for again and again.
    if (page.nextId <= start) throw new ManateeError('invalid-value', `get_context_rules does not move forward from ${start}`);
    start = page.nextId;
    // A small page was for some large rules; after a few, try a larger one again.
    if (limit < RULES_PER_PAGE && ++smallPages >= SMALL_PAGES_BEFORE_GROWING) {
      limit = Math.min(RULES_PER_PAGE, limit * 2);
      smallPages = 0;
    }
  }
  throw new ManateeError('invalid-value', 'get_context_rules does not end');
}

export interface WalletAccount {
  readonly contract: ContractInstance;
  /** False when the code is not one the wallet knows: show the warning. */
  readonly knownCode: boolean;
  readonly rules: readonly ContextRule[];
  readonly view: AccountView;
  /**
   * Base64 keys of the account's archived entries (instance, code, rules,
   * signers) that reading the rules came across. The next transaction that
   * uses the account restores them and pays for it.
   */
  readonly archivedEntries: readonly string[];
}

/**
 * The wallet's view of an account, or its absence. An archived account is
 * read in full (simulation reads archived entries) and reported `archived`.
 */
export async function readWalletAccount(cfg: ChainConfig, account: string): Promise<EntryState<WalletAccount>> {
  const contract = await readContract(cfg, account);
  if (contract.state === 'missing') return contract;
  const { rules, archivedEntries } = await readRulesDetailed(cfg, account);
  const value: WalletAccount = {
    contract: contract.value,
    knownCode: isKnownAccountCode(cfg, contract.value.wasmHash),
    rules,
    view: accountView(rules, knownVerifiers(cfg)),
    archivedEntries,
  };
  if (contract.state === 'archived' || archivedEntries.length > 0) {
    return { state: 'archived', liveUntilLedger: contract.liveUntilLedger ?? 0, value };
  }
  return { state: 'live', liveUntilLedger: contract.liveUntilLedger, value };
}

/** A token balance (`balance(id)` of a token contract), in the token's smallest unit. */
export async function readTokenBalance(cfg: ChainConfig, token: string, holder: string): Promise<bigint> {
  const v = await simulateRead(cfg, token, 'balance', [scvAddress(holder)]);
  return expectType(v, 'i128', 'balance').value;
}

/** The account registered in the recovery index for a lookup key, or null. */
export async function lookupRecoveryIndex(cfg: ChainConfig, lookupPublicKey: Uint8Array): Promise<string | null> {
  const v = await simulateRead(cfg, cfg.contracts.recoveryIndex, 'get', [scvBytes(lookupPublicKey)]);
  if (v.type === 'void') return null;
  const address = expectType(v, 'address', 'index entry').value;
  if (address.type !== 'contract') throw new ManateeError('invalid-value', 'index entry is not a contract');
  return Address.contract(address.contractId).toString();
}

// ------------------------------------------------------------------ classic accounts

/** Stellar's base reserve, 0.5 XLM, in stroops. */
export const BASE_RESERVE = 5_000_000n;

export interface ClassicSigner {
  readonly publicKey: Uint8Array;
  readonly weight: number;
}

export interface ClassicAccount {
  readonly address: string;
  /** Stroops. */
  readonly balance: bigint;
  readonly sequence: bigint;
  readonly numSubEntries: number;
  /** AUTH_REQUIRED_FLAG for an asset issuer. */
  readonly authRequired?: boolean;
  readonly masterWeight: number;
  readonly thresholds: { readonly low: number; readonly medium: number; readonly high: number };
  /** Ed25519 signers other than the master key. Other signer kinds are left out. */
  readonly signers: readonly ClassicSigner[];
  readonly otherSignerCount: number;
  readonly sellingLiabilities: bigint;
  /** Reserves it sponsors for others, and others sponsor for it (CAP-33). */
  readonly sponsoring?: number;
  readonly sponsored?: number;
  /** What the network holds back: (2 + sub-entries + sponsoring − sponsored) × base reserve, plus selling liabilities. */
  readonly locked: bigint;
  /** `balance − locked`, never below 0. */
  readonly spendable: bigint;
  /** As a fee account: what the person has it keep spendable. Absent: the network's amount. */
  readonly keepSpendable?: bigint;
}

/** A classic account, with what it was told to keep, in one `getLedgerEntries` request. */
export async function readClassicAccount(cfg: ChainConfig, address: string): Promise<EntryState<ClassicAccount>> {
  const r = await cfg.rpc.getLedgerEntries([accountLedgerKey(address), keepLedgerKey(address)]);
  return classicAccountIn(r.entries ?? [], address);
}

/** The account among the entries of a request for its `accountLedgerKey` and `keepLedgerKey`. */
export function classicAccountIn(entries: readonly LedgerEntryResult[], address: string): EntryState<ClassicAccount> {
  const entry = entryFor(entries, accountLedgerKey(address));
  if (entry === null) return { state: 'missing' };
  const keep = keepFromEntry(entryFor(entries, keepLedgerKey(address)));
  return { state: 'live', liveUntilLedger: null, value: { ...classicAccountFromEntry(address, entry.xdr), ...(keep === null ? {} : { keepSpendable: keep }) } };
}

/** The fee account's data entry with what the person has it keep, named as SEP-18 has it: whole XLM in ASCII digits. */
export const KEEP_ENTRY = 'app.manateewallet_com.fee_balance';

export function keepLedgerKey(address: string): string {
  return xdr.LedgerKey.data(new xdr.LedgerKeyData({ accountId: Keypair.fromPublicKey(address).xdrAccountId(), dataName: Uint8Array.from(KEEP_ENTRY, (c) => c.charCodeAt(0)) })).toXDR('base64');
}

/** One of `KEEP_CHOICES`; null without the entry, and for any other value. */
function keepFromEntry(entry: LedgerEntryResult | null): bigint | null {
  if (entry === null) return null;
  const data = xdr.LedgerEntryData.fromXDR(entry.xdr, 'base64');
  if (data.type !== 'data') return null;
  const text = new TextDecoder().decode(data.data.dataValue.toBytes());
  return KEEP_CHOICES.find((choice) => keepValue(choice) === text) ?? null;
}

/** As the entry has it: 10 XLM is `10`. */
export const keepValue = (stroops: bigint): string => String(stroops / 10_000_000n);

/** SEP-29 applies to G addresses only. A multiplexed destination already carries its own ID. */
export async function readMemoRequired(cfg: ChainConfig, address: string): Promise<boolean> {
  if (!address.startsWith('G')) return false;
  const accountId = Keypair.fromPublicKey(address).xdrAccountId();
  const key = xdr.LedgerKey.data(new xdr.LedgerKeyData({ accountId, dataName: 'config.memo_required' })).toXDR('base64');
  const { entry } = await readEntry(cfg, key);
  if (!entry) return false;
  const data = xdr.LedgerEntryData.fromXDR(entry.xdr, 'base64');
  if (data.type !== 'data' || xdr.LedgerKey.data(new xdr.LedgerKeyData(data.data)).toXDR('base64') !== key) {
    throw new ManateeError('invalid-value', 'the entry is not this account’s memo requirement');
  }
  const value = data.data.dataValue.toBytes();
  return value.length === 1 && value[0] === 0x31; // The single ASCII character "1".
}

/** A classic account from its base64 `LedgerEntryData`, checked to be the entry of `address`. */
export function classicAccountFromEntry(address: string, entryXdr: string): ClassicAccount {
  const data = xdr.LedgerEntryData.fromXDR(entryXdr, 'base64').toXdrObject();
  if (data.type !== 0) throw new ManateeError('invalid-value', 'not an account entry');
  const a = data.account;
  if (a.accountId.type !== 0 || !equalBytes(new Uint8Array(a.accountId.ed25519), decodeAccountAddress(address))) {
    throw new ManateeError('invalid-value', 'the entry is not this account');
  }
  let selling = 0n;
  let sponsored = 0;
  let sponsoring = 0;
  if (a.ext.v === 1) {
    selling = a.ext.v1.liabilities.selling;
    if (a.ext.v1.ext.v === 2) {
      sponsored = a.ext.v1.ext.v2.numSponsored;
      sponsoring = a.ext.v1.ext.v2.numSponsoring;
    }
  }
  const signers: ClassicSigner[] = [];
  let other = 0;
  for (const s of a.signers) {
    if (s.key.type === 0) signers.push({ publicKey: new Uint8Array(s.key.ed25519), weight: s.weight });
    else other++;
  }
  const t = thresholdBytes(a.thresholds);
  // The network never has these negative; an RPC that says so is not believed.
  if (a.balance < 0n || selling < 0n) throw new ManateeError('invalid-value', 'the account entry has a negative balance or liability');
  const reserves = Math.max(0, 2 + a.numSubEntries + sponsoring - sponsored);
  const locked = BigInt(reserves) * BASE_RESERVE + selling;
  return {
    address,
    balance: a.balance,
    sequence: a.seqNum,
    numSubEntries: a.numSubEntries,
    authRequired: (a.flags & 1) !== 0,
    masterWeight: t[0] ?? 0,
    thresholds: { low: t[1] ?? 0, medium: t[2] ?? 0, high: t[3] ?? 0 },
    signers,
    otherSignerCount: other,
    sellingLiabilities: selling,
    sponsoring,
    sponsored,
    locked,
    spendable: a.balance > locked ? a.balance - locked : 0n,
  };
}

/** Whether `publicKey` alone can sign any transaction of `account` (the high threshold included). */
export function signsAlone(account: ClassicAccount, publicKey: Uint8Array): boolean {
  const need = Math.max(1, account.thresholds.high, account.thresholds.medium, account.thresholds.low);
  const master = bytesToHex(decodeAccountAddress(account.address)) === bytesToHex(publicKey);
  const weight = master ? account.masterWeight : (account.signers.find((s) => equalBytes(s.publicKey, publicKey))?.weight ?? 0);
  return weight >= need;
}

function thresholdBytes(t: unknown): Uint8Array {
  if (t instanceof Uint8Array) return t;
  if (typeof t === 'string') return hexToBytes(t);
  throw new ManateeError('invalid-value', 'unexpected thresholds');
}

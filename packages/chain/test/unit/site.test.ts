/**
 * Requests from a site: what a transaction or an entry must be before
 * anything is shown, what a call may touch, and what goes back. Hostile
 * input throughout: every refusal is a `SiteRequestError` with its reason,
 * never anything signed.
 */
import { describe, expect, it } from 'vitest';
import {
  type AuthEntry,
  type AuthorizedInvocation,
  type ContextRule,
  accountView,
  base64Decode,
  base64Encode,
  decodeAuthEntry,
  entrySignaturePayload,
  networkId,
  encodeAuthEntry,
  scAddressFromStrKey,
  scvAddress,
  scvBytes,
  scvI128,
  scvU32,
  scvVec,
  scvVoid,
} from '@manatee/core';
import { Account, Asset, Keypair, Memo, Operation, TransactionBuilder, xdr } from '@stellar/stellar-sdk/base';
import {
  AuthorizationMismatchError,
  ContractCallError,
  FeeTooHighError,
  confirmedFeeLimit,
  ForeignAuthorizationError,
  SITE_ENTRY_MAX_LEDGERS,
  SITE_OPERATIONS_LIMIT,
  SITE_XDR_LIMIT,
  SiteRequestError,
  type ContractCall,
  checkInvocations,
  checkSignedSiteTransaction,
  checkSiteBounds,
  completeContractCall,
  completeFeeOnlyCall,
  forbiddenContracts,
  innerInvocations,
  nonceLedgerKey,
  openCallToSign,
  operationsHandOver,
  recordAuthorizations,
  siteAuthorizationExpiry,
  readSitePreimage,
  buildSiteOperation,
  sitePreimageOf,
  readSiteOperations,
  recordOpenCall,
  sendRecord,
  softwareFeePayer,
  toSdkScVal,
} from '../../src/index.ts';
import { createHash } from 'node:crypto';
import { PASSPHRASE, SIGNATURES, fakeChain, randomContract, refusal, simResult } from './fake-chain.ts';

const fee = Keypair.random();
const FEE = fee.publicKey();
const ACCOUNT = randomContract();
const VAULT = randomContract();
const TOKEN = randomContract();

const CALL: ContractCall = { contract: VAULT, fn: 'deposit', args: [scvAddress(ACCOUNT), scvI128(1_000_000_000n), scvI128(990_000_000n)] };

function op(call: ContractCall = CALL, auth: xdr.SorobanAuthorizationEntry[] = []) {
  return Operation.invokeContractFunction({ contract: call.contract, function: call.fn, args: call.args.map(toSdkScVal), auth });
}

/** A bare envelope, for the preconditions it carries (`condOf`). */
function bare(params: { source?: string; ops?: xdr.Operation[]; memo?: Memo; timeout?: number; ledgerBounds?: [number, number]; minSeq?: boolean } = {}) {
  const b = new TransactionBuilder(new Account(params.source ?? FEE, '-1'), { fee: '100', networkPassphrase: PASSPHRASE });
  for (const o of params.ops ?? [op()]) b.addOperation(o);
  if (params.memo) b.addMemo(params.memo);
  b.setTimeout(params.timeout ?? 0);
  if (params.ledgerBounds) b.setLedgerbounds(...params.ledgerBounds);
  if (params.minSeq) b.setMinAccountSequence('5');
  return b.build();
}

const reason = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    if (e instanceof SiteRequestError) return e.reason;
    throw e;
  }
  return 'accepted';
};

const contractFn = (contract: string, fn: string, subInvocations: AuthorizedInvocation[] = [], args = [scvU32(1)]): AuthorizedInvocation => ({
  function: { type: 'contractFn', contract: scAddressFromStrKey(contract), functionName: fn, args },
  subInvocations,
});

const callRoot = (call: ContractCall, subInvocations: AuthorizedInvocation[] = []): AuthorizedInvocation => ({
  function: { type: 'contractFn', contract: scAddressFromStrKey(call.contract), functionName: call.fn, args: call.args },
  subInvocations,
});

function entryFor(address: string, root: AuthorizedInvocation, over: Partial<{ nonce: bigint; expiry: number; signature: AuthEntry['credentials'] extends infer C ? (C extends { signature: infer S } ? S : never) : never; v2: boolean }> = {}): AuthEntry {
  return {
    credentials: {
      type: over.v2 ? 'addressV2' : 'address',
      address: scAddressFromStrKey(address),
      nonce: over.nonce ?? 5n,
      signatureExpirationLedger: over.expiry ?? 0,
      signature: over.signature ?? scvVoid,
    },
    rootInvocation: root,
  };
}

const sha256Bytes = (data: string | Uint8Array): Uint8Array => new Uint8Array(createHash('sha256').update(data).digest());

const sdkEntry = (e: AuthEntry) => xdr.SorobanAuthorizationEntry.fromXDR(encodeAuthEntry(e));

/** The preconditions of a bare envelope built with these bounds, base64, as a site hands them over. */
const condOfEnvelope = (text: string) => {
  const wire = xdr.TransactionEnvelope.fromXDR(text, 'base64').toXdrObject() as unknown as { v1: { tx: { cond: unknown } } };
  return xdr.Preconditions.fromXdrObject(wire.v1.tx.cond as never).toXDR('base64');
};
const condOf = (params: Parameters<typeof bare>[0]) => condOfEnvelope(bare(params).toXDR());

describe('readSiteOperations', () => {
  const opText = (o: xdr.Operation = op()) => o.toXDR('base64');
  const read = (operations: unknown, more: { memo?: unknown; preconditions?: unknown } = {}) => readSiteOperations({ operations, ...more });

  it('keeps the call, and the host function bytes exactly as sent', () => {
    const fromOps = read([opText()]);
    expect(fromOps.call).toEqual(CALL);
    const sent = bare().operations[0] as unknown as { func: xdr.HostFunction };
    expect(base64Encode(fromOps.hostFunction)).toBe(sent.func.toXDR('base64'));
    expect(fromOps.timeBounds).toBeNull();
    expect(fromOps.ledgerBounds).toBeNull();
  });

  it('reads back what buildSiteOperation builds', () => {
    expect(read([buildSiteOperation({ call: CALL })]).call).toEqual(CALL);
  });

  it('keeps time and ledger bounds, and takes no memo given as none', () => {
    const both = read([opText()], { preconditions: condOf({ timeout: 300, ledgerBounds: [10, 2000] }), memo: Memo.none().toXDRObject().toXDR('base64') });
    expect(both.timeBounds?.maxTime).toBeGreaterThan(0n);
    expect(both.ledgerBounds).toEqual({ minLedger: 10, maxLedger: 2000 });
    const time = read([opText()], { preconditions: condOf({ timeout: 300 }) });
    expect(time.timeBounds?.maxTime).toBeGreaterThan(0n);
    expect(time.ledgerBounds).toBeNull();
    expect(read([opText()], { preconditions: xdr.Preconditions.precondNone().toXDR('base64') }).timeBounds).toBeNull();
  });

  it('ignores unsigned entries the site recorded; refuses, as SEP-43 says, one already signed as unsupported-option', () => {
    expect(reason(() => read([opText(op(CALL, [sdkEntry(entryFor(ACCOUNT, callRoot(CALL)))]))]))).toBe('accepted');
    const signed = sdkEntry(entryFor(randomContract(), callRoot(CALL), { signature: scvVec([scvBytes(new Uint8Array(64))]) }));
    expect(reason(() => read([opText(op(CALL, [signed]))]))).toBe('unsupported-option');
    const own = sdkEntry(entryFor(ACCOUNT, callRoot(CALL), { signature: scvVec([]) }));
    expect(reason(() => read([opText(op(CALL, [sdkEntry(entryFor(ACCOUNT, callRoot(CALL))), own]))]))).toBe('unsupported-option');
  });

  it('refuses an entry with source-account credentials as invalid-transaction: it would act as the account that pays', () => {
    const source = sdkEntry({ credentials: { type: 'sourceAccount' }, rootInvocation: callRoot(CALL) });
    expect(reason(() => read([opText(op(CALL, [source]))]))).toBe('invalid-transaction');
    expect(reason(() => read([opText(op(CALL, [sdkEntry(entryFor(ACCOUNT, callRoot(CALL))), source]))]))).toBe('invalid-transaction');
    expect(() => read([opText(op(CALL, [source]))])).toThrow(/source-account/);
  });

  it('says it takes one contract call: more operations, other operations and other host functions are unsupported-option', () => {
    expect(reason(() => read([opText(), opText()]))).toBe('unsupported-option');
    const pay = Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' });
    expect(reason(() => read([opText(pay)]))).toBe('unsupported-option');
    expect(reason(() => read([opText(), opText(pay)]))).toBe('unsupported-option');
    expect(reason(() => read([opText(Operation.extendFootprintTtl({ extendTo: 1000 }))]))).toBe('unsupported-option');
    expect(reason(() => read([opText(Operation.restoreFootprint({}))]))).toBe('unsupported-option');
    expect(reason(() => read([opText(Operation.uploadContractWasm({ wasm: new Uint8Array([0, 97, 115, 109]) as never }))]))).toBe('unsupported-option');
    const create = Operation.createCustomContract({ address: { toScAddress: () => xdr.ScAddress.fromXDR(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, ...fee.rawPublicKey()])) } as never, wasmHash: new Uint8Array(32) as never, salt: new Uint8Array(32) as never });
    expect(reason(() => read([opText(create)]))).toBe('unsupported-option');
    expect(() => read([opText(pay)])).toThrow(/contract call/);
  });

  it('refuses an operation with a source of its own, and a memo', () => {
    const withSource = Operation.invokeContractFunction({ contract: VAULT, function: 'deposit', args: [], source: FEE });
    expect(reason(() => read([opText(withSource)]))).toBe('invalid-transaction');
    for (const memo of [Memo.text('hi'), Memo.id('7'), Memo.hash('00'.repeat(32))]) {
      expect(reason(() => read([opText()], { memo: memo.toXDRObject().toXDR('base64') }))).toBe('invalid-transaction');
    }
  });

  it('refuses preconditions beyond time and ledger bounds as unsupported-option', () => {
    expect(reason(() => read([opText()], { preconditions: condOf({ minSeq: true }) }))).toBe('unsupported-option');
    const b = new TransactionBuilder(new Account(FEE, '-1'), { fee: '100', networkPassphrase: PASSPHRASE }).addOperation(op()).setTimeout(0);
    b.setExtraSigners([Keypair.random().publicKey()]);
    const extra = condOfEnvelope(b.build().toXDR());
    expect(reason(() => read([opText()], { preconditions: extra }))).toBe('unsupported-option');
  });

  it('refuses what is not a list of operations, memo or preconditions as invalid-xdr', () => {
    for (const operations of [undefined, null, [], 'AAAA', opText(), {}, [42], [''], ['not base64!'], ['A'.repeat(SITE_XDR_LIMIT + 4)], [bare().toXDR()]]) {
      expect(reason(() => read(operations)), JSON.stringify(operations)?.slice(0, 40)).toBe('invalid-xdr');
    }
    const bytes = base64Decode(opText());
    expect(reason(() => read([base64Encode(new Uint8Array([...bytes, 0, 0, 0, 0]))]))).toBe('invalid-xdr');
    expect(reason(() => read([opText(), 'AAAA']))).toBe('invalid-xdr');
    // A transaction, or an entry, given where an operation is expected.
    expect(reason(() => read([bare().toXDR()]))).toBe('invalid-xdr');
    expect(reason(() => read([base64Encode(encodeAuthEntry(entryFor(ACCOUNT, callRoot(CALL))))]))).toBe('invalid-xdr');
    for (const bad of [null, 5, '', '%%%', 'AAAAAAAAAAAA', opText()]) {
      expect(reason(() => read([opText()], { memo: bad })), `memo ${String(bad)}`).toBe('invalid-xdr');
      expect(reason(() => read([opText()], { preconditions: bad })), `preconditions ${String(bad)}`).toBe('invalid-xdr');
    }
  });

  it('refuses more than 100 items as unsupported-option before reading any', () => {
    expect(SITE_OPERATIONS_LIMIT).toBe(100);
    expect(reason(() => read(Array.from({ length: 101 }, () => 'not base64!')))).toBe('unsupported-option');
    expect(reason(() => read(Array.from({ length: 101 }, () => 42)))).toBe('unsupported-option');
    // Up to the limit, each is read: a bad one is still invalid-xdr.
    expect(reason(() => read(Array.from({ length: 100 }, () => 'not base64!')))).toBe('invalid-xdr');
    expect(reason(() => read(Array.from({ length: 100 }, () => opText())))).toBe('unsupported-option');
  });

  it('survives random bytes', () => {
    for (let i = 0; i < 300; i++) {
      const bytes = crypto.getRandomValues(new Uint8Array(1 + (i % 120)));
      expect(['invalid-xdr', 'invalid-transaction', 'unsupported-option']).toContain(reason(() => read([base64Encode(bytes)])));
      expect(['invalid-xdr', 'invalid-transaction', 'unsupported-option']).toContain(reason(() => read([opText()], { preconditions: base64Encode(bytes) })));
    }
  });
});

describe('checkSiteBounds', () => {
  const now = { seconds: 1_000_000n, ledger: 500 };
  it('takes bounds with room, and none', () => {
    expect(reason(() => checkSiteBounds({ timeBounds: null, ledgerBounds: null }, now))).toBe('accepted');
    expect(reason(() => checkSiteBounds({ timeBounds: { minTime: 0n, maxTime: 0n }, ledgerBounds: { minLedger: 0, maxLedger: 0 } }, now))).toBe('accepted');
    expect(reason(() => checkSiteBounds({ timeBounds: { minTime: 999_000n, maxTime: 1_000_300n }, ledgerBounds: { minLedger: 400, maxLedger: 600 } }, now))).toBe('accepted');
  });
  it('refuses bounds that passed or nearly, and bounds that open later', () => {
    expect(reason(() => checkSiteBounds({ timeBounds: { minTime: 0n, maxTime: 1_000_010n }, ledgerBounds: null }, now))).toBe('expired');
    expect(reason(() => checkSiteBounds({ timeBounds: null, ledgerBounds: { minLedger: 0, maxLedger: 503 } }, now))).toBe('expired');
    expect(reason(() => checkSiteBounds({ timeBounds: { minTime: 1_000_500n, maxTime: 0n }, ledgerBounds: null }, now))).toBe('invalid-transaction');
    expect(reason(() => checkSiteBounds({ timeBounds: null, ledgerBounds: { minLedger: 520, maxLedger: 0 } }, now))).toBe('invalid-transaction');
  });
});

describe('siteAuthorizationExpiry', () => {
  it('keeps the expiry wanted without an upper ledger bound', () => {
    expect(siteAuthorizationExpiry({ ledgerBounds: null }, 1060)).toBe(1060);
    expect(siteAuthorizationExpiry({ ledgerBounds: { minLedger: 900, maxLedger: 0 } }, 1060)).toBe(1060);
    expect(siteAuthorizationExpiry({ ledgerBounds: { minLedger: 0, maxLedger: 2000 } }, 1060)).toBe(1060);
  });

  it('ends at the last ledger the site’s bound allows: the one before it (the bound is exclusive, the expiry inclusive)', () => {
    expect(siteAuthorizationExpiry({ ledgerBounds: { minLedger: 0, maxLedger: 1030 } }, 1060)).toBe(1029);
    expect(siteAuthorizationExpiry({ ledgerBounds: { minLedger: 0, maxLedger: 1061 } }, 1060)).toBe(1060);
    expect(siteAuthorizationExpiry({ ledgerBounds: { minLedger: 0, maxLedger: 1060 } }, 1060)).toBe(1059);
  });
});

describe('time bounds the transaction cannot carry', () => {
  const now = { seconds: 1_000_000n, ledger: 500 };
  it('are refused before anything is shown, not after the passkey', () => {
    // Above what a JavaScript date holds (8.64e15 ms), or 2^53 - 1, the builder cannot keep them.
    for (const maxTime of [8_640_000_000_001n, 2n ** 53n, 2n ** 64n - 1n]) {
      expect(reason(() => checkSiteBounds({ timeBounds: { minTime: 0n, maxTime }, ledgerBounds: null }, now)), String(maxTime)).toBe('invalid-transaction');
    }
    expect(reason(() => checkSiteBounds({ timeBounds: { minTime: 2n ** 63n, maxTime: 0n }, ledgerBounds: null }, now))).toBe('invalid-transaction');
    expect(reason(() => checkSiteBounds({ timeBounds: { minTime: 0n, maxTime: 8_640_000_000_000n }, ledgerBounds: null }, now))).toBe('accepted');
  });

  it('refuses bounds that close before they open', () => {
    expect(reason(() => checkSiteBounds({ timeBounds: { minTime: 999_999n, maxTime: 999_990n + 100n }, ledgerBounds: null }, now))).toBe('accepted');
    expect(reason(() => checkSiteBounds({ timeBounds: { minTime: 1_000_050n, maxTime: 1_000_040n }, ledgerBounds: null }, now))).toBe('invalid-transaction');
  });

  it('reads a huge maxTime from real preconditions and refuses it', () => {
    const preconditions = (xdr.Preconditions as unknown as { fromXdrObject(o: unknown): { toXDR(f: 'base64'): string } }).fromXdrObject({ type: 1, timeBounds: { minTime: 0n, maxTime: 2n ** 63n } }).toXDR('base64');
    const read = readSiteOperations({ operations: [op().toXDR('base64')], preconditions });
    expect(read.timeBounds?.maxTime).toBe(2n ** 63n);
    expect(reason(() => checkSiteBounds(read, now))).toBe('invalid-transaction');
  });
});

describe('what a site may call', () => {
  const cfg = fakeChain().cfg;
  const verifier = randomContract();
  const policy = randomContract();
  const rule: ContextRule = {
    id: 0,
    contextType: { type: 'Default' },
    name: 'custom',
    signers: [{ type: 'External', verifier, keyData: new Uint8Array(33) }],
    signerIds: [0],
    policies: [policy],
    policyIds: [0],
    validUntil: null,
  };
  const view = accountView([rule], { p256: cfg.contracts.p256Verifier, mlDsa: cfg.contracts.mlDsaVerifier });
  const forbidden = forbiddenContracts(cfg, ACCOUNT, view);

  it('forbids the account, its verifiers and policies, and the wallet’s own contracts', () => {
    for (const c of [ACCOUNT, verifier, policy, cfg.contracts.deployer, cfg.contracts.recoveryIndex, cfg.contracts.p256Verifier, cfg.contracts.mlDsaVerifier]) expect(forbidden.has(c), c).toBe(true);
    expect(forbidden.has(VAULT)).toBe(false);
  });

  it('passes an ordinary call with sub-invocations', () => {
    const root = callRoot(CALL, [contractFn(TOKEN, 'transfer', [contractFn(randomContract(), 'hook')])]);
    expect(reason(() => checkInvocations(CALL, [root], forbidden))).toBe('accepted');
    expect(innerInvocations(root).map((i) => (i.function.type === 'contractFn' ? i.function.functionName : ''))).toEqual(['transfer', 'hook']);
  });

  it('refuses a forbidden contract at any depth, and as the call itself', () => {
    for (const c of [ACCOUNT, verifier, policy, cfg.contracts.deployer]) {
      const deep = callRoot(CALL, [contractFn(TOKEN, 'transfer', [contractFn(c, 'batch')])]);
      expect(reason(() => checkInvocations(CALL, [deep], forbidden)), c).toBe('forbidden-invocation');
      expect(reason(() => checkInvocations({ ...CALL, contract: c }, [], forbidden)), c).toBe('forbidden-invocation');
    }
  });

  it('refuses creating a contract anywhere in the tree', () => {
    const create: AuthorizedInvocation = {
      function: { type: 'createContract', preimage: { type: 'fromAddress', address: scAddressFromStrKey(ACCOUNT), salt: new Uint8Array(32) }, executable: { type: 'wasm', hash: new Uint8Array(32) } },
      subInvocations: [],
    };
    expect(reason(() => checkInvocations(CALL, [callRoot(CALL, [create])], forbidden))).toBe('forbidden-invocation');
    expect(reason(() => checkInvocations(null, [create], forbidden))).toBe('forbidden-invocation');
  });

  it('refuses a call on something that is not a contract', () => {
    const onAccount: AuthorizedInvocation = { function: { type: 'contractFn', contract: scAddressFromStrKey(FEE), functionName: 'x', args: [] }, subInvocations: [] };
    expect(reason(() => checkInvocations(CALL, [callRoot(CALL, [onAccount])], forbidden))).toBe('forbidden-invocation');
  });
});

describe('readSitePreimage', () => {
  const root = callRoot(CALL, [contractFn(TOKEN, 'transfer')]);
  const NETWORK_ID = new Uint8Array(sha256Bytes(PASSPHRASE));

  /** A preimage as stellar-sdk builds it for signAuthEntry. */
  function preimage(params: { address?: string; withAddress?: boolean; expiry?: number; nonce?: bigint; networkId?: Uint8Array; invocation?: AuthorizedInvocation } = {}): string {
    const entry = sdkEntry(entryFor(params.address ?? ACCOUNT, params.invocation ?? root));
    const wire = entry.toXdrObject() as unknown as { credentials: { address: { address: unknown } }; rootInvocation: unknown };
    const common = { networkId: params.networkId ?? NETWORK_ID, nonce: params.nonce ?? 9n, signatureExpirationLedger: params.expiry ?? 1100, invocation: wire.rootInvocation };
    const value = params.withAddress
      ? { type: 10, sorobanAuthorizationWithAddress: { ...common, address: wire.credentials.address.address } }
      : { type: 9, sorobanAuthorization: common };
    return xdr.HashIdPreimage.fromXdrObject(value as never).toXDR('base64');
  }
  const read = (text: unknown, latestLedger = 1000) => readSitePreimage(text, { networkPassphrase: PASSPHRASE, account: ACCOUNT, latestLedger });

  it('reads the tree, nonce and expiry, and gives SHA-256 of the bytes as the payload', () => {
    for (const withAddress of [false, true]) {
      const text = preimage({ withAddress });
      const p = read(text);
      expect(p.invocation).toEqual(root);
      expect(p.nonce).toBe(9n);
      expect(p.signatureExpirationLedger).toBe(1100);
      expect(p.withAddress).toBe(withAddress);
      expect(base64Encode(p.signaturePayload)).toBe(base64Encode(new Uint8Array(sha256Bytes(base64Decode(text)))));
      // The payload is the one core computes for the same entry: what the account verifies.
      const entry = entryFor(ACCOUNT, root, { v2: withAddress, nonce: 9n, expiry: 1100 });
      expect(p.signaturePayload).toEqual(entrySignaturePayload(networkId(PASSPHRASE), entry));
    }
  });

  it('is what sitePreimageOf gives for an entry, either kind', () => {
    for (const v2 of [false, true]) {
      const entry = entryFor(ACCOUNT, root, { v2, nonce: 9n, expiry: 1100 });
      expect(sitePreimageOf(PASSPHRASE, entry)).toBe(preimage({ withAddress: v2 }));
    }
  });

  it('keeps the site’s expiry within the limit, refuses one past it or nearly past', () => {
    expect(read(preimage({ expiry: 1000 + SITE_ENTRY_MAX_LEDGERS })).signatureExpirationLedger).toBe(1000 + SITE_ENTRY_MAX_LEDGERS);
    expect(reason(() => read(preimage({ expiry: 1000 + SITE_ENTRY_MAX_LEDGERS + 1 })))).toBe('expiry-too-long');
    expect(reason(() => read(preimage({ expiry: 0 })))).toBe('expired');
    expect(reason(() => read(preimage({ expiry: 999 })))).toBe('expired');
    expect(reason(() => read(preimage({ expiry: 1003 })))).toBe('expired');
  });

  it('refuses another network, and another address named in it', () => {
    expect(reason(() => read(preimage({ networkId: new Uint8Array(32) })))).toBe('network-mismatch');
    expect(reason(() => read(preimage({ withAddress: true, address: randomContract() })))).toBe('address-mismatch');
    expect(reason(() => read(preimage({ withAddress: true, address: FEE })))).toBe('address-mismatch');
  });

  it('refuses a whole entry, other preimages and garbage as invalid-xdr', () => {
    expect(reason(() => read(base64Encode(encodeAuthEntry(entryFor(ACCOUNT, root)))))).toBe('invalid-xdr');
    expect(reason(() => read(base64Encode(encodeAuthEntry(entryFor(ACCOUNT, root, { v2: true })))))).toBe('invalid-xdr');
    expect(reason(() => read(base64Encode(new Uint8Array([0, 0, 0, 8, ...new Uint8Array(40)]))))).toBe('invalid-xdr');
    expect(reason(() => read(bare().toXDR()))).toBe('invalid-xdr');
    expect(reason(() => read('%%%'))).toBe('invalid-xdr');
    expect(reason(() => read(undefined))).toBe('invalid-xdr');
    expect(reason(() => read(''))).toBe('invalid-xdr');
    const bytes = base64Decode(preimage());
    expect(reason(() => read(base64Encode(new Uint8Array([...bytes, 0, 0, 0, 0]))))).toBe('invalid-xdr');
    expect(reason(() => read(base64Encode(bytes.slice(0, bytes.length - 4))))).toBe('invalid-xdr');
    for (let i = 0; i < 300; i++) {
      const random = crypto.getRandomValues(new Uint8Array(4 + (i % 90)));
      random.set([0, 0, 0, 9 + (i % 2)]);
      expect(['invalid-xdr', 'network-mismatch']).toContain(reason(() => read(base64Encode(random))));
    }
  });

  it('reads a tree that creates a contract, for the checks to refuse', () => {
    const create: AuthorizedInvocation = {
      function: { type: 'createContract', preimage: { type: 'fromAddress', address: scAddressFromStrKey(ACCOUNT), salt: new Uint8Array(32) }, executable: { type: 'wasm', hash: new Uint8Array(32) } },
      subInvocations: [],
    };
    const p = read(preimage({ invocation: callRoot(CALL, [create]) }));
    expect(reason(() => checkInvocations(null, [p.invocation], new Set()))).toBe('forbidden-invocation');
  });
});

// ------------------------------------------------------------------ recording and completing

function chainSetup() {
  const chain = fakeChain();
  chain.accounts.set(FEE, { balance: 100_000_000n, sequence: 10n });
  const feePayer = softwareFeePayer(FEE, new Uint8Array(fee.rawSecretKey()));
  return { chain, feePayer };
}

describe('recordOpenCall', () => {
  const subs = [contractFn(TOKEN, 'transfer')];

  it('records the account’s entry with its sub-invocations and a nonce of the wallet’s own', async () => {
    const s = chainSetup();
    s.chain.simulate = () => simResult({ auth: [entryFor(ACCOUNT, callRoot(CALL, subs), { nonce: 7n })] });
    const open = await recordOpenCall(s.chain.cfg, { source: FEE, call: CALL, account: ACCOUNT });
    expect(open.entry?.rootInvocation.subInvocations).toEqual(subs);
    expect(open.entry?.credentials.type !== 'sourceAccount' && open.entry?.credentials.nonce).not.toBe(7n);
    expect(open.resourceFee).toBe(50_000n);
  });

  it('takes a call that needs nothing from the account', async () => {
    const s = chainSetup();
    const open = await recordOpenCall(s.chain.cfg, { source: FEE, call: CALL, account: ACCOUNT });
    expect(open.entry).toBeNull();
  });

  it('refuses source-account credentials: the fee account would authorise them', async () => {
    const s = chainSetup();
    s.chain.simulate = () => simResult({ auth: [{ credentials: { type: 'sourceAccount' }, rootInvocation: callRoot(CALL) }] });
    await expect(recordOpenCall(s.chain.cfg, { source: FEE, call: CALL, account: ACCOUNT })).rejects.toBeInstanceOf(ForeignAuthorizationError);
  });

  it('refuses entries for any other address, the fee account’s included', async () => {
    for (const other of [randomContract(), FEE]) {
      const s = chainSetup();
      s.chain.simulate = () => simResult({ auth: [entryFor(other, callRoot(CALL))] });
      await expect(recordOpenCall(s.chain.cfg, { source: FEE, call: CALL, account: ACCOUNT })).rejects.toBeInstanceOf(ForeignAuthorizationError);
    }
    const s = chainSetup();
    s.chain.simulate = () => simResult({ auth: [entryFor(ACCOUNT, callRoot(CALL)), entryFor(randomContract(), callRoot(CALL))] });
    await expect(recordOpenCall(s.chain.cfg, { source: FEE, call: CALL, account: ACCOUNT })).rejects.toBeInstanceOf(ForeignAuthorizationError);
  });

  it('refuses two entries for the account, or one for another call', async () => {
    const s = chainSetup();
    s.chain.simulate = () => simResult({ auth: [entryFor(ACCOUNT, callRoot(CALL)), entryFor(ACCOUNT, callRoot(CALL))] });
    await expect(recordOpenCall(s.chain.cfg, { source: FEE, call: CALL, account: ACCOUNT })).rejects.toBeInstanceOf(AuthorizationMismatchError);
    s.chain.simulate = () => simResult({ auth: [entryFor(ACCOUNT, contractFn(TOKEN, 'transfer'))] });
    await expect(recordOpenCall(s.chain.cfg, { source: FEE, call: CALL, account: ACCOUNT })).rejects.toBeInstanceOf(AuthorizationMismatchError);
  });

  it('leaves the fee to the person, and limits what is signed by what they were shown', async () => {
    const s = chainSetup();
    s.chain.simulate = () => simResult({ resourceFee: 60_000_000n });
    const open = await recordOpenCall(s.chain.cfg, { source: FEE, call: CALL, account: ACCOUNT });
    expect(open.resourceFee).toBe(60_000_000n);
    const sign = (options: { maxFee?: bigint }) => completeFeeOnlyCall(s.chain.cfg, open, { feePayer: s.feePayer, label: 'site', ...options });
    expect((await sign({ maxFee: confirmedFeeLimit(s.chain.cfg, 60_000_000n) })).record.maxFee).toBe('70000000');
    await expect(sign({})).rejects.toBeInstanceOf(FeeTooHighError);
  });

  it('refuses a call the simulation says fails', async () => {
    const s = chainSetup();
    s.chain.simulate = () => ({ latestLedger: 1000, error: 'HostError: Error(Contract, #10)', events: [] });
    await expect(recordOpenCall(s.chain.cfg, { source: FEE, call: CALL, account: ACCOUNT })).rejects.toBeInstanceOf(ContractCallError);
  });
});

describe('a site’s call, signed and checked before it goes out', () => {
  const subs = [contractFn(TOKEN, 'transfer')];
  /** The site's operation, with preconditions as a bare envelope with these bounds has them. */
  const asked = (bounds: Parameters<typeof bare>[0] = {}, call: ContractCall = CALL) => readSiteOperations({ operations: [op(call).toXDR('base64')], preconditions: condOf(bounds) });

  async function signed(timeout = 300, ledgerBounds?: [number, number]) {
    const s = chainSetup();
    s.chain.simulate = (req) => (req.auth.length === 0 ? simResult({ auth: [entryFor(ACCOUNT, callRoot(CALL, subs))] }) : simResult({}));
    const sent = asked({ timeout, ...(ledgerBounds ? { ledgerBounds } : {}) });
    const open = await recordOpenCall(s.chain.cfg, { source: FEE, call: sent.call, account: ACCOUNT });
    // As the authorisation page signs: never past the site's last ledger.
    const unsigned = openCallToSign(s.chain.cfg, open, 3, siteAuthorizationExpiry(sent, 1060));
    expect(unsigned.digest).toHaveLength(32);
    expect(unsigned).toMatchObject({ recordedAt: 1000, nonce: open.entry?.credentials.type === 'address' && open.entry.credentials.nonce });
    // Another rule, another digest; the same nonce.
    expect(openCallToSign(s.chain.cfg, open, 4, unsigned.expiresAt).digest).not.toEqual(unsigned.digest);
    const prepared = await completeContractCall(s.chain.cfg, unsigned, SIGNATURES, {
      feePayer: s.feePayer,
      label: 'site',
      ...(sent.timeBounds ? { timeBounds: sent.timeBounds } : {}),
      ...(sent.ledgerBounds ? { ledgerBounds: sent.ledgerBounds } : {}),
    });
    return { s, sent, prepared };
  }

  it('keeps the call byte for byte and the site’s time bounds, and is signed by the fee account', async () => {
    const { sent, prepared } = await signed();
    expect(() => checkSignedSiteTransaction(prepared.record, sent, FEE, ACCOUNT)).not.toThrow();
    const tx = TransactionBuilder.fromXDR(prepared.record.envelope, PASSPHRASE);
    expect('timeBounds' in tx && tx.timeBounds?.maxTime).toBe(String(sent.timeBounds?.maxTime));
    expect(tx.signatures).toHaveLength(1);
    expect(prepared.record.sequence).toBe('11');
    expect(prepared.record.maxLedger).toBe(1060);
    const entry = decodeAuthEntry(base64Decode(prepared.signedEntries[0] as string));
    expect(entry.rootInvocation.subInvocations).toEqual(subs);
  });

  it('ends no later than the site’s last ledger, and so does the authorisation', async () => {
    const { sent, prepared } = await signed(0, [900, 1030]);
    // The site's bound is exclusive: the transaction may be in 1029 at the latest, the authorisation used in 1029 at the latest.
    expect(recordAuthorizations(prepared.record).map((a) => a.expirationLedger)).toEqual([1029]);
    expect(prepared.record.authExpirationLedger).toBe(1029);
    expect(prepared.record.maxLedger).toBe(1029);
    expect(prepared.record.minLedger).toBe(900);
    expect(() => checkSignedSiteTransaction(prepared.record, sent, FEE, ACCOUNT)).not.toThrow();
  });

  it('notices an authorisation that outlives the site’s last ledger', async () => {
    const s = chainSetup();
    s.chain.simulate = (req) => (req.auth.length === 0 ? simResult({ auth: [entryFor(ACCOUNT, callRoot(CALL, subs))] }) : simResult({}));
    const sent = asked({ ledgerBounds: [900, 1030] });
    const open = await recordOpenCall(s.chain.cfg, { source: FEE, call: sent.call, account: ACCOUNT });
    for (const expiry of [1030, 1060]) {
      const prepared = await completeContractCall(s.chain.cfg, openCallToSign(s.chain.cfg, open, 3, expiry), SIGNATURES, { feePayer: s.feePayer, label: 'site', ...(sent.ledgerBounds ? { ledgerBounds: sent.ledgerBounds } : {}) });
      expect(() => checkSignedSiteTransaction(prepared.record, sent, FEE, ACCOUNT), String(expiry)).toThrow(/outlives/);
    }
  });

  it('notices a changed call, source or bounds', async () => {
    const { sent, prepared } = await signed();
    const other = asked({ timeout: 300 }, { ...CALL, args: [scvAddress(ACCOUNT), scvI128(2n), scvI128(1n)] });
    expect(() => checkSignedSiteTransaction(prepared.record, other, FEE, ACCOUNT)).toThrow(/differs/);
    expect(() => checkSignedSiteTransaction(prepared.record, sent, Keypair.random().publicKey(), ACCOUNT)).toThrow(/source/);
    expect(() => checkSignedSiteTransaction(prepared.record, sent, FEE, randomContract())).toThrow(/another address/);
    expect(() => checkSignedSiteTransaction(prepared.record, { ...sent, timeBounds: { minTime: 0n, maxTime: 5n } }, FEE, ACCOUNT)).toThrow(/time bounds/);
    expect(() => checkSignedSiteTransaction(prepared.record, { ...sent, ledgerBounds: { minLedger: 0, maxLedger: 1010 } }, FEE, ACCOUNT)).toThrow(/ledger bounds/);
  });

  it('checks a call handed over without preconditions', async () => {
    const s = chainSetup();
    const sent = readSiteOperations({ operations: [buildSiteOperation({ call: CALL })] });
    const open = await recordOpenCall(s.chain.cfg, { source: FEE, call: sent.call, account: ACCOUNT });
    const prepared = await completeFeeOnlyCall(s.chain.cfg, open, { feePayer: s.feePayer, label: 'site' });
    expect(() => checkSignedSiteTransaction(prepared.record, sent, FEE, ACCOUNT)).not.toThrow();
    const other = readSiteOperations({ operations: [buildSiteOperation({ call: { ...CALL, fn: 'withdraw' } })] });
    expect(() => checkSignedSiteTransaction(prepared.record, other, FEE, ACCOUNT)).toThrow(/differs/);
  });

  it('assembles a call that only needs the fee', async () => {
    const s = chainSetup();
    const sent = asked({ timeout: 300 });
    const open = await recordOpenCall(s.chain.cfg, { source: FEE, call: sent.call, account: ACCOUNT });
    expect(() => openCallToSign(s.chain.cfg, open, 0, 1060)).toThrow();
    const prepared = await completeFeeOnlyCall(s.chain.cfg, open, { feePayer: s.feePayer, label: 'site', ...(sent.timeBounds ? { timeBounds: sent.timeBounds } : {}) });
    expect(prepared.record.authExpirationLedger).toBeNull();
    expect(prepared.record.maxLedger).toBe(1060);
    expect(() => checkSignedSiteTransaction(prepared.record, sent, FEE, ACCOUNT)).not.toThrow();
    // Enforced: a call that needs the account by now fails, nothing is signed.
    s.chain.simulate = (req) => (req.authMode === 'enforce' ? { latestLedger: 1000, error: 'HostError: Error(Auth, InvalidAction)', events: [] } : simResult({}));
    await expect(completeFeeOnlyCall(s.chain.cfg, open, { feePayer: s.feePayer, label: 'site' })).rejects.toBeInstanceOf(ContractCallError);
  });
});

describe('what a site is handed for submitOperations', () => {
  const subs = [contractFn(TOKEN, 'transfer')];
  const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

  async function signedCall(ledgerBounds?: [number, number]) {
    const s = chainSetup();
    s.chain.simulate = (req) => (req.auth.length === 0 ? simResult({ auth: [entryFor(ACCOUNT, callRoot(CALL, subs))] }) : simResult({}));
    const sent = readSiteOperations({ operations: [buildSiteOperation({ call: CALL })], ...(ledgerBounds ? { preconditions: preconditionsOf(ledgerBounds) } : {}) });
    const open = await recordOpenCall(s.chain.cfg, { source: FEE, call: sent.call, account: ACCOUNT });
    const unsigned = openCallToSign(s.chain.cfg, open, 3, siteAuthorizationExpiry(sent, 1060));
    const prepared = await completeContractCall(s.chain.cfg, unsigned, SIGNATURES, { feePayer: s.feePayer, label: 'site', ...(sent.ledgerBounds ? { ledgerBounds: sent.ledgerBounds } : {}) });
    checkSignedSiteTransaction(prepared.record, sent, FEE, ACCOUNT);
    return { s, open, prepared };
  }
  const preconditionsOf = (ledgerBounds: [number, number]) => condOf({ ledgerBounds });

  /** As the authorisation page signs it: the latest ledger known (the fake chain's 1000), and testnet's least lifetime of a temporary entry. */
  const NONCE = { signedAt: 1000, nonceLedgers: 720 };

  /**
   * The bytes a site looks for in an envelope, made from the hand-over alone as the SDK makes them: the
   * nonce key's `ScAddress` (bytes 4 to 40) and nonce (bytes 44 to 52), then the expiration ledger.
   */
  const patternOf = (a: { nonceKey: string; expirationLedger: number }) => {
    const key = base64Decode(a.nonceKey);
    const expiry = new Uint8Array(4);
    new DataView(expiry.buffer).setUint32(0, a.expirationLedger);
    return hex(key.slice(4, 40)) + hex(key.slice(44, 52)) + hex(expiry);
  };

  it('tells where to find the outcome, never the envelope', async () => {
    const { prepared } = await signedCall();
    const r = prepared.record;
    const handed = operationsHandOver(r, ACCOUNT, NONCE);
    expect(Object.keys(handed).sort()).toEqual(['authorization', 'firstLedger', 'hashes', 'maxLedger', 'txHash']);
    expect(handed).toMatchObject({ txHash: r.hash, hashes: [r.hash], firstLedger: 1000, maxLedger: 1060 });
    expect(JSON.stringify(handed)).not.toContain(r.envelope);
    expect(JSON.stringify(handed)).not.toContain(prepared.signedEntries[0]);
    // A rebuilt envelope's: its own hash first, then the ones it replaced.
    expect(operationsHandOver({ ...r, hash: 'cd'.repeat(32), supersedes: ['ab'.repeat(32), r.hash] }, ACCOUNT, NONCE).hashes).toEqual(['cd'.repeat(32), 'ab'.repeat(32), r.hash]);
  });

  it('hands over the account’s authorisation: its nonce entry, its expiry, and until when an absent entry is conclusive; nothing else', async () => {
    const { open, prepared } = await signedCall();
    const c = open.entry?.credentials;
    if (c === undefined || c.type === 'sourceAccount') throw new Error('no entry');
    const a = operationsHandOver(prepared.record, ACCOUNT, { signedAt: 990, nonceLedgers: 17_280 }).authorization;
    expect(a).toEqual({ nonceKey: nonceLedgerKey(ACCOUNT, c.nonce), expirationLedger: 1060, conclusiveUntilLedger: 990 + 17_280 - 1 });
    // The nonce entry's key: ContractData of the account, LedgerKeyNonce(nonce), temporary.
    const key = xdr.LedgerKey.fromXDR(a?.nonceKey as string, 'base64').toXdrObject() as unknown as { type: number; contractData: { contract: { type: number; contractId: Uint8Array }; key: { type: number; nonceKey: { nonce: bigint } }; durability: number } };
    expect(key.type).toBe(6);
    expect(scAddressFromStrKey(ACCOUNT)).toEqual({ type: 'contract', contractId: new Uint8Array(key.contractData.contract.contractId) });
    expect(key.contractData.key.type).toBe(21);
    expect(BigInt(key.contractData.key.nonceKey.nonce)).toBe(c.nonce);
    expect(key.contractData.durability).toBe(0);
    // What a site makes of it is in the signed envelope, byte for byte, once.
    const envelope = hex(base64Decode(prepared.record.envelope));
    const pattern = patternOf(a as { nonceKey: string; expirationLedger: number });
    expect(pattern).toHaveLength(96);
    expect(envelope.indexOf(pattern) % 2).toBe(0);
    expect(envelope.split(pattern)).toHaveLength(2);
  });

  it('hands over the same authorisation for a rebuilt envelope', async () => {
    const { s, prepared } = await signedCall();
    let n = 0;
    s.chain.send = () => (n++ === 0 ? { status: 'ERROR', hash: '00', latestLedger: 1000, errorResultXdr: refusal('txInsufficientFee') } : { status: 'PENDING', hash: '00', latestLedger: 1000 });
    s.chain.feeStats = () => ({ sorobanInclusionFee: { p50: '500', p70: '500', p90: '500' }, inclusionFee: { p50: '500', p70: '500', p90: '500' }, latestLedger: 1000 });
    const handed = [operationsHandOver(prepared.record, ACCOUNT, NONCE)];
    const out = await sendRecord(s.chain.cfg, prepared.record, { feePayer: s.feePayer, pollIntervalMs: 1, onRecord: (r) => void handed.push(operationsHandOver(r, ACCOUNT, NONCE)) });
    expect(out.status).toBe('accepted');
    expect(handed).toHaveLength(2);
    expect(handed[1]?.txHash).not.toBe(handed[0]?.txHash);
    expect(handed[1]?.authorization).toEqual(handed[0]?.authorization);
    expect(handed[1]?.authorization?.conclusiveUntilLedger).toBe(1000 + 720 - 1);
    expect(hex(base64Decode(out.record.envelope))).toContain(patternOf(handed[1]?.authorization as { nonceKey: string; expirationLedger: number }));
  });

  it('gives the expiry the site’s ledger bound allows', async () => {
    const { prepared } = await signedCall([0, 1030]);
    const handed = operationsHandOver(prepared.record, ACCOUNT, NONCE);
    expect(handed.maxLedger).toBe(1029);
    expect(handed.authorization?.expirationLedger).toBe(1029);
    expect(hex(base64Decode(prepared.record.envelope))).toContain(patternOf(handed.authorization as { nonceKey: string; expirationLedger: number }));
  });

  it('hands no authorisation over for a call that needs only the fee', async () => {
    const s = chainSetup();
    const sent = readSiteOperations({ operations: [buildSiteOperation({ call: CALL })] });
    const open = await recordOpenCall(s.chain.cfg, { source: FEE, call: sent.call, account: ACCOUNT });
    const prepared = await completeFeeOnlyCall(s.chain.cfg, open, { feePayer: s.feePayer, label: 'site' });
    const handed = operationsHandOver(prepared.record, ACCOUNT, null);
    expect(handed).toEqual({ txHash: prepared.record.hash, hashes: [prepared.record.hash], firstLedger: 1000, maxLedger: 1060 });
    expect('authorization' in handed).toBe(false);
  });

  it('refuses to hand over without when it was signed and how long a nonce entry stays, or for another address', async () => {
    const { prepared } = await signedCall();
    expect(() => operationsHandOver(prepared.record, ACCOUNT, null)).toThrow();
    expect(() => operationsHandOver(prepared.record, randomContract(), NONCE)).toThrow();
  });
});

describe('sendRecord', () => {
  async function sentRecord() {
    const s = chainSetup();
    const open = await recordOpenCall(s.chain.cfg, { source: FEE, call: CALL, account: ACCOUNT });
    const prepared = await completeFeeOnlyCall(s.chain.cfg, open, { feePayer: s.feePayer, label: 'site' });
    return { s, record: prepared.record };
  }

  it('returns once the network takes it', async () => {
    const { s, record } = await sentRecord();
    const out = await sendRecord(s.chain.cfg, record, { feePayer: s.feePayer, pollIntervalMs: 1 });
    expect(out.status).toBe('accepted');
    expect(s.chain.sent).toEqual([record.envelope]);
  });

  it('rebuilds on a taken sequence number and tells of every new envelope first', async () => {
    const { s, record } = await sentRecord();
    let n = 0;
    s.chain.send = () => (n++ === 0 ? { status: 'ERROR', hash: '00', latestLedger: 1000, errorResultXdr: refusal('txBadSeq') } : { status: 'PENDING', hash: '00', latestLedger: 1000 });
    s.chain.accounts.get(FEE)!.sequence = 11n;
    const seen: string[] = [];
    const out = await sendRecord(s.chain.cfg, record, { feePayer: s.feePayer, pollIntervalMs: 1, onRecord: (r) => void seen.push(r.hash) });
    expect(out.status).toBe('accepted');
    expect(out.record.sequence).toBe('12');
    expect(seen).toEqual([out.record.hash]);
    expect(out.record.supersedes).toEqual([record.hash]);
  });

  it('gives the network’s refusal', async () => {
    const { s, record } = await sentRecord();
    s.chain.send = () => ({ status: 'ERROR', hash: '00', latestLedger: 1000, errorResultXdr: refusal('txInsufficientFee') });
    s.chain.feeStats = () => ({ sorobanInclusionFee: { p50: '100', p70: '100', p90: '100' }, inclusionFee: { p50: '100', p70: '100', p90: '100' }, latestLedger: 1000 });
    const out = await sendRecord(s.chain.cfg, record, { feePayer: s.feePayer, pollIntervalMs: 1 });
    // Raised three times, then refused.
    expect(out.status).toBe('refused');
    expect(out.status === 'refused' && out.codes[0]).toBe('txInsufficientFee');
    expect(s.chain.sent).toHaveLength(4);
  });

  it('never rebuilds after a send without a clear answer', async () => {
    const { s, record } = await sentRecord();
    let n = 0;
    s.chain.before = (method) => {
      if (method === 'sendTransaction' && n++ === 0) throw new TypeError('fetch failed');
    };
    s.chain.send = () => ({ status: 'ERROR', hash: '00', latestLedger: 1000, errorResultXdr: refusal('txBadSeq') });
    const out = await sendRecord(s.chain.cfg, record, { feePayer: s.feePayer, pollIntervalMs: 1 });
    expect(out.status).toBe('no-answer');
    expect(out.record).toBe(record);
  });

  it('never calls a refusal final after a send without a clear answer: that send may have been applied', async () => {
    const { s, record } = await sentRecord();
    let n = 0;
    s.chain.before = (method) => {
      if (method === 'sendTransaction' && n++ === 0) throw new TypeError('fetch failed');
    };
    // txTooLate (-3): the first envelope may be on the ledger already, past its bounds by now.
    const tooLate = new Uint8Array(16);
    new DataView(tooLate.buffer).setInt32(8, -3);
    s.chain.send = () => ({ status: 'ERROR', hash: '00', latestLedger: 1000, errorResultXdr: base64Encode(tooLate) });
    const out = await sendRecord(s.chain.cfg, record, { feePayer: s.feePayer, pollIntervalMs: 1 });
    expect(out.status).toBe('no-answer');
  });

  it('takes a status it does not know for no clear answer, never for a refusal', async () => {
    const { s, record } = await sentRecord();
    let n = 0;
    s.chain.send = () => (n++ === 0 ? { status: 'QUEUED', hash: '00', latestLedger: 1000 } : { status: 'ERROR', hash: '00', latestLedger: 1000, errorResultXdr: refusal('txBadSeq') });
    const out = await sendRecord(s.chain.cfg, record, { feePayer: s.feePayer, pollIntervalMs: 1 });
    expect(out.status).toBe('no-answer');
    expect(out.record).toBe(record);
    // Then taken: taken.
    const again = await sentRecord();
    let m = 0;
    again.s.chain.send = () => (m++ === 0 ? { status: 'QUEUED', hash: '00', latestLedger: 1000 } : { status: 'DUPLICATE', hash: '00', latestLedger: 1000 });
    expect((await sendRecord(again.s.chain.cfg, again.record, { feePayer: again.s.feePayer, pollIntervalMs: 1 })).status).toBe('accepted');
    // Only that, until the deadline: no clear answer.
    const only = await sentRecord();
    only.s.chain.send = () => ({ status: 'QUEUED', hash: '00', latestLedger: 1000 });
    expect((await sendRecord(only.s.chain.cfg, only.record, { feePayer: only.s.feePayer, pollIntervalMs: 1, maxWaitMs: 30 })).status).toBe('no-answer');
  });

  it('gives any other refusal when every send had a clear answer', async () => {
    const { s, record } = await sentRecord();
    const tooLate = new Uint8Array(16);
    new DataView(tooLate.buffer).setInt32(8, -3);
    s.chain.send = () => ({ status: 'ERROR', hash: '00', latestLedger: 1000, errorResultXdr: base64Encode(tooLate) });
    const out = await sendRecord(s.chain.cfg, record, { feePayer: s.feePayer, pollIntervalMs: 1 });
    expect(out).toMatchObject({ status: 'refused', codes: ['txTooLate'] });
  });
});

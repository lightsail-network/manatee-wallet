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
  ForeignAuthorizationError,
  SITE_ENTRY_MAX_LEDGERS,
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
  openCallToSign,
  readSitePreimage,
  buildSiteTransaction,
  sitePreimageOf,
  readSiteTransaction,
  recordOpenCall,
  sendRecord,
  softwareFeePayer,
  toSdkScVal,
} from '../../src/index.ts';
import { createHash } from 'node:crypto';
import { PASSPHRASE, fakeChain, randomContract, refusal, simResult, sorobanData } from './fake-chain.ts';

const fee = Keypair.random();
const FEE = fee.publicKey();
const ACCOUNT = randomContract();
const VAULT = randomContract();
const TOKEN = randomContract();

const CALL: ContractCall = { contract: VAULT, fn: 'deposit', args: [scvAddress(ACCOUNT), scvI128(1_000_000_000n), scvI128(990_000_000n)] };

function op(call: ContractCall = CALL, auth: xdr.SorobanAuthorizationEntry[] = []) {
  return Operation.invokeContractFunction({ contract: call.contract, function: call.fn, args: call.args.map(toSdkScVal), auth });
}

/** A bare envelope as a site would build it: the fee account as source, sequence 0, nothing simulated. */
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

describe('readSiteTransaction', () => {
  it('keeps the call of a bare envelope and nothing the site filled in', () => {
    const read = readSiteTransaction(bare().toXDR(), FEE);
    expect(read.call.contract).toBe(VAULT);
    expect(read.call.fn).toBe('deposit');
    expect(read.call.args).toEqual(CALL.args);
    expect(read.timeBounds).toEqual({ minTime: 0n, maxTime: 0n });
    expect(read.ledgerBounds).toBeNull();
    // The host function bytes, exactly as sent.
    const sent = bare().operations[0] as unknown as { func: xdr.HostFunction };
    expect(base64Encode(read.hostFunction)).toBe(sent.func.toXDR('base64'));
  });

  it('reads back what buildSiteTransaction builds', () => {
    const text = buildSiteTransaction(PASSPHRASE, { source: FEE, call: CALL, timeoutSeconds: 300 });
    expect(readSiteTransaction(text, FEE).call).toEqual(CALL);
  });

  it('keeps time and ledger bounds', () => {
    const read = readSiteTransaction(bare({ timeout: 300, ledgerBounds: [10, 2000] }).toXDR(), FEE);
    expect(read.timeBounds?.maxTime).toBeGreaterThan(0n);
    expect(read.ledgerBounds).toEqual({ minLedger: 10, maxLedger: 2000 });
  });

  it('ignores unsigned entries the site recorded', () => {
    const entry = sdkEntry(entryFor(ACCOUNT, callRoot(CALL)));
    expect(reason(() => readSiteTransaction(bare({ ops: [op(CALL, [entry])] }).toXDR(), FEE))).toBe('accepted');
  });

  it('takes a fully prepared transaction as well: sequence number, fee, resources and unsigned entries are only ignored', () => {
    const entry = sdkEntry(entryFor(ACCOUNT, callRoot(CALL), { nonce: 99n, expiry: 1050 }));
    const full = new TransactionBuilder(new Account(FEE, '41'), { fee: '123456', networkPassphrase: PASSPHRASE })
      .addOperation(op(CALL, [entry]))
      .setSorobanData(sorobanData(80_000n))
      .setTimeout(300)
      .build();
    const read = readSiteTransaction(full.toXDR(), FEE);
    expect(read.call.args).toEqual(CALL.args);
    expect(read.timeBounds?.maxTime).toBeGreaterThan(0n);
    expect(read.hostFunction).toEqual(readSiteTransaction(bare().toXDR(), FEE).hostFunction);
  });

  it('answers another source with unsupported-source', () => {
    expect(reason(() => readSiteTransaction(bare({ source: Keypair.random().publicKey() }).toXDR(), FEE))).toBe('unsupported-source');
  });

  it('refuses a muxed source, even of the fee account', () => {
    const muxed = new TransactionBuilder(new Account(FEE, '-1'), { fee: '100', networkPassphrase: PASSPHRASE }).addOperation(op()).setTimeout(0).build();
    const env = xdr.TransactionEnvelope.fromXDR(muxed.toXDR(), 'base64');
    const wire = env.toXdrObject() as unknown as { v1: { tx: { sourceAccount: unknown } } };
    wire.v1.tx.sourceAccount = { type: 256, med25519: { id: 7n, ed25519: fee.rawPublicKey() } };
    const text = xdr.TransactionEnvelope.fromXdrObject(wire as never).toXDR('base64');
    expect(reason(() => readSiteTransaction(text, FEE))).toBe('invalid-transaction');
  });

  it('refuses a fee bump, a signed envelope, a memo, two operations, a payment, an operation source', () => {
    const inner = bare();
    inner.sign(fee);
    expect(reason(() => readSiteTransaction(inner.toXDR(), FEE))).toBe('invalid-transaction');
    const bump = TransactionBuilder.buildFeeBumpTransaction(fee, '200', inner, PASSPHRASE);
    expect(reason(() => readSiteTransaction(bump.toXDR(), FEE))).toBe('invalid-transaction');
    // The SDK will not build a contract call with a memo; a site could still send one.
    const wire = xdr.TransactionEnvelope.fromXDR(bare().toXDR(), 'base64').toXdrObject() as unknown as { v1: { tx: { memo: unknown } } };
    wire.v1.tx.memo = xdr.Memo.fromXDR(Memo.text('hi').toXDRObject().toXDR()).toXdrObject();
    expect(reason(() => readSiteTransaction(xdr.TransactionEnvelope.fromXdrObject(wire as never).toXDR('base64'), FEE))).toBe('invalid-transaction');
    expect(reason(() => readSiteTransaction(bare({ ops: [op(), op()] }).toXDR(), FEE))).toBe('invalid-transaction');
    const pay = Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '1' });
    expect(reason(() => readSiteTransaction(bare({ ops: [pay] }).toXDR(), FEE))).toBe('invalid-transaction');
    expect(reason(() => readSiteTransaction(bare({ ops: [op(), pay] }).toXDR(), FEE))).toBe('invalid-transaction');
    const withSource = Operation.invokeContractFunction({ contract: VAULT, function: 'deposit', args: [], source: FEE });
    expect(reason(() => readSiteTransaction(bare({ ops: [withSource] }).toXDR(), FEE))).toBe('invalid-transaction');
  });

  it('refuses creating a contract and uploading code', () => {
    const upload = Operation.uploadContractWasm({ wasm: new Uint8Array([0, 97, 115, 109]) as never });
    expect(reason(() => readSiteTransaction(bare({ ops: [upload] }).toXDR(), FEE))).toBe('invalid-transaction');
    const create = Operation.createCustomContract({ address: { toScAddress: () => xdr.ScAddress.fromXDR(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, ...fee.rawPublicKey()])) } as never, wasmHash: new Uint8Array(32) as never, salt: new Uint8Array(32) as never });
    expect(reason(() => readSiteTransaction(bare({ ops: [create] }).toXDR(), FEE))).toBe('invalid-transaction');
  });

  it('refuses preconditions beyond time and ledger bounds', () => {
    expect(reason(() => readSiteTransaction(bare({ minSeq: true }).toXDR(), FEE))).toBe('invalid-transaction');
    const b = new TransactionBuilder(new Account(FEE, '-1'), { fee: '100', networkPassphrase: PASSPHRASE }).addOperation(op()).setTimeout(0);
    b.setExtraSigners([Keypair.random().publicKey()]);
    expect(reason(() => readSiteTransaction(b.build().toXDR(), FEE))).toBe('invalid-transaction');
  });

  it('refuses an entry already signed by anyone, and credentials with delegates', () => {
    const signed = sdkEntry(entryFor(randomContract(), callRoot(CALL), { signature: scvVec([scvBytes(new Uint8Array(64))]) }));
    expect(reason(() => readSiteTransaction(bare({ ops: [op(CALL, [signed])] }).toXDR(), FEE))).toBe('foreign-authorization');
    const own = sdkEntry(entryFor(ACCOUNT, callRoot(CALL), { signature: scvVec([]) }));
    expect(reason(() => readSiteTransaction(bare({ ops: [op(CALL, [own])] }).toXDR(), FEE))).toBe('foreign-authorization');
  });

  it('refuses what is not XDR, too large, or has bytes after the envelope', () => {
    expect(reason(() => readSiteTransaction('', FEE))).toBe('invalid-xdr');
    expect(reason(() => readSiteTransaction(42, FEE))).toBe('invalid-xdr');
    expect(reason(() => readSiteTransaction(null, FEE))).toBe('invalid-xdr');
    expect(reason(() => readSiteTransaction('not base64 at all!', FEE))).toBe('invalid-xdr');
    expect(reason(() => readSiteTransaction('AAAA', FEE))).toBe('invalid-xdr');
    expect(reason(() => readSiteTransaction('A'.repeat(SITE_XDR_LIMIT + 4), FEE))).toBe('invalid-xdr');
    const bytes = base64Decode(bare().toXDR());
    expect(reason(() => readSiteTransaction(base64Encode(new Uint8Array([...bytes, 0, 0, 0, 0])), FEE))).toBe('invalid-xdr');
    // An entry (not a transaction) given where a transaction is expected.
    expect(reason(() => readSiteTransaction(base64Encode(encodeAuthEntry(entryFor(ACCOUNT, callRoot(CALL)))), FEE))).toBe('invalid-xdr');
  });

  it('survives random bytes', () => {
    for (let i = 0; i < 300; i++) {
      const bytes = crypto.getRandomValues(new Uint8Array(1 + (i % 120)));
      const r = reason(() => readSiteTransaction(base64Encode(bytes), FEE));
      expect(['invalid-xdr', 'invalid-transaction', 'unsupported-source']).toContain(r);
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

  it('reads a huge maxTime from a real envelope and refuses it', () => {
    const wire = xdr.TransactionEnvelope.fromXDR(bare({ timeout: 300 }).toXDR(), 'base64').toXdrObject() as unknown as { v1: { tx: { cond: { type: number; timeBounds: { minTime: bigint; maxTime: bigint } } } } };
    wire.v1.tx.cond = { type: 1, timeBounds: { minTime: 0n, maxTime: 2n ** 63n } };
    const read = readSiteTransaction(xdr.TransactionEnvelope.fromXdrObject(wire as never).toXDR('base64'), FEE);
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

const SIGNATURES = [{ signer: { type: 'External' as const, verifier: randomContract(), keyData: new Uint8Array(33) }, sigData: new Uint8Array(64) }];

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

  it('refuses a fee over the limit, and a call the simulation says fails', async () => {
    const s = chainSetup();
    s.chain.simulate = () => simResult({ resourceFee: 20_000_000n });
    await expect(recordOpenCall(s.chain.cfg, { source: FEE, call: CALL, account: ACCOUNT })).rejects.toBeInstanceOf(FeeTooHighError);
    s.chain.simulate = () => ({ latestLedger: 1000, error: 'HostError: Error(Contract, #10)', events: [] });
    await expect(recordOpenCall(s.chain.cfg, { source: FEE, call: CALL, account: ACCOUNT })).rejects.toBeInstanceOf(ContractCallError);
  });
});

describe('a site’s call, signed and checked before it goes back', () => {
  const subs = [contractFn(TOKEN, 'transfer')];

  async function signed(timeout = 300, ledgerBounds?: [number, number]) {
    const s = chainSetup();
    s.chain.simulate = (req) => (req.auth.length === 0 ? simResult({ auth: [entryFor(ACCOUNT, callRoot(CALL, subs))] }) : simResult({}));
    const sent = readSiteTransaction(bare({ timeout, ...(ledgerBounds ? { ledgerBounds } : {}) }).toXDR(), FEE);
    const open = await recordOpenCall(s.chain.cfg, { source: FEE, call: sent.call, account: ACCOUNT });
    const unsigned = openCallToSign(s.chain.cfg, open, 3, 1060);
    expect(unsigned.digest).toHaveLength(32);
    // Another rule, another digest; the same nonce.
    expect(openCallToSign(s.chain.cfg, open, 4, 1060).digest).not.toEqual(unsigned.digest);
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

  it('ends no later than the site’s last ledger', async () => {
    const { sent, prepared } = await signed(0, [900, 1030]);
    expect(prepared.record.maxLedger).toBe(1030);
    expect(prepared.record.minLedger).toBe(900);
    expect(() => checkSignedSiteTransaction(prepared.record, sent, FEE, ACCOUNT)).not.toThrow();
  });

  it('notices a changed call, source or bounds', async () => {
    const { sent, prepared } = await signed();
    const other = readSiteTransaction(bare({ ops: [op({ ...CALL, args: [scvAddress(ACCOUNT), scvI128(2n), scvI128(1n)] })] }).toXDR(), FEE);
    expect(() => checkSignedSiteTransaction(prepared.record, other, FEE, ACCOUNT)).toThrow(/differs/);
    expect(() => checkSignedSiteTransaction(prepared.record, sent, Keypair.random().publicKey(), ACCOUNT)).toThrow(/source/);
    expect(() => checkSignedSiteTransaction(prepared.record, sent, FEE, randomContract())).toThrow(/another address/);
    expect(() => checkSignedSiteTransaction(prepared.record, { ...sent, timeBounds: { minTime: 0n, maxTime: 5n } }, FEE, ACCOUNT)).toThrow(/time bounds/);
    expect(() => checkSignedSiteTransaction(prepared.record, { ...sent, ledgerBounds: { minLedger: 0, maxLedger: 1010 } }, FEE, ACCOUNT)).toThrow(/ledger bounds/);
  });

  it('assembles a call that only needs the fee', async () => {
    const s = chainSetup();
    const sent = readSiteTransaction(bare({ timeout: 300 }).toXDR(), FEE);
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

  it('gives any other refusal when every send had a clear answer', async () => {
    const { s, record } = await sentRecord();
    const tooLate = new Uint8Array(16);
    new DataView(tooLate.buffer).setInt32(8, -3);
    s.chain.send = () => ({ status: 'ERROR', hash: '00', latestLedger: 1000, errorResultXdr: base64Encode(tooLate) });
    const out = await sendRecord(s.chain.cfg, record, { feePayer: s.feePayer, pollIntervalMs: 1 });
    expect(out).toMatchObject({ status: 'refused', codes: ['txTooLate'] });
  });
});

/**
 * Submitting and checking a record against an RPC that forgets old
 * transactions, lags, or drops the connection now and then.
 */
import { describe, expect, it } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk/base';
import { type AuthEntry, base64Decode, decodeAuthEntry, scAddressFromStrKey, scvVoid } from '@manatee/core';
import {
  NetworkError,
  type TxRecord,
  batchCall,
  checkRecord,
  externalFeePayer,
  paymentOp,
  prepareClassic,
  prepareContractCall,
  softwareFeePayer,
  submitRecord,
} from '../../src/index.ts';
import { fakeChain, randomContract, refusal, simResult } from './fake-chain.ts';

const XLM = 10_000_000n;

function setup() {
  const chain = fakeChain();
  const fee = Keypair.random();
  chain.accounts.set(fee.publicKey(), { balance: 100n * XLM, sequence: 10n });
  const feePayer = softwareFeePayer(fee.publicKey(), new Uint8Array(fee.rawSecretKey()));
  return { chain, feePayer, fee: fee.publicKey() };
}

const classic = (s: ReturnType<typeof setup>) =>
  prepareClassic(s.chain.cfg, { feePayer: s.feePayer, operations: [paymentOp(Keypair.random().publicKey(), XLM)], label: 'pay' });

/** A record whose authorisation an account signed (its nonce protects a rebuild). */
const withAuthorisation = (r: TxRecord): TxRecord => ({ ...r, authExpirationLedger: r.maxLedger });

describe('checkRecord', () => {
  it('says expired only while the RPC still keeps every ledger the transaction could be in', async () => {
    const s = setup();
    const record = await classic(s); // built at 1000, bounds end at 1060
    expect(record.firstLedger).toBe(1000);
    s.chain.latest = 2000;
    s.chain.oldest = 1001;
    expect((await checkRecord(s.chain.cfg, record)).status).toBe('no-answer');
    s.chain.oldest = 1000;
    expect((await checkRecord(s.chain.cfg, record)).status).toBe('expired');
  });

  it('knows the last ledger the bounds allow is the one before maxLedger', async () => {
    const s = setup();
    const record = await classic(s);
    s.chain.latest = record.maxLedger - 2;
    expect((await checkRecord(s.chain.cfg, record)).status).toBe('pending');
    s.chain.latest = record.maxLedger - 1;
    expect((await checkRecord(s.chain.cfg, record)).status).toBe('expired');
  });

  it('treats an answer without its ledgers as network trouble', async () => {
    const s = setup();
    const record = await classic(s);
    s.chain.getTransaction = () => ({ status: 'NOT_FOUND', latestLedger: 2000 });
    await expect(checkRecord(s.chain.cfg, record)).rejects.toBeInstanceOf(NetworkError);
  });
});

describe('a taken sequence number', () => {
  const badSeq = (s: ReturnType<typeof setup>) => {
    s.chain.send = () => ({ status: 'ERROR', hash: '00', latestLedger: s.chain.latest, errorResultXdr: refusal('txBadSeq') });
    // Someone used the sequence number: the account moved on.
    s.chain.accounts.get(s.fee)!.sequence = 11n;
  };

  it('never rebuilds a transaction without the account authorisation: it may be this one, not visible yet', async () => {
    const s = setup();
    const record = await classic(s);
    badSeq(s);
    const { outcome, record: last } = await submitRecord(s.chain.cfg, record, { feePayer: s.feePayer, pollIntervalMs: 1, maxWaitMs: 200 });
    expect(outcome.status).toBe('no-answer');
    expect(last.hash).toBe(record.hash);
    expect(s.chain.sent).toHaveLength(1);
  });

  it('rebuilds a call the account authorised while its nonce is unused (it takes effect once at most)', async () => {
    const s = setup();
    const { record } = await authorisedCall(s);
    badSeq(s);
    let rebuilt: TxRecord | null = null;
    await submitRecord(s.chain.cfg, record, { feePayer: s.feePayer, pollIntervalMs: 1, maxWaitMs: 200, onRecord: (r) => void (rebuilt ??= r) });
    expect(rebuilt).not.toBeNull();
    expect(rebuilt!.sequence).toBe('12');
  });

  it('leaves an envelope that is signed elsewhere alone', async () => {
    const s = setup();
    const record = withAuthorisation(await classic(s));
    badSeq(s);
    const { record: last } = await submitRecord(s.chain.cfg, record, { feePayer: externalFeePayer(s.fee), pollIntervalMs: 1, maxWaitMs: 200 });
    expect(last.envelope).toBe(record.envelope);
  });
});

describe('waiting', () => {
  it('rides out network trouble while polling', async () => {
    const s = setup();
    s.chain.simulate = () => simResult({});
    const prepared = await prepareContractCall(s.chain.cfg, { feePayer: s.feePayer, call: { contract: randomContract(), fn: 'f', args: [] }, label: 't' });
    let polls = 0;
    s.chain.before = (method) => {
      if (method === 'getTransaction' && ++polls % 2 === 0 && polls < 8) throw new TypeError('fetch failed');
    };
    s.chain.getTransaction = () =>
      polls >= 8 ? { status: 'SUCCESS', latestLedger: s.chain.latest, oldestLedger: 1, ledger: 1001 } : { status: 'NOT_FOUND', latestLedger: s.chain.latest, oldestLedger: 1 };
    const { outcome } = await submitRecord(s.chain.cfg, prepared.record, { feePayer: s.feePayer, pollIntervalMs: 1, maxWaitMs: 5000 });
    expect(outcome.status).toBe('confirmed');
  });
});

/** A real call the account authorised, and the nonce its signed entry carries (the wallet's own). */
async function authorisedCall(s: ReturnType<typeof setup>) {
  const account = randomContract();
  const call = batchCall(account, [], 0);
  const entry: AuthEntry = {
    credentials: { type: 'address', address: scAddressFromStrKey(account), nonce: 77n, signatureExpirationLedger: 0, signature: scvVoid },
    rootInvocation: { function: { type: 'contractFn', contract: scAddressFromStrKey(account), functionName: call.fn, args: call.args }, subInvocations: [] },
  };
  s.chain.simulate = (req) => (req.auth.length === 0 ? simResult({ auth: [entry] }) : simResult({}));
  const prepared = await prepareContractCall(s.chain.cfg, {
    feePayer: s.feePayer,
    call,
    authorization: { account, ruleId: 0, sign: async () => [{ signer: { type: 'External', verifier: randomContract(), keyData: new Uint8Array(33) }, sigData: new Uint8Array(64) }] },
    label: 'pay',
  });
  const c = decodeAuthEntry(base64Decode(prepared.signedEntries[0]!)).credentials;
  return { account, record: prepared.record, nonce: c.type === 'sourceAccount' ? -1n : c.nonce };
}

describe('a transaction that landed while the RPC lagged', () => {
  it('is not rebuilt once its authorisation nonce is used: the original is waited for', async () => {
    const s = setup();
    const { account, record, nonce } = await authorisedCall(s);
    s.chain.send = () => ({ status: 'ERROR', hash: '00', latestLedger: s.chain.latest, errorResultXdr: refusal('txBadSeq') });
    s.chain.accounts.get(s.fee)!.sequence = 11n;
    s.chain.usedNonces.add(`${account}:${nonce}`);
    let rebuilt = false;
    const { outcome, record: last } = await submitRecord(s.chain.cfg, record, { feePayer: s.feePayer, pollIntervalMs: 1, maxWaitMs: 200, onRecord: () => void (rebuilt = true) });
    expect(rebuilt).toBe(false);
    expect(last.hash).toBe(record.hash);
    expect(outcome.status).toBe('no-answer');
  });

  it('keeps every earlier hash across sequence rebuilds, and a confirmed one wins over a failed one', async () => {
    const s = setup();
    const { record } = await authorisedCall(s);
    s.chain.send = () => ({ status: 'ERROR', hash: '00', latestLedger: s.chain.latest, errorResultXdr: refusal('txBadSeq') });
    s.chain.accounts.get(s.fee)!.sequence = 11n;
    let rebuilt: TxRecord | null = null;
    await submitRecord(s.chain.cfg, record, { feePayer: s.feePayer, pollIntervalMs: 1, maxWaitMs: 200, onRecord: (r) => void (rebuilt ??= r) });
    expect(rebuilt).not.toBeNull();
    expect(rebuilt!.supersedes).toContain(record.hash);
    // The rebuilt one failed (its nonce was used by the original), the original landed.
    s.chain.getTransaction = (hash) =>
      hash === record.hash
        ? { status: 'SUCCESS', latestLedger: s.chain.latest, oldestLedger: 1, ledger: 1001 }
        : { status: 'FAILED', latestLedger: s.chain.latest, oldestLedger: 1, ledger: 1002 };
    expect((await checkRecord(s.chain.cfg, rebuilt!)).status).toBe('confirmed');
  });

  it('does not call a rebuilt call failed while an earlier envelope may still show up', async () => {
    const s = setup();
    const { record } = await authorisedCall(s);
    const rebuilt: TxRecord = { ...record, hash: 'ab'.repeat(32), supersedes: [record.hash] };
    s.chain.getTransaction = (hash) =>
      hash === rebuilt.hash ? { status: 'FAILED', latestLedger: s.chain.latest, oldestLedger: 1, ledger: 1002 } : { status: 'NOT_FOUND', latestLedger: s.chain.latest, oldestLedger: 1 };
    expect((await checkRecord(s.chain.cfg, rebuilt)).status).toBe('pending');
    s.chain.latest = rebuilt.maxLedger;
    expect((await checkRecord(s.chain.cfg, rebuilt)).status).toBe('failed');
  });

  it('once the window closed, says failed only if the RPC still keeps every ledger the unseen envelope could be in', async () => {
    const s = setup();
    const { record } = await authorisedCall(s);
    const rebuilt: TxRecord = { ...record, hash: 'ab'.repeat(32), supersedes: [record.hash] };
    s.chain.latest = rebuilt.maxLedger;
    const first = rebuilt.firstLedger as number;
    const answer = (oldest: number) => (hash: string) =>
      hash === rebuilt.hash
        ? { status: 'FAILED', latestLedger: s.chain.latest, oldestLedger: oldest, ledger: 1002 }
        : { status: 'NOT_FOUND', latestLedger: s.chain.latest, oldestLedger: oldest };
    s.chain.getTransaction = answer(first + 1);
    expect((await checkRecord(s.chain.cfg, rebuilt)).status).toBe('no-answer');
    s.chain.getTransaction = answer(first);
    expect((await checkRecord(s.chain.cfg, rebuilt)).status).toBe('failed');
  });

  it('keeps a failed fee raise failed: without an account authorisation one failed envelope rules out the others', async () => {
    const s = setup();
    const record = await classic(s);
    const raised: TxRecord = { ...record, hash: 'cd'.repeat(32), supersedes: [record.hash] };
    s.chain.latest = raised.maxLedger;
    s.chain.getTransaction = (hash) =>
      hash === raised.hash
        ? { status: 'FAILED', latestLedger: s.chain.latest, oldestLedger: s.chain.latest, ledger: 1002 }
        : { status: 'NOT_FOUND', latestLedger: s.chain.latest, oldestLedger: s.chain.latest };
    expect((await checkRecord(s.chain.cfg, raised)).status).toBe('failed');
  });
});

/**
 * A call that takes over the nonce of an authorisation signed before: at most
 * one of the two can ever be applied, as long as the later one expires no
 * earlier than the first, and before a network forgets a used nonce.
 */
import { describe, expect, it } from 'vitest';
import {
  type AuthEntry,
  type PreparedAuthEntry,
  base64Decode,
  decodeAuthEntry,
  prepareAuthEntry,
  scAddressFromStrKey,
  scvAddress,
  scvString,
  scvVec,
  scvVoid,
} from '@manatee/core';
import {
  ContractCallError,
  MAX_NONCE,
  NetworkError,
  type SignedAuthorization,
  batchCall,
  completeContractCall,
  nonceAlreadyUsed,
  recordAuthorizations,
  recordContractCall,
  signedAuthorizationOf,
} from '../../src/index.ts';
import { PASSPHRASE, SIGNATURES, errorEvent, fakeChain, fundedFeePayer, randomContract, simResult } from './fake-chain.ts';

const NONCE = 0x7123456789abcdefn;

function setup() {
  const chain = fakeChain();
  const feePayer = fundedFeePayer(chain);
  const account = randomContract();
  const call = batchCall(account, [], 0);
  const recorded: AuthEntry = {
    credentials: { type: 'address', address: scAddressFromStrKey(account), nonce: 7n, signatureExpirationLedger: 0, signature: scvVoid },
    rootInvocation: { function: { type: 'contractFn', contract: scAddressFromStrKey(account), functionName: call.fn, args: call.args }, subInvocations: [] },
  };
  /** The entries each simulation was asked with. */
  const asked: AuthEntry[][] = [];
  chain.simulate = (req) => {
    asked.push(req.auth.map((a) => decodeAuthEntry(base64Decode(a))));
    return req.auth.length === 0 ? simResult({ auth: [recorded] }) : simResult({});
  };
  const record = (replaces?: Pick<SignedAuthorization, 'nonce' | 'expirationLedger'>, validForLedgers?: number) =>
    recordContractCall(chain.cfg, {
      source: feePayer.address,
      call,
      account,
      ruleId: 2,
      ...(validForLedgers === undefined ? {} : { validForLedgers }),
      ...(replaces === undefined ? {} : { replaces }),
    });
  const complete = (unsigned: Awaited<ReturnType<typeof record>>) => completeContractCall(chain.cfg, unsigned, SIGNATURES, { feePayer, label: 't' });
  return { chain, account, recorded, asked, record, complete };
}

const credentialsOf = (e: AuthEntry | undefined) => {
  if (e === undefined || e.credentials.type === 'sourceAccount') throw new Error('no address credentials');
  return e.credentials;
};
const preparedOf = (unsigned: { readonly entries: readonly (AuthEntry | PreparedAuthEntry)[] }) => unsigned.entries.find((e): e is PreparedAuthEntry => 'digest' in e)!;

describe('a call that replaces an authorisation', () => {
  it('carries its nonce, from what is signed to what is sent', async () => {
    const s = setup();
    const unsigned = await s.record({ nonce: NONCE, expirationLedger: 1100 });
    const own = preparedOf(unsigned);
    expect(credentialsOf(own.entry)).toMatchObject({ nonce: NONCE, signatureExpirationLedger: 1120 });
    const expected = prepareAuthEntry({ ...s.recorded, credentials: { ...credentialsOf(s.recorded), nonce: NONCE } }, {
      networkPassphrase: PASSPHRASE,
      account: s.account,
      signatureExpirationLedger: 1120,
      contextRuleIds: [2],
      expectedInvocation: s.recorded.rootInvocation,
    });
    expect(unsigned.digest).toEqual(expected.digest);
    expect(unsigned).toMatchObject({ nonce: NONCE, recordedAt: 1000 });
    expect(s.chain.calls).toEqual(['getLedgerEntries', 'simulateTransaction', 'getFeeStats']);

    const prepared = await s.complete(unsigned);
    const sent = decodeAuthEntry(base64Decode(prepared.signedEntries[0]!));
    expect(credentialsOf(sent)).toMatchObject({ nonce: NONCE, signatureExpirationLedger: 1120 });
    // The final simulation, which gives the footprint, runs with the very entry sent.
    expect(s.chain.authModes).toEqual([undefined, 'enforce']);
    expect(s.asked[1]).toEqual([sent]);
    expect(recordAuthorizations(prepared.record)).toEqual([{ account: s.account, nonce: NONCE, expirationLedger: 1120 }]);
  });

  it('expires with the later of the two, everywhere', async () => {
    const s = setup();
    const unsigned = await s.record({ nonce: NONCE, expirationLedger: 1100 }, 24);
    expect(unsigned.expiresAt).toBe(1100);
    expect(credentialsOf(preparedOf(unsigned).entry).signatureExpirationLedger).toBe(1100);
    const { record } = await s.complete(unsigned);
    expect(record).toMatchObject({ maxLedger: 1100, authExpirationLedger: 1100 });
    expect((await s.record({ nonce: NONCE, expirationLedger: 1010 }, 24)).expiresAt).toBe(1024);
  });

  it('can be replaced in turn, from the error or the record it left', async () => {
    const s = setup();
    const { record } = await s.complete(await s.record(undefined, 24));
    const [first] = recordAuthorizations(record);
    s.chain.latest = 1010;
    const second = await s.record(first, 24);
    const simulate = s.chain.simulate;
    s.chain.simulate = () => ({ latestLedger: 1010, error: 'HostError: refused' });
    const failed = signedAuthorizationOf(await s.complete(second).catch((e: unknown) => e));
    expect(failed).toEqual({ account: s.account, nonce: first?.nonce, expirationLedger: 1034 });
    s.chain.simulate = simulate;
    s.chain.latest = 1020;
    const third = await s.record(failed!, 5);
    expect(credentialsOf(preparedOf(third).entry)).toMatchObject({ nonce: first?.nonce, signatureExpirationLedger: 1034 });
  });

  it('gets a nonce of its own once the earlier one has expired, not a ledger before', async () => {
    const s = setup();
    const after = await s.record({ nonce: NONCE, expirationLedger: 999 });
    expect(credentialsOf(preparedOf(after).entry).nonce).not.toBe(NONCE);
    expect(after.expiresAt).toBe(1120);
    expect(credentialsOf(preparedOf(await s.record({ nonce: NONCE, expirationLedger: 1000 })).entry).nonce).toBe(NONCE);
  });

  it('is never valid for more than 720 ledgers, whichever of the two asks for it', async () => {
    const s = setup();
    expect((await s.record({ nonce: NONCE, expirationLedger: 1720 })).expiresAt).toBe(1720);
    await expect(s.record({ nonce: NONCE, expirationLedger: 1721 })).rejects.toThrow(/720 ledgers/);
    await expect(s.record({ nonce: NONCE, expirationLedger: 1100 }, 721)).rejects.toThrow(/720 ledgers/);
    // Only for one that replaces another.
    expect((await s.record(undefined, 721)).expiresAt).toBe(1721);
  });

  it('refuses a nonce the library would not make, and an expiration that is no ledger, before asking the network', async () => {
    const s = setup();
    for (const nonce of [-1n, MAX_NONCE + 1n]) await expect(s.record({ nonce, expirationLedger: 1100 })).rejects.toThrow(/nonce/);
    await expect(s.record({ nonce: NONCE, expirationLedger: Number.NaN })).rejects.toThrow(/expiration/);
    expect(s.chain.calls).toEqual([]);
    for (const nonce of [0n, MAX_NONCE]) expect(credentialsOf(preparedOf(await s.record({ nonce, expirationLedger: 1100 })).entry).nonce).toBe(nonce);
  });

  it('changes nothing for a call that replaces none: a random nonce, the validity asked for', async () => {
    const s = setup();
    const [a, b] = [await s.record(), await s.record(undefined, 24)];
    expect([a.expiresAt, b.expiresAt]).toEqual([1120, 1024]);
    const nonces = [a, b].map((u) => credentialsOf(preparedOf(u).entry).nonce);
    expect([a.nonce, b.nonce]).toEqual(nonces);
    expect(new Set([...nonces, 7n]).size).toBe(3);
    for (const n of nonces) expect(n >= 0n && n <= MAX_NONCE).toBe(true);
  });
});

describe('a nonce that was used already', () => {
  /** The host's event for it: what it says, then the values it is about. */
  const nonceEvent = (over: { type?: number; error?: { type: number; code: number }; says?: string } = {}): string =>
    errorEvent({
      error: { type: 9, code: 4 },
      ...over,
      data: scvVec([scvString(over.says ?? 'nonce already exists for address'), scvAddress(randomContract())]),
    });
  const after = nonceEvent({ error: { type: 2, code: 6 }, says: 'escalating error to VM trap from failed host function call: require_auth' });
  const outcome = (events: string[]) => ({ status: 'failed', hash: '00', ledger: 5, codes: ['txFailed'], feeCharged: 100n, events }) as const;

  it('is told from the failed simulation after signing, and from a failed outcome', async () => {
    const s = setup();
    const unsigned = await s.record({ nonce: NONCE, expirationLedger: 1100 });
    s.chain.simulate = () => ({ latestLedger: 1000, error: 'HostError: Error(Auth, ExistingValue)', events: [nonceEvent(), after] });
    const e = await s.complete(unsigned).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ContractCallError);
    expect(nonceAlreadyUsed(e)).toBe(true);
    expect(nonceAlreadyUsed(outcome([nonceEvent(), after]))).toBe(true);
    // The words alone, with no values after them.
    expect(nonceAlreadyUsed(outcome([errorEvent({ error: { type: 9, code: 4 }, data: scvString('nonce already exists for address') })]))).toBe(true);
  });

  it('is not any other failure', () => {
    expect(nonceAlreadyUsed(outcome([after]))).toBe(false);
    // The same error for another reason: an address asked twice in one call.
    expect(nonceAlreadyUsed(outcome([nonceEvent({ says: 'frame is already authorized' })]))).toBe(false);
    expect(nonceAlreadyUsed(outcome([nonceEvent({ error: { type: 9, code: 6 } })]))).toBe(false);
    // The same words from a contract, which can emit any event but a diagnostic one.
    expect(nonceAlreadyUsed(outcome([nonceEvent({ type: 1 })]))).toBe(false);
    expect(nonceAlreadyUsed(outcome([]))).toBe(false);
    expect(nonceAlreadyUsed(outcome(['not XDR']))).toBe(false);
    expect(nonceAlreadyUsed(new NetworkError('offline'))).toBe(false);
    expect(nonceAlreadyUsed(null)).toBe(false);
  });
});

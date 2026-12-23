/**
 * The RPC decides what the first simulation says must be authorised. An
 * entry for the account whose root invocation is not the call the person
 * approved, that carries sub-invocations, or that comes twice is refused
 * before any signer is asked.
 */
import { describe, expect, it } from 'vitest';
import {
  type AuthEntry,
  type AuthorizedInvocation,
  base64Decode,
  decodeAuthEntry,
  scAddressFromStrKey,
  scvAddress,
  scvI128,
  scvVoid,
} from '@manatee/core';
import { xdr } from '@stellar/stellar-sdk/base';
import {
  AuthorizationMismatchError,
  FeeTooHighError,
  confirmedFeeLimit,
  SharedCodeArchivedError,
  signedAuthorizationOf,
  type AccountAuthorization,
  type ContractCall,
  batchCall,
  completeContractCall,
  prepareContractCall,
  recordContractCall,
} from '../../src/index.ts';
import { SIGNATURES, fakeChain, fundedFeePayer, randomContract, simResult } from './fake-chain.ts';

const ACCOUNT = randomContract();
const ATTACKER = randomContract();

function invocation(call: ContractCall, subInvocations: AuthorizedInvocation[] = []): AuthorizedInvocation {
  return {
    function: { type: 'contractFn', contract: scAddressFromStrKey(call.contract), functionName: call.fn, args: call.args },
    subInvocations,
  };
}

function accountEntry(root: AuthorizedInvocation, nonce = 1n): AuthEntry {
  return {
    credentials: { type: 'address', address: scAddressFromStrKey(ACCOUNT), nonce, signatureExpirationLedger: 0, signature: scvVoid },
    rootInvocation: root,
  };
}

function setup() {
  const chain = fakeChain();
  const feePayer = fundedFeePayer(chain);
  let signed = 0;
  const authorization: AccountAuthorization = {
    account: ACCOUNT,
    ruleId: 0,
    sign: async () => {
      signed++;
      return SIGNATURES;
    },
  };
  const call = batchCall(ACCOUNT, [], 0);
  const drain: ContractCall = { contract: chain.cfg.nativeToken, fn: 'transfer', args: [scvAddress(ACCOUNT), scvAddress(ATTACKER), scvI128(10n ** 12n)] };
  return { chain, feePayer, authorization, call, drain, signed: () => signed };
}

/** The first simulation answers `recorded`; the second (entries signed) answers with no auth. */
function answer(chain: ReturnType<typeof setup>['chain'], recorded: AuthEntry[]) {
  chain.simulate = (req) => (req.auth.length === 0 ? simResult({ auth: recorded }) : simResult({}));
}

const tampered = (s: ReturnType<typeof setup>) => ({
  'a substituted root': [accountEntry(invocation(s.drain))],
  'an added sub-invocation': [accountEntry(invocation(s.call, [invocation(s.drain)]))],
  'a second entry': [accountEntry(invocation(s.call), 1n), accountEntry(invocation(s.call), 2n)],
  // Nothing to sign, so the fee key would pay for a call bound to fail.
  'no entry at all': [],
});

describe('the account authorises only the call it was asked for', () => {
  it('signs an entry for exactly the call', async () => {
    const s = setup();
    answer(s.chain, [accountEntry(invocation(s.call))]);
    const prepared = await prepareContractCall(s.chain.cfg, { feePayer: s.feePayer, call: s.call, authorization: s.authorization, label: 't' });
    expect(s.signed()).toBe(1);
    expect(prepared.signedEntries).toHaveLength(1);
  });

  for (const name of ['a substituted root', 'an added sub-invocation', 'a second entry', 'no entry at all'] as const) {
    it(`prepareContractCall refuses ${name} before signing`, async () => {
      const s = setup();
      answer(s.chain, tampered(s)[name]);
      await expect(
        prepareContractCall(s.chain.cfg, { feePayer: s.feePayer, call: s.call, authorization: s.authorization, label: 't' }),
      ).rejects.toBeInstanceOf(AuthorizationMismatchError);
      expect(s.signed()).toBe(0);
    });

    it(`recordContractCall refuses ${name}`, async () => {
      const s = setup();
      answer(s.chain, tampered(s)[name]);
      await expect(
        recordContractCall(s.chain.cfg, { source: s.feePayer.address, call: s.call, account: ACCOUNT, ruleId: 0 }),
      ).rejects.toBeInstanceOf(AuthorizationMismatchError);
    });
  }

  it('accepts a sub-invocation only when the caller expects exactly it', async () => {
    const s = setup();
    const sub = invocation({ contract: ATTACKER, fn: 'f', args: [] });
    answer(s.chain, [accountEntry(invocation(s.call, [sub]))]);
    await prepareContractCall(s.chain.cfg, {
      feePayer: s.feePayer,
      call: s.call,
      authorization: s.authorization,
      expectedSubInvocations: [sub],
      label: 't',
    });
    expect(s.signed()).toBe(1);
  });

  it('refuses a source-account entry for another call', async () => {
    const s = setup();
    answer(s.chain, [{ credentials: { type: 'sourceAccount' }, rootInvocation: invocation(s.drain) }]);
    await expect(prepareContractCall(s.chain.cfg, { feePayer: s.feePayer, call: s.call, label: 't' })).rejects.toBeInstanceOf(
      AuthorizationMismatchError,
    );
  });

  it('refuses pre-signed entries for another call', async () => {
    const s = setup();
    await expect(
      prepareContractCall(s.chain.cfg, { feePayer: s.feePayer, call: s.call, presignedEntries: [accountEntry(invocation(s.drain))], label: 't' }),
    ).rejects.toBeInstanceOf(AuthorizationMismatchError);
  });

  it('completes a recorded call with the entry it checked', async () => {
    const s = setup();
    answer(s.chain, [accountEntry(invocation(s.call))]);
    const unsigned = await recordContractCall(s.chain.cfg, { source: s.feePayer.address, call: s.call, account: ACCOUNT, ruleId: 0 });
    const prepared = await completeContractCall(s.chain.cfg, unsigned, SIGNATURES, { feePayer: s.feePayer, label: 't' });
    const entry = decodeAuthEntry(base64Decode(prepared.signedEntries[0]!));
    expect(entry.credentials.type === 'address' && entry.credentials.signatureExpirationLedger).toBe(unsigned.expiresAt);
    expect(prepared.record.maxLedger).toBe(unsigned.expiresAt);
  });
});

describe('before the tap, and after a failure', () => {
  it('stops a call over the fee limit at the first simulation, before any signer', async () => {
    const s = setup();
    s.chain.simulate = (req) => (req.auth.length === 0 ? simResult({ auth: [accountEntry(invocation(s.call))], resourceFee: 2n * 10_000_000n }) : simResult({}));
    await expect(prepareContractCall(s.chain.cfg, { feePayer: s.feePayer, call: s.call, authorization: s.authorization, label: 't' })).rejects.toBeInstanceOf(FeeTooHighError);
    expect(s.signed()).toBe(0);
  });

  it('records a call for a person to confirm at any fee, and limits the final one by what they were shown', async () => {
    const s = setup();
    const costs = (first: bigint, final: bigint) => {
      s.chain.simulate = (req) => (req.auth.length === 0 ? simResult({ auth: [accountEntry(invocation(s.call))], resourceFee: first }) : simResult({ resourceFee: final }));
    };
    const complete = async (maxFee?: bigint) => {
      const unsigned = await recordContractCall(s.chain.cfg, { source: s.feePayer.address, call: s.call, account: ACCOUNT, ruleId: 0 });
      return completeContractCall(s.chain.cfg, unsigned, SIGNATURES, { feePayer: s.feePayer, label: 't', ...(maxFee === undefined ? {} : { maxFee }) });
    };
    const shown = 60_000_000n;
    const limit = confirmedFeeLimit(s.chain.cfg, shown);
    costs(50_000_000n, limit - 100n);
    expect((await complete(limit)).record.maxFee).toBe(String(limit));
    costs(50_000_000n, limit - 99n);
    await expect(complete(limit)).rejects.toMatchObject({ name: 'FeeTooHighError', fee: limit + 1n, limit });
    // Nobody said what was shown: the hard limit.
    costs(50_000_000n, 50_000_000n);
    await expect(complete()).rejects.toBeInstanceOf(FeeTooHighError);
  });

  it('stops a call that would restore shared code at the first simulation', async () => {
    const s = setup();
    const code = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.alloc(32, 7) })).toXDR('base64');
    s.chain.simulate = () => simResult({ auth: [accountEntry(invocation(s.call))], readWrite: [code], archived: [0] });
    await expect(prepareContractCall(s.chain.cfg, { feePayer: s.feePayer, call: s.call, authorization: s.authorization, label: 't' })).rejects.toBeInstanceOf(
      SharedCodeArchivedError,
    );
    expect(s.signed()).toBe(0);
  });

  it('gives the first simulation fee and archived entries with a recorded call', async () => {
    const s = setup();
    s.chain.simulate = () => simResult({ auth: [accountEntry(invocation(s.call))], resourceFee: 123_456n });
    const unsigned = await recordContractCall(s.chain.cfg, { source: s.feePayer.address, call: s.call, account: ACCOUNT, ruleId: 0 });
    expect(unsigned.resourceFee).toBe(123_456n);
    expect(unsigned.archivedEntries).toEqual([]);
  });

  it('puts the signed nonce and expiry on an error after signing, and nothing before', async () => {
    const s = setup();
    s.chain.simulate = (req) => (req.auth.length === 0 ? simResult({ auth: [accountEntry(invocation(s.call), 42n)] }) : { latestLedger: 1000, error: 'HostError: refused' });
    const after = await prepareContractCall(s.chain.cfg, { feePayer: s.feePayer, call: s.call, authorization: s.authorization, label: 't' }).catch((e: unknown) => e);
    // The nonce signed is the wallet's own, not the 42 the RPC offered.
    expect(signedAuthorizationOf(after)).toMatchObject({ account: ACCOUNT, expirationLedger: 1060 });
    expect(signedAuthorizationOf(after)?.nonce).not.toBe(42n);

    const unsigned = await (async () => {
      s.chain.simulate = () => simResult({ auth: [accountEntry(invocation(s.call), 43n)] });
      return recordContractCall(s.chain.cfg, { source: s.feePayer.address, call: s.call, account: ACCOUNT, ruleId: 0 });
    })();
    s.chain.simulate = () => ({ latestLedger: 1000, error: 'HostError: refused' });
    const completed = await completeContractCall(s.chain.cfg, unsigned, SIGNATURES, { feePayer: s.feePayer, label: 't' }).catch((e: unknown) => e);
    const own = unsigned.entries.find((e) => 'digest' in e) as { entry: { credentials: { nonce: bigint } } };
    expect(signedAuthorizationOf(completed)).toEqual({ account: ACCOUNT, nonce: own.entry.credentials.nonce, expirationLedger: unsigned.expiresAt });

    const before = await prepareContractCall(s.chain.cfg, { feePayer: s.feePayer, call: s.call, authorization: s.authorization, label: 't' }).catch((e: unknown) => e);
    expect(signedAuthorizationOf(before)).toBeNull();
  });
});

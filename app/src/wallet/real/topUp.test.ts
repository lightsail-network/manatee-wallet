// The top-up on the real wallet: what it is sized for. What the network
// answers is each test's.

import { describe, expect, it, vi } from 'vitest';
import * as chain from '@manatee/chain';
import { PASSKEY_RULE, signedInWallet, watch } from '../../../test/realWallet';
import { XLM_ASSET } from '../../lib/assets';
import { SAMPLE_ACCOUNT } from '../mock/fixtures';
import type { SendReview } from '../types';

const XLM = 10_000_000n;

/** A wallet of 100 XLM with 2 in its fee balance, where a transfer costs what `resourceFee` says of its amount. */
async function funded(resourceFee = (_amount: bigint) => 100_000n) {
  const opened = await signedInWallet({ passkeys: [PASSKEY_RULE] });
  const feeAccount = { address: opened.feeAccount, balance: 35_000_000n, locked: 15_000_000n, spendable: 2n * XLM } as chain.ClassicAccount;
  vi.spyOn(chain.RpcClient.prototype, 'getLatestLedger').mockResolvedValue({ sequence: 1000 } as never);
  vi.spyOn(chain, 'expectedFee').mockImplementation(async (_, resource) => resource);
  vi.spyOn(chain, 'readTokenBalance').mockResolvedValue(100n * XLM);
  vi.spyOn(chain, 'readClassicAccount').mockResolvedValue({ state: 'live', value: feeAccount, liveUntilLedger: null });
  vi.spyOn(chain, 'recordContractCall').mockImplementation(async (_, { call }) => {
    const amount = call.args[2];
    if (amount?.type !== 'i128') throw new Error('not a transfer');
    return { digest: new Uint8Array(32), recordedAt: 1000, nonce: 9n, expiresAt: 1120, resourceFee: resourceFee(amount.value), feeAccount } as unknown as chain.RecordedCall;
  });
  return opened;
}

const send = (amount: bigint): SendReview => ({ to: SAMPLE_ACCOUNT, type: 'G', asset: XLM_ASSET, amount, walletAfter: 0n });

describe('what a top-up is sized for', () => {
  it('is the transaction it is asked for, and otherwise the fee balance alone', async () => {
    const { service } = await funded();
    expect(await service.getTopUpQuote({ fee: 60_800_000n, locks: 5_000_000n })).toMatchObject({ move: 66_000_000n, forFee: 60_800_000n, feeAfter: 85_800_000n });
    expect(await service.getTopUpQuote(null)).toMatchObject({ move: 0n, forFee: null });
  });

  it('is each transaction’s own need, also of two prepared at once', async () => {
    const { service } = await funded((amount) => (amount === 1n * XLM ? 60_800_000n : 100_000n));
    const [short, ready] = await Promise.all([1n, 2n].map((whole) => watch(service.prepare({ kind: 'send', review: send(whole * XLM) }))));
    expect([short?.state(), ready?.state()]).toEqual(['fee-short', 'ready']);
    expect(short?.cost?.()).toEqual({ fee: 60_800_000n, locks: 0n, feeBalance: 2n * XLM });
    expect(ready?.cost?.()).toEqual({ fee: 100_000n, locks: 0n, feeBalance: 2n * XLM });
  });
});

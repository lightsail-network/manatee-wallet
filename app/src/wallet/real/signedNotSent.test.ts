// An action the passkey signed and nothing was sent of: its signature stays
// valid until its ledger, and the same action waits for that. (A swap takes
// the place of the one signed: swap.test.ts.)

import { describe, expect, it, vi } from 'vitest';
import * as chain from '@manatee/chain';
import { PASSKEY_RULE, passkeySigns, signedInWallet, watch } from '../../../test/realWallet';
import { XLM_ASSET } from '../../lib/assets';
import { SAMPLE_ACCOUNT } from '../mock/fixtures';
import type { SendReview } from '../types';

const XLM = 10_000_000n;
const SEND: SendReview = { to: SAMPLE_ACCOUNT, type: 'G', asset: XLM_ASSET, amount: 5n * XLM, walletAfter: 95n * XLM };

/** A send of 0.02 XLM's fee, signed, which then met `error`. */
async function signed(error: Error) {
  const { service } = await signedInWallet({ passkeys: [PASSKEY_RULE] });
  passkeySigns(service);
  vi.spyOn(chain.RpcClient.prototype, 'getLatestLedger').mockResolvedValue({ sequence: 1000 } as never);
  vi.spyOn(chain, 'expectedFee').mockImplementation(async (_, resourceFee) => resourceFee);
  vi.spyOn(chain, 'feeAccountStatus').mockReturnValue({ spendable: 5n * XLM } as chain.FeeAccountStatus);
  vi.spyOn(chain, 'recordContractCall').mockResolvedValue({ digest: new Uint8Array(32), recordedAt: 1000, nonce: 1n, expiresAt: 1120, resourceFee: 200_000n, feeAccount: {} } as unknown as chain.RecordedCall);
  const complete = vi.spyOn(chain, 'completeContractCall').mockRejectedValue(error);
  const handle = await watch(service.prepare({ kind: 'send', review: SEND }));
  const result = await service.confirmSend(SEND);
  return { service, complete, handle, result };
}

describe('an action signed and not sent', () => {
  it('is held back until its authorisation has expired', async () => {
    const { service, result } = await signed(new chain.NetworkError('offline'));
    expect(result).toEqual({ ok: false, reason: 'network' });
    // Whatever the wallet has by then.
    const held = await watch(service.prepare({ kind: 'send', review: { ...SEND, walletAfter: 80n * XLM } }));
    await vi.waitFor(() => expect(held.problem?.()).toEqual({ kind: 'signed-not-sent' }));
    vi.mocked(chain.RpcClient.prototype.getLatestLedger).mockResolvedValue({ sequence: 1121 } as never);
    held.retry();
    await vi.waitFor(() => expect(held.state()).toBe('ready'));
    expect(service['store'].readNow('signedSwaps')).toBeNull();
  });

  it('for a fee far over the one shown is refused with that fee, then held back too', async () => {
    const { complete, handle, result } = await signed(new chain.FeeTooHighError(12_500_000n, 10_200_000n));
    // 1 XLM over what was shown.
    expect(complete.mock.calls[0]?.[3]?.maxFee).toBe(10_200_000n);
    expect(result).toEqual({ ok: false, reason: 'cancelled' });
    expect(handle.problem?.()).toEqual({ kind: 'fee-too-high', fee: 12_500_000n });
    handle.retry();
    await vi.waitFor(() => expect(handle.problem?.()).toEqual({ kind: 'signed-not-sent' }));
  });
});

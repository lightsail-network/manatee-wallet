import type { SignedAuthorization } from '@manatee/chain';
import type { DeviceStore } from './DeviceStore';
import type { SignedSwap } from './records';

/** What the next swap takes over from the last one signed. */
export type SwapNonce = Pick<SignedAuthorization, 'nonce' | 'expirationLedger'>;

/** The last swap each wallet's passkey signed (see SignedSwap), kept on this device. */
export class SignedSwaps {
  /** Those the store did not take, by wallet: remembered for this visit only. */
  private readonly unsaved = new Map<string, SignedSwap>();

  constructor(private readonly store: DeviceStore) {}

  last(account: string): SwapNonce | null {
    const swap = this.unsaved.get(account) ?? this.stored().find((other) => other.walletAddress === account);
    return swap ? { nonce: BigInt(swap.nonce), expirationLedger: swap.expirationLedger } : null;
  }

  /** From the moment the passkey signed: what happens to the swap after that does not matter. */
  async remember(account: string, { nonce, expirationLedger }: SwapNonce): Promise<void> {
    const swap: SignedSwap = { walletAddress: account, nonce: nonce.toString(), expirationLedger };
    try {
      await this.store.write('signedSwaps', [...this.stored().filter((other) => other.walletAddress !== account), swap]);
      this.unsaved.delete(account);
    } catch {
      this.unsaved.set(account, swap);
    }
  }

  /** The nonce was used, or its time is up: nothing is left to take over. */
  forget(account: string, nonce: bigint): void {
    const isIt = (swap: SignedSwap | undefined) => swap?.walletAddress === account && swap.nonce === nonce.toString();
    if (isIt(this.unsaved.get(account))) this.unsaved.delete(account);
    const all = this.stored();
    const others = all.filter((swap) => !isIt(swap));
    if (others.length === all.length) return;
    // Left behind where storage is blocked: asked about again, and found used or expired again.
    void (others.length > 0 ? this.store.write('signedSwaps', others) : this.store.remove('signedSwaps')).catch(() => undefined);
  }

  private stored(): SignedSwap[] {
    return this.store.readNow('signedSwaps') ?? [];
  }
}

import { useSyncExternalStore } from 'react';
import { useWalletService } from '../../wallet/context';
import { XLM_ASSET, type HeldAsset } from '../../lib/assets';
import type { Balances } from '../../wallet/types';
import { REFRESH_MS, useTiming } from '../../app/timing';
import { useRead, type Read } from '../../app/useRead';

/**
 * Show the last balance while checking again. Live screens also refresh while
 * visible and poll more often while money is moving in from the Relay account.
 */
export function useBalances({ live = false, dropOnFailure = false }: { live?: boolean; dropOnFailure?: boolean } = {}): Read<Balances> {
  const service = useWalletService();
  const source = useSyncExternalStore(service.balanceSource.subscribe, service.balanceSource.key);
  const { pollMs, refreshMs = REFRESH_MS } = useTiming();
  return useRead(() => service.getBalances(), [source], {
    initial: service.lastBalances(),
    dropOnFailure,
    ...(live ? { refreshMs, pollMs: pollMs * 2, keepPolling: (b) => incomingAssets(b).length > 0 } : {}),
  });
}

/** What the wallet holds: XLM first, then the other assets in order. */
export function walletAssets(balances: Balances | null): HeldAsset[] {
  return balances ? [{ ...XLM_ASSET, balance: balances.wallet }, ...balances.assets] : [];
}

export function incomingAssets(balances: Balances | null): HeldAsset[] {
  if (!balances) return [];
  const incoming = balances.feeAssets.filter((a) => a.balance > 0n);
  if (balances.incoming !== null) incoming.unshift({ ...XLM_ASSET, balance: balances.incoming });
  return incoming;
}

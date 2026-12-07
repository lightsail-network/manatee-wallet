import { selectedNetwork } from '../config/networks';
import type { QrScanner } from '../device/scanner';
// Resolved at build time to createReal.ts (VITE_WALLET=real) or createMock.ts: see vite.config.ts.
import { createWallet } from 'virtual:manatee-wallet';
import type { WalletService } from './WalletService';

export type { WalletService } from './WalletService';

/** The wallet this build runs against and its QR scanner, on the network from selectedNetwork(). */
export function createWalletService(): { wallet: WalletService; scanner: QrScanner } {
  return createWallet(selectedNetwork());
}

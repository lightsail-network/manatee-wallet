// The mock wallet and its scanner, for development builds and tests only.
// Chosen at build time (vite.config.ts): a production build never contains this module.
import type { NetworkConfig } from '../config/networks';
import { MockScanner } from '../device/MockScanner';
import type { QrScanner } from '../device/scanner';
import { MockWalletService } from './mock/MockWalletService';
import type { WalletService } from './WalletService';

export function createWallet(network: NetworkConfig): { wallet: WalletService; scanner: QrScanner } {
  const wallet = new MockWalletService({ network });
  // It reads codes that match the mock world; it opens no camera by itself, so the picker's states stay put.
  return { wallet, scanner: new MockScanner((purpose) => wallet.sampleQr(purpose), { autoStart: 'skip' }) };
}

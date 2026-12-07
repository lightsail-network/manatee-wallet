// The real wallet: passkeys in this browser, Stellar RPC and this device's storage.
// Chosen at build time (vite.config.ts) with VITE_WALLET=real.
import type { NetworkConfig } from '../config/networks';
import { CameraScanner } from '../device/CameraScanner';
import type { QrScanner } from '../device/scanner';
import { BrowserPasskeyProvider } from './real/passkeys/BrowserPasskeyProvider';
import { offeredPasskeyAlgorithmsFor } from './real/chainConfig';
import { RealWalletService } from './real/RealWalletService';
import { createDeviceStore, localStorageBackend } from './real/storage/DeviceStore';
import type { WalletService } from './WalletService';

export function createWallet(network: NetworkConfig): { wallet: WalletService; scanner: QrScanner } {
  const wallet = new RealWalletService({
    network,
    passkeys: new BrowserPasskeyProvider({
      relyingParty: { id: network.rpId, name: 'Manatee Wallet', origin: network.origin },
      // ML-DSA-87, -65 and -44 before ES256 where the network has the ML-DSA passkey contracts; the password manager picks.
      algorithms: offeredPasskeyAlgorithmsFor(network),
    }),
    store: createDeviceStore(localStorageBackend(), network.id),
  });
  return { wallet, scanner: new CameraScanner() };
}

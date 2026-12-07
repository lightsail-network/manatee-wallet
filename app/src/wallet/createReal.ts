// The real wallet: passkeys in this browser, Stellar RPC and this device's storage.
// Chosen at build time (vite.config.ts) with VITE_WALLET=real.
import type { NetworkConfig } from '../config/networks';
import { CameraScanner } from '../device/CameraScanner';
import type { QrScanner } from '../device/scanner';
import { BrowserPasskeyProvider } from './real/passkeys/BrowserPasskeyProvider';
import { RealWalletService } from './real/RealWalletService';
import { createDeviceStore, localStorageBackend } from './real/storage/DeviceStore';
import type { WalletService } from './WalletService';

export function createWallet(network: NetworkConfig): { wallet: WalletService; scanner: QrScanner } {
  const wallet = new RealWalletService({ network, passkeys: newPasskeys(network), store: createDeviceStore(localStorageBackend(), network.id) });
  return { wallet, scanner: new CameraScanner() };
}

/**
 * The password manager. New passkeys are P-256 (ES256 only) on every network:
 * too few password managers make native ML-DSA passkeys well. Post-quantum
 * comes from the protection switch; existing ML-DSA passkeys still work.
 */
export function newPasskeys(network: NetworkConfig, credentials?: Pick<CredentialsContainer, 'create' | 'get'>): BrowserPasskeyProvider {
  return new BrowserPasskeyProvider({ relyingParty: { id: network.rpId, name: 'Manatee Wallet', origin: network.origin }, ...(credentials ? { credentials } : {}) });
}

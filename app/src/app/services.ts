import type { QrScanner } from '../device/scanner';
import { createWalletService } from '../wallet';
import type { WalletService } from '../wallet/WalletService';
import type { Timing } from './timing';
import { selectedNetwork, type NetworkId } from '../config/networks';

/** The wallet and the device capabilities the app runs with. */
export interface Services {
  wallet: WalletService;
  scanner: QrScanner;
  /** How often screens poll: the real wallet asks the network every 5 seconds. */
  timing?: Timing;
  /** The network this build runs on: named in the header off mainnet, and in links and messages. */
  network: NetworkId;
}

export function createServices(): Services {
  const { wallet, scanner } = createWalletService();
  const network = selectedNetwork().id;
  return import.meta.env.VITE_WALLET === 'real' ? { wallet, scanner, network, timing: { pollMs: 5000 } } : { wallet, scanner, network };
}

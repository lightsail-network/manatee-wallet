// The authorisation page on a real network: passkeys in this browser, Stellar
// RPC, and the site that opened this window. Chosen at build time with
// VITE_WALLET=real, like the wallet itself.
import type { NetworkConfig } from '../config/networks';
import { BrowserPasskeyProvider } from '../wallet/real/passkeys/BrowserPasskeyProvider';
import { createDeviceStore, localStorageBackend } from '../wallet/real/storage/DeviceStore';
import type { ConnectSetup } from './setup';
import { RealConnectService } from './real/RealConnectService';
import { PopupTransport } from './transport';

export function createConnect(network: NetworkConfig): ConnectSetup {
  const service = new RealConnectService({ network, passkeys: new BrowserPasskeyProvider({ relyingParty: { id: network.rpId, name: 'Manatee Wallet', origin: network.origin } }), store: createDeviceStore(localStorageBackend(), network.id) });
  return { service, transport: new PopupTransport(window, network.id) };
}

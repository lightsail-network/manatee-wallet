// The authorisation page's mock wallet, for development builds and tests only.
// Chosen at build time: a production build never contains this module.
// Development: /connect?state=<id> opens one of the page's states (mock/scenarios.ts).
import type { NetworkConfig } from '../config/networks';
import { MockConnectService } from './mock/MockConnectService';
import { DevTransport, findConnectState } from './mock/scenarios';
import type { ConnectSetup } from './setup';
import { PopupTransport } from './transport';

export function createConnect(network: NetworkConfig, state: string | null = null): ConnectSetup {
  const found = findConnectState(state);
  if (found) {
    const service = new MockConnectService(network.networkPassphrase, found.setup);
    service.passkeyPrompt.autoConfirm(found.autoConfirm ?? 0);
    return { service, transport: new DevTransport(found), ...(found.dev ? { dev: found.dev } : {}) };
  }
  return { service: new MockConnectService(network.networkPassphrase), transport: new PopupTransport(window, network.id) };
}

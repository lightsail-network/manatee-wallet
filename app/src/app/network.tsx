import { createContext, useContext, type ReactNode } from 'react';
import type { NetworkId } from '../config/networks';
import { NetworkLabelContext } from '../design/components';
import { useMessages } from '../i18n';

const NetworkIdContext = createContext<NetworkId>('mainnet');

/** The network this build runs on, for what names or links to it. */
export function useNetworkId(): NetworkId {
  return useContext(NetworkIdContext);
}

/** Provides the build's network, and its name for the header off mainnet. */
export function NetworkProvider({ network, children }: { network: NetworkId; children: ReactNode }) {
  const m = useMessages();
  const label = network === 'mainnet' ? null : m.common.networks[network];
  return (
    <NetworkIdContext.Provider value={network}>
      <NetworkLabelContext.Provider value={label}>{children}</NetworkLabelContext.Provider>
    </NetworkIdContext.Provider>
  );
}

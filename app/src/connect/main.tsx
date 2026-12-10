// The authorisation page's own document (/connect). It shares the wallet's
// code but never its screens or router: going to the wallet is a full page
// load. It reads nothing from its address; everything comes from the site
// that opened it, by postMessage.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../design/styles/manatee.css';
import '../design/styles/wallet.css';
import '../design/styles/app.css';
import '../design/styles/assets.css';
import '../design/styles/popup.css';
import { selectedNetwork } from '../config/networks';
import { I18nProvider, useMessages } from '../i18n';
// Resolved at build time to createReal.ts (VITE_WALLET=real) or createMock.ts.
import { createConnect } from 'virtual:manatee-connect';
import { ConnectApp } from './ConnectApp';
import { NetworkTag } from './ui';

const network = selectedNetwork();
// Development only: ?state= opens one of the page's states with the mock wallet.
const state = import.meta.env.DEV ? new URLSearchParams(location.search).get('state') : null;
const setup = createConnect(network, state);

function Page() {
  const m = useMessages();
  const name = m.common.networks[network.id];
  return (
    <NetworkTag.Provider value={network.id === 'mainnet' ? null : name}>
      <ConnectApp service={setup.service} transport={setup.transport} networkName={name} {...(setup.dev ? { dev: setup.dev } : {})} />
    </NetworkTag.Provider>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('No #root element');
createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <Page />
    </I18nProvider>
  </StrictMode>,
);

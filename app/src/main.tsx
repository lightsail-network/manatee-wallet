import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './design/styles/index.css';
import { App } from './app/App';
import { createServices } from './app/services';
import { initDebugFromUrl } from './debug/passkeyLog';
import { initDeployKeyFromUrl } from './debug/deployKey';
import { initMlDsaPinFromUrl } from './debug/mlDsaPin';

// ?debug turns the passkey log on for this tab (and is taken out of the address).
initDebugFromUrl();
// ?mldsa=44, 65 or 87 pins a new ML-DSA passkey's parameter set for this tab (likewise).
initMlDsaPinFromUrl();
// #deploykey=<64 hex digits> gives the next new wallet's one-time deploy key, and so its address (in memory only).
initDeployKeyFromUrl();

const root = document.getElementById('root');
if (!root) throw new Error('No #root element');

createRoot(root).render(
  <StrictMode>
    <App services={createServices()} />
  </StrictMode>,
);

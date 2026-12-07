import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './design/styles/index.css';
import { App } from './app/App';
import { createServices } from './app/services';
import { initDebugFromUrl } from './debug/passkeyLog';

// ?debug turns the passkey log on for this tab (and is taken out of the address).
initDebugFromUrl();

const root = document.getElementById('root');
if (!root) throw new Error('No #root element');

createRoot(root).render(
  <StrictMode>
    <App services={createServices()} />
  </StrictMode>,
);

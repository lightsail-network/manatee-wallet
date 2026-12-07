import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './design/styles/index.css';
import { App } from './app/App';
import { createServices } from './app/services';

const root = document.getElementById('root');
if (!root) throw new Error('No #root element');

createRoot(root).render(
  <StrictMode>
    <App services={createServices()} />
  </StrictMode>,
);

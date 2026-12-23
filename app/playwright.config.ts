import { defineConfig } from '@playwright/test';

// Real-browser tests (npm run test:browser), in the installed Google Chrome:
// - passkey.spec.ts: a virtual WebAuthn authenticator against a bare page
//   served by the Vite dev server on http://localhost:5173 (RP ID localhost).
// - screens.spec.ts: every dev-picker state against a development testnet build
//   served by `vite preview` on :5174, with its Content-Security-Policy on
//   and axe-core copied in beside it so the policy allows loading it.
// Pictures of the same states, to compare before and after a change of style
// or markup, are a command of their own: see playwright.pictures.config.mjs.

/** The mock wallet that every dev-picker state is opened in. */
export const mockWallet = {
  command:
    'npx vite build --mode development --outDir dist-e2e --emptyOutDir --logLevel warn && cp node_modules/axe-core/axe.min.js dist-e2e/ && npx vite preview --outDir dist-e2e --port 5174 --strictPort',
  // A testnet build, so every screen is walked with the network's tag in its header.
  env: { NODE_ENV: 'development', VITE_NETWORK: 'testnet' },
  url: 'http://localhost:5174/',
  reuseExistingServer: false,
  timeout: 120_000,
};

export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  reporter: 'list',
  workers: 7,
  use: {
    channel: 'chrome',
    headless: true,
    baseURL: 'http://localhost:5173',
  },
  webServer: [
    {
      command: 'npx vite --port 5173 --strictPort',
      url: 'http://localhost:5173/e2e/passkey/index.html',
      reuseExistingServer: false,
      timeout: 60_000,
    },
    mockWallet,
  ],
});

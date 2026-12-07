import { defineConfig } from '@playwright/test';

// The real wallet in Chrome against the local network of
// contracts/scripts/local-network.sh (npm run test:browser:local): a
// development build with VITE_WALLET=real and VITE_NETWORK=local, its
// Content-Security-Policy on, served by `vite preview` on :5175. Passkeys
// come from a virtual WebAuthn authenticator with PRF.
export default defineConfig({
  testDir: 'e2e-local',
  testMatch: '*.spec.ts',
  timeout: 300_000,
  reporter: 'list',
  workers: 1,
  use: {
    channel: 'chrome',
    headless: true,
    baseURL: 'http://localhost:5175',
  },
  webServer: {
    command: 'npx vite build --mode development --outDir dist-real --emptyOutDir --logLevel warn && cp local-network.json dist-real/ && npx vite preview --outDir dist-real --port 5175 --strictPort',
    env: { NODE_ENV: 'development', VITE_WALLET: 'real', VITE_NETWORK: 'local' },
    url: 'http://localhost:5175/',
    reuseExistingServer: false,
    timeout: 120_000,
  },
});

import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from '@playwright/test';

// The real wallet in Chrome on Stellar's public testnet (npm run
// test:browser:testnet), never by accident: it refuses to run without
// MANATEE_ALLOW_TESTNET=1, which only that script sets. A development build
// with VITE_WALLET=real and VITE_NETWORK=testnet, served from localhost, so
// its passkeys belong to localhost (see onDevelopmentHost); the network file
// is copied in beside it for the test's faucet.
if (process.env.MANATEE_ALLOW_TESTNET !== '1') {
  throw new Error('testnet browser tests run only when asked for by name: npm run test:browser:testnet');
}
const file = process.env.MANATEE_NETWORK_FILE ?? join(tmpdir(), 'manatee-testnet', 'network.json');

export default defineConfig({
  testDir: 'e2e-local',
  testMatch: 'real-wallet.spec.ts',
  timeout: 900_000,
  reporter: 'list',
  workers: 1,
  projects: [{ name: 'testnet', use: { channel: 'chrome', headless: true, baseURL: 'http://localhost:5176' } }],
  webServer: {
    command: `npx vite build --mode development --outDir dist-testnet --emptyOutDir --logLevel warn && cp '${file}' dist-testnet/local-network.json && npx vite preview --outDir dist-testnet --port 5176 --strictPort`,
    env: { NODE_ENV: 'development', VITE_WALLET: 'real', VITE_NETWORK: 'testnet' },
    url: 'http://localhost:5176/',
    reuseExistingServer: false,
    timeout: 120_000,
  },
});

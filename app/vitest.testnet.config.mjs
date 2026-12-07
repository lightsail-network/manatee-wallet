import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';
import { manateePlugins } from './tooling/manatee-plugins.mjs';

/**
 * The real wallet service's end-to-end tests on Stellar's public testnet.
 * Never by accident: it runs only as `npm run test:e2e:testnet`, which sets
 * MANATEE_ALLOW_TESTNET=1. The network file is MANATEE_NETWORK_FILE, or
 * $TMPDIR/manatee-testnet/network.json. Ledgers take about five seconds.
 */
if (process.env.MANATEE_ALLOW_TESTNET !== '1') {
  throw new Error('testnet tests run only when asked for by name: npm run test:e2e:testnet');
}
const file = process.env.MANATEE_NETWORK_FILE ?? join(tmpdir(), 'manatee-testnet', 'network.json');

export default defineConfig({
  plugins: manateePlugins({ wallet: 'real', localNetwork: true }),
  define: { __MANATEE_NETWORK__: readFileSync(file, 'utf8'), __MANATEE_ALLOW_TESTNET__: 'true' },
  assetsInclude: ['**/*.wasm'],
  server: { fs: { allow: ['.', '../packages', '../contracts/target'] } },
  test: {
    environment: 'node',
    include: ['e2e-local/**/*.test.ts'],
    testTimeout: 1_800_000,
    hookTimeout: 600_000,
    fileParallelism: false,
  },
});

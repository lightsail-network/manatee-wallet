import { defineConfig } from 'vitest/config';
import { manateePlugins } from './tooling/manatee-plugins.mjs';

/**
 * The real wallet service against the local network of
 * contracts/scripts/local-network.sh (npm run test:e2e). Node, one file at a
 * time: every test builds on the wallet the one before left.
 */
export default defineConfig({
  plugins: manateePlugins({ wallet: 'real', localNetwork: true }),
  // The account code, read in by a test that installs a variant of it.
  assetsInclude: ['**/*.wasm'],
  server: { fs: { allow: ['.', '../packages', '../contracts/target'] } },
  test: {
    environment: 'node',
    include: ['e2e-local/**/*.test.ts'],
    testTimeout: 300_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
});

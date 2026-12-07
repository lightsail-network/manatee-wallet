import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';
import { manateePlugins } from './tooling/manatee-plugins.mjs';

/**
 * The real wallet service on the network of contracts/scripts/archive-network.sh,
 * where new entries are archived within seconds (npm run test:archive).
 * MANATEE_NETWORK_FILE selects another network file.
 */
const file = process.env.MANATEE_NETWORK_FILE ?? join(tmpdir(), 'manatee-archive', 'network.json');

export default defineConfig({
  plugins: manateePlugins({ wallet: 'real', localNetwork: true }),
  define: { __MANATEE_NETWORK__: readFileSync(file, 'utf8') },
  test: {
    environment: 'node',
    include: ['e2e-archive/**/*.test.ts'],
    testTimeout: 600_000,
    hookTimeout: 600_000,
    fileParallelism: false,
  },
});

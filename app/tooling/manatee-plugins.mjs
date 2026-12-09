// Build-time choices that decide what a bundle may contain. Shared by
// vite.config.ts and the vitest configs, so every build resolves them the same way.
//
// - virtual:manatee-wallet: src/wallet/createReal.ts for VITE_WALLET=real,
//   src/wallet/createMock.ts otherwise. A production build is always real
//   (vite.config.ts refuses anything else), so the mock is never in it.
// - virtual:manatee-connect: the same choice for the authorisation page
//   (src/connect/createReal.ts or createMock.ts).
// - virtual:manatee-local-network: app/local-network.json, only where a local
//   network may be used (development builds and tests); null in every other
//   build, so its addresses never ship.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..');
const WALLET = 'virtual:manatee-wallet';
const CONNECT = 'virtual:manatee-connect';
const LOCAL = 'virtual:manatee-local-network';

/**
 * @param {{ wallet: string | undefined; localNetwork: boolean }} choice
 * @returns {import('vite').Plugin[]}
 */
export function manateePlugins(choice) {
  return [
    {
      name: 'manatee-wallet',
      resolveId(id) {
        if (id !== WALLET) return null;
        return join(APP, 'src', 'wallet', choice.wallet === 'real' ? 'createReal.ts' : 'createMock.ts');
      },
    },
    {
      name: 'manatee-connect',
      resolveId(id) {
        if (id !== CONNECT) return null;
        return join(APP, 'src', 'connect', choice.wallet === 'real' ? 'createReal.ts' : 'createMock.ts');
      },
    },
    {
      name: 'manatee-local-network',
      resolveId(id) {
        return id === LOCAL ? `\0${LOCAL}` : null;
      },
      load(id) {
        if (id !== `\0${LOCAL}`) return null;
        const file = join(APP, 'local-network.json');
        if (!choice.localNetwork || !existsSync(file)) return 'export default null;';
        this.addWatchFile(file);
        return `export default ${JSON.stringify(JSON.parse(readFileSync(file, 'utf8')))};`;
      },
    },
  ];
}

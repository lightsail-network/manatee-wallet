/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** mainnet (default), testnet or local. See src/config/networks.ts. */
  readonly VITE_NETWORK?: string;
  /** mock (default) or real. See src/wallet/index.ts. */
  readonly VITE_WALLET?: string;
  /** The git commit a Cloudflare build is made from (scripts/build-for-cloudflare.sh). */
  readonly VITE_BUILD_COMMIT?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** The wallet this build runs against, chosen in vite.config.ts: never the mock in a production build. */
declare module 'virtual:manatee-wallet' {
  import type { NetworkConfig } from './config/networks';
  import type { QrScanner } from './device/scanner';
  import type { WalletService } from './wallet/WalletService';
  export function createWallet(network: NetworkConfig): { wallet: WalletService; scanner: QrScanner };
}

/** The authorisation page's wallet, chosen the same way: never the mock in a production build. */
declare module 'virtual:manatee-connect' {
  import type { NetworkConfig } from './config/networks';
  import type { ConnectSetup } from './connect/setup';
  export function createConnect(network: NetworkConfig, state?: string | null): ConnectSetup;
}

/** app/local-network.json in development builds and tests; null in every other build. */
declare module 'virtual:manatee-local-network' {
  const file: unknown;
  export default file;
}

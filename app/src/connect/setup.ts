import type { ConnectDev } from './ConnectApp';
import type { ConnectService } from './service';
import type { Transport } from './transport';

/** What the page runs with: the wallet, the window it talks through, and development options. */
export interface ConnectSetup {
  service: ConnectService;
  transport: Transport;
  dev?: ConnectDev;
}

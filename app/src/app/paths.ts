import type { NetworkId } from '../config/networks';
import type { Stroops } from '../lib/amount';
import type { CreationStage, FeeNeed, SubmissionKind, TicketOf } from '../wallet/types';

export const PATHS = {
  welcome: '/welcome',
  unsupported: '/unsupported',
  create: '/create',
  recoveryCode: '/create/recovery-code',
  verify: '/create/verify',
  activate: '/create/activate',
  settingUp: '/create/setting-up',
  ready: '/create/ready',
  signIn: '/signin',
  join: '/join',
  home: '/home',
  send: '/send',
  review: '/send/review',
  status: '/send/status',
  swap: '/swap',
  swapReview: '/swap/review',
  swapStatus: '/swap/status',
  receive: '/receive',
  topUp: '/top-up',
  settings: '/settings',
  addPasskey: '/settings/add-passkey',
  addDevice: '/settings/add-device',
  protection: (id: string, turn: 'on' | 'off') => `/settings/protection/${encodeURIComponent(id)}?turn=${turn}`,
  recoverySettings: '/settings/recovery-code',
  replaceRecovery: '/settings/recovery-code/replace',
  feeAccount: '/settings/fee-account',
  contacts: '/settings/contacts',
  contactsQr: '/settings/contacts/qr',
  contactsScan: '/settings/contacts/scan',
  contactsImport: '/settings/contacts/import',
  network: '/settings/network',
  dev: '/dev',
} as const;

/** Where an unfinished creation continues. */
export function creationPath(stage: CreationStage): string {
  switch (stage) {
    case 'recovery-code':
      return PATHS.recoveryCode;
    case 'activate':
    case 'setup':
      return PATHS.activate;
    case 'resume':
      return PATHS.welcome;
  }
}

/**
 * Router state for the top-up page: the page to go back to, and what its
 * transaction needs when that was short. Amounts are strings: router state
 * must survive JSON.stringify, or Chrome on iOS loads the next page afresh,
 * which ends the session (e2e/history.spec.ts).
 */
export interface TopUpState {
  from: string;
  need: { fee: string; locks: string } | null;
  /** What the Relay account was just told to keep, when that is what it is for. */
  keep?: string;
}

export function topUpState(from: string, need: FeeNeed | null, keep?: Stroops): TopUpState {
  return { from, need: need && { fee: String(need.fee), locks: String(need.locks) }, ...(keep === undefined ? {} : { keep: String(keep) }) };
}

/** Router state for a review gone back to from the top-up page: what it shows is read again. */
export interface ReviewState {
  readAgain: true;
}

/** Where a submission is followed until it is settled. */
export function statusPath(ticket: TicketOf<SubmissionKind>): string {
  switch (ticket.kind) {
    case 'send':
      return PATHS.status;
    case 'swap':
      return PATHS.swapStatus;
    case 'top-up':
      return PATHS.topUp;
  }
}

/** The recovery tool, on its own site. */
export const RECOVERY_TOOL_URL = 'https://recovery.manateewallet.com';

/** The Terms of Use, on the website, the same for every network. */
export const TERMS_URL = 'https://manateewallet.com/terms';

/** How to check that the live wallet is the one built from the source: a section of DEVELOPMENT.md. */
export const VERIFY_BUILD_URL = 'https://github.com/lightsail-network/manatee-wallet/blob/main/DEVELOPMENT.md#checking-a-release';

/** StellarExpert's name for a network; a local network has no explorer. */
const EXPLORER: Record<NetworkId, string | null> = { mainnet: 'public', testnet: 'testnet', local: null };
export const explorerContract = (network: NetworkId, address: string): string | null =>
  EXPLORER[network] === null ? null : `https://stellar.expert/explorer/${EXPLORER[network]}/contract/${address}`;
export const explorerTx = (network: NetworkId, hash: string): string | null =>
  EXPLORER[network] === null ? null : `https://stellar.expert/explorer/${EXPLORER[network]}/tx/${hash}`;

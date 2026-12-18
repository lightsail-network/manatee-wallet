// Only in a build made with MANATEE_WALLET_URL set: the page talks to a
// development wallet instead of testnet.manateewallet.com. build.mjs puts
// this module in place of the SDK; the cells' code stays the same.
//
// The SDK itself opens a wallet on localhost at most. A development wallet
// behind a tunnel (an https host, for trying it on a phone) is set here, in
// this page's own build, and nowhere in the published package.

import { ManateeWallet as Wallet } from 'manatee-wallet-sdk-source';

export * from 'manatee-wallet-sdk-source';

/* global DEV_WALLET_URL, TESTNET_RPC */
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(DEV_WALLET_URL);

export class ManateeWallet extends Wallet {
  constructor(options) {
    // A wallet on localhost has no RPC of its own in the SDK: this page is
    // for testnet, and its policy allows the testnet RPC only.
    super(LOCAL ? { rpcUrl: TESTNET_RPC, ...options, walletUrl: DEV_WALLET_URL } : options);
    if (!LOCAL) this.walletOrigin = DEV_WALLET_URL;
  }
}

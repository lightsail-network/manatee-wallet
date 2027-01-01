// Every screen and state of the app, as a mock-wallet setup plus a path.
// Development only.

import { muxAddress } from '@manatee/core';
import { type Stroops, xlm } from '../../lib/amount';
import type { MockSetup } from '../../wallet/mock/MockWalletService';
import { PATHS } from '../../app/paths';
import { CONNECT_STATES } from '../../connect/mock/scenarios';
import { SAMPLE_CONTACTS, sampleContacts } from '../../wallet/mock/fixtures';

export interface DevEntry {
  label: string;
  setup: MockSetup;
  path: string;
  /** Ceremonies the mock confirms without a tap, to land past them. */
  autoConfirm?: number;
  /** Send screens start from this form (and its review, on the review path). `asset`: a listed asset's code. */
  send?: { to: string; amount: string; asset?: string; memo?: string };
  /** Swap screens start from this form (and its review, on the review path). By code; XLM to USDC unless given. */
  swap?: { from?: string; to?: string; amount: string };
  /** The top-up page is opened from this one: it goes back there. */
  from?: string;
  /** The network fee it is short for there. */
  need?: Stroops;
  /** Overrides the speed of the mock's waits: 0 lands on a result at once, 3 holds a progress step. */
  speed?: number;
}

/** The authorisation page is a document of its own: its states open with a full page load. */
export function isOwnDocument(path: string): boolean {
  return path.startsWith('/connect');
}

export interface DevScreen {
  name: string;
  states: DevEntry[];
}

const SIGNED_IN: MockSetup = { signedIn: true };
/** Other assets held: three fit on home; nine fold behind "6 more". */
const FEW_ASSETS: MockSetup = { signedIn: true, assets: { USDC: xlm(250), AQUA: xlm(18_400), BTC: 41_250n } };
const MANY_ASSETS: MockSetup = {
  signedIn: true,
  assets: { yXLM: xlm(500), USDC: xlm(250), AQUA: xlm(18_400), BTC: 41_250n, EURC: xlm(120), CETES: xlm(1520), PYUSD: xlm(75), XRF: xlm(2000), BLND: xlm(312, 5_500_000) },
};
/** Enough USDC to move the price of an asset with little in its pools. */
const RICH: MockSetup = { signedIn: true, assets: { USDC: xlm(1520), AQUA: xlm(18_400), BTC: 41_250n } };
/** Every transaction costs more than the fee balance has. */
const DEAR_FEE = xlm(6, 800_000);
const DEAR: MockSetup = { signedIn: true, flags: { networkFee: DEAR_FEE } };
const RELAY: MockSetup = { signedIn: true, feeAssets: { USDC: 0n, EURC: 0n } };
const MANY_RELAY: MockSetup = { signedIn: true, feeAssets: { USDC: 0n, EURC: 0n, AQUA: 0n, yXLM: 0n, BTC: 0n, PYUSD: 0n, XRF: 0n } };
const ARRIVED: MockSetup = { signedIn: true, feeAssets: { USDC: 0n, AQUA: xlm(4200) } };
const ACCOUNT = 'GDXKUJZDEGXDNCF32EPF3DHODZDOCIS2ILERNJFDBP4CAZQOIUCMT2LM';
const CONTRACT = 'CDLZPFT7V4SEH2KVJ72CEUVW75EFR6ED2LMRUL7JZTEKGR4KXPLH4XWA';
/** An exchange's address with a muxed ID built in, and a smart wallet's. */
const MUXED_ACCOUNT = muxAddress(ACCOUNT, 4417229n);
const MUXED_CONTRACT = muxAddress(CONTRACT, 58210n);
/** Saved addresses (lib/contacts.ts): Alice is ACCOUNT, My Binance an exchange with its memo, Bob a smart wallet. */
const CONTACTS: MockSetup = { signedIn: true, contacts: SAMPLE_CONTACTS };
const BINANCE = 'GABFQIK63R2NETJM7T673EAMZN4RJLLGP3OFUEJU5SZVTGWUKULZJNL6';
const BOB = 'CBQHNAXSI55GX2GN6D67GK7BHVPSLJUGZQEU7WJ5LKR5PNUCGLIMAO4K';
/** An address not saved yet. */
const RAY = 'GD6WU64OEP5C4LRBH6NK3MHYIA2ADN6K6II6EXPNVUR3ERBXT4AN4ACD';
const SECRET = 'SADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQP54X';

const at = (path: string, state?: string) => (state ? `${path}${path.includes('?') ? '&' : '?'}state=${state}` : path);
const creation = (stage: 'recovery-code' | 'activate' | 'setup' | 'resume', received = 0n): MockSetup => ({ creation: { stage, received } });

export const DEV_GROUPS: { title: string; screens: DevScreen[] }[] = [
  {
    title: 'Getting in',
    screens: [
      {
        name: 'Welcome',
        states: [
          { label: 'First visit', setup: {}, path: PATHS.welcome },
          { label: 'Unfinished setup on this device', setup: creation('resume'), path: PATHS.welcome },
          { label: 'Signing in', setup: {}, path: at(PATHS.welcome, 'signing-in') },
          { label: 'Network unavailable (5 s)', setup: { networkDownForMs: 5000 }, path: PATHS.welcome },
        ],
      },
      {
        name: 'Browser not supported',
        states: [
          { label: 'Checked before starting', setup: { flags: { environmentSupported: false } }, path: PATHS.create },
          { label: 'Found after creating a passkey', setup: {}, path: `${PATHS.unsupported}?after=create` },
          { label: 'Found after creating a passkey to join', setup: {}, path: `${PATHS.unsupported}?after=join` },
          { label: 'Network without the wallet yet', setup: {}, path: `${PATHS.unsupported}?reason=network` },
        ],
      },
      {
        name: 'Create your passkey',
        states: [
          { label: 'Start', setup: {}, path: PATHS.create },
          { label: 'Waiting: create', setup: {}, path: at(PATHS.create, 'create') },
          { label: 'Waiting: confirm again', setup: {}, path: at(PATHS.create, 'check') },
          { label: 'ML-DSA first made nothing', setup: {}, path: at(PATHS.create, 'ml-dsa-failed') },
          { label: 'No ML-DSA: P-256 from the list (tap twice)', setup: { flags: { mlDsaRefused: true } }, path: at(PATHS.create, 'create') },
          { label: 'Cancelled', setup: {}, path: at(PATHS.create, 'failed') },
          { label: 'Network lost after confirming again', setup: { flags: { actionNetworkOnce: true } }, path: at(PATHS.create, 'check'), autoConfirm: 1 },
          { label: 'Not supported after creating (tap twice)', setup: { flags: { prfAfterCreate: false } }, path: at(PATHS.create, 'create') },
        ],
      },
      {
        name: 'Save your recovery code',
        states: [
          { label: 'Words covered', setup: creation('recovery-code'), path: PATHS.recoveryCode },
          { label: 'Words shown', setup: creation('recovery-code'), path: at(PATHS.recoveryCode, 'shown') },
        ],
      },
      {
        name: 'Check your recovery code',
        states: [
          { label: 'Three words', setup: creation('recovery-code'), path: PATHS.verify },
          { label: 'Wrong word', setup: creation('recovery-code'), path: at(PATHS.verify, 'wrong') },
        ],
      },
      {
        name: 'Activate your wallet',
        states: [
          { label: 'Waiting (XLM arrives by itself)', setup: creation('activate'), path: PATHS.activate },
          { label: 'Not enough yet', setup: creation('activate', xlm(3)), path: PATHS.activate },
          { label: 'XLM arrived, setting up by itself', setup: creation('activate', xlm(25)), path: PATHS.activate, speed: 3 },
          { label: 'XLM arrived, setup stopped', setup: { ...creation('activate', xlm(25)), flags: { setupStopsOnce: true } }, path: PATHS.activate, speed: 0 },
          { label: 'XLM arrived, setup needs the passkey', setup: { ...creation('activate', xlm(25)), flags: { setupNeedsPasskey: true } }, path: PATHS.activate },
        ],
      },
      {
        name: 'Setting up your wallet',
        states: [
          { label: 'Running, then done', setup: creation('setup', xlm(25)), path: PATHS.settingUp },
          { label: 'Done', setup: creation('setup', xlm(25)), path: PATHS.settingUp, speed: 0 },
          { label: 'Stopped', setup: { ...creation('setup', xlm(25)), flags: { setupStopsOnce: true } }, path: PATHS.settingUp },
          { label: 'Asking for the passkey', setup: { ...creation('setup', xlm(25)), flags: { setupNeedsPasskey: true } }, path: PATHS.settingUp },
        ],
      },
      { name: 'Your wallet is ready', states: [{ label: 'Ready', setup: SIGNED_IN, path: PATHS.ready }] },
      {
        name: 'Sign in',
        states: [
          { label: 'Start', setup: {}, path: PATHS.signIn },
          { label: 'Waiting', setup: {}, path: at(PATHS.signIn, 'waiting') },
          { label: 'Finishing an interrupted change', setup: { flags: { signIn: 'finishing' } }, path: at(PATHS.signIn, 'waiting'), autoConfirm: 1 },
          { label: 'Unfinished wallet', setup: creation('resume'), path: at(`${PATHS.signIn}?resume=1`, 'waiting'), autoConfirm: 1 },
          { label: 'Started on another device', setup: { flags: { signIn: 'other-device' } }, path: at(PATHS.signIn, 'waiting'), autoConfirm: 1 },
          { label: 'Another device, move out gets no answer', setup: { flags: { signIn: 'other-device', moveOutNoAnswerOnce: true } }, path: at(PATHS.signIn, 'waiting'), autoConfirm: 1 },
          { label: 'No wallet', setup: { flags: { signIn: 'no-wallet' } }, path: at(PATHS.signIn, 'waiting'), autoConfirm: 1 },
          { label: 'Passkey removed', setup: { flags: { signIn: 'removed' } }, path: at(PATHS.signIn, 'waiting'), autoConfirm: 1 },
          { label: 'Fee key not on the Relay account', setup: { flags: { signIn: 'fee-key-missing' } }, path: at(PATHS.signIn, 'waiting'), autoConfirm: 1 },
          { label: 'ML-DSA passkey key unavailable', setup: { flags: { signIn: 'key-unavailable' } }, path: at(PATHS.signIn, 'waiting'), autoConfirm: 1 },
          { label: 'Browser not supported', setup: { flags: { signIn: 'unsupported' } }, path: at(PATHS.signIn, 'waiting'), autoConfirm: 1 },
          { label: 'Protection switch stopped half way', setup: { flags: { signIn: 'protection-half-done' } }, path: at(PATHS.signIn, 'waiting'), autoConfirm: 1 },
          { label: 'Network unavailable (5 s)', setup: { networkDownForMs: 5000 }, path: at(PATHS.signIn, 'waiting'), autoConfirm: 1 },
        ],
      },
      {
        name: 'Add this device to a wallet',
        states: [
          { label: 'Pairing code (tap the camera box to scan)', setup: {}, path: PATHS.join },
          { label: 'Not a pairing code', setup: {}, path: at(PATHS.join, 'bad-code') },
          { label: 'Create passkey', setup: {}, path: at(PATHS.join, 'create') },
          { label: 'ML-DSA first made nothing', setup: {}, path: at(PATHS.join, 'ml-dsa-failed') },
          { label: 'Creating', setup: {}, path: at(PATHS.join, 'creating') },
          { label: 'New passkey confirms', setup: {}, path: at(PATHS.join, 'creating'), autoConfirm: 1 },
          { label: 'Show request, ML-DSA passkey', setup: {}, path: at(PATHS.join, 'creating'), autoConfirm: 2 },
          { label: 'Show request, P-256 passkey', setup: {}, path: at(PATHS.join, 'creating-p256'), autoConfirm: 2 },
          { label: 'Done (after the wait)', setup: {}, path: at(PATHS.join, 'creating'), autoConfirm: 2, speed: 0.2 },
          { label: 'Not supported after creating (P-256)', setup: { flags: { newPasskeyUnsupportedOnce: true } }, path: at(PATHS.join, 'creating-p256'), autoConfirm: 1 },
        ],
      },
    ],
  },
  {
    title: 'Everyday',
    screens: [
      {
        name: 'Home',
        states: [
          { label: 'Normal', setup: SIGNED_IN, path: PATHS.home },
          { label: 'Post-quantum passkey in use', setup: { ...SIGNED_IN, wallet: 'all-pq' }, path: PATHS.home },
          { label: 'Fee balance low', setup: { ...SIGNED_IN, fee: 'low' }, path: PATHS.home },
          { label: 'Network without swaps', setup: { ...FEW_ASSETS, flags: { noSwaps: true } }, path: PATHS.home },
          { label: 'Fee balance empty', setup: { ...SIGNED_IN, fee: 'empty' }, path: PATHS.home },
          { label: 'Moving in from Relay account', setup: { ...SIGNED_IN, incoming: true }, path: PATHS.home },
          { label: 'Balance with seven decimals', setup: { ...SIGNED_IN, balance: 99_968_034_848n }, path: PATHS.home },
          { label: 'Very large balance', setup: { ...SIGNED_IN, balance: 123_456_789_012_345_678n }, path: PATHS.home },
          { label: 'Unknown account code', setup: { ...SIGNED_IN, unknownCode: true }, path: PATHS.home },
          { label: 'Three other assets', setup: FEW_ASSETS, path: PATHS.home },
          { label: 'Nine other assets, folded', setup: MANY_ASSETS, path: PATHS.home },
          { label: 'Nine other assets, open', setup: MANY_ASSETS, path: at(PATHS.home, 'open') },
          { label: 'AQUA moving in', setup: ARRIVED, path: PATHS.home },
          { label: 'Network unavailable (5 s)', setup: { ...SIGNED_IN, networkDownForMs: 5000 }, path: PATHS.home },
        ],
      },
      {
        name: 'Send',
        states: [
          { label: 'Empty', setup: SIGNED_IN, path: PATHS.send },
          { label: 'To an account', setup: SIGNED_IN, path: PATHS.send, send: { to: ACCOUNT, amount: '40' } },
          { label: 'With a memo', setup: SIGNED_IN, path: PATHS.send, send: { to: ACCOUNT, amount: '150', memo: '4417229' } },
          { label: 'To an M address', setup: SIGNED_IN, path: PATHS.send, send: { to: MUXED_ACCOUNT, amount: '150' } },
          { label: 'To a smart wallet', setup: SIGNED_IN, path: PATHS.send, send: { to: CONTRACT, amount: '25' } },
          { label: 'To a W address', setup: SIGNED_IN, path: PATHS.send, send: { to: MUXED_CONTRACT, amount: '25' } },
          { label: 'Errors', setup: SIGNED_IN, path: PATHS.send, send: { to: ACCOUNT.slice(0, 47), amount: '1500' } },
          { label: 'Secret key pasted', setup: SIGNED_IN, path: PATHS.send, send: { to: SECRET, amount: '10' } },
          { label: 'Other assets held', setup: FEW_ASSETS, path: PATHS.send },
          { label: 'Choosing the asset', setup: MANY_ASSETS, path: at(PATHS.send, 'pick') },
          { label: 'USDC to an account', setup: FEW_ASSETS, path: PATHS.send, send: { to: ACCOUNT, amount: '100', asset: 'USDC' } },
          { label: "Account can't receive USDC", setup: { ...FEW_ASSETS, flags: { noTrustline: true } }, path: at(PATHS.send, 'submit'), send: { to: ACCOUNT, amount: '100', asset: 'USDC' } },
          { label: 'Choosing a contact', setup: CONTACTS, path: at(PATHS.send, 'contacts') },
          { label: 'Contacts, none saved', setup: SIGNED_IN, path: at(PATHS.send, 'contacts') },
          { label: 'Contacts, with search', setup: { ...CONTACTS, contacts: sampleContacts(24) }, path: at(PATHS.send, 'contacts') },
          { label: 'A contact chosen', setup: CONTACTS, path: PATHS.send, send: { to: ACCOUNT, amount: '40' } },
          { label: 'An exchange contact chosen', setup: CONTACTS, path: PATHS.send, send: { to: BINANCE, amount: '150', memo: '104472291' } },
          { label: 'A saved smart wallet typed', setup: CONTACTS, path: PATHS.send, send: { to: BOB, amount: '25' } },
          { label: 'A saved exchange without its memo', setup: CONTACTS, path: PATHS.send, send: { to: BINANCE, amount: '150', memo: '' } },
        ],
      },
      {
        name: 'Review send',
        states: [
          { label: 'To an account', setup: SIGNED_IN, path: PATHS.review, send: { to: ACCOUNT, amount: '40' } },
          { label: 'With a memo', setup: SIGNED_IN, path: PATHS.review, send: { to: ACCOUNT, amount: '150', memo: '4417229' } },
          { label: 'To an M address', setup: SIGNED_IN, path: PATHS.review, send: { to: MUXED_ACCOUNT, amount: '150' } },
          { label: 'To a smart wallet', setup: SIGNED_IN, path: PATHS.review, send: { to: CONTRACT, amount: '25' } },
          { label: 'To a W address', setup: SIGNED_IN, path: PATHS.review, send: { to: MUXED_CONTRACT, amount: '25' } },
          { label: 'Waiting for passkey', setup: SIGNED_IN, path: at(PATHS.review, 'waiting'), send: { to: ACCOUNT, amount: '40' } },
          { label: 'Network unavailable while preparing', setup: { ...SIGNED_IN, flags: { preparationUnavailableOnce: true } }, path: PATHS.review, send: { to: ACCOUNT, amount: '40' } },
          { label: 'Refused while preparing', setup: { ...SIGNED_IN, flags: { preparationRefusedOnce: true } }, path: PATHS.review, send: { to: ACCOUNT, amount: '40' } },
          { label: 'Relay account too low', setup: DEAR, path: PATHS.review, send: { to: ACCOUNT, amount: '40' } },
          { label: 'USDC to an account', setup: FEW_ASSETS, path: PATHS.review, send: { to: ACCOUNT, amount: '100', asset: 'USDC' } },
          { label: 'XRF to a smart wallet', setup: MANY_ASSETS, path: PATHS.review, send: { to: CONTRACT, amount: '20', asset: 'XRF' } },
          { label: 'To a contact', setup: CONTACTS, path: PATHS.review, send: { to: ACCOUNT, amount: '40' } },
          { label: 'To an exchange contact', setup: CONTACTS, path: PATHS.review, send: { to: BINANCE, amount: '150', memo: '104472291' } },
        ],
      },
      {
        name: 'Send status',
        states: [
          { label: 'Through Relay account', setup: SIGNED_IN, path: at(PATHS.review, 'waiting'), send: { to: ACCOUNT, amount: '150', memo: '4417229' }, autoConfirm: 1 },
          { label: 'Adding EURC before sending', setup: MANY_ASSETS, path: at(PATHS.review, 'waiting'), send: { to: ACCOUNT, amount: '100', asset: 'EURC', memo: '' }, autoConfirm: 1, speed: 3 },
          { label: 'Second payment failed', setup: { ...SIGNED_IN, flags: { relayPaymentFails: true } }, path: at(PATHS.review, 'waiting'), send: { to: ACCOUNT, amount: '150', memo: '' }, autoConfirm: 1, speed: 0 },
          { label: 'Sending, then sent', setup: SIGNED_IN, path: at(PATHS.review, 'waiting'), send: { to: ACCOUNT, amount: '40' }, autoConfirm: 1 },
          { label: 'Sent', setup: SIGNED_IN, path: at(PATHS.review, 'waiting'), send: { to: ACCOUNT, amount: '40' }, autoConfirm: 1, speed: 0 },
          { label: 'Sent USDC', setup: FEW_ASSETS, path: at(PATHS.review, 'waiting'), send: { to: ACCOUNT, amount: '100', asset: 'USDC' }, autoConfirm: 1, speed: 0 },
          { label: 'Failed: new account under 1 XLM', setup: SIGNED_IN, path: at(PATHS.review, 'waiting'), send: { to: ACCOUNT, amount: '0.5' } },
          { label: 'Failed: network did not answer', setup: { ...SIGNED_IN, flags: { sendNoAnswerOnce: true } }, path: at(PATHS.review, 'waiting'), send: { to: ACCOUNT, amount: '40' }, autoConfirm: 1, speed: 0 },
          { label: 'Failed: refused by the network', setup: { ...SIGNED_IN, flags: { submissionRefusedOnce: true } }, path: at(PATHS.review, 'waiting'), send: { to: ACCOUNT, amount: '40' }, autoConfirm: 1, speed: 0 },
          { label: 'Expired (tap Try again)', setup: { ...SIGNED_IN, flags: { submissionExpiresOnce: true } }, path: at(PATHS.review, 'waiting'), send: { to: ACCOUNT, amount: '40' }, autoConfirm: 1, speed: 0 },
          { label: 'Sent to an address not saved', setup: CONTACTS, path: at(PATHS.review, 'waiting'), send: { to: RAY, amount: '40' }, autoConfirm: 1, speed: 0 },
          { label: 'Sent with a memo, not saved', setup: CONTACTS, path: at(PATHS.review, 'waiting'), send: { to: RAY, amount: '60', memo: '7731' }, autoConfirm: 1, speed: 0 },
          { label: 'Sent to a contact', setup: CONTACTS, path: at(PATHS.review, 'waiting'), send: { to: ACCOUNT, amount: '40' }, autoConfirm: 1, speed: 0 },
          { label: 'Sent, contacts full', setup: { ...CONTACTS, contacts: sampleContacts(200) }, path: at(PATHS.review, 'waiting'), send: { to: RAY, amount: '40' }, autoConfirm: 1, speed: 0 },
        ],
      },
      {
        name: 'Swap',
        states: [
          { label: 'Empty', setup: FEW_ASSETS, path: PATHS.swap },
          { label: 'Quoting', setup: { ...FEW_ASSETS, flags: { swapQuoteHangs: true } }, path: PATHS.swap, swap: { amount: '500' } },
          { label: 'Quoted', setup: FEW_ASSETS, path: PATHS.swap, swap: { amount: '500' } },
          { label: 'Price turned', setup: FEW_ASSETS, path: at(PATHS.swap, 'price-turned'), swap: { amount: '500' } },
          { label: 'Over balance', setup: FEW_ASSETS, path: PATHS.swap, swap: { amount: '2000' } },
          { label: 'No route', setup: { ...FEW_ASSETS, assets: { ...FEW_ASSETS.assets, ARST: xlm(52_000) } }, path: PATHS.swap, swap: { from: 'ARST', amount: '20000' } },
          { label: 'Network problem', setup: { ...FEW_ASSETS, flags: { swapQuoteUnavailableOnce: true } }, path: PATHS.swap, swap: { amount: '500' } },
          { label: 'Choosing what to pay', setup: FEW_ASSETS, path: at(PATHS.swap, 'pick-from'), swap: { amount: '500' } },
          { label: 'Choosing what to receive', setup: FEW_ASSETS, path: at(PATHS.swap, 'pick-to'), swap: { amount: '500' } },
          { label: 'Long amounts', setup: FEW_ASSETS, path: PATHS.swap, swap: { to: 'AQUA', amount: '1,284.5' } },
          { label: 'Very long amounts', setup: { ...FEW_ASSETS, balance: 1_234_567_891_234_567n }, path: PATHS.swap, swap: { to: 'AQUA', amount: '123456789.1234567' } },
          { label: 'Small amount', setup: FEW_ASSETS, path: PATHS.swap, swap: { from: 'USDC', to: 'BTC', amount: '100' } },
        ],
      },
      {
        name: 'Review swap',
        states: [
          { label: 'Review', setup: FEW_ASSETS, path: PATHS.swapReview, swap: { amount: '500' } },
          { label: 'Choosing the minimum', setup: FEW_ASSETS, path: at(PATHS.swapReview, 'margin'), swap: { amount: '500' } },
          { label: 'Waiting for passkey', setup: FEW_ASSETS, path: at(PATHS.swapReview, 'waiting'), swap: { amount: '500' } },
          { label: 'Took too long', setup: { ...FEW_ASSETS, flags: { swapPasskeyTooLateOnce: true } }, path: at(PATHS.swapReview, 'waiting'), swap: { amount: '500' }, autoConfirm: 1 },
          { label: 'Price moved', setup: { ...FEW_ASSETS, flags: { swapPriceFalls: true } }, path: PATHS.swapReview, swap: { amount: '500' } },
          { label: 'Below market', setup: RICH, path: PATHS.swapReview, swap: { from: 'USDC', to: 'BLND', amount: '300' } },
          { label: 'Far below market', setup: RICH, path: PATHS.swapReview, swap: { from: 'USDC', to: 'BLND', amount: '1000' } },
          { label: 'Far below market, agreed', setup: RICH, path: at(PATHS.swapReview, 'anyway'), swap: { from: 'USDC', to: 'BLND', amount: '1000' } },
          { label: 'Network unavailable while preparing', setup: { ...FEW_ASSETS, flags: { preparationUnavailableOnce: true } }, path: PATHS.swapReview, swap: { amount: '500' } },
          { label: 'Relay account too low', setup: { ...FEW_ASSETS, ...DEAR }, path: PATHS.swapReview, swap: { amount: '500' } },
        ],
      },
      {
        name: 'Swap status',
        states: [
          { label: 'Swapping', setup: FEW_ASSETS, path: at(PATHS.swapReview, 'waiting'), swap: { amount: '500' }, autoConfirm: 1, speed: 3 },
          { label: 'Swapped', setup: FEW_ASSETS, path: at(PATHS.swapReview, 'waiting'), swap: { amount: '500' }, autoConfirm: 1, speed: 0 },
          { label: 'Not swapped: price', setup: { ...FEW_ASSETS, flags: { swapPriceMovedOnce: true } }, path: at(PATHS.swapReview, 'waiting'), swap: { amount: '500' }, autoConfirm: 1, speed: 0 },
          { label: 'Not swapped: expired', setup: { ...FEW_ASSETS, flags: { swapExpiresOnce: true } }, path: at(PATHS.swapReview, 'waiting'), swap: { amount: '500' }, autoConfirm: 1, speed: 0 },
          { label: 'Not swapped: the earlier one went through', setup: { ...FEW_ASSETS, flags: { swapEarlierWentThroughOnce: true } }, path: at(PATHS.swapReview, 'waiting'), swap: { amount: '500' }, autoConfirm: 1, speed: 0 },
          { label: 'Not swapped: refused by the network', setup: { ...FEW_ASSETS, flags: { submissionRefusedOnce: true } }, path: at(PATHS.swapReview, 'waiting'), swap: { amount: '500' }, autoConfirm: 1, speed: 0 },
          { label: 'Not confirmed', setup: { ...FEW_ASSETS, flags: { sendNoAnswerOnce: true } }, path: at(PATHS.swapReview, 'waiting'), swap: { amount: '500' }, autoConfirm: 1, speed: 0 },
        ],
      },
      {
        name: 'Receive',
        states: [
          { label: 'Receive', setup: SIGNED_IN, path: PATHS.receive },
          { label: 'Supported assets', setup: SIGNED_IN, path: at(PATHS.receive, 'list') },
          { label: 'Relay address', setup: SIGNED_IN, path: at(PATHS.receive, 'relay') },
          { label: 'XLM arrived', setup: { ...SIGNED_IN, incoming: true }, path: at(PATHS.receive, 'relay') },
          { label: 'AQUA arrived', setup: ARRIVED, path: at(PATHS.receive, 'relay') },
          { label: 'Add an asset', setup: RELAY, path: at(PATHS.receive, 'add') },
          { label: 'Eight assets, folded', setup: MANY_RELAY, path: at(PATHS.receive, 'relay') },
          { label: 'Eight assets, open', setup: MANY_RELAY, path: at(PATHS.receive, 'open') },
          { label: 'Unknown assets', setup: { ...SIGNED_IN, flags: { networkDown: true } }, path: at(PATHS.receive, 'relay') },
        ],
      },
      {
        name: 'Top up fee balance',
        states: [
          { label: 'Review', setup: { ...SIGNED_IN, fee: 'low' }, path: PATHS.topUp },
          { label: 'Waiting for passkey', setup: { ...SIGNED_IN, fee: 'low' }, path: at(PATHS.topUp, 'waiting') },
          { label: 'More than the wallet can cover', setup: { ...SIGNED_IN, fee: 'low', balance: xlm(1) }, path: PATHS.topUp },
          { label: 'Moving', setup: { ...SIGNED_IN, fee: 'low' }, path: at(PATHS.topUp, 'waiting'), autoConfirm: 1, speed: 3 },
          { label: 'Done', setup: { ...SIGNED_IN, fee: 'low' }, path: at(PATHS.topUp, 'waiting'), autoConfirm: 1, speed: 0 },
          { label: 'For a swap', setup: FEW_ASSETS, path: PATHS.topUp, swap: { amount: '500' }, from: PATHS.swapReview, need: DEAR_FEE },
          { label: 'For a very high fee', setup: SIGNED_IN, path: PATHS.topUp, send: { to: ACCOUNT, amount: '40' }, from: PATHS.review, need: xlm(32, 7_400_000) },
          { label: 'For more than the wallet can cover', setup: { ...SIGNED_IN, balance: xlm(12, 5_000_000) }, path: PATHS.topUp, send: { to: ACCOUNT, amount: '4' }, from: PATHS.review, need: xlm(32, 7_400_000) },
          { label: 'Done, back to the swap', setup: FEW_ASSETS, path: at(PATHS.topUp, 'waiting'), swap: { amount: '500' }, from: PATHS.swapReview, need: DEAR_FEE, autoConfirm: 1, speed: 0 },
          { label: 'Done, back to the send', setup: SIGNED_IN, path: at(PATHS.topUp, 'waiting'), send: { to: ACCOUNT, amount: '40' }, from: PATHS.review, need: DEAR_FEE, autoConfirm: 1, speed: 0 },
        ],
      },
    ],
  },
  {
    title: 'Settings and keys',
    screens: [
      {
        name: 'Settings',
        states: [
          { label: 'Normal', setup: SIGNED_IN, path: PATHS.settings },
          { label: 'About overall protection', setup: SIGNED_IN, path: at(PATHS.settings, 'info') },
          { label: 'All passkeys post-quantum', setup: { ...SIGNED_IN, wallet: 'all-pq' }, path: PATHS.settings },
          { label: 'With a custom rule', setup: { ...SIGNED_IN, wallet: 'with-custom' }, path: PATHS.settings },
          { label: 'With an ML-DSA passkey', setup: { ...SIGNED_IN, wallet: 'with-ml-dsa' }, path: PATHS.settings },
          { label: 'Network unavailable (5 s)', setup: { ...SIGNED_IN, networkDownForMs: 5000 }, path: PATHS.settings },
          { label: 'Sheet: rename', setup: SIGNED_IN, path: at(PATHS.settings, 'rename') },
          { label: 'Sheet: rename, confirming', setup: SIGNED_IN, path: at(PATHS.settings, 'rename-wait') },
          { label: 'Sheet: rename, no answer', setup: { ...SIGNED_IN, flags: { accountChangeNoAnswerOnce: true } }, path: at(PATHS.settings, 'rename-wait'), autoConfirm: 1, speed: 0 },
          { label: 'Sheet: rename, expired (Try again asks again)', setup: { ...SIGNED_IN, flags: { accountChangeExpiresOnce: true } }, path: at(PATHS.settings, 'rename-wait'), autoConfirm: 1, speed: 0 },
          { label: 'Sheet: remove manatee#02', setup: SIGNED_IN, path: at(PATHS.settings, 'remove') },
          { label: 'Sheet: remove, refused while preparing', setup: { ...SIGNED_IN, flags: { preparationRefusedOnce: true } }, path: at(PATHS.settings, 'remove') },
          { label: 'Sheet: remove, confirming', setup: SIGNED_IN, path: at(PATHS.settings, 'remove-wait') },
          { label: 'Sheet: removing', setup: SIGNED_IN, path: at(PATHS.settings, 'remove-wait'), autoConfirm: 1, speed: 3 },
          { label: 'Sheet: remove did not finish', setup: { ...SIGNED_IN, flags: { operationStopsOnce: true } }, path: at(PATHS.settings, 'remove-wait'), autoConfirm: 1, speed: 0 },
          { label: 'Sheet: cannot remove itself', setup: SIGNED_IN, path: at(PATHS.settings, 'self') },
          { label: 'Sheet: language', setup: SIGNED_IN, path: at(PATHS.settings, 'language') },
          { label: 'Sheet: about', setup: SIGNED_IN, path: at(PATHS.settings, 'about') },
        ],
      },
      {
        name: 'Add a passkey',
        states: [
          { label: 'Choose', setup: SIGNED_IN, path: PATHS.addPasskey },
          { label: 'Name', setup: SIGNED_IN, path: at(PATHS.addPasskey, 'name') },
          { label: 'ML-DSA first made nothing', setup: SIGNED_IN, path: at(PATHS.addPasskey, 'ml-dsa-failed') },
          { label: 'Creating', setup: SIGNED_IN, path: at(PATHS.addPasskey, 'creating') },
          { label: 'New passkey confirms', setup: SIGNED_IN, path: at(PATHS.addPasskey, 'creating'), autoConfirm: 1 },
          { label: 'Confirming by itself', setup: SIGNED_IN, path: at(PATHS.addPasskey, 'creating'), autoConfirm: 2, speed: 3 },
          { label: 'Confirm', setup: { ...SIGNED_IN, flags: { untappedRefused: true } }, path: at(PATHS.addPasskey, 'creating'), autoConfirm: 2 },
          { label: 'Adding', setup: SIGNED_IN, path: at(PATHS.addPasskey, 'creating'), autoConfirm: 3, speed: 3 },
          { label: 'Did not finish', setup: { ...SIGNED_IN, flags: { operationStopsOnce: true } }, path: at(PATHS.addPasskey, 'creating'), autoConfirm: 3, speed: 0 },
          { label: 'Did not finish, network unavailable', setup: { ...SIGNED_IN, flags: { operationStopsOnce: true, retryUnavailableOnce: true } }, path: at(PATHS.addPasskey, 'creating'), autoConfirm: 3, speed: 0 },
          { label: 'Cannot finish', setup: { ...SIGNED_IN, flags: { operationRefusedOnce: true } }, path: at(PATHS.addPasskey, 'creating'), autoConfirm: 3, speed: 0 },
          { label: 'Done', setup: SIGNED_IN, path: at(PATHS.addPasskey, 'creating'), autoConfirm: 3, speed: 0 },
          { label: 'Not supported (P-256)', setup: { ...SIGNED_IN, flags: { newPasskeyUnsupportedOnce: true } }, path: at(PATHS.addPasskey, 'creating-p256'), autoConfirm: 1 },
          { label: 'Done, P-256 with post-quantum protection', setup: { ...SIGNED_IN, flags: { mlDsaRefused: true } }, path: at(PATHS.addPasskey, 'creating'), autoConfirm: 3, speed: 0 },
          { label: 'Already in this password manager', setup: { ...SIGNED_IN, flags: { newPasskeyExistsOnce: true } }, path: at(PATHS.addPasskey, 'creating'), autoConfirm: 1 },
        ],
      },
      {
        name: 'Add another device',
        states: [
          { label: 'Pairing code', setup: SIGNED_IN, path: PATHS.addDevice },
          { label: 'Take in request', setup: SIGNED_IN, path: at(PATHS.addDevice, 'scan') },
          { label: 'Checked', setup: SIGNED_IN, path: at(PATHS.addDevice, 'check') },
          { label: 'Confirming', setup: SIGNED_IN, path: at(PATHS.addDevice, 'confirm') },
          { label: 'Adding', setup: SIGNED_IN, path: at(PATHS.addDevice, 'confirm'), autoConfirm: 1, speed: 3 },
          { label: 'Did not finish', setup: { ...SIGNED_IN, flags: { operationStopsOnce: true } }, path: at(PATHS.addDevice, 'confirm'), autoConfirm: 1, speed: 0 },
          { label: 'Done', setup: SIGNED_IN, path: at(PATHS.addDevice, 'confirm'), autoConfirm: 1, speed: 0 },
          { label: 'Failed checks', setup: { ...SIGNED_IN, flags: { addRequestOrigin: 'testnet.manateewallet.com' } }, path: at(PATHS.addDevice, 'check') },
          { label: 'Already added', setup: { ...SIGNED_IN, flags: { addRequestAlreadyAdded: true } }, path: at(PATHS.addDevice, 'check') },
        ],
      },
      {
        name: 'Post-quantum protection',
        states: [
          { label: 'Turn on', setup: SIGNED_IN, path: PATHS.protection('pk-1', 'on') },
          { label: 'Step 1', setup: SIGNED_IN, path: at(PATHS.protection('pk-1', 'on'), 'step1') },
          { label: 'After step 1', setup: SIGNED_IN, path: at(PATHS.protection('pk-1', 'on'), 'step1'), autoConfirm: 1 },
          { label: 'Step 2', setup: SIGNED_IN, path: at(PATHS.protection('pk-1', 'on'), 'step2') },
          { label: 'Done', setup: SIGNED_IN, path: at(PATHS.protection('pk-1', 'on'), 'step2'), autoConfirm: 1 },
          { label: 'Going back', setup: SIGNED_IN, path: at(PATHS.protection('pk-1', 'on'), 'undo') },
          { label: 'Back as it was', setup: SIGNED_IN, path: at(PATHS.protection('pk-1', 'on'), 'undo'), autoConfirm: 1 },
          { label: 'Step 1 stopped', setup: { ...SIGNED_IN, flags: { protectionMismatchOnce: true } }, path: at(PATHS.protection('pk-1', 'on'), 'step1'), autoConfirm: 1 },
          { label: 'Step 1, no answer', setup: { ...SIGNED_IN, flags: { accountChangeNoAnswerOnce: true } }, path: at(PATHS.protection('pk-1', 'on'), 'step1'), autoConfirm: 1, speed: 0 },
          { label: 'Step 2, expired (Try again asks again)', setup: { ...SIGNED_IN, flags: { accountChangeExpiresOnce: true } }, path: at(PATHS.protection('pk-1', 'on'), 'step2'), autoConfirm: 1, speed: 0 },
          { label: 'Turn off', setup: SIGNED_IN, path: PATHS.protection('pk-2', 'off') },
          { label: 'Off, after step 1', setup: SIGNED_IN, path: at(PATHS.protection('pk-2', 'off'), 'step1'), autoConfirm: 1 },
          { label: 'Off, done', setup: SIGNED_IN, path: at(PATHS.protection('pk-2', 'off'), 'step2'), autoConfirm: 1 },
        ],
      },
      {
        name: 'Recovery code',
        states: [
          { label: 'Recovery code', setup: SIGNED_IN, path: PATHS.recoverySettings },
          { label: 'No recovery code rule', setup: { ...SIGNED_IN, noRecoveryRule: true }, path: PATHS.recoverySettings },
          { label: 'Network unavailable (5 s)', setup: { ...SIGNED_IN, networkDownForMs: 5000 }, path: PATHS.recoverySettings },
          { label: 'Replace', setup: SIGNED_IN, path: PATHS.replaceRecovery },
          { label: 'New words', setup: SIGNED_IN, path: at(PATHS.replaceRecovery, 'words') },
          { label: 'Type back', setup: SIGNED_IN, path: at(PATHS.replaceRecovery, 'verify') },
          { label: 'Confirm', setup: SIGNED_IN, path: at(PATHS.replaceRecovery, 'confirm') },
          { label: 'Confirming', setup: SIGNED_IN, path: at(PATHS.replaceRecovery, 'wait') },
          { label: 'Replacing', setup: SIGNED_IN, path: at(PATHS.replaceRecovery, 'wait'), autoConfirm: 1, speed: 3 },
          { label: 'Did not finish', setup: { ...SIGNED_IN, flags: { operationStopsOnce: true } }, path: at(PATHS.replaceRecovery, 'wait'), autoConfirm: 1, speed: 0 },
          { label: 'Done', setup: SIGNED_IN, path: at(PATHS.replaceRecovery, 'wait'), autoConfirm: 1, speed: 0 },
        ],
      },
      {
        name: 'Relay account',
        states: [
          { label: 'Relay account', setup: SIGNED_IN, path: PATHS.feeAccount },
          { label: 'Takes USDC and EURC', setup: RELAY, path: PATHS.feeAccount },
          { label: 'Eight assets, folded', setup: MANY_RELAY, path: PATHS.feeAccount },
          { label: 'Eight assets, open', setup: MANY_RELAY, path: at(PATHS.feeAccount, 'open') },
          { label: 'Add an asset', setup: RELAY, path: at(PATHS.feeAccount, 'add') },
          { label: 'Too low to add an asset', setup: { ...SIGNED_IN, fee: 'empty' }, path: at(PATHS.feeAccount, 'adding') },
          { label: 'Adding did not finish', setup: { ...SIGNED_IN, flags: { operationStopsOnce: true } }, path: at(PATHS.feeAccount, 'adding'), speed: 0 },
          { label: 'Amount to keep', setup: RELAY, path: at(PATHS.feeAccount, 'keep') },
          { label: 'Keeps 10 XLM', setup: { ...RELAY, keep: xlm(10) }, path: PATHS.feeAccount },
          { label: 'Changing the amount', setup: SIGNED_IN, path: at(PATHS.feeAccount, 'keeping'), speed: 3 },
          { label: 'Changing the amount did not finish', setup: { ...SIGNED_IN, flags: { operationStopsOnce: true } }, path: at(PATHS.feeAccount, 'keeping'), speed: 0 },
          { label: 'Too low to change the amount', setup: { ...SIGNED_IN, fee: 'empty' }, path: at(PATHS.feeAccount, 'keeping') },
          { label: 'Top up after choosing 10 XLM', setup: SIGNED_IN, path: at(PATHS.feeAccount, 'keeping'), speed: 0 },
          { label: 'Remove USDC', setup: RELAY, path: at(PATHS.feeAccount, 'remove') },
          { label: 'Removing USDC', setup: { ...SIGNED_IN, feeAssets: { USDC: xlm(250) } }, path: at(PATHS.feeAccount, 'removing'), speed: 3 },
        ],
      },
      {
        name: 'Contacts',
        states: [
          { label: 'Contacts', setup: CONTACTS, path: PATHS.contacts },
          { label: 'None yet', setup: SIGNED_IN, path: PATHS.contacts },
          { label: 'At the limit', setup: { ...CONTACTS, contacts: sampleContacts(200) }, path: PATHS.contacts },
          { label: 'Add an address', setup: CONTACTS, path: at(PATHS.contacts, 'add') },
          { label: 'Edit', setup: CONTACTS, path: at(PATHS.contacts, 'edit') },
          { label: 'Delete', setup: CONTACTS, path: at(PATHS.contacts, 'delete') },
          { label: 'Export', setup: CONTACTS, path: at(PATHS.contacts, 'export') },
          { label: 'Export: QR code', setup: CONTACTS, path: PATHS.contactsQr },
          { label: 'Export: QR code of 200 contacts', setup: { ...CONTACTS, contacts: sampleContacts(200) }, path: PATHS.contactsQr },
          { label: 'Export: file saved', setup: CONTACTS, path: at(PATHS.contacts, 'file-saved') },
          { label: 'Import', setup: CONTACTS, path: at(PATHS.contacts, 'import') },
          { label: 'Import: not a contacts file', setup: CONTACTS, path: at(PATHS.contacts, 'bad-file') },
          { label: 'Import: scan (tap the camera box)', setup: CONTACTS, path: PATHS.contactsScan },
          { label: 'Import: review', setup: CONTACTS, path: at(PATHS.contactsScan, 'review') },
          { label: 'Import: over the limit', setup: { ...CONTACTS, contacts: sampleContacts(198) }, path: at(PATHS.contactsScan, 'review') },
          { label: 'Import: added, two only here', setup: CONTACTS, path: at(PATHS.contactsScan, 'added') },
        ],
      },
      {
        name: 'Network',
        states: [
          { label: 'Default', setup: SIGNED_IN, path: PATHS.network },
          { label: 'Custom, connected', setup: SIGNED_IN, path: at(PATHS.network, 'custom-ok') },
          { label: 'Custom, not https', setup: SIGNED_IN, path: at(PATHS.network, 'custom-bad') },
          { label: 'Custom, wrong network', setup: SIGNED_IN, path: at(PATHS.network, 'custom-other') },
          { label: 'Custom, no answer', setup: SIGNED_IN, path: at(PATHS.network, 'custom-down') },
        ],
      },
    ],
  },
  {
    title: 'Authorization popup (/connect)',
    screens: [{ name: 'Authorization popup', states: CONNECT_STATES.map((s) => ({ label: s.label, setup: {}, path: `/connect?state=${s.id}` })) }],
  },
];

export function devEntryId(screen: string, label: string): string {
  const slug = (text: string) => text.toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `${slug(screen)}/${slug(label)}`;
}

export function findDevEntry(id: string): DevEntry | undefined {
  for (const group of DEV_GROUPS) {
    for (const screen of group.screens) {
      const entry = screen.states.find((e) => devEntryId(screen.name, e.label) === id);
      if (entry) return entry;
    }
  }
  return undefined;
}

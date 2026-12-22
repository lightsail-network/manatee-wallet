// Fixed data for the mock wallet. Addresses are real, checksummed StrKeys.

import { muxAddress, recoveryCodeFromEntropy } from '@manatee/core';
import { xlm } from '../../lib/amount';
import type { Contact } from '../../lib/contacts';

export const WALLET_ADDRESS = 'CBQHWL3K5YTDNVQX2MRPEJ4AG7ZSUOFCFRJUNOUYWQSOC4K4PN4L7K2M';
export const FEE_ACCOUNT = 'GABC7QTM2XKD4WNE5PLH6SRF3JVZNI54BEZR2EZGGGGW2TFSWFT4Q7XQ';

/** Sample destinations, also offered by the dev page. */
export const SAMPLE_ACCOUNT = 'GDXKUJZDEGXDNCF32EPF3DHODZDOCIS2ILERNJFDBP4CAZQOIUCMT2LM';
export const SAMPLE_CONTRACT = 'CDLZPFT7V4SEH2KVJ72CEUVW75EFR6ED2LMRUL7JZTEKGR4KXPLH4XWA';

/**
 * Real BIP-39 recovery codes (24 words with their checksum), from fixed
 * entropy so every run shows the same words. A real code comes from
 * @manatee/core's generateRecoveryCode().
 */
export const FIRST_RECOVERY_CODE: readonly string[] = recoveryCodeFromEntropy(Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) & 0xff)).split(' ');
export const NEW_RECOVERY_CODE: readonly string[] = recoveryCodeFromEntropy(Uint8Array.from({ length: 32 }, (_, i) => (i * 53 + 7) & 0xff)).split(' ');

export const CREATION_CHECK_POSITIONS = [3, 11, 19] as const;
export const REPLACE_CHECK_POSITIONS = [4, 11, 19] as const;

export const ESTABLISHED_BALANCE = xlm(1284, 5_000_000);
export const NETWORK_FEE = xlm(0, 100_000);
/** A swap costs more than a transfer: it goes through several contracts. */
export const SWAP_FEE = xlm(0, 200_000);

const contact = (name: string, address: string, memo = ''): Contact => ({ name, address, relay: memo !== '', memo });
const BINANCE = 'GABFQIK63R2NETJM7T673EAMZN4RJLLGP3OFUEJU5SZVTGWUKULZJNL6';
const MUM = 'GCFONE23AB7Y6C5YZOMKUKGETPIAJA4QOYLS5VNS4JHBGKRZCPYHDLW7';
const BOB = 'CBQHNAXSI55GX2GN6D67GK7BHVPSLJUGZQEU7WJ5LKR5PNUCGLIMAO4K';

/** Saved addresses: a person, an exchange with its memo, a smart wallet, family, a shop's M address. */
export const SAMPLE_CONTACTS: readonly Contact[] = [
  contact('Alice', SAMPLE_ACCOUNT),
  contact('My Binance', BINANCE, '104472291'),
  contact('Bob', BOB),
  contact('Mum', MUM),
  contact('Coffee shop', muxAddress(SAMPLE_ACCOUNT, 880417n)),
];

/**
 * Another device's contacts, as its QR code or file brings them: three saved
 * here already (Mum as Mom), Binance with another memo (a new contact whose
 * name is used here), and three more.
 */
export const OTHER_DEVICE_CONTACTS: readonly Contact[] = [
  contact('Alice', SAMPLE_ACCOUNT),
  contact('Bob', BOB),
  contact('Mom', MUM),
  contact('My Binance', BINANCE, '5520193'),
  contact('Carol', 'GBXIMWUKPHTRPY5RHD53FZNZFFWWQJIDYCOAX5TTPE3UDOLC5AVDLYFB'),
  contact('Kraken', 'GA5XIGA5C7QTPTWXQHY6MCJRMTRZDOSHR6EFIBNDQTCQHG262N4GGKTM', '88120334'),
  contact('Lena', 'GDNW7VGTMYOMIFAEQDKK27U7YHQQPGUUIJGOWFU5PBVLTMY2WWZKQCAU'),
];

/** The sample contacts, then shops at M addresses up to `count`. */
export function sampleContacts(count: number): Contact[] {
  const shops = Array.from({ length: Math.max(0, count - SAMPLE_CONTACTS.length) }, (_, i) => contact(`Shop ${String(i + 1).padStart(3, '0')}`, muxAddress(SAMPLE_ACCOUNT, BigInt(1000 + i))));
  return [...SAMPLE_CONTACTS, ...shops].slice(0, count);
}

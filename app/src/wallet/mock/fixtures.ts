// Fixed data for the mock wallet. Addresses are real, checksummed StrKeys.

import { recoveryCodeFromEntropy } from '@manatee/core';
import { xlm } from '../../lib/amount';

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

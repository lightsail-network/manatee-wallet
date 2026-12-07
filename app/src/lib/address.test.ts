import { describe, expect, it } from 'vitest';
import { checkDestination, checkMemoId, groupAddress, isAccountAddress, isContractAddress, shortAddress } from './address';
import { decodeAccountAddress, decodeMuxedAccountAddress, encodeStrKey, muxAddress } from '@manatee/core';
import { withMemoId } from './address';

const SECRET_VERSION = 18 << 3;

const WALLET = 'CBQHWL3K5YTDNVQX2MRPEJ4AG7ZSUOFCFRJUNOUYWQSOC4K4PN4L7K2M';
const FEE = 'GABC7QTM2XKD4WNE5PLH6SRF3JVZNI54BEZR2EZGGGGW2TFSWFT4Q7XQ';
const ACCOUNT = 'GDXKUJZDEGXDNCF32EPF3DHODZDOCIS2ILERNJFDBP4CAZQOIUCMT2LM';
const CONTRACT = 'CDLZPFT7V4SEH2KVJ72CEUVW75EFR6ED2LMRUL7JZTEKGR4KXPLH4XWA';
const own = { wallet: WALLET, feeAccount: FEE };

describe('addresses through @manatee/core', () => {
  it('accepts a known public key and rejects a changed character', () => {
    const known = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
    expect(isAccountAddress(known)).toBe(true);
    expect(isAccountAddress(known.replace('CCWN7', 'CCWN6'))).toBe(false);
    expect(isContractAddress(known)).toBe(false);
  });

  it('builds an M address from a G address and a memo ID, and a W address from a C address', () => {
    const muxed = withMemoId(ACCOUNT, 4417229n);
    expect(muxed).toMatch(/^M[A-Z2-7]{68}$/);
    const decoded = decodeMuxedAccountAddress(muxed ?? '');
    expect(decoded.publicKey).toEqual(decodeAccountAddress(ACCOUNT));
    expect(decoded.id).toBe(4417229n);
    expect(checkDestination(muxed ?? '')).toMatchObject({ ok: true, type: 'M' });
    expect(withMemoId(CONTRACT, 58210n)).toMatch(/^W[A-Z2-7]{68}$/);
    // A W address pasted as it is: a contract with a memo ID built in.
    const w = withMemoId(CONTRACT, 58210n) ?? '';
    expect(checkDestination(w, own)).toEqual({ ok: true, type: 'W', address: w });
    expect(checkDestination(w.slice(0, -1) + (w.endsWith('A') ? 'B' : 'A'), own)).toMatchObject({ ok: false });
  });
});

describe('checkDestination', () => {
  it('accepts G, M and C addresses, tidying spaces and case', () => {
    expect(checkDestination(ACCOUNT, own)).toEqual({ ok: true, type: 'G', address: ACCOUNT });
    expect(checkDestination(CONTRACT, own)).toEqual({ ok: true, type: 'C', address: CONTRACT });
    const pasted = ` ${ACCOUNT.slice(0, 20).toLowerCase()}\n${ACCOUNT.slice(20)} `;
    expect(checkDestination(pasted, own)).toEqual({ ok: true, type: 'G', address: ACCOUNT });
  });

  it('warns about a pasted secret key first', () => {
    const secret = encodeStrKey(SECRET_VERSION, new Uint8Array(32).fill(7));
    expect(checkDestination(secret, own)).toEqual({ ok: false, reason: 'secret-key' });
  });

  it('names the common mix-ups', () => {
    expect(checkDestination('', own)).toEqual({ ok: false, reason: 'empty' });
    expect(checkDestination('anna*example.com', own)).toEqual({ ok: false, reason: 'federation' });
    expect(checkDestination('0x52908400098527886E0F7030069857D2E4169EE7', own)).toEqual({ ok: false, reason: 'other-chain' });
    expect(checkDestination('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', own)).toEqual({ ok: false, reason: 'other-chain' });
    expect(checkDestination('XABC', own)).toEqual({ ok: false, reason: 'wrong-start' });
    expect(checkDestination('GABC-DEF', own)).toEqual({ ok: false, reason: 'bad-characters' });
  });

  it('counts characters for addresses that are cut short or too long', () => {
    expect(checkDestination(ACCOUNT.slice(0, 47), own)).toEqual({ ok: false, reason: 'too-short', length: 47, expected: 56 });
    expect(checkDestination(ACCOUNT + 'A', own)).toEqual({ ok: false, reason: 'too-long', length: 57, expected: 56 });
    expect(checkDestination('M' + ACCOUNT.slice(1), own)).toEqual({ ok: false, reason: 'too-short', length: 56, expected: 69 });
  });

  it('catches a typo through the checksum', () => {
    const typo = ACCOUNT.slice(0, 30) + (ACCOUNT[30] === 'A' ? 'B' : 'A') + ACCOUNT.slice(31);
    expect(checkDestination(typo, own)).toEqual({ ok: false, reason: 'bad-characters' });
    // Right length, but 0, 1, 8 and 9 are not base32.
    expect(checkDestination(ACCOUNT.slice(0, 55) + '1', own)).toEqual({ ok: false, reason: 'bad-characters' });
  });

  it("refuses the wallet's own addresses", () => {
    expect(checkDestination(WALLET, own)).toEqual({ ok: false, reason: 'own-wallet' });
    expect(checkDestination(FEE, own)).toEqual({ ok: false, reason: 'own-fee-account' });
    // Also under a memo ID: W… over the wallet, M… over the fee account.
    expect(checkDestination(muxAddress(WALLET, 42n), own)).toEqual({ ok: false, reason: 'own-wallet' });
    expect(checkDestination(muxAddress(FEE, 42n), own)).toEqual({ ok: false, reason: 'own-fee-account' });
  });
});

describe('checkMemoId', () => {
  it('accepts unsigned 64-bit numbers only', () => {
    expect(checkMemoId('4417229')).toEqual({ ok: true, value: 4417229n });
    expect(checkMemoId('18446744073709551615')).toEqual({ ok: true, value: 18446744073709551615n });
    expect(checkMemoId('18446744073709551616')).toEqual({ ok: false, reason: 'too-large' });
    expect(checkMemoId('ANNA-7731')).toEqual({ ok: false, reason: 'not-a-number' });
    expect(checkMemoId(' ')).toEqual({ ok: false, reason: 'empty' });
  });
});

describe('display helpers', () => {
  it('shortens and groups', () => {
    expect(shortAddress(ACCOUNT)).toBe('GDXK…T2LM');
    expect(groupAddress(WALLET)[0]).toBe('CBQH');
    expect(groupAddress(WALLET)).toHaveLength(14);
    expect(isAccountAddress(FEE)).toBe(true);
    expect(isAccountAddress(WALLET)).toBe(false);
  });
});

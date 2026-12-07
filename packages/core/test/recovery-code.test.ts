import { pbkdf2Sync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import {
  ManateeError,
  RECOVERY_CODE_WORDLIST,
  RecoveryCodeError,
  bytesToHex,
  checkRecoveryCode,
  generateRecoveryCode,
  isRecoveryCodeWord,
  normaliseRecoveryCode,
  recoveryCodeFromEntropy,
  recoveryCodeToEntropy,
  recoveryCodeToSeed64,
} from '../src/index.ts';

const ABANDON_ART = `${'abandon '.repeat(23)}art`;
const ABANDON_ART_SEED =
  '408b285c123836004f4b8842c89324c1f01382450c0d439af345ba7fc49acf705489c6fc77dbd4e3dc1dd8cc6bc9f043db8ada1e243c4a0eafb290d399480840';

describe('normaliseRecoveryCode', () => {
  it('applies NFKD, lower case and white space collapsing', () => {
    expect(normaliseRecoveryCode('  Abandon　　ABANDON\t\nart  ')).toBe('abandon abandon art');
    expect(normaliseRecoveryCode('Ａｂａｎｄｏｎ')).toBe('abandon'); // full-width
    expect(normaliseRecoveryCode('a b\u0085c d e f')).toBe('a b c d e f');
  });

  it('does not treat zero-width characters as white space', () => {
    expect(normaliseRecoveryCode('a​b')).toBe('a​b');
    expect(normaliseRecoveryCode('﻿a')).toBe('﻿a');
  });

  it('returns an empty string for blank input', () => {
    expect(normaliseRecoveryCode(' 　\n')).toBe('');
  });
});

describe('checkRecoveryCode', () => {
  it('accepts a valid code with messy input', () => {
    const check = checkRecoveryCode(`  ${ABANDON_ART.toUpperCase().replaceAll(' ', '　 ')}\n`);
    expect(check).toEqual({
      valid: true,
      normalised: ABANDON_ART,
      wordCount: 24,
      unknownWords: [],
      problems: [],
    });
  });

  it('reports a bad checksum', () => {
    const check = checkRecoveryCode('abandon '.repeat(24));
    expect(check.valid).toBe(false);
    expect(check.problems).toEqual(['checksum']);
    expect(check.wordCount).toBe(24);
  });

  it('reports the word count', () => {
    for (const input of ['', 'abandon', `${'abandon '.repeat(22)}art`, `${ABANDON_ART} art`]) {
      const check = checkRecoveryCode(input);
      expect(check.problems).toEqual(['word-count']);
      expect(check.wordCount).toBe(input === '' ? 0 : input.trim().split(' ').length);
    }
  });

  it('reports which positions are not in the list, counting from 1', () => {
    const words = ABANDON_ART.split(' ');
    words[0] = 'abandn';
    words[23] = 'Zebra1';
    const check = checkRecoveryCode(words.join(' '));
    expect(check.problems).toEqual(['unknown-words']);
    expect(check.unknownWords).toEqual([
      { position: 1, word: 'abandn' },
      { position: 24, word: 'zebra1' },
    ]);
  });

  it('reports count and unknown words together, and skips the checksum then', () => {
    const check = checkRecoveryCode('abandon foo');
    expect(check.problems).toEqual(['word-count', 'unknown-words']);
    expect(check.unknownWords).toEqual([{ position: 2, word: 'foo' }]);
  });

  it('does not accept 12-word or prefix-abbreviated codes', () => {
    const twelve =
      'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
    expect(validateMnemonic(twelve, wordlist)).toBe(true);
    expect(checkRecoveryCode(twelve).problems).toEqual(['word-count']);
    expect(checkRecoveryCode(`${'aban '.repeat(23)}art`).problems).toEqual(['unknown-words']);
  });
});

describe('word list', () => {
  it('is the 2048-word English BIP-39 list', () => {
    expect(RECOVERY_CODE_WORDLIST).toHaveLength(2048);
    expect(RECOVERY_CODE_WORDLIST[0]).toBe('abandon');
    expect(RECOVERY_CODE_WORDLIST[2047]).toBe('zoo');
    expect(isRecoveryCodeWord('art')).toBe(true);
    expect(isRecoveryCodeWord('Art')).toBe(false);
  });
});

describe('entropy', () => {
  it('round-trips', () => {
    const entropy = Uint8Array.from({ length: 32 }, (_, i) => i * 7);
    const code = recoveryCodeFromEntropy(entropy);
    expect(code.split(' ')).toHaveLength(24);
    expect(recoveryCodeToEntropy(code)).toEqual(entropy);
  });

  it('rejects other entropy lengths', () => {
    expect(() => recoveryCodeFromEntropy(new Uint8Array(16))).toThrow(ManateeError);
  });

  it('throws RecoveryCodeError without any words in it', () => {
    try {
      recoveryCodeToEntropy('abandon');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(RecoveryCodeError);
      expect((e as RecoveryCodeError).code).toBe('invalid-recovery-code');
      const err = e as RecoveryCodeError;
      expect(err.problems).toEqual(['word-count']);
      expect(err.wordCount).toBe(1);
      expect(err.unknownWordPositions).toEqual([]);
      expect(JSON.stringify(err) + err.message + String(err.stack)).not.toContain('abandon');
    }
  });
});

describe('generateRecoveryCode', () => {
  it('produces distinct valid 24-word codes', () => {
    const a = generateRecoveryCode();
    const b = generateRecoveryCode();
    expect(checkRecoveryCode(a).valid).toBe(true);
    expect(checkRecoveryCode(b).valid).toBe(true);
    expect(a.split(' ')).toHaveLength(24);
    expect(a).not.toBe(b);
  });
});

describe('recoveryCodeToSeed64', () => {
  it('is the standard BIP-39 seed with an empty passphrase', () => {
    expect(bytesToHex(recoveryCodeToSeed64(ABANDON_ART))).toBe(ABANDON_ART_SEED);
    expect(bytesToHex(mnemonicToSeedSync(ABANDON_ART, ''))).toBe(ABANDON_ART_SEED);
  });

  it('matches node:crypto PBKDF2 and is unaffected by input formatting', () => {
    const code = generateRecoveryCode();
    const expected = pbkdf2Sync(code, 'mnemonic', 2048, 64, 'sha512');
    expect(recoveryCodeToSeed64(` ${code.toUpperCase().replaceAll(' ', '　')} `)).toEqual(
      new Uint8Array(expected),
    );
  });

  it('refuses invalid codes', () => {
    expect(() => recoveryCodeToSeed64('abandon '.repeat(24))).toThrow(RecoveryCodeError);
  });
});

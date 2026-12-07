/**
 * Section 1: the 24-word recovery code.
 *
 * The words are necessarily strings (they are shown to and typed by the user).
 * Everything derived from them is a Uint8Array.
 */
import { pbkdf2 } from '@noble/hashes/pbkdf2.js';
import { sha512 } from '@noble/hashes/sha2.js';
import { entropyToMnemonic, mnemonicToEntropy } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { ascii, secureRandomBytes, wipe } from './bytes.ts';
import { RECOVERY_CODE } from './constants.ts';
import { ManateeError, assertLength } from './errors.ts';

/** The English BIP-39 word list (2048 words, sorted). */
export const RECOVERY_CODE_WORDLIST: readonly string[] = wordlist;

const WORD_SET: ReadonlySet<string> = new Set(wordlist);

export function isRecoveryCodeWord(word: string): boolean {
  return WORD_SET.has(word);
}

/**
 * Unicode NFKD, lower case, every run of white space collapsed to one ASCII
 * space, leading and trailing white space removed.
 *
 * "White space" is the Unicode `White_Space` property (the same set as Rust's
 * `char::is_whitespace`). NFKD already maps most wide spaces, such as
 * U+3000 IDEOGRAPHIC SPACE, to U+0020.
 */
export function normaliseRecoveryCode(input: string): string {
  return input
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{White_Space}+/gu, ' ')
    .replace(/^ /, '')
    .replace(/ $/, '');
}

export type RecoveryCodeProblem =
  /** Not exactly 24 words. */
  | 'word-count'
  /** At least one word is not in the list; see `unknownWords`. */
  | 'unknown-words'
  /** 24 known words whose checksum does not match. Only checked when the other two pass. */
  | 'checksum';

export interface RecoveryCodeCheck {
  readonly valid: boolean;
  /** The normalised input. When `valid`, this is the exact PBKDF2 password. */
  readonly normalised: string;
  readonly wordCount: number;
  /** Words not in the list. `position` counts from 1, as the words are numbered for the user. */
  readonly unknownWords: ReadonlyArray<{ readonly position: number; readonly word: string }>;
  /** Empty when `valid`. */
  readonly problems: readonly RecoveryCodeProblem[];
}

/**
 * Thrown by the functions that need a valid code. Carries only what is safe to
 * log: no words, not even the unknown ones. Use `checkRecoveryCode` for UI feedback.
 */
export class RecoveryCodeError extends ManateeError {
  readonly problems: readonly RecoveryCodeProblem[];
  readonly wordCount: number;
  readonly unknownWordPositions: readonly number[];

  constructor(check: RecoveryCodeCheck) {
    super('invalid-recovery-code', `invalid recovery code: ${check.problems.join(', ')}`);
    this.name = 'RecoveryCodeError';
    this.problems = check.problems;
    this.wordCount = check.wordCount;
    this.unknownWordPositions = check.unknownWords.map((w) => w.position);
  }
}

/** Normalises and validates user input. Never throws. */
export function checkRecoveryCode(input: string): RecoveryCodeCheck {
  const normalised = normaliseRecoveryCode(input);
  const words = normalised === '' ? [] : normalised.split(' ');
  const unknownWords = words.flatMap((word, i) => (WORD_SET.has(word) ? [] : [{ position: i + 1, word }]));
  const problems: RecoveryCodeProblem[] = [];
  if (words.length !== RECOVERY_CODE.wordCount) problems.push('word-count');
  if (unknownWords.length > 0) problems.push('unknown-words');
  if (problems.length === 0) {
    try {
      wipe(mnemonicToEntropy(normalised, wordlist));
    } catch {
      problems.push('checksum');
    }
  }
  return {
    valid: problems.length === 0,
    normalised,
    wordCount: words.length,
    unknownWords,
    problems,
  };
}

function requireValid(input: string): RecoveryCodeCheck {
  const check = checkRecoveryCode(input);
  if (!check.valid) throw new RecoveryCodeError(check);
  return check;
}

/** The 24 words for 32 bytes of entropy. */
export function recoveryCodeFromEntropy(entropy: Uint8Array): string {
  assertLength(entropy, RECOVERY_CODE.entropyLength, 'recovery code entropy');
  return entropyToMnemonic(entropy, wordlist);
}

/** The 32 bytes of entropy behind a valid recovery code. Throws `RecoveryCodeError`. */
export function recoveryCodeToEntropy(input: string): Uint8Array {
  return mnemonicToEntropy(requireValid(input).normalised, wordlist);
}

/** A new recovery code from 256 bits of `crypto.getRandomValues`. */
export function generateRecoveryCode(): string {
  const entropy = secureRandomBytes(RECOVERY_CODE.entropyLength);
  try {
    return recoveryCodeFromEntropy(entropy);
  } finally {
    wipe(entropy);
  }
}

/**
 * `seed64 = PBKDF2-HMAC-SHA512(normalised words, "mnemonic", 2048, 64)`.
 * Normalises and validates first; throws `RecoveryCodeError` if invalid.
 */
export function recoveryCodeToSeed64(input: string): Uint8Array {
  const { normalised } = requireValid(input);
  // After validation the string is ASCII, so its UTF-8 bytes are its ASCII bytes.
  const password = ascii(normalised);
  try {
    return pbkdf2(sha512, password, ascii(RECOVERY_CODE.pbkdf2Salt), {
      c: RECOVERY_CODE.pbkdf2Iterations,
      dkLen: RECOVERY_CODE.seedLength,
    });
  } finally {
    wipe(password);
  }
}

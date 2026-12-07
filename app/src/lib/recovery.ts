// Checks of a recovery code typed back by the user. Pure functions over the
// word list; where the words come from (BIP-39) is the wallet's business.

export const RECOVERY_WORD_COUNT = 24;

/** Lowercases and splits pasted text, dropping numbers, dots and line breaks. */
export function splitWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

export interface WordEntry {
  /** 1-based position in the code. */
  position: number;
  value: string;
}

export interface WordProblem {
  position: number;
  reason: 'empty' | 'mismatch';
}

/** Every entry that is empty or does not match, in the order given. */
export function checkWordEntries(code: readonly string[], entries: readonly WordEntry[]): WordProblem[] {
  const problems: WordProblem[] = [];
  for (const { position, value } of entries) {
    const typed = value.trim().toLowerCase();
    if (!typed) problems.push({ position, reason: 'empty' });
    else if (typed !== code[position - 1]) problems.push({ position, reason: 'mismatch' });
  }
  return problems;
}

/**
 * The words asked for, typed back: every asked position must be there, so an
 * empty or partial list never passes. Extra entries count for nothing.
 * Nothing asked (not known yet) never passes either.
 */
export function checkAskedWords(code: readonly string[], asked: readonly number[], entries: readonly WordEntry[]): WordProblem[] {
  if (asked.length === 0) return [{ position: 1, reason: 'empty' }];
  const byPosition = new Map(entries.map((e) => [e.position, e.value]));
  return checkWordEntries(
    code,
    asked.map((position) => ({ position, value: byPosition.get(position) ?? '' })),
  );
}

export type PhraseCheck =
  | { ok: true }
  | { ok: false; reason: 'count'; count: number }
  | { ok: false; reason: 'mismatch'; position: number };

export function checkPhrase(code: readonly string[], text: string): PhraseCheck {
  const words = splitWords(text);
  if (words.length !== code.length) return { ok: false, reason: 'count', count: words.length };
  const index = words.findIndex((word, i) => word !== code[i]);
  return index === -1 ? { ok: true } : { ok: false, reason: 'mismatch', position: index + 1 };
}

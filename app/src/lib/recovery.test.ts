import { describe, expect, it } from 'vitest';
import { checkAskedWords } from './recovery';

const CODE = Array.from({ length: 24 }, (_, i) => `w${i + 1}`);

describe('checkAskedWords', () => {
  it('passes only with every asked word right', () => {
    expect(checkAskedWords(CODE, [3, 11, 19], [3, 11, 19].map((p) => ({ position: p, value: `w${p}` })))).toEqual([]);
  });

  it('never passes with nothing typed, part of the words, or nothing asked', () => {
    expect(checkAskedWords(CODE, [3, 11, 19], [])).toEqual([
      { position: 3, reason: 'empty' },
      { position: 11, reason: 'empty' },
      { position: 19, reason: 'empty' },
    ]);
    expect(checkAskedWords(CODE, [3, 11, 19], [{ position: 3, value: 'w3' }])).toHaveLength(2);
    // Right words at other positions do not stand in for the asked ones.
    expect(checkAskedWords(CODE, [3, 11, 19], [1, 2, 4].map((p) => ({ position: p, value: `w${p}` })))).toHaveLength(3);
    expect(checkAskedWords(CODE, [], [])).toEqual([{ position: 1, reason: 'empty' }]);
  });
});

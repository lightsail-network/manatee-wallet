import { describe, expect, it } from 'vitest';
import { buildCommit } from './build';

const SHA = '839962e3f1a0b2c4d5e6f708192a3b4c5d6e7f80';

describe('the build shown in Settings', () => {
  it('is the short commit', () => {
    expect(buildCommit(SHA)).toBe('839962e');
    expect(buildCommit(` ${SHA.toUpperCase()}\n`)).toBe('839962e');
  });

  it('is nothing for a local build or anything that is not a full commit hash', () => {
    for (const value of [undefined, '', 'dev', '839962e', `${SHA}0`, `${SHA.slice(0, 39)}g`, 'javascript:alert(1)']) expect(buildCommit(value)).toBeNull();
  });
});

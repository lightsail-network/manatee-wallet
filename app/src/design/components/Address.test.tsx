import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Address } from './Address';

afterEach(cleanup);

/** The groups set in bold, as text. */
function bold(value: string, ends = true): string[] {
  const { container } = render(<Address value={value} ends={ends} />);
  return [...container.querySelectorAll('.group.end')].map((g) => g.textContent ?? '');
}

const G = 'GCJUHDGZ6H5BDDMAKMVWOWRMMLA5ZKLZ6NDM3VPKET6ABSJEB6UEGGEU';
const M = 'MB2QAXHXYH3GPDWBSYAAHIZA4NW55CNPFO54X3T6I4PF42LJAC72UAAAAAAACOEFHGVDO';

describe('Address with ends', () => {
  it('sets the first and the last group in bold', () => {
    expect(bold(G)).toEqual(['GCJU', 'GGEU']);
  });

  it('sets the group before a short last group in bold too (an M or W address ends in one character)', () => {
    expect(bold(M)).toEqual(['MB2Q', 'HGVD', 'O']);
  });

  it('sets nothing in bold without ends', () => {
    expect(bold(M, false)).toEqual([]);
  });

  it('keeps the plain address for screen readers and copying', () => {
    const { container } = render(<Address value={M} ends />);
    expect(container.querySelector('.addr-text')?.textContent).toBe(M);
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import { deployKeyOf, forgetDeployKey, initDeployKeyFromUrl, suppliedDeployKey } from './deployKey';

const HEX = '0123456789abcdef'.repeat(4);
const BYTES = Uint8Array.from({ length: 32 }, (_, i) => parseInt(HEX.slice(i * 2, i * 2 + 2), 16));

afterEach(() => {
  forgetDeployKey();
  history.replaceState(null, '', '/');
  sessionStorage.clear();
  localStorage.clear();
});

describe('a deploy key in the address', () => {
  it('is read from the fragment, taken out of the address, and kept nowhere but in memory', () => {
    history.replaceState({ kept: 1 }, '', `/create?debug#deploykey=${HEX}`);
    initDeployKeyFromUrl();
    expect(suppliedDeployKey()).toEqual(BYTES);
    expect(location.pathname + location.search + location.hash).toBe('/create?debug');
    expect(history.state).toEqual({ kept: 1 });
    expect([sessionStorage.length, localStorage.length]).toEqual([0, 0]);
  });

  it('leaves the rest of a fragment where it was', () => {
    history.replaceState(null, '', `/#a=1&deploykey=${HEX.toUpperCase()}&b=2`);
    initDeployKeyFromUrl();
    expect(suppliedDeployKey()).toEqual(BYTES);
    expect(location.hash).toBe('#a=1&b=2');
  });

  it.each(['', 'abc', HEX.slice(1), `${HEX}00`, `${HEX.slice(2)}zz`])('takes none from "%s", and still clears it from the address', (value) => {
    history.replaceState(null, '', `/#deploykey=${value}`);
    initDeployKeyFromUrl();
    expect(suppliedDeployKey()).toBeNull();
    expect(location.hash).toBe('');
  });

  it('is not looked for in the query, which servers are sent', () => {
    history.replaceState(null, '', `/?deploykey=${HEX}`);
    initDeployKeyFromUrl();
    expect(suppliedDeployKey()).toBeNull();
    expect(location.search).toBe(`?deploykey=${HEX}`);
  });

  it('hands out copies, and is gone once forgotten', () => {
    history.replaceState(null, '', `/#deploykey=${HEX}`);
    initDeployKeyFromUrl();
    suppliedDeployKey()!.fill(0);
    expect(suppliedDeployKey()).toEqual(BYTES);
    forgetDeployKey();
    expect(suppliedDeployKey()).toBeNull();
    expect(deployKeyOf(null)).toBeNull();
  });
});

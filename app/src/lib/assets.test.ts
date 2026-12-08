import { describe, expect, it } from 'vitest';
import { MAINNET_ASSETS } from '@manatee/chain';
import { fallbackColour, foldAssets, heldAssets, HOME_SHOWN, iconUrl, XLM_ASSET } from './assets';

const contract = (code: string) => MAINNET_ASSETS.find((a) => a.code === code)?.contract ?? '';

describe('held assets', () => {
  it('lists only assets with a balance, in our order, whatever order the balances come in', () => {
    const balances = new Map([
      [contract('BLND'), 5n],
      [contract('USDC'), 2_500_000_000n],
      [contract('yXLM'), 1n],
      [contract('EURC'), 0n],
    ]);
    const shuffled = [...MAINNET_ASSETS].reverse();
    expect(heldAssets(shuffled, (c) => balances.get(c) ?? 0n).map((a) => [a.code, a.balance])).toEqual([
      ['USDC', 2_500_000_000n],
      ['yXLM', 1n],
      ['BLND', 5n],
    ]);
  });

  it('keeps the list order for assets of the same order', () => {
    const listed = [
      { code: 'B', domain: 'b', order: 7, contract: 'cb', icon: null },
      { code: 'A', domain: 'a', order: 7, contract: 'ca', icon: null },
      { code: 'C', domain: 'c', order: 3, contract: 'cc', icon: null },
    ];
    expect(heldAssets(listed, () => 1n).map((a) => a.code)).toEqual(['C', 'B', 'A']);
  });

  it('shows three on home and folds the rest', () => {
    expect(HOME_SHOWN).toBe(3);
    expect(foldAssets([1, 2, 3])).toEqual({ shown: [1, 2, 3], folded: [] });
    expect(foldAssets([1, 2, 3, 4])).toEqual({ shown: [1, 2, 3], folded: [4] });
    expect(foldAssets([1, 2, 3, 4, 5, 6, 7, 8, 9]).folded).toEqual([4, 5, 6, 7, 8, 9]);
  });
});

describe('icons', () => {
  it('gives XLM the Stellar mark and the name Stellar', () => {
    expect(XLM_ASSET).toEqual({ id: 'native', code: 'XLM', domain: 'Stellar', icon: 'XLM.png' });
    expect(iconUrl('USDC.svg')).toBe('/coins/USDC.svg');
  });

  it('derives the fallback colour from the code, always the same for the same code', () => {
    expect(fallbackColour('XRF')).toBe(fallbackColour('XRF'));
    expect(fallbackColour('XRF')).toMatch(/^hsl\(\d{1,3} 45% 34%\)$/);
    expect(fallbackColour('XRF')).not.toBe(fallbackColour('TEST'));
  });
});

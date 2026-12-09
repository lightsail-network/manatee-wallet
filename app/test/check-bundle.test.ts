import { describe, expect, it } from 'vitest';
import { bundleProblems } from '../scripts/bundle-problems.ts';

describe('check-bundle', () => {
  it('passes a bundle without development parts', () => {
    expect(bundleProblems('console.log("Manatee Wallet")', null)).toEqual([]);
  });

  it('fails a bundle with the development-only recovery code skip', () => {
    expect(bundleProblems('b("Skip the words (development only)")', null)).toEqual(['a development-only control is in the bundle (Skip the words (development only))']);
  });

  it('fails a bundle with the mock wallet, the screen picker or a local network address', () => {
    expect(bundleProblems('const x = "setupStopsOnce";', null)).toHaveLength(1);
    expect(bundleProblems('h1("Manatee Wallet: screens and states")', null)).toEqual(['the screen picker is in the bundle (Manatee Wallet: screens and states)']);
    expect(bundleProblems('p("The screen picker works with the mock wallet only.")', null)).toHaveLength(1);
    const address = `C${'A'.repeat(55)}`;
    expect(bundleProblems(`const a = "${address}"`, JSON.stringify({ contracts: { deployer: address } }))).toHaveLength(1);
  });
});

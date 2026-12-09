import { describe, expect, it } from 'vitest';
import { bundleProblems, connectProblems, scriptGraph } from '../scripts/bundle-problems.ts';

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

describe('the authorisation page’s scripts', () => {
  it('follow the page’s scripts and preloads, and what they import', () => {
    const files: Record<string, string> = {
      'connect-a.js': 'import{x}from"./shared-b.js";import("./lazy-c.js")',
      'shared-b.js': 'export const x=1',
      'lazy-c.js': 'import "./shared-b.js"',
      'main-d.js': '"/settings/recovery-code"',
    };
    const html = '<script type="module" src="/assets/connect-a.js"></script><link rel="modulepreload" href="/assets/shared-b.js">';
    expect(scriptGraph(html, (f) => files[f] ?? null).sort()).toEqual(['connect-a.js', 'lazy-c.js', 'shared-b.js']);
  });

  it('follows a chunk imported only for its side effects', () => {
    const files: Record<string, string> = {
      'connect-a.js': 'import"./effects-b.js";import "./spaced-c.js";import\'./single-d.js\';',
      'effects-b.js': 'this.moveExcess()',
      'spaced-c.js': '',
      'single-d.js': '',
    };
    const graph = scriptGraph('<script type="module" src="/assets/connect-a.js"></script>', (f) => files[f] ?? null);
    expect(graph.sort()).toEqual(['connect-a.js', 'effects-b.js', 'single-d.js', 'spaced-c.js']);
    expect(connectProblems(graph.map((f) => files[f]).join('\n'))).toEqual(['the authorisation page loads wallet code (moveExcess)']);
  });

  it('may not hold the wallet’s routes or its background moves', () => {
    expect(connectProblems('const a=1')).toEqual([]);
    expect(connectProblems('p("/settings/recovery-code")')).toHaveLength(1);
    expect(connectProblems('this.moveExcess()')).toEqual(['the authorisation page loads wallet code (moveExcess)']);
  });
});

import { describe, expect, it } from 'vitest';
import { PATHS } from '../src/app/paths';
import redirects from '../public/_redirects?raw';

const rules = redirects
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith('#'))
  .map((line) => line.split(/\s+/));

const served = (path: string) =>
  rules.some(([from = '']) => (from.endsWith('/*') ? path.startsWith(from.slice(0, -1)) : path === from));

describe('public/_redirects', () => {
  it('rewrites every route to the app and nothing else', () => {
    for (const rule of rules) expect(rule.slice(1), rule[0]).toEqual(['/', '200']);
    const routes = Object.entries(PATHS)
      .filter(([name]) => name !== 'dev')
      .map(([, p]) => (typeof p === 'string' ? p : p('id', 'on').split('?')[0] ?? ''));
    for (const route of routes) expect(served(route), route).toBe(true);
    expect(served('/assets/index.js')).toBe(false);
  });
});

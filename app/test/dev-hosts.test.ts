import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UserConfig } from 'vite';
import viteConfig from '../vite.config';

/** The hosts the dev server answers to, with MANATEE_DEV_HOSTS set to this (over any .env.local). */
async function hostsWith(listed: string): Promise<unknown> {
  vi.stubEnv('MANATEE_DEV_HOSTS', listed);
  const make = viteConfig as unknown as (env: { mode: string; command: string }) => UserConfig | Promise<UserConfig>;
  return (await make({ mode: 'development', command: 'serve' })).server?.allowedHosts;
}

describe('MANATEE_DEV_HOSTS', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('adds nothing when empty', async () => {
    expect(await hostsWith('')).toEqual(['.ts.net']);
    expect(await hostsWith(' , ,')).toEqual(['.ts.net']);
  });

  it('adds each comma-separated host, trimmed', async () => {
    expect(await hostsWith('a.example')).toEqual(['.ts.net', 'a.example']);
    expect(await hostsWith(' a.example , .b.example,,c.example ')).toEqual(['.ts.net', 'a.example', '.b.example', 'c.example']);
  });
});

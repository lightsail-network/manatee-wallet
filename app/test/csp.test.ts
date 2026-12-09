import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy } from '../vite.config';
import { compare, headerPolicy, openerProblems } from '../scripts/csp-compare.ts';
import headers from '../public/_headers?raw';

describe('Content-Security-Policy', () => {
  it('lets production builds reach any HTTPS endpoint and nothing else new', () => {
    const csp = contentSecurityPolicy(false);
    expect(csp).toContain('connect-src https:;');
    expect(csp).not.toContain('localhost');
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("default-src 'self'");
  });

  it('adds plain HTTP on localhost in development builds only', () => {
    expect(contentSecurityPolicy(true)).toContain('connect-src https: http://localhost:* http://127.0.0.1:*');
  });
});

describe('public/_headers', () => {
  it('sets the production policy plus frame-ancestors, as the build check requires', () => {
    expect(compare(headerPolicy(headers), contentSecurityPolicy(false))).toEqual([]);
    expect(compare(headerPolicy(headers), contentSecurityPolicy(true))).not.toEqual([]);
    expect(compare((headerPolicy(headers) ?? '').replace("; frame-ancestors 'none'", ''), contentSecurityPolicy(false))).not.toEqual([]);
  });

  it('allows passkeys and the camera for this site only', () => {
    expect(headers).toMatch(/publickey-credentials-get=\(self\)/);
    expect(headers).toMatch(/publickey-credentials-create=\(self\)/);
    expect(headers).toMatch(/camera=\(self\)/);
    expect(headers).toMatch(/microphone=\(\)/);
  });
});

describe('Cross-Origin-Opener-Policy', () => {
  it('is same-origin everywhere but /connect, which only swaps it for unsafe-none', () => {
    expect(openerProblems(headers)).toEqual([]);
    expect(openerProblems(headers.replace('Cross-Origin-Opener-Policy: unsafe-none', 'Cross-Origin-Opener-Policy: same-origin-allow-popups'))).not.toEqual([]);
    expect(openerProblems(headers.replace('/connect\n', '/connect*\n'))).not.toEqual([]);
    expect(openerProblems(`${headers}\n/settings\n  ! Cross-Origin-Opener-Policy\n`)).toEqual(['/settings changes Cross-Origin-Opener-Policy']);
    expect(openerProblems(headers.replace('  Cross-Origin-Opener-Policy: same-origin\n', ''))).toContain('/* lacks Cross-Origin-Opener-Policy: same-origin');
    expect(openerProblems(headers.replace('Cross-Origin-Opener-Policy: unsafe-none', 'Cross-Origin-Opener-Policy: unsafe-none\n  Access-Control-Allow-Origin: *'))).not.toEqual([]);
  });
});

describe('which builds are held to the release rules', () => {
  it('is every build that is not explicitly a development build', async () => {
    const { isReleaseBuild } = await import('../vite.config');
    expect(isReleaseBuild('build', 'production')).toBe(true);
    // A made-up mode does not get around the wallet and network checks, nor the strict policy.
    expect(isReleaseBuild('build', 'testnet')).toBe(true);
    expect(isReleaseBuild('build', 'staging')).toBe(true);
    expect(isReleaseBuild('build', 'development')).toBe(false);
    expect(isReleaseBuild('serve', 'production')).toBe(false);
  });
});

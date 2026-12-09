import { defineConfig, type ViteUserConfig } from 'vitest/config';
import { loadEnv, type Plugin } from 'vite';
import { manateePlugins } from './tooling/manatee-plugins.mjs';

/**
 * A production build names its wallet and network: VITE_WALLET=real and
 * VITE_NETWORK=mainnet|testnet. It fails otherwise, and with the mock: a
 * site people put money into can never be the mock, nor land on another
 * network than intended, because a variable was missing. Development builds
 * keep their defaults (the mock, mainnet's settings).
 */
export function productionChoice(env: Record<string, string>): string | null {
  if (env['VITE_WALLET'] !== 'real') {
    return `a production build needs VITE_WALLET=real (got ${env['VITE_WALLET'] ?? 'nothing'}); the mock is for development builds only`;
  }
  if (env['VITE_NETWORK'] !== 'mainnet' && env['VITE_NETWORK'] !== 'testnet') {
    return `a production build needs VITE_NETWORK=mainnet or testnet (got ${env['VITE_NETWORK'] ?? 'nothing'})`;
  }
  return null;
}

// The Content-Security-Policy for built sites. It is added at build time
// only: the dev server injects styles and a websocket client that a strict
// policy would block. connect-src allows any HTTPS origin, because the person
// may set their own RPC endpoint (the network screen takes HTTPS only); a
// development build also allows plain HTTP on localhost, for a local network.
export function contentSecurityPolicy(development: boolean): string {
  const connect = development ? "connect-src https: http://localhost:* http://127.0.0.1:*" : 'connect-src https:';
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self'",
    connect,
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

function cspPlugin(development: boolean): Plugin {
  return {
    name: 'manatee-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        '<meta charset="utf-8">',
        `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(development)}">`,
      );
    },
  };
}

/**
 * Every build that is not explicitly a development build is held to the
 * production rules: `--mode testnet` or any other mode gets no way around
 * the wallet and network checks, nor the relaxed policy.
 */
export function isReleaseBuild(command: string, mode: string): boolean {
  return command === 'build' && mode !== 'development';
}

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, '.', 'VITE_');
  const release = isReleaseBuild(command, mode);
  if (release) {
    const problem = productionChoice(env);
    if (problem) throw new Error(problem);
  }
  return config(release, env['VITE_WALLET'], devHosts(loadEnv(mode, '.', 'MANATEE_DEV_')['MANATEE_DEV_HOSTS']));
});

/** Extra hosts the dev server answers to: MANATEE_DEV_HOSTS, comma-separated, from the environment or `.env.local`. */
function devHosts(listed: string | undefined): string[] {
  return (listed ?? '')
    .split(',')
    .map((host) => host.trim())
    .filter((host) => host !== '');
}

function config(release: boolean, wallet: string | undefined, extraHosts: string[]): ViteUserConfig {
  return {
    plugins: [cspPlugin(!release), ...manateePlugins({ wallet, localNetwork: !release })],
    oxc: { jsx: { runtime: 'automatic' } },
    build: {
      target: 'es2022',
      // Two documents: the wallet, and the authorisation page a site opens (/connect), which never routes into the wallet.
      rolldownOptions: { input: { main: 'index.html', connect: 'connect.html' } },
      // No inline data: URLs for scripts or fonts; everything is a file.
      assetsInlineLimit: 0,
      modulePreload: { polyfill: false },
      sourcemap: false,
    },
    // @manatee/core is a file: dependency in ../packages/core (TypeScript
    // sources); the dev server may serve it.
    // `.ts.net`: the dev server reached from a phone through `tailscale serve` (https, inside the tailnet only).
    // MANATEE_DEV_HOSTS: more hosts, comma-separated, for a tunnel of your own (e.g. `dev.example.com`);
    // kept out of the repository. The wallet keeps its passkeys under whichever https host serves it.
    server: { port: 5173, strictPort: false, allowedHosts: ['.ts.net', ...extraHosts], fs: { allow: ['.', '../packages/core', '../packages/chain'] } },
    test: {
      environment: 'jsdom',
      include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'test/**/*.test.tsx', 'test/**/*.test.ts'],
      setupFiles: ['test/setup.ts'],
      restoreMocks: true,
    },
  };
}

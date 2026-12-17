/**
 * Builds dist/manatee-recovery.html: one file, script, styles, fonts and
 * coin icons inline, nothing loaded from anywhere. Deterministic: the same
 * source gives the same bytes. Writes the file's SHA-256 next to it.
 *
 * The look is the wallet's own: its stylesheets are read from app/src at
 * build time (with the fonts they use turned into data URIs), then the
 * tool's few additions from src/tool.css.
 *
 *   node build.ts
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { build } from 'esbuild';
import { MAINNET_ASSETS, TESTNET_ASSETS } from '@manatee/chain';
import { KNOWN_NETWORKS, missingContracts } from './src/networks.ts';

const root = import.meta.dirname;
const out = join(root, 'dist');
const NAME = 'manatee-recovery.html';
const STYLES = join(root, '../app/src/design/styles');
const COINS = join(root, '../app/public/coins');

/** The wallet's stylesheets the tool's screens use, in this order, then the tool's own. */
const SHEETS = ['manatee.css', 'app.css', 'wallet.css', 'settings.css', 'assets.css', 'onboarding.css'];

const MIME: Record<string, string> = { '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml' };
const dataUri = (path: string) => {
  const mime = MIME[extname(path)];
  if (mime === undefined) throw new Error(`no type for ${path}`);
  return `data:${mime};base64,${readFileSync(path).toString('base64')}`;
};

/** A stylesheet without comments or blank lines, its relative `url(...)`s (the fonts) inlined. */
function sheet(path: string, dir: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/url\("(\.\.?\/[^"]+)"\)/g, (_, rel: string) => `url("${dataUri(join(dir, rel))}")`)
    .replace(/\n\s*\n/g, '\n')
    .trim();
}

const style = [...SHEETS.map((f) => sheet(join(STYLES, f), STYLES)), sheet(join(root, 'src/tool.css'), join(root, 'src'))].join('\n');
if (/url\("(?!data:)/.test(style)) throw new Error('a stylesheet still loads something');
if (/<\/style/i.test(style)) throw new Error('a stylesheet contains </style');

// The icons of every listed asset of the built-in networks, and XLM's: by file name, as the lists name them.
const icons = [...new Set(['XLM.png', ...[...MAINNET_ASSETS, ...TESTNET_ASSETS].flatMap((a) => (a.icon === null ? [] : [a.icon]))])].sort();
const coins = Object.fromEntries(icons.map((icon) => [icon, dataUri(join(COINS, icon))]));

const bundle = await build({
  entryPoints: [join(root, 'src/main.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  charset: 'utf8',
  logLevel: 'warning',
  define: { __COINS__: JSON.stringify(coins) },
});
const outputFile = bundle.outputFiles[0];
if (outputFile === undefined) throw new Error('no bundle');
// A script inside <script> must not contain "</script"; escape the slash.
const script = outputFile.text.replace(/<\/(script)/gi, '<\\/$1');

const hash = (text: string) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;
const csp = [
  "default-src 'none'",
  `script-src ${hash(script)}`,
  `style-src ${hash(style)}`,
  // The fonts and coin icons inside this file, and the stylesheets' small drawings.
  'img-src data:',
  'font-src data:',
  'connect-src https: http://localhost:* http://127.0.0.1:*',
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Manatee Wallet · Recovery</title>
<style>${style}</style>
</head>
<body>
<div id="page"><noscript>This tool needs JavaScript. 这个工具需要 JavaScript。</noscript></div>
<script>${script}</script>
</body>
</html>
`;

mkdirSync(out, { recursive: true });
writeFileSync(join(out, NAME), html);
const digest = createHash('sha256').update(html, 'utf8').digest('hex');
writeFileSync(join(out, `${NAME}.sha256`), `${digest}  ${NAME}\n`);
// Which built-in networks this file can recover on (the rest need a network file).
const networks = (Object.keys(KNOWN_NETWORKS) as (keyof typeof KNOWN_NETWORKS)[])
  .map((name) => {
    const missing = missingContracts({ ...KNOWN_NETWORKS[name], rpcUrl: '' });
    const n = KNOWN_NETWORKS[name];
    return missing.length === 0
      ? `${name}: available (recovery index ${n.recoveryIndex}, ML-DSA verifier ${n.mlDsaVerifier}, P-256 passkey verifier ${n.p256Verifier}, account code ${n.accountWasmHashes.join(' ')})`
      : `${name}: not available (missing ${missing.join(', ')})`;
  })
  .join('\n');
writeFileSync(join(out, `${NAME}.networks`), `${networks}\n`);
console.log(`${NAME}  ${Buffer.byteLength(html)} bytes  sha256 ${digest}\n${networks}`);

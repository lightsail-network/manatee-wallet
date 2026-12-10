/**
 * Builds dist/manatee-recovery.html: one file, script and styles inline,
 * nothing loaded from anywhere. Deterministic: the same source gives the same
 * bytes. Writes the file's SHA-256 next to it.
 *
 *   node build.ts
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build } from 'esbuild';
import { KNOWN_NETWORKS, missingContracts } from './src/networks.ts';

const root = import.meta.dirname;
const out = join(root, 'dist');
const NAME = 'manatee-recovery.html';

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
});
const outputFile = bundle.outputFiles[0];
if (outputFile === undefined) throw new Error('no bundle');
// A script inside <script> must not contain "</script"; escape the slash.
const script = outputFile.text.replace(/<\/(script)/gi, '<\\/$1');
const style = readFileSync(join(root, 'src/style.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\n\s*\n/g, '\n').trim();

const hash = (text: string) => `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;
const csp = [
  "default-src 'none'",
  `script-src ${hash(script)}`,
  `style-src ${hash(style)}`,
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
<title>Manatee Wallet · Recovery tool</title>
<style>${style}</style>
</head>
<body>
<div class="page">
<header class="shore" id="header"></header>
<main id="main"><noscript>This tool needs JavaScript.</noscript></main>
</div>
<script>${script}</script>
</body>
</html>
`;

mkdirSync(out, { recursive: true });
writeFileSync(join(out, NAME), html);
const digest = createHash('sha256').update(html, 'utf8').digest('hex');
writeFileSync(join(out, `${NAME}.sha256`), `${digest}  ${NAME}\n`);
// Which built-in networks this file can recover on (the rest need typed values or a network file).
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

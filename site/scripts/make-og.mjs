// Renders the Open Graph images (1200 × 630) from the design's own art:
// the sea, the manatee and the headline, once per language in COPY, each to
// the file its ogImage names. `node scripts/make-og.mjs es fr` makes only
// those (COPY keys). Needs Google Chrome (CHROME=/path/to/chrome to
// override). The PNGs are committed, so the build itself does not need Chrome.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { COPY } from '../src/copy.mjs';

const SITE = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(SITE, 'src');
const DIST = join(SITE, 'dist');
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const built = readFileSync(join(DIST, 'index.html'), 'utf8');
const manatee = /<svg class="manatee"[\s\S]*?<\/svg>/.exec(built)?.[0];
if (!manatee) throw new Error('build the site first (npm run build)');

const only = process.argv.slice(2);
for (const key of only) if (!Object.hasOwn(COPY, key)) throw new Error(`no language ${key} in COPY: ${Object.keys(COPY).join(', ')}`);

for (const [key, t] of Object.entries(COPY)) {
  if (only.length > 0 && !only.includes(key)) continue;
  const out = join(SRC, ...t.ogImage.split('/').filter(Boolean));
  const dir = mkdtempSync(join(tmpdir(), 'manatee-og-'));
  const css = pathToFileURL(join(DIST, 'css', 'manatee.css')).href;
  const fonts = pathToFileURL(join(DIST, 'fonts')).href;
  writeFileSync(
    join(dir, 'og.html'),
    `<!doctype html><html lang="${t.lang}"><head><meta charset="utf-8">
<link rel="stylesheet" href="${css}">
<style>
  @font-face { font-family: "M PLUS Rounded 1c"; font-weight: 800; src: url("${fonts}/mplus-rounded-1c-800.woff2"); }
  @font-face { font-family: "M PLUS Rounded 1c"; font-weight: 700; src: url("${fonts}/mplus-rounded-1c-700.woff2"); }
  html, body { margin: 0; width: 1200px; height: 630px; overflow: hidden; }
  .og { position: relative; width: 1200px; height: 630px; background: linear-gradient(var(--sand) 0 150px, var(--surface) 150px, var(--water) 100%); }
  .og .surf { top: 128px; }
  .og .brand { position: absolute; left: 72px; top: 52px; display: flex; align-items: center; gap: 16px; font-size: 36px; font-weight: 800; }
  .og .brand img { width: 56px; height: 56px; border-radius: 14px; }
  .og h1 { position: absolute; left: 72px; top: 220px; width: 560px; font-size: 64px; font-weight: 800; line-height: 1.1; letter-spacing: -.01em; }
  .og .manatee { position: absolute; right: 40px; top: 230px; width: 520px; animation: none; }
  .og .grass-edge { top: auto; bottom: 0; }
</style></head><body>
<div class="og">
  <div class="brand"><img src="${pathToFileURL(join(DIST, 'icons', 'icon-small.svg')).href}" alt="">${t.brand}</div>
  <div class="surf"></div>
  <h1>${t.heroTitle}</h1>
  ${manatee}
  <div class="grass-edge"></div>
</div></body></html>`,
  );
  execFileSync(CHROME, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--allow-file-access-from-files',
    '--window-size=1200,630',
    `--user-data-dir=${join(dir, 'profile')}`,
    '--virtual-time-budget=3000',
    `--screenshot=${out}`,
    pathToFileURL(join(dir, 'og.html')).href,
  ], { stdio: 'ignore' });
  rmSync(dir, { recursive: true, force: true });
  console.log(t.ogImage);
}

// Renders the English promotional image for X (1600 × 900, at device scale 2)
// from the site's own art and markup: the sand, the surf, the water and the
// seagrass, the manatee, the headline, and the passkey settings card from
// "A passkey on each device". Needs Google Chrome (CHROME=/path/to/chrome to
// override) and a built site (npm run build). Writes site/promo/promo-en.png
// (not committed).

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { COPY } from '../src/copy.mjs';

const SITE = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(SITE, 'src');
const OUT = join(SITE, 'promo');
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const W = 1600;
const H = 900;

const t = COPY.en;
const url = (path) => pathToFileURL(path).href;
const fonts = url(join(SRC, 'fonts'));

const built = readFileSync(join(SITE, 'dist', 'index.html'), 'utf8');
const manatee = /<svg class="manatee"[\s\S]*?<\/svg>/.exec(built)?.[0];
const keyring = /<figure class="keyring bed"[\s\S]*?<\/figure>/.exec(built)?.[0];
if (!manatee || !keyring) throw new Error('build the site first (npm run build)');

// Every weight the card's CSS uses, so it matches the site.
const face = (w) => `@font-face { font-family: "M PLUS Rounded 1c"; font-weight: ${w}; src: url("${fonts}/mplus-rounded-1c-${w}.woff2"); }`;

mkdirSync(OUT, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'manatee-promo-'));
writeFileSync(
  join(dir, 'promo.html'),
  `<!doctype html><html lang="${t.lang}"><head><meta charset="utf-8">
<link rel="stylesheet" href="${url(join(SRC, 'css', 'manatee.css'))}">
<link rel="stylesheet" href="${url(join(SRC, 'css', 'site.css'))}">
<style>
  ${[400, 500, 700, 800].map(face).join('\n  ')}
  html, body { margin: 0; width: ${W}px; height: ${H}px; overflow: hidden; background: var(--sand); }
  .promo { position: relative; width: ${W}px; height: ${H}px; overflow: hidden; font-family: "M PLUS Rounded 1c", ui-rounded, sans-serif;
           background: linear-gradient(var(--sand) 0 196px, var(--surface) 196px, var(--water) 100%); }
  .promo .surf { top: 166px; height: 32px; background-size: 288px 32px; }
  .promo .brand { position: absolute; left: 96px; top: 62px; display: flex; align-items: center; gap: 20px; font-size: 46px; font-weight: 800; }
  .promo .brand img { width: 76px; height: 76px; border-radius: 19px; }
  .promo h1 { position: absolute; left: 96px; top: 254px; width: 740px; font-size: 78px; line-height: 1.1; text-wrap: balance; font-weight: 800; letter-spacing: -.01em; }
  .promo .sub { position: absolute; left: 96px; font-size: 40px; font-weight: 700; color: var(--ink-soft); }
  .promo .manatee { position: absolute; left: 480px; bottom: 102px; width: 340px; animation: none; cursor: default; }
  .promo .keyring.bed { position: absolute; right: 86px; top: 240px; width: 440px; margin: 0; zoom: 1.12; /* offsets are zoomed too: 96 px from the right, level with the headline */ }
  .promo .url { position: absolute; left: 96px; bottom: 110px; font-size: 24px; font-weight: 700; color: var(--ink-soft); letter-spacing: .01em; }
  .promo .grass-edge { top: auto; bottom: 0; height: 86px; background-size: 578px 86px; }
</style></head><body>
<div class="promo">
  <div class="brand"><img src="${url(join(SRC, 'icons', 'icon.svg'))}" alt="">${t.brand}</div>
  <div class="surf"></div>
  <h1>${t.heroTitle}</h1>
  <p class="sub">${t.pqTitle}.</p>
  ${manatee}
  ${keyring}
  <p class="url">manateewallet.com</p>
  <div class="grass-edge"></div>
</div>
<script>
  // The line under the headline hangs off the headline's real height.
  document.querySelector('.sub').style.top = (document.querySelector('h1').getBoundingClientRect().bottom + 26) + 'px';
</script>
</body></html>`,
);
const file = join(OUT, 'promo-en.png');
execFileSync(CHROME, [
  '--headless=new',
  '--disable-gpu',
  '--hide-scrollbars',
  '--allow-file-access-from-files',
  `--window-size=${W},${H}`,
  '--force-device-scale-factor=2',
  `--user-data-dir=${join(dir, 'profile')}`,
  '--virtual-time-budget=3000',
  `--screenshot=${file}`,
  url(join(dir, 'promo.html')),
], { stdio: 'ignore' });
rmSync(dir, { recursive: true, force: true });
console.log(file);

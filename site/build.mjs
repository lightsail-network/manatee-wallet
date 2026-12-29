// Builds manateewallet.com into dist/: plain HTML and CSS, one landing page
// per language in src/copy.mjs at its path (English at /), a 404 page, the developers page at /developers (see
// developers.mjs: the only page with a bundled script), the page at
// /post-quantum (see post-quantum.mjs), the Terms of Use at /terms (see
// terms.mjs: rendered from TERMS.md), and the files Cloudflare reads. The
// base stylesheet, the fonts and most icons are the wallet's, copied from
// ../app. `npm ci`, then `node build.mjs`; run `node check-headers.mjs` after
// it (the "build" script does both).
//
// MANATEE_WALLET_URL=http://localhost:<port> builds the developers page
// against a wallet running on this machine, for working on the wallet;
// MANATEE_WALLET_URL=https://<host> against one reached through a tunnel,
// for trying it on a phone.

import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COPY, LINKS } from './src/copy.mjs';
import { bundleDevelopers, developersPage, PATH as DEVELOPERS } from './developers.mjs';
import { postQuantumPage, PATH as POST_QUANTUM } from './post-quantum.mjs';
import { termsPage, PATH as TERMS } from './terms.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const SRC = join(ROOT, 'src');
const DIST = join(ROOT, 'dist');
const APP = join(ROOT, '../app');

/** The icons the site shares with the wallet; the sizes only the site has are in src/icons. */
const APP_ICONS = ['favicon.ico', 'icon-small.svg', 'icon-32.png', 'icon-180.png', 'icon-192.png', 'icon-512.png'];

/**
 * The landing page's Content-Security-Policy. The same policy is in
 * src/_headers as a header, with frame-ancestors added there (a meta tag
 * cannot carry it); check-headers.mjs fails the build when the two disagree.
 * /developers has its own (DEVELOPERS_CSP in developers.mjs); /post-quantum
 * and /terms use this one.
 */
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** Every language of the landing page, as [key, copy], in COPY's order. */
const languages = (copy) => Object.entries(copy);

/**
 * English for a visitor who chose it: the page at /, without lang.js, so it
 * sends no one on. The footers link here; / stays the address search
 * engines get (this page's canonical).
 */
export const ENGLISH = '/en/';

/** The page a language's path is built into, under dist/. */
export const fileFor = (path) => join(...path.split('/').filter(Boolean), 'index.html');

/**
 * Which language a browser's first language asks for, by its leading
 * subtags, as the wallet decides it: each pattern with its COPY key.
 * Taiwan, Hong Kong, Macau and Traditional script read Traditional
 * Chinese, other Chinese Simplified, any Portuguese the Brazilian one;
 * anything else English.
 */
export const BROWSER_TAGS = [
  [/^zh-(tw|hk|mo|hant)(-|$)/, 'zhHant'],
  [/^zh(-|$)/, 'zhHans'],
  [/^pt(-|$)/, 'ptBR'],
  [/^es(-|$)/, 'es'],
  [/^fr(-|$)/, 'fr'],
];

/** The browser's script that finds the key for its first language, else 'en'; for lang.js and lost.js. */
const PICK = `const rules = ${JSON.stringify(BROWSER_TAGS.map(([pattern, key]) => [pattern.source, key]))};
  const first = ((navigator.languages && navigator.languages[0]) || navigator.language || '').trim().toLowerCase();
  const rule = rules.find(([pattern]) => new RegExp(pattern).test(first));
  const key = rule ? rule[1] : 'en';`;

const esc = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const MANATEE_BODY = 'M36 82C34 60 52 51 78 38c32-16 98-20 136 6 16 10 26 20 36 24 8-16 46-20 50 8 4 28-32 36-48 16-12 8-26 16-44 20-38 14-96 14-128 2-22-4-42-12-44-32z';

/** The recovery tool, linked inside a sentence of the copy. */
const recoveryLink = (label) => `<a href="${LINKS.recovery}">${esc(label)}</a>`;

function manatee(label) {
  return `<svg class="manatee" viewBox="0 0 312 150" role="img" aria-label="${esc(label)}">
        <defs><clipPath id="hide"><path d="${MANATEE_BODY}"/></clipPath></defs>
        <g fill="none" stroke="#fff" stroke-width="2"><circle class="pop" cx="26" cy="62" r="4"/><circle class="pop" cx="15" cy="70" r="2.6"/><circle class="pop" cx="30" cy="76" r="3.2"/></g>
        <circle cx="22" cy="52" r="5" fill="none" stroke="#fff" stroke-width="2" opacity=".85"/>
        <circle cx="11" cy="34" r="3" fill="none" stroke="#fff" stroke-width="2" opacity=".7"/>
        <g class="body">
          <path fill="#8b97a1" d="${MANATEE_BODY}"/>
          <g clip-path="url(#hide)">
            <ellipse cx="56" cy="95" rx="24" ry="18" fill="#a9b3bb"/>
            <path fill="#a6b0b9" opacity=".8" d="M84 45c32-18 90-20 124 3-36-10-88-10-124-3z"/>
            <ellipse cx="75" cy="81" rx="8" ry="4.5" fill="#f2a3b3" opacity=".65"/>
          </g>
          <path fill="#7b8791" d="M104 104c-6 16-12 30-4 38 10 8 28-4 34-32z"/>
          <circle cx="78" cy="66" r="3.8" fill="#0f4c5c"/><circle cx="79.3" cy="64.6" r="1.3" fill="#fff"/>
          <circle cx="41" cy="81" r="1.4" fill="#0f4c5c" opacity=".6"/><circle cx="47" cy="78" r="1.4" fill="#0f4c5c" opacity=".6"/>
          <path d="M44 99q9 7 20 1" fill="none" stroke="#0f4c5c" stroke-width="2" stroke-linecap="round" opacity=".55"/>
          <circle cx="53" cy="90" r="1.2" fill="#0f4c5c" opacity=".4"/><circle cx="60" cy="88" r="1.2" fill="#0f4c5c" opacity=".4"/><circle cx="66" cy="93" r="1.2" fill="#0f4c5c" opacity=".4"/>
        </g>
      </svg>`;
}

/** Every language's page, and English for everyone else: as [hreflang, url]. */
export function alternates() {
  return [...languages(COPY).map(([, t]) => [t.lang, LINKS.site + t.path]), ['x-default', LINKS.site + COPY.en.path]];
}

function head(t, { title, description, path, noindex = false, languageRedirect = false, script = null, stylesheet = null }) {
  const url = LINKS.site + path;
  const links = noindex
    ? ''
    : `
<link rel="canonical" href="${url}">
${alternates()
  .map(([hreflang, href]) => `<link rel="alternate" hreflang="${hreflang}" href="${href}">`)
  .join('\n')}`;
  return `<!doctype html>
<html lang="${t.lang}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#f7eedc">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">${noindex ? '\n<meta name="robots" content="noindex">' : ''}${links}${languageRedirect ? '\n<script src="/lang.js"></script>' : ''}${script ? `\n<script src="${script}"></script>` : ''}
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(t.brand)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${url}">
<meta property="og:locale" content="${t.ogLocale}">
<meta property="og:image" content="${LINKS.site}${t.ogImage}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(t.heroTitle)}">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" href="/icons/icon-small.svg" type="image/svg+xml">
<link rel="icon" href="/icons/icon-32.png" type="image/png" sizes="32x32">
<link rel="apple-touch-icon" href="/icons/icon-180.png">
<link rel="preload" href="/fonts/mplus-rounded-1c-800.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/css/manatee.css">
<link rel="stylesheet" href="/css/site.css">${stylesheet ? `\n<link rel="stylesheet" href="${stylesheet}">` : ''}
</head>`;
}

function topBar(t, home = t.path) {
  return `<nav class="wrap top" aria-label="${esc(t.nav)}">
    <a class="brand" href="${home}"><img class="brand-icon" src="/icons/icon-small.svg" width="32" height="32" alt="">${esc(t.brand)}</a>
    <span class="top-links"><a href="${DEVELOPERS}">${esc(t.developers)}</a></span>
  </nav>`;
}

/** The app's settings screen, drawn with its own styles: the overall level and the passkey cards. */
function keyring(t) {
  const k = t.keyring;
  const card = (c) => `<div class="card">
          <div class="head">
            <p><span class="name">${esc(c.name)}</span><span class="alg">${esc(c.key)}</span>${c.here ? `<span class="here">${esc(k.inUse)}</span>` : ''}</p>
            <span class="tag strong">${esc(k.level)}</span>
          </div>${
            c.toggle
              ? `
          <div class="opt"><span>${esc(k.protection)}</span><span class="switch on" aria-hidden="true"></span></div>`
              : ''
          }
        </div>`;
  return `<figure class="keyring bed" aria-label="${esc(t.keyringLabel)}">
        <div class="overall"><p>${esc(k.overall)}</p><span class="tag strong">${esc(k.level)}</span></div>
        <p class="keyring-title">${esc(k.passkeys)}</p>
        ${k.cards.map(card).join('\n        ')}
      </figure>`;
}

function communityBanner(copy) {
  return `<aside class="community">
  <span class="peek" aria-hidden="true">
    <img src="/icons/icon-small.svg" width="76" height="76" alt="">
    <svg viewBox="0 0 120 20"><path d="M0 10Q16 2 30 7T60 8T90 7T120 10V22H0" fill="#96dad0" stroke="white" stroke-width="2.5"/></svg>
  </span>
  <p><span class="full">${esc(copy.message)}</span><span class="brief">${esc(copy.short)}</span></p>
  <a class="btn" href="${LINKS.discord}" target="_blank" rel="noopener noreferrer"><img src="/icons/discord.svg" width="21" height="21" alt="">${esc(copy.action)}</a>
</aside>`;
}

function goButtons(t, className) {
  return `<div class="${className}">
      <a class="btn" href="${LINKS.app}">${esc(t.openWallet)}</a>
      <a class="testnet" href="${LINKS.testnet}">${esc(t.testnet)}</a>
    </div>`;
}

/** Every language by its own name: the others as links, this one not. English is linked at /en/, which stays English. */
function languageRow(t) {
  const names = languages(COPY).map(([, other]) =>
    other === t ? `<span lang="${other.lang}" aria-current="page">${esc(other.languageName)}</span>` : `<a href="${other === COPY.en ? ENGLISH : other.path}" lang="${other.lang}" hreflang="${other.lang}">${esc(other.languageName)}</a>`,
  );
  return `<p class="langs">${names.join(' ')}</p>`;
}

/** A language's page, as served at its path, or at another address (English at /en/). */
export function page(t, at = t.path) {
  const githubLink = (label) => `<a href="${LINKS.github}">${esc(label)}</a>`;
  // Only / sends readers of another language on (lang.js); the others, /en/ too, send no one back.
  return `${head(t, { title: t.title, description: t.description, path: t.path, languageRedirect: at === '/' })}
<body class="site">
${communityBanner(t.community)}
<header class="beach">
  ${topBar(t, at)}

  <div class="wrap hero">
    <h1 class="hero-title">${esc(t.heroTitle)}</h1>
    <p class="hero-lead">${esc(t.heroLead)}</p>
    ${goButtons(t, 'hero-go')}
    <p class="hero-beta"><span class="tag strong">${esc(t.beta)}</span> ${esc(t.betaLine)}</p>
  </div>
</header>

<main>
  <div class="water">
    <div class="surf" aria-hidden="true"></div>

    <section class="wrap band pq" aria-labelledby="pq-title">
      ${manatee(t.manatee)}

      <div class="say">
        <h2 id="pq-title">${esc(t.pqTitle)}</h2>
        <p>${esc(t.pqBody)}</p>
        <p class="pq-more"><a class="btn ghost" href="${POST_QUANTUM}">${esc(t.pqMore)}</a></p>
      </div>
    </section>

    <section class="wrap band keys" aria-labelledby="keys-title">
      <div class="say">
        <h2 id="keys-title">${esc(t.keysTitle)}</h2>
        <p>${esc(t.keysLead)}</p>
      </div>

      ${keyring(t)}
    </section>
  </div>

  <div class="floor">
    <div class="grass-edge" aria-hidden="true"></div>

    <section class="wrap band recover" aria-labelledby="recover-title">
      <div class="say">
        <h2 id="recover-title">${esc(t.recoverTitle)}</h2>
        <p>${t.recoverLead(recoveryLink)}</p>
      </div>

      <figure class="slots">
        <ol aria-hidden="true">
          ${'<li></li>'.repeat(24)}
        </ol>
        <figcaption>${esc(t.slotsCaption)}</figcaption>
      </figure>
    </section>

    <section class="wrap band pay" aria-labelledby="pay-title">
      <div class="say">
        <h2 id="pay-title">${esc(t.payTitle)}</h2>
        <p>${esc(t.payLead)}</p>
      </div>

      <figure class="demo" aria-label="${esc(t.demoLabel)}">
        <figcaption>${esc(t.demoCaption)}</figcaption>
        <dl class="kv">
          ${t.demoRows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('\n          ')}
        </dl>
        <div class="demo-act" aria-live="polite">
          <button class="btn" type="button" id="demo-confirm">${esc(t.confirm)}</button>
          <button class="waiting" type="button" id="demo-wait" hidden>
            <span class="ring" aria-hidden="true"><svg viewBox="0 0 64 64"><g fill="none" stroke="currentColor" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"><circle cx="20" cy="32" r="11"/><path d="M31 32h25M48 32v9M56 32v7"/></g></svg><span class="bubbles"><i></i><i></i><i></i></span></span>
            <b>${esc(t.panelTitle)}</b>
            <span class="line">${esc(t.panelLine)}</span>
            <span class="tap">${esc(t.panelTap)}</span>
          </button>
          <p class="demo-done" hidden><b>${esc(t.sent)}</b> <button class="link" type="button" id="demo-again">${esc(t.again)}</button></p>
        </div>
      </figure>
    </section>

    <section class="wrap band start" aria-labelledby="start-title">
      <div class="say">
        <h2 id="start-title">${esc(t.startTitle)}</h2>
        <p>${esc(t.startLead)}</p>
      </div>

      <div class="start-body">
        <ol class="path">
          ${t.steps.map(([h, p]) => `<li>\n            <h3>${esc(h)}</h3>\n            <p>${esc(p)}</p>\n          </li>`).join('\n          ')}
        </ol>
        <ul class="works">
          ${t.supported.map((item) => `<li>${esc(item)}</li>`).join('\n          ')}
        </ul>
        ${goButtons(t, 'start-go')}
        <p class="start-note">${esc(t.startNote)}</p>
      </div>
    </section>
  </div>
</main>

<footer class="deep">
  <div class="wrap foot">
    <p>${t.foot1(githubLink)}</p>
    <p>${esc(t.foot2)}</p>
    ${languageRow(t)}
    <p class="terms"><a href="${TERMS}"${t.lang === 'en' ? '' : ' hreflang="en"'}>${esc(t.terms)}</a></p>
  </div>
</footer>

<script src="/demo.js" defer></script>
</body>
</html>
`;
}

/**
 * One 404 page for every path, so it cannot know the visitor's language from
 * the address. It holds every language; lost.js, in <head>, shows the
 * browser's first language before anything is drawn (lost.css hides the
 * rest). Without scripts it stays English.
 */
function notFound() {
  const { en } = COPY;
  const lost = (key, t) => `<section class="only-${key}" lang="${t.lang}">
      <h1 class="hero-title">${esc(t.notFoundTitle)}</h1>
      <p class="hero-lead">${esc(t.notFoundLead)}</p>
      <p class="lost-home"><a class="btn" href="${t.path}">${esc(t.notFoundHome)}</a></p>
    </section>`;
  return `${head(en, { title: en.notFoundTitle, description: en.description, path: '/404', noindex: true, script: '/lost.js', stylesheet: '/lost.css' })}
<body class="site">

<header class="beach short">
  ${languages(COPY)
    .map(([key, t]) => `<div class="only-${key}"${t === en ? '' : ` lang="${t.lang}"`}>${topBar(t)}</div>`)
    .join('\n  ')}
</header>

<main class="water lost">
  <div class="surf" aria-hidden="true"></div>
  <div class="wrap lost-body">
    ${manatee(en.manatee)}
    ${languages(COPY)
      .map(([key, t]) => lost(key, t))
      .join('\n    ')}
  </div>
</main>
</body>
</html>
`;
}

/** lost.css: on the 404 page, English unless lost.js marked <html> for another language, which then shows alone. */
export function lostStyles() {
  const others = languages(COPY)
    .map(([key]) => key)
    .filter((key) => key !== 'en');
  const rules = [
    ...others.map((key) => `html:not(.lang-${key}) .only-${key}`),
    ...others.map((key) => `html.lang-${key} .only-en`),
  ];
  return `/* The 404 page holds every language; lost.js marks <html> for one. Built by build.mjs. */
${rules.join(',\n')} { display: none !important; }
`;
}

/** lost.js: the 404 page's switch to the browser's first language, when the site has it. */
export function lostScript() {
  const pages = Object.fromEntries(languages(COPY).map(([key, t]) => [key, { lang: t.lang, title: t.notFoundTitle }]));
  return `// The 404 page: a browser whose first language the site has sees that language.
// Loaded in <head>, before anything is drawn. Built by build.mjs.
(() => {
  ${PICK}
  if (key === 'en') return;
  const pages = ${JSON.stringify(pages)};
  document.documentElement.classList.add('lang-' + key);
  document.documentElement.lang = pages[key].lang;
  document.title = pages[key].title;
})();
`;
}

/**
 * lang.js, loaded by / only: a browser whose first language the site has
 * goes to that language's page. Loaded in <head>, before anything is drawn.
 * The other pages never send anyone back, so each stays reachable (and
 * indexable) for everyone; English for those browsers is at /en/.
 */
export function langScript() {
  const paths = Object.fromEntries(languages(COPY).map(([key, t]) => [key, t.path]));
  return `// manateewallet.com/ only: a browser whose first language the site has goes
// to its page. Loaded in <head>, before anything is drawn. The other pages
// never send anyone back. Built by build.mjs.
(() => {
  ${PICK}
  const paths = ${JSON.stringify(paths)};
  if (key !== 'en') location.replace(paths[key]);
})();
`;
}

export function sitemap() {
  const links = alternates()
    .map(([hreflang, href]) => `    <xhtml:link rel="alternate" hreflang="${hreflang}" href="${href}"/>`)
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${languages(COPY)
  .map(
    ([, t]) => `  <url>
    <loc>${LINKS.site}${t.path}</loc>
${links}
  </url>`,
  )
  .join('\n')}
  <url>
    <loc>${LINKS.site}${DEVELOPERS}</loc>
  </url>
  <url>
    <loc>${LINKS.site}${POST_QUANTUM}</loc>
  </url>
  <url>
    <loc>${LINKS.site}${TERMS}</loc>
  </url>
</urlset>
`;
}

/**
 * The wallet the developers page talks to: testnet, or MANATEE_WALLET_URL, a
 * development wallet on this machine (http://localhost) or behind a tunnel
 * (https). An origin only, and only ever from the build's environment.
 */
export function developmentWallet(value) {
  if (!value) return null;
  const url = new URL(value);
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
  if ((!local && url.protocol !== 'https:') || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error(`MANATEE_WALLET_URL must be http://localhost:<port>, http://127.0.0.1:<port> or https://<host>, not ${value}`);
  }
  return url.origin;
}

async function build() {
  const walletUrl = developmentWallet(process.env.MANATEE_WALLET_URL);
  rmSync(DIST, { recursive: true, force: true });
  const sizes = [];
  for (const [, t] of languages(COPY)) {
    const file = join(DIST, fileFor(t.path));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, page(t));
    sizes.push(readFileSync(file).length);
  }
  mkdirSync(join(DIST, dirname(fileFor(ENGLISH))), { recursive: true });
  writeFileSync(join(DIST, fileFor(ENGLISH)), page(COPY.en, ENGLISH));
  writeFileSync(join(DIST, '404.html'), notFound());
  writeFileSync(join(DIST, 'lost.js'), lostScript());
  writeFileSync(join(DIST, 'lost.css'), lostStyles());
  writeFileSync(join(DIST, 'lang.js'), langScript());
  writeFileSync(join(DIST, 'sitemap.xml'), sitemap());
  writeFileSync(join(DIST, 'developers.html'), developersPage());
  await bundleDevelopers({ outfile: join(DIST, 'developers.js'), walletUrl });
  writeFileSync(join(DIST, 'post-quantum.html'), postQuantumPage());
  writeFileSync(join(DIST, 'terms.html'), termsPage());
  for (const dir of ['css', 'icons', 'og']) cpSync(join(SRC, dir), join(DIST, dir), { recursive: true });
  // The wallet's own files. Its stylesheet asks for ../fonts/, which from /css/ is /fonts/ here too.
  cpSync(join(APP, 'src/design/styles/manatee.css'), join(DIST, 'css/manatee.css'));
  cpSync(join(APP, 'src/design/fonts'), join(DIST, 'fonts'), { recursive: true });
  for (const icon of APP_ICONS) cpSync(join(APP, 'public', icon), join(DIST, 'icons', icon));
  cpSync(join(APP, 'public/favicon.ico'), join(DIST, 'favicon.ico'));
  for (const file of ['demo.js', 'post-quantum.js', 'robots.txt', '_headers']) cpSync(join(SRC, file), join(DIST, file));
  console.log(`built ${sizes.length} landing pages, ${sizes.join(' + ')} bytes of HTML, into dist/`);
  console.log(`built ${DEVELOPERS}: ${readFileSync(join(DIST, 'developers.js')).length} bytes of script${walletUrl ? `, for the wallet at ${walletUrl}` : ''}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await build();

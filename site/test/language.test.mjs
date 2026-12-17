import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { alternates, fileFor, langScript, lostScript, lostStyles, page, sitemap } from '../build.mjs';
import { COPY, LINKS } from '../src/copy.mjs';

/** Where lang.js, built from this copy, sends a browser with these languages: the path, or null to stay. */
function sent(languages, language = languages?.[0], copy = COPY) {
  let to = null;
  runInNewContext(langScript(copy), { navigator: { languages, language }, location: { replace: (path) => (to = path) } });
  return to;
}

/** What lost.js, built from this copy, does to the 404 page: the class, lang and title it sets. */
function lost(languages, copy = COPY) {
  const classes = [];
  const documentElement = { lang: 'en', classList: { add: (c) => classes.push(c) } };
  const document = { documentElement, title: 'English' };
  runInNewContext(lostScript(copy), { navigator: { languages, language: languages[0] }, document });
  return { classes, lang: documentElement.lang, title: document.title };
}

/** A copy with every language the browser table knows, as the site may come to have. */
const FULL = {
  ...COPY,
  es: { ...COPY.en, lang: 'es', path: '/es/', notFoundTitle: 'es 404' },
  ptBR: { ...COPY.en, lang: 'pt-BR', path: '/pt-br/', notFoundTitle: 'pt-BR 404' },
  fr: { ...COPY.en, lang: 'fr', path: '/fr/', notFoundTitle: 'fr 404' },
  zhHant: { ...COPY.en, lang: 'zh-TW', path: '/zh-tw/', notFoundTitle: 'zh-TW 404' },
};

/** Where a browser whose first language is this tag belongs: its language's page, or null for English at /. */
const BELONGS = {
  'zh-CN': '/zh/',
  zh: '/zh/',
  'ZH-hans-CN': '/zh/',
  'zh-Hans-TW': '/zh/',
  'zh-SG': '/zh/',
  'zh-TW': '/zh-tw/',
  'zh-HK': '/zh-tw/',
  'zh-MO': '/zh-tw/',
  'zh-Hant': '/zh-tw/',
  'zh-Hant-CN': '/zh-tw/',
  pt: '/pt-br/',
  'pt-BR': '/pt-br/',
  'pt-PT': '/pt-br/',
  es: '/es/',
  'es-419': '/es/',
  fr: '/fr/',
  'fr-CA': '/fr/',
  'en-US': null,
  ja: null,
  de: null,
  zhx: null,
  esperanto: null,
};

/** Where a path goes when the site has only these paths: Traditional Chinese falls back to Simplified, the rest to English. */
function available(path, copy) {
  const paths = Object.values(copy).map((t) => t.path);
  if (path === null || paths.includes(path)) return path;
  return path === '/zh-tw/' && paths.includes('/zh/') ? '/zh/' : null;
}

test('lang.js sends a browser whose first language the site has to its page; others stay', () => {
  for (const copy of [COPY, FULL]) {
    for (const [tag, path] of Object.entries(BELONGS)) assert.equal(sent([tag, 'en']), available(path, COPY), tag);
    for (const [tag, path] of Object.entries(BELONGS)) assert.equal(sent([tag, 'en'], tag, copy), available(path, copy), `${tag} with ${Object.keys(copy)}`);
    // Only the first language counts.
    assert.equal(sent(['en-US', 'zh-CN'], 'en-US', copy), null);
    assert.equal(sent([], undefined, copy), null);
    // No navigator.languages: navigator.language decides.
    assert.equal(sent(undefined, 'zh-CN', copy), '/zh/');
    assert.equal(sent(undefined, 'en-GB', copy), null);
  }
});

test('the 404 page shows the browser’s first language when the site has it, else English', () => {
  for (const copy of [COPY, FULL]) {
    for (const [tag, path] of Object.entries(BELONGS)) {
      const to = available(path, copy);
      const [key, t] = Object.entries(copy).find(([, t]) => t.path === (to ?? '/'));
      const seen = lost([tag], copy);
      assert.deepEqual(seen, key === 'en' ? { classes: [], lang: 'en', title: 'English' } : { classes: [`lang-${key}`], lang: t.lang, title: t.notFoundTitle }, tag);
    }
  }
  // lost.css hides each language unless lost.js chose it, and English when it chose another.
  const css = lostStyles(FULL);
  for (const key of ['zh', 'es', 'ptBR', 'fr', 'zhHant']) {
    assert.match(css, new RegExp(`html:not\\(\\.lang-${key}\\) \\.only-${key}[,{ ]`));
    assert.match(css, new RegExp(`html\\.lang-${key} \\.only-en[,{ ]`));
  }
  assert.doesNotMatch(css, /lang-en/);
});

test('every language has its page at its path, with every other as an hreflang alternate, also in the sitemap', () => {
  assert.equal(fileFor('/'), 'index.html');
  assert.equal(fileFor('/zh/'), 'zh/index.html');
  assert.equal(fileFor('/pt-br/'), 'pt-br/index.html');
  assert.deepEqual(alternates(FULL), [
    ['en', 'https://manateewallet.com/'],
    ['es', 'https://manateewallet.com/es/'],
    ['pt-BR', 'https://manateewallet.com/pt-br/'],
    ['fr', 'https://manateewallet.com/fr/'],
    ['zh-CN', 'https://manateewallet.com/zh/'],
    ['zh-TW', 'https://manateewallet.com/zh-tw/'],
    ['x-default', 'https://manateewallet.com/'],
  ]);
  const xml = sitemap();
  for (const t of Object.values(COPY)) {
    const html = page(t);
    assert.match(html, new RegExp(`<link rel="canonical" href="${LINKS.site}${t.path}">`));
    for (const [hreflang, href] of alternates()) {
      assert.match(html, new RegExp(`<link rel="alternate" hreflang="${hreflang}" href="${href}">`));
      assert.match(xml, new RegExp(`<xhtml:link rel="alternate" hreflang="${hreflang}" href="${href}"/>`));
    }
    assert.match(xml, new RegExp(`<loc>${LINKS.site}${t.path}</loc>`));
  }
  assert.deepEqual(alternates().at(-1), ['x-default', 'https://manateewallet.com/']);
  assert.equal(alternates().length, Object.keys(COPY).length + 1);
});

test('only the English page loads lang.js, in <head>; no page has a language link in the header', () => {
  const en = page(COPY.en);
  assert.match(en.split('</head>')[0], /<script src="\/lang\.js"><\/script>/);
  assert.doesNotMatch(en.split('</head>')[0], /lang\.js"[^>]*(defer|async)/);
  for (const t of Object.values(COPY)) {
    const html = page(t);
    if (t !== COPY.en) assert.doesNotMatch(html, /lang\.js/);
    const nav = /<nav class="wrap top"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? '';
    const links = [...nav.matchAll(/<a [^>]*href="([^"]*)"/g)].map((m) => m[1]);
    assert.deepEqual(links, [t.path, '/developers'], 'the header has the brand and the developers page, and no link to another language');
  }
});

test('the footer names every language in itself; the page’s own is not a link', () => {
  for (const t of Object.values(COPY)) {
    const row = /<p class="langs">([\s\S]*?)<\/p>/.exec(page(t))?.[1] ?? '';
    const names = [...row.matchAll(/<(a|span) [^>]*>([^<]*)<\/\1>/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(
      names,
      Object.values(COPY).map((other) => [other === t ? 'span' : 'a', other.languageName]),
    );
    for (const other of Object.values(COPY)) if (other !== t) assert.match(row, new RegExp(`<a href="${other.path}" lang="${other.lang}" hreflang="${other.lang}">`));
  }
  assert.deepEqual(
    Object.values(COPY).map((t) => t.languageName),
    ['English', 'Español', 'Português', 'Français', '简体中文', '繁體中文'],
  );
});

test('every language has its own share image, and its page names it', () => {
  for (const t of Object.values(COPY)) {
    assert.ok(existsSync(new URL(`../src${t.ogImage}`, import.meta.url)), t.ogImage);
    assert.match(page(t), new RegExp(`<meta property="og:image" content="${LINKS.site}${t.ogImage}">`));
  }
  assert.equal(new Set(Object.values(COPY).map((t) => t.ogImage)).size, Object.keys(COPY).length);
});

test('the supported list names tested setups only', () => {
  assert.deepEqual(COPY.en.supported, ['iPhone, Mac: Safari or Chrome, with iCloud Keychain or 1Password', 'Android: Chrome, with Google Password Manager', 'Windows, Linux: Chrome, with Google Password Manager', 'Security key: YubiKey 5 series, with Chrome or Firefox, on all of the above']);
  assert.deepEqual(COPY.zh.supported, ['iPhone、Mac：Safari 或 Chrome + iCloud 钥匙串或 1Password', '安卓：Chrome + Google 密码管理器', 'Windows、Linux：Chrome + Google 密码管理器', '安全密钥：上述平台均可用 YubiKey 5 系列搭配 Chrome 或 Firefox']);
  for (const html of [page(COPY.en), page(COPY.zh)]) assert.doesNotMatch(html, /Windows Hello/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { page } from '../build.mjs';
import { COPY } from '../src/copy.mjs';

const script = readFileSync(new URL('../src/lang.js', import.meta.url), 'utf8');

/** Where lang.js sends a browser with these languages: the path, or null to stay. */
function sent(languages, language = languages[0]) {
  let to = null;
  runInNewContext(script, { navigator: { languages, language }, location: { replace: (path) => (to = path) } });
  return to;
}

test('a browser whose first language is Chinese goes to /zh/; others stay', () => {
  for (const zh of [['zh-CN', 'en'], ['zh-TW'], ['zh'], ['ZH-hans-CN']]) assert.equal(sent(zh), '/zh/');
  for (const other of [['en-US', 'zh-CN'], ['ja'], ['de'], []]) assert.equal(sent(other), null);
  // No navigator.languages: navigator.language decides.
  assert.equal(sent(undefined, 'zh-CN'), '/zh/');
  assert.equal(sent(undefined, 'en-GB'), null);
});

test('only the English page loads it, in <head>; both keep the hreflang alternates and no language link in the header', () => {
  const en = page(COPY.en);
  const zh = page(COPY.zh);
  assert.match(en.split('</head>')[0], /<script src="\/lang\.js"><\/script>/);
  assert.doesNotMatch(en.split('</head>')[0], /lang\.js"[^>]*(defer|async)/);
  assert.doesNotMatch(zh, /lang\.js/);
  for (const html of [en, zh]) {
    assert.match(html, /hreflang="en" href="https:\/\/manateewallet\.com\/"/);
    assert.match(html, /hreflang="zh-CN" href="https:\/\/manateewallet\.com\/zh\/"/);
    const nav = /<nav class="wrap top"[\s\S]*?<\/nav>/.exec(html)?.[0] ?? '';
    const links = [...nav.matchAll(/<a [^>]*href="([^"]*)"/g)].map((m) => m[1]);
    assert.deepEqual(links, [html === en ? '/' : '/zh/', '/developers'], 'the header has the brand and the developers page, and no link to the other language');
  }
});

test('the supported list names tested setups only', () => {
  assert.deepEqual(COPY.en.supported, ['iPhone, Mac: Safari or Chrome, with iCloud Keychain or 1Password', 'Android: Chrome, with Google Password Manager', 'Windows, Linux: Chrome, with Google Password Manager', 'Security key: YubiKey 5 series, with Chrome or Firefox, on all of the above']);
  assert.deepEqual(COPY.zh.supported, ['iPhone、Mac：Safari 或 Chrome + iCloud 钥匙串或 1Password', '安卓：Chrome + Google 密码管理器', 'Windows、Linux：Chrome + Google 密码管理器', '安全密钥：YubiKey 5 系列，配 Chrome 或 Firefox，以上平台都可以']);
  for (const html of [page(COPY.en), page(COPY.zh)]) assert.doesNotMatch(html, /Windows Hello/);
});

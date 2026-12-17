import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { page, sitemap } from '../build.mjs';
import { PATH, postQuantumPage } from '../post-quantum.mjs';
import { COPY, LINKS } from '../src/copy.mjs';

const html = postQuantumPage();
const css = readFileSync(new URL('../src/css/post-quantum.css', import.meta.url), 'utf8');
const script = readFileSync(new URL('../src/post-quantum.js', import.meta.url), 'utf8');
const SECTIONS = ['stellar', 'protected', 'passkey', 'recovery', 'cost', 'cost-details', 'size', 'keys', 'signed', 'on-chain', 'checked', 'contracts', 'verify', 'try'];

test('English only, at its own address, with the landing page’s social image', () => {
  assert.match(html, /<html lang="en">/);
  assert.doesNotMatch(html, /hreflang|lang\.js/);
  assert.match(html, /<link rel="canonical" href="https:\/\/manateewallet\.com\/post-quantum">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/manateewallet\.com\/og\/og-en\.png">/);
  assert.match(html, /<h1 class="hero-title">Post-quantum signatures, already in use on Stellar<\/h1>/);
  const nav = /<nav class="wrap top"[\s\S]*?<\/nav>/.exec(html)[0];
  assert.deepEqual([...nav.matchAll(/href="([^"]*)"/g)].map((m) => m[1]), ['/', '/developers']);
  assert.match(sitemap(), new RegExp(`<loc>${LINKS.site}${PATH}</loc>`));
});

test('every section can be linked to, and its heading links to it', () => {
  const ids = [...html.matchAll(/<section class="wrap band[^"]*" id="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, SECTIONS);
  for (const id of SECTIONS) assert.match(html, new RegExp(`id="${id}"[^>]*>\\s*<div class="say">\\s*<h2 id="[^"]+"><a href="#${id}">`), id);
});

test('nothing inline for the policy to block: no style attributes, one script of its own', () => {
  assert.doesNotMatch(html, /\sstyle=/);
  assert.deepEqual([...html.matchAll(/<script[^>]*>/g)].map((m) => m[0]), ['<script src="/post-quantum.js" defer>']);
  assert.doesNotMatch(html, /href="#"/);
});

test('the links: the wallets as on the landing page, the source and the spec on GitHub', () => {
  assert.match(html, new RegExp(`<a class="btn" href="${LINKS.app}">Open Manatee Wallet</a>`));
  assert.match(html, new RegExp(`<a class="testnet" href="${LINKS.testnet}">Try the testnet first</a>`));
  const repo = new URL('../../', import.meta.url);
  for (const [label, path] of [['Source', 'tree/main/contracts'], ['Formats', 'blob/main/spec/formats.md'], ['Test vectors', 'tree/main/spec/vectors']]) {
    assert.match(html, new RegExp(`<a href="${LINKS.github}/${path}">${label}</a>`));
    assert.ok(existsSync(new URL(path.split('/').slice(2).join('/'), repo)), path);
  }
});

test('the bars are drawn from the fees on the page', () => {
  const fees = Object.fromEntries([...html.matchAll(/<li class="(\w+)" title="[^"]*: (0\.\d+) XLM/g)].map((m) => [m[1], Number(m[2])]));
  assert.deepEqual(Object.keys(fees), ['p256', 'mldsa44', 'mldsa65', 'mldsa87', 'both']);
  const largest = Math.max(...Object.values(fees));
  for (const [name, fee] of Object.entries(fees)) {
    const v = Number(new RegExp(`\\.bars \\.${name} \\.bar \\{ --v: ([\\d.]+); \\}`).exec(css)?.[1]);
    const base = Number(new RegExp(`\\.bars \\.${name} \\.base \\{ width: ([\\d.]+)%; \\}`).exec(css)?.[1]);
    assert.ok(Math.abs(v - fee / largest) < 1e-5, `${name} length`);
    assert.ok(Math.abs(base - (100 * fees.p256) / fee) < 0.01, `${name} base`);
  }
});

test('the squares: one per byte, the same columns in every block', () => {
  const blocks = [...html.matchAll(/data-parts="([^"]+)"[^>]*><\/div>\s*<p><b>([\d,]+) bytes<\/b>/g)].map((m) => ({ parts: m[1], total: Number(m[2].replace(/,/g, '')) }));
  assert.equal(blocks.length, 4);
  for (const width of [346, 611]) {
    const els = blocks.map(({ parts }) => ({ dataset: { parts }, style: {}, drawn: [], replaceChildren() { this.drawn = []; }, append(i) { this.drawn.push(i); } }));
    const box = { clientWidth: width };
    for (const el of els) el.parentElement = { parentElement: box };
    const document = { querySelectorAll: () => els, createElement: () => ({ style: {} }) };
    runInNewContext(script, { document, getComputedStyle: () => ({ getPropertyValue: () => '3px' }), addEventListener() {} });
    const cols = Math.min(160, Math.floor(width / 3));
    els.forEach((el, n) => {
      assert.equal(el.style.width, `${cols * 3}px`);
      const squares = el.drawn.reduce((sum, i) => sum + (parseFloat(i.style.width) / 3) * (parseFloat(i.style.height) / 3), 0);
      assert.equal(squares, blocks[n].total);
      for (const i of el.drawn) assert.ok(parseFloat(i.style.width) <= cols * 3);
    });
  }
});

test('the landing page’s post-quantum band leads here, in every language, with an outlined button', () => {
  const labels = { en: 'See how it works', es: 'Ver cómo funciona', ptBR: 'Veja como funciona', fr: 'Voir comment ça marche', zhHans: '了解原理', zhHant: '了解原理' };
  assert.deepEqual(Object.keys(labels), Object.keys(COPY));
  for (const [t, label] of Object.entries(labels).map(([key, label]) => [COPY[key], label])) {
    const band = /<section class="wrap band pq"[\s\S]*?<\/section>/.exec(page(t))[0];
    assert.match(band, new RegExp(`<p>[^<]+</p>\\s*<p class="pq-more"><a class="btn ghost" href="${PATH}">${label}</a></p>\\s*</div>`));
  }
});

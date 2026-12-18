import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { page, sitemap } from '../build.mjs';
import { COPY, LINKS } from '../src/copy.mjs';
import { markdown, PATH, SOURCE, termsPage } from '../terms.mjs';

const source = readFileSync(SOURCE, 'utf8');
const html = termsPage();

test('the renderer: a title, ## headings, paragraphs, - lists and **bold**, escaped', () => {
  const { title, body } = markdown('# A < B > C\n\nA "quoted" & **bold** line\nthat goes on.\n\n## 2. A heading\n\n- one\n- **two** 1<2\n');
  assert.equal(title, 'A &lt; B &gt; C');
  assert.equal(body, ['<p>A &quot;quoted&quot; &amp; <strong>bold</strong> line that goes on.</p>', '<h2 id="a-heading">2. A heading</h2>', '<ul>\n  <li>one</li>\n  <li><strong>two</strong> 1&lt;2</li>\n</ul>'].join('\n'));
});

test('the renderer fails on markdown it does not know', () => {
  const doc = (line) => `# Title\n\n${line}\n`;
  for (const line of [
    '### Deeper',
    '#No space',
    '> A quote',
    '1. Ordered',
    '* Starred',
    '+ Plussed',
    '---',
    '***',
    '  indented',
    'a | table',
    'some `code`',
    'a [link](https://example.com)',
    'see https://example.com',
    'see www.example.com',
    'raw <b>html</b>',
    'an <https://example.com> autolink',
    'an &amp; entity',
    'an \\* escape',
    'an _emphasis_',
    'a *single* star',
    'an **unclosed bold',
    'a hard break  ',
    'A paragraph\n- then a list',
    '-no space',
    '## Heading\nwith a line under it',
    '# A second title',
    'Paragraph\n===',
  ]) {
    assert.throws(() => markdown(doc(line)), /TERMS\.md/, line);
  }
  assert.throws(() => markdown('No title\n'), /title/);
  assert.throws(() => markdown('# Title\n\n## Same\n\n## Same\n'), /anchor/);
});

test('TERMS.md renders whole: every heading, list item and paragraph', () => {
  const { body } = markdown(source);
  const count = (re) => (source.match(re) ?? []).length;
  assert.equal((body.match(/<h2 /g) ?? []).length, count(/^## /gm));
  assert.equal((body.match(/<li>/g) ?? []).length, count(/^- /gm));
  assert.equal((body.match(/<strong>/g) ?? []).length * 2, count(/\*\*/g));
  // Every word of the source is on the page, in its order.
  const words = (text) => text.replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\*\*|^#+ |^- /gm, ' ').split(/\s+/).filter(Boolean);
  assert.deepEqual(words(body), words(source.split('\n').slice(1).join('\n')));
});

test('English only, at /terms, under the landing page’s policy, with no script', () => {
  assert.match(html, /<html lang="en">/);
  assert.doesNotMatch(html, /hreflang|<script/);
  assert.doesNotMatch(html, /\sstyle=/);
  assert.match(html, /<title>Manatee Wallet Terms of Use<\/title>/);
  assert.match(html, /<h1 class="hero-title">Manatee Wallet Terms of Use<\/h1>/);
  assert.match(html, new RegExp(`<link rel="canonical" href="${LINKS.site}${PATH}">`));
  assert.match(sitemap(), new RegExp(`<loc>${LINKS.site}${PATH}</loc>`));
});

test('the domains are text; only the repository is a link', () => {
  const text = /<article[\s\S]*<\/article>/.exec(html)[0];
  assert.deepEqual([...text.matchAll(/<a [^>]*href="([^"]*)"/g)].map((m) => m[1]), [LINKS.github]);
  assert.match(text, /app\.manateewallet\.com and testnet\.manateewallet\.com/);
});

test('every landing page’s footer links to the terms, in its language', () => {
  const labels = { en: 'Terms', es: 'Términos', ptBR: 'Termos', fr: 'Conditions', zhHans: '用户协议', zhHant: '使用條款' };
  assert.deepEqual(Object.keys(labels), Object.keys(COPY));
  for (const [key, label] of Object.entries(labels)) {
    const t = COPY[key];
    const foot = /<footer class="deep">[\s\S]*?<\/footer>/.exec(page(t))[0];
    const hreflang = key === 'en' ? '' : ' hreflang="en"';
    assert.match(foot, new RegExp(`<p class="terms"><a href="${PATH}"${hreflang}>${label}</a></p>\\s*</div>`), key);
  }
});

// manateewallet.com/terms: the Terms of Use, read from TERMS.md at the root of
// the repository, its single source. English only, whatever the visitor's
// language. Built by build.mjs.
//
// Plain HTML under the landing page's policy (CSP, from build.mjs), with no
// script. TERMS.md is rendered by markdown() below, which knows only what the
// file uses and fails the build on anything else, so an edit that needs more
// cannot render wrong without anyone noticing.

import { readFileSync } from 'node:fs';
import { CSP } from './build.mjs';
import { PATH as DEVELOPERS } from './developers.mjs';
import { LINKS } from './src/copy.mjs';

export const PATH = '/terms';

/** TERMS.md, at the root of the repository. */
export const SOURCE = new URL('../TERMS.md', import.meta.url);

const esc = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Markdown this renderer does not know, as [what, pattern], checked on the raw text of a line. */
const UNKNOWN = [
  ['a heading other than # or ##', /^#{3,}\s|^#[^#\s]|^##[^\s]/],
  ['a quote', /^>/],
  ['an ordered list', /^\d+[.)]\s/],
  ['a list marked with * or +', /^[*+]\s/],
  ['a rule', /^(?:-\s*){3,}$|^(?:\*\s*){3,}$|^(?:_\s*){3,}$/],
  ['an underlined heading', /^(?:=+|-+)\s*$/],
  ['an indented line', /^\s/],
  ['a table', /\|/],
  ['code', /`/],
  ['a link or image', /!?\[[^\]]*\]\s*[([]|^\[[^\]]+\]:/],
  ['a link written as a URL', /:\/\/|\bwww\./],
  ['HTML or an autolink', /<[a-zA-Z/!?]/],
  ['an HTML entity', /&#?\w+;/],
  ['an escape', /\\/],
  ['emphasis with _', /(?:^|[^\w])_|_(?:[^\w]|$)/],
  ['a hard line break', / {2,}$/],
];

/** One line's text as HTML: escaped, with **bold**. Anything else that marks up text fails. */
export function inline(text, where = text) {
  const parts = text.split('**');
  if (parts.length % 2 === 0) throw new Error(`TERMS.md: unclosed ** in "${where}"`);
  return parts
    .map((part, n) => {
      if (/\*/.test(part)) throw new Error(`TERMS.md: emphasis with a single * in "${where}"`);
      if (n % 2 === 1 && (!part || /^\s|\s$/.test(part))) throw new Error(`TERMS.md: ** that does not wrap words in "${where}"`);
      return n % 2 === 1 ? `<strong>${esc(part)}</strong>` : esc(part);
    })
    .join('');
}

/** A heading's anchor: "9. No warranty" is "no-warranty". */
export const slug = (text) =>
  text
    .replace(/^\d+\.\s*/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/**
 * TERMS.md as HTML, for the subset it uses: one # title, first; ## headings;
 * paragraphs; lists of "- " items; **bold**. A block is lines between blank
 * lines; a paragraph's lines are joined with a space. Throws on anything
 * else. Returns the title (plain text, escaped) and the body (everything after it).
 */
export function markdown(source) {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  for (const line of lines) {
    for (const [what, pattern] of UNKNOWN) if (pattern.test(line)) throw new Error(`TERMS.md: ${what} is not supported: "${line}"`);
  }
  const blocks = [];
  let block = [];
  for (const line of [...lines, '']) {
    if (line.trim()) block.push(line);
    else if (block.length) blocks.push(block), (block = []);
  }
  if (!blocks.length || !/^# /.test(blocks[0][0]) || blocks[0].length !== 1) throw new Error('TERMS.md must start with one "# " title line');
  const titleText = blocks[0][0].slice(2).trim();
  if (titleText.includes('**')) throw new Error('TERMS.md: the title cannot be bold');
  const title = inline(titleText);
  const ids = new Set();
  const body = blocks.slice(1).map((lines) => {
    const heading = lines.filter((l) => /^#/.test(l));
    const items = lines.filter((l) => /^- /.test(l));
    if (heading.length) {
      if (lines.length !== 1) throw new Error(`TERMS.md: a heading must stand alone between blank lines: "${heading[0]}"`);
      if (/^# /.test(lines[0])) throw new Error(`TERMS.md: a second # title: "${lines[0]}"`);
      const text = lines[0].slice(3).trim();
      const id = slug(text);
      if (!id || ids.has(id)) throw new Error(`TERMS.md: the heading "${text}" has no anchor of its own`);
      ids.add(id);
      return `<h2 id="${id}">${inline(text)}</h2>`;
    }
    if (items.length) {
      if (items.length !== lines.length) throw new Error(`TERMS.md: a list must have blank lines around it, and each of its lines must start with "- ": "${lines[0]}"`);
      return `<ul>\n${items.map((l) => `  <li>${inline(l.slice(2).trim(), l)}</li>`).join('\n')}\n</ul>`;
    }
    if (lines.some((l) => /^-/.test(l))) throw new Error(`TERMS.md: "-" not followed by a space: "${lines[0]}"`);
    return `<p>${inline(lines.map((l) => l.trim()).join(' '), lines[0])}</p>`;
  });
  return { title, body: body.join('\n') };
}

/** Text in the terms that is a link, as [text, href]: each must be there exactly once. */
const LINKED = [['github.com/lightsail-network/manatee-wallet', LINKS.github]];

function linkify(html) {
  let out = html;
  for (const [text, href] of LINKED) {
    const parts = out.split(esc(text));
    if (parts.length !== 2) throw new Error(`TERMS.md: "${text}" should appear once, to be linked; found ${parts.length - 1}`);
    out = parts.join(`<a href="${href}">${esc(text)}</a>`);
  }
  return out;
}

export function termsPage(source = readFileSync(SOURCE, 'utf8')) {
  const { title, body } = markdown(source);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#f7eedc">
<title>${title}</title>
<link rel="canonical" href="${LINKS.site}${PATH}">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" href="/icons/icon-small.svg" type="image/svg+xml">
<link rel="icon" href="/icons/icon-32.png" type="image/png" sizes="32x32">
<link rel="apple-touch-icon" href="/icons/icon-180.png">
<link rel="preload" href="/fonts/mplus-rounded-1c-800.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/css/manatee.css">
<link rel="stylesheet" href="/css/site.css">
<link rel="stylesheet" href="/css/terms.css">
</head>
<body class="site terms">

<header class="beach">
  <nav class="wrap top" aria-label="Site">
    <a class="brand" href="/"><img class="brand-icon" src="/icons/icon-small.svg" width="32" height="32" alt="">Manatee Wallet</a>
    <span class="top-links"><a href="${DEVELOPERS}">Developers</a></span>
  </nav>
  <div class="wrap hero">
    <h1 class="hero-title">${title}</h1>
  </div>
</header>

<main>
  <article class="wrap terms-text">
${linkify(body)}
  </article>
</main>

<footer class="deep">
  <div class="wrap foot">
    <p>Open source under the MIT License, on <a href="${LINKS.github}">GitHub</a>.</p>
    <p>Built by Lightsail Network.</p>
  </div>
</footer>
</body>
</html>
`;
}

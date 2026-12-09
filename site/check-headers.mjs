// Fails when dist/_headers and the built pages disagree about the
// Content-Security-Policy: every HTML page's meta tag must equal the header
// its path gets, less frame-ancestors (which a meta tag cannot carry). Also
// fails when a page that opens the wallet's window gets a
// Cross-Origin-Opener-Policy that would cut the window off, or when the
// landing pages' policy lets them connect anywhere.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = join(dirname(fileURLToPath(import.meta.url)), 'dist');

/** Pages that open the wallet in a window, by path. */
export const OPENS_WALLET = ['/developers'];

/** Directives as a map, in the order given, normalised for comparison. */
export function directives(policy) {
  return new Map(
    policy
      .split(';')
      .map((d) => d.trim().replace(/\s+/g, ' '))
      .filter(Boolean)
      .map((d) => [d.split(' ')[0], d]),
  );
}

/** The header file as rules: a path pattern and its lines, in file order. */
export function rules(headersText) {
  const found = [];
  for (const line of headersText.split('\n')) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    if (!/^\s/.test(line)) found.push({ pattern: line.trim(), lines: [] });
    else found.at(-1)?.lines.push(line.trim());
  }
  return found;
}

const matches = (pattern, path) => pattern === path || (pattern.endsWith('*') && path.startsWith(pattern.slice(0, -1)));

/**
 * The headers Cloudflare sends for a path: every matching rule in order, where
 * "! Name" drops what an earlier rule set. A header set twice without being
 * dropped would be sent with both values joined; that is reported as a problem.
 */
export function headersFor(headersText, path) {
  const headers = new Map();
  const problems = [];
  for (const rule of rules(headersText)) {
    if (!matches(rule.pattern, path)) continue;
    for (const line of rule.lines) {
      const detach = /^!\s*(\S+)$/.exec(line);
      if (detach) {
        headers.delete(detach[1].toLowerCase());
        continue;
      }
      const set = /^([^:]+):\s*(.+)$/.exec(line);
      if (!set) continue;
      const name = set[1].trim().toLowerCase();
      if (headers.has(name)) problems.push(`${name} set twice for ${path} (by ${rule.pattern})`);
      headers.set(name, set[2]);
    }
  }
  return { headers, problems };
}

/** The CSP the header file sets for a path (by default, every path: "/*"). */
export function headerPolicy(headersText, path = '/*') {
  return headersFor(headersText, path).headers.get('content-security-policy') ?? null;
}

export function metaPolicy(html) {
  const m = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html);
  return m ? m[1] : null;
}

/** Problems found; empty when header and meta agree. */
export function compare(header, meta) {
  if (!header) return ['no Content-Security-Policy in _headers'];
  if (!meta) return ['no Content-Security-Policy meta tag'];
  const h = directives(header);
  const m = directives(meta);
  const problems = [];
  if (h.get('frame-ancestors') !== "frame-ancestors 'none'") problems.push("header lacks frame-ancestors 'none'");
  h.delete('frame-ancestors');
  for (const [name, value] of h) if (m.get(name) !== value) problems.push(`${name}: header "${value}", meta "${m.get(name) ?? 'missing'}"`);
  for (const [name, value] of m) if (!h.has(name)) problems.push(`${name}: only in meta ("${value}")`);
  return problems;
}

/** The path a built file is served at: index.html at its folder, other pages without ".html". */
export function servedPath(file) {
  const rel = file.split(sep).join('/');
  if (rel === 'index.html') return '/';
  if (rel.endsWith('/index.html')) return `/${rel.slice(0, -'index.html'.length)}`;
  return `/${rel.replace(/\.html$/, '')}`;
}

/** Everything wrong with one page's headers. */
export function checkPage(headersText, path, html) {
  const { headers, problems } = headersFor(headersText, path);
  problems.push(...compare(headers.get('content-security-policy'), metaPolicy(html)));
  const coop = headers.get('cross-origin-opener-policy');
  if (OPENS_WALLET.includes(path)) {
    if (coop !== 'same-origin-allow-popups') problems.push(`Cross-Origin-Opener-Policy "${coop}" would cut the wallet window off; use same-origin-allow-popups`);
  } else {
    if (coop !== 'same-origin') problems.push(`Cross-Origin-Opener-Policy "${coop}", not same-origin`);
    const connect = directives(headers.get('content-security-policy') ?? '').get('connect-src');
    if (connect !== "connect-src 'none'") problems.push(`${connect ?? 'no connect-src'}: this page connects nowhere`);
  }
  return problems;
}

function htmlFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? htmlFiles(path) : name.endsWith('.html') ? [path] : [];
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const headersText = readFileSync(join(DIST, '_headers'), 'utf8');
  let failed = false;
  for (const file of htmlFiles(DIST)) {
    const rel = relative(DIST, file);
    const problems = checkPage(headersText, servedPath(rel), readFileSync(file, 'utf8'));
    for (const p of problems) console.error(`${rel}: ${p}`);
    failed ||= problems.length > 0;
  }
  if (failed) process.exit(1);
  console.log('_headers and every page agree on the Content-Security-Policy and Cross-Origin-Opener-Policy');
}

// Fails when dist/_headers and the built pages disagree about the
// Content-Security-Policy: every HTML page's meta tag must equal the header,
// less frame-ancestors (which a meta tag cannot carry).

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = join(dirname(fileURLToPath(import.meta.url)), 'dist');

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

/** The CSP the header file sets for every path ("/*"). */
export function headerPolicy(headersText) {
  let inRoot = false;
  for (const line of headersText.split('\n')) {
    if (!line.startsWith(' ') && line.trim()) inRoot = line.trim() === '/*';
    const m = /^\s+Content-Security-Policy:\s*(.+)$/.exec(line);
    if (m && inRoot) return m[1];
  }
  return null;
}

export function metaPolicy(html) {
  const m = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html);
  return m ? m[1] : null;
}

/** Problems found; empty when header and meta agree. */
export function compare(header, meta) {
  if (!header) return ['no Content-Security-Policy for /* in _headers'];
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

function htmlFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? htmlFiles(path) : name.endsWith('.html') ? [path] : [];
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const header = headerPolicy(readFileSync(join(DIST, '_headers'), 'utf8'));
  let failed = false;
  for (const file of htmlFiles(DIST)) {
    const problems = compare(header, metaPolicy(readFileSync(file, 'utf8')));
    for (const p of problems) console.error(`${relative(DIST, file)}: ${p}`);
    failed ||= problems.length > 0;
  }
  if (failed) process.exit(1);
  console.log('_headers and every page agree on the Content-Security-Policy');
}

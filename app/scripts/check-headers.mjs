// Run after `vite build` (npm run build does): fails when dist/_headers and
// either document (index.html, connect.html) disagree about the
// Content-Security-Policy, when any page but /connect gives up
// Cross-Origin-Opener-Policy same-origin, and when the route rewrites
// (_redirects) or the manifest are missing from the build.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compare, headerPolicy, metaPolicy, openerProblems } from './csp-compare.ts';

const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const headers = readFileSync(join(DIST, '_headers'), 'utf8');
const problems = [];
// Both documents: the wallet, and the authorisation page (/connect).
for (const page of ['index.html', 'connect.html']) {
  if (!existsSync(join(DIST, page))) {
    problems.push(`${page} missing from dist`);
    continue;
  }
  problems.push(...compare(headerPolicy(headers), metaPolicy(readFileSync(join(DIST, page), 'utf8'))).map((p) => `${page}: ${p}`));
}
problems.push(...openerProblems(headers));
for (const file of ['_redirects', 'manifest.webmanifest']) if (!existsSync(join(DIST, file))) problems.push(`${file} missing from dist`);
for (const p of problems) console.error(`check-headers: ${p}`);
if (problems.length) process.exit(1);
console.log('check-headers: _headers, index.html and connect.html agree on the Content-Security-Policy; only /connect drops same-origin opener isolation');

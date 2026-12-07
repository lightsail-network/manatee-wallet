// Run after `vite build` (npm run build does): fails when dist/_headers and
// dist/index.html disagree about the Content-Security-Policy, and when the
// route rewrites (_redirects) or the manifest are missing from the build.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compare, headerPolicy, metaPolicy } from './csp-compare.ts';

const DIST = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const problems = compare(headerPolicy(readFileSync(join(DIST, '_headers'), 'utf8')), metaPolicy(readFileSync(join(DIST, 'index.html'), 'utf8')));
for (const file of ['_redirects', 'manifest.webmanifest']) if (!existsSync(join(DIST, file))) problems.push(`${file} missing from dist`);
for (const p of problems) console.error(`check-headers: ${p}`);
if (problems.length) process.exit(1);
console.log('check-headers: _headers and index.html agree on the Content-Security-Policy');

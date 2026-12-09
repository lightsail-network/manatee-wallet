// Run after `vite build` (npm run build does): fails when the built bundle
// holds what only development builds may: the mock wallet, the screen picker,
// or anything from app/local-network.json (a local network's contract addresses);
// and when the authorisation page (connect.html) loads the wallet's routes or service.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleProblems, connectProblems, scriptGraph } from './bundle-problems.ts';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = join(APP, 'dist', 'assets');
const bundle = readdirSync(ASSETS)
  .filter((f) => f.endsWith('.js'))
  .map((f) => readFileSync(join(ASSETS, f), 'utf8'))
  .join('\n');
const localFile = join(APP, 'local-network.json');
const problems = bundleProblems(bundle, existsSync(localFile) ? readFileSync(localFile, 'utf8') : null);
// The authorisation page's own scripts, and every chunk they pull in.
const read = (file) => (existsSync(join(ASSETS, file)) ? readFileSync(join(ASSETS, file), 'utf8') : null);
const connectFiles = scriptGraph(readFileSync(join(APP, 'dist', 'connect.html'), 'utf8'), read);
if (connectFiles.length === 0) problems.push('connect.html loads no script');
problems.push(...connectProblems(connectFiles.map(read).join('\n')));
for (const p of problems) console.error(`check-bundle: ${p}`);
if (problems.length) process.exit(1);
console.log('check-bundle: no mock wallet, no screen picker and no local network in the bundle; no wallet routes or background transactions in the authorisation page');

// Run after `vite build` (npm run build does): fails when the built bundle
// holds what only development builds may: the mock wallet, the screen picker,
// or anything from app/local-network.json (a local network's contract addresses).

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundleProblems } from './bundle-problems.ts';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..');
const ASSETS = join(APP, 'dist', 'assets');
const bundle = readdirSync(ASSETS)
  .filter((f) => f.endsWith('.js'))
  .map((f) => readFileSync(join(ASSETS, f), 'utf8'))
  .join('\n');
const localFile = join(APP, 'local-network.json');
const problems = bundleProblems(bundle, existsSync(localFile) ? readFileSync(localFile, 'utf8') : null);
for (const p of problems) console.error(`check-bundle: ${p}`);
if (problems.length) process.exit(1);
console.log('check-bundle: no mock wallet, no screen picker and no local network in the bundle');

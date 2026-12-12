// Run from anywhere. Check every requested lockfile before installing the first project.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLocks } from './npm-locks.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const projects = ['packages/core', 'packages/chain', 'packages/sdk', 'app', 'recovery', 'site'];
const dirs = process.argv.length > 2 ? process.argv.slice(2) : projects;
const locks = {};
for (const dir of dirs) {
  if (!projects.includes(dir)) throw new Error(`Unknown npm project: ${dir}`);
  // npm ci would prefer this file over the lockfile we check.
  if (existsSync(join(root, dir, 'npm-shrinkwrap.json'))) throw new Error(`Unexpected npm-shrinkwrap.json in ${dir}`);
  locks[dir] = JSON.parse(readFileSync(join(root, dir, 'package-lock.json'), 'utf8'));
}

console.log('Checking npm release dates and integrity for', dirs.join(', '));
await checkLocks(locks);
for (const dir of dirs) {
  console.log('Installing and verifying', dir);
  const options = { cwd: join(root, dir), stdio: 'inherit' };
  execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], options);
  execFileSync('npm', ['audit', 'signatures'], options);
}

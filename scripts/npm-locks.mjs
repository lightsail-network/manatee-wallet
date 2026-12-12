// npm's min-release-age governs resolution. npm ci can reuse a locked
// version without fetching its publication date, so check before installing.
import { posix } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const WEEK = 7 * 24 * 60 * 60 * 1000;
const REGISTRY = 'https://registry.npmjs.org/';
const LOCAL = new Map([['@manatee/core', 'packages/core'], ['@manatee/chain', 'packages/chain']]);

async function metadata(name) {
  const url = REGISTRY + encodeURIComponent(name);
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`npm returned HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      if (attempt === 3) throw new Error(`Cannot read npm metadata for ${name}`, { cause: error });
      await delay(attempt * 500);
    }
  }
}

export async function checkLocks(locks, lookup = metadata, now = Date.now()) {
  const packages = new Map();
  for (const [dir, lock] of Object.entries(locks)) {
    if (lock.lockfileVersion !== 3 || !lock.packages?.['']) throw new Error(`Expected a v3 lockfile in ${dir}`);
    for (const [path, entry] of Object.entries(lock.packages)) {
      if (!path) continue;
      // A file: dependency has both a node_modules link and a target entry.
      if (entry.link || !path.startsWith('node_modules/')) {
        const target = LOCAL.get(entry.link ? path.slice('node_modules/'.length) : entry.name);
        if (!target || (entry.link ? entry.resolved : path) !== posix.relative(dir, target)) {
          throw new Error(`Unexpected local package in ${dir}: ${path}`);
        }
        continue;
      }
      const name = entry.name ?? path.split('node_modules/').at(-1);
      const { version, resolved, integrity } = entry;
      const expected = `${REGISTRY}${name}/-/${posix.basename(name)}-${version}.tgz`;
      if (!version || resolved !== expected || !integrity?.startsWith('sha512-')) {
        throw new Error(`Expected a public npm tarball with SHA-512 in ${dir}: ${path}`);
      }
      if (!packages.has(name)) packages.set(name, []);
      packages.get(name).push({ dir, version, integrity });
    }
  }

  // One metadata request per package name, shared across projects and
  // versions. Limit concurrent downloads of large package histories.
  const queue = packages.entries();
  async function worker() {
    for (const [name, entries] of queue) {
      const data = await lookup(name);
      for (const { dir, version, integrity } of entries) {
        const label = `${name}@${version} (${dir})`;
        const date = data.time?.[version];
        const published = typeof date === 'string' ? Date.parse(date) : NaN;
        if (!Number.isFinite(published)) throw new Error(`No publication date for ${label}`);
        if (published > now - WEEK) {
          throw new Error(`${label} is under 7 days old. Eligible on ${new Date(published + WEEK).toISOString()}`);
        }
        if (data.versions?.[version]?.dist?.integrity !== integrity) {
          throw new Error(`npm integrity mismatch for ${label}`);
        }
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
}

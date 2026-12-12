import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { checkLocks } from './npm-locks.mjs';

const now = Date.parse('2026-12-12T18:15:00Z');
const weekAgo = '2026-12-05T18:15:00Z';
const integrity = 'sha512-' + Buffer.alloc(64).toString('base64');
const pkg = (version = '1.0.0') => ({
  version, integrity, resolved: `https://registry.npmjs.org/example/-/example-${version}.tgz`,
});
const lock = entries => ({ lockfileVersion: 3, packages: { '': {}, ...entries } });
const app = lock({ 'node_modules/example': pkg() });
const registry = date => ({
  time: { '1.0.0': date },
  versions: { '1.0.0': { dist: { integrity } } },
});

test('the repo and each npm project wait seven days and disable install scripts', () => {
  for (const dir of ['.', 'app', 'recovery', 'site', 'packages/core', 'packages/chain', 'packages/sdk']) {
    const rc = readFileSync(new URL(`../${dir}/.npmrc`, import.meta.url), 'utf8');
    assert.match(rc, /^min-release-age=7$/m, dir);
    assert.match(rc, /^ignore-scripts=true$/m, dir);
  }
});

test('seven full days is enough, even at the exact boundary', async () => {
  await checkLocks({ app }, () => registry(weekAgo), now);
  await assert.rejects(checkLocks({ app }, () => registry('2026-12-05T18:15:00.001Z'), now), /under 7 days/);
});

test('checks each version including nested optional dependencies with one lookup per name', async () => {
  const site = lock({ 'node_modules/parent/node_modules/example': { ...pkg('2.0.0'), optional: true } });
  let calls = 0;
  const lookup = name => {
    assert.equal(name, 'example');
    calls++;
    const data = registry(weekAgo);
    data.time['2.0.0'] = '2026-12-11T01:02:03Z';
    return data;
  };
  await assert.rejects(checkLocks({ app, site }, lookup, now), /example@2.0.0.*site.*2026-12-18T01:02:03/);
  assert.equal(calls, 1);
});

test('stops when registry information is missing, unreadable or inconsistent', async () => {
  for (const date of [undefined, 0, 'not a date']) {
    await assert.rejects(checkLocks({ app }, () => registry(date), now), /No publication date/);
  }
  await assert.rejects(checkLocks({ app }, async () => { throw new Error('offline'); }, now), /offline/);
  const data = registry(weekAgo);
  data.versions['1.0.0'].dist.integrity += 'different';
  await assert.rejects(checkLocks({ app }, () => data, now), /integrity mismatch/);
});

test('requires public npm tarballs and SHA-512, including in development dependencies', async () => {
  for (const change of [{ resolved: 'file:example.tgz' }, { resolved: 'https://example.com/pkg.tgz' }, { integrity: undefined }]) {
    const site = lock({ 'node_modules/example': { ...pkg(), dev: true, ...change } });
    await assert.rejects(checkLocks({ site }, () => assert.fail('unexpected lookup'), now), /public npm tarball/);
  }
});

test('accepts only the in-repo core and chain links and their lockfile targets', async () => {
  const app = lock({
    '../packages/core': { name: '@manatee/core' },
    'node_modules/@manatee/core': { link: true, resolved: '../packages/core' },
    '../packages/chain': { name: '@manatee/chain' },
    'node_modules/@manatee/chain': { link: true, resolved: '../packages/chain' },
  });
  const offline = () => assert.fail('local packages need no lookup');
  await checkLocks({ app }, offline, now);
  app.packages['node_modules/@manatee/core'].resolved = '../other';
  await assert.rejects(checkLocks({ app }, offline, now), /Unexpected local package/);
});

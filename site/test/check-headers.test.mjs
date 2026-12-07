import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compare, headerPolicy } from '../check-headers.mjs';
import { CSP } from '../build.mjs';

const headers = readFileSync(new URL('../src/_headers', import.meta.url), 'utf8');

test('src/_headers carries the pages’ policy plus frame-ancestors', () => {
  assert.deepEqual(compare(headerPolicy(headers), CSP), []);
});

test('a difference in any directive is caught', () => {
  assert.notDeepEqual(compare(headerPolicy(headers), CSP.replace("connect-src 'none'", 'connect-src https:')), []);
  assert.notDeepEqual(compare(headerPolicy(headers).replace("; frame-ancestors 'none'", ''), CSP), []);
  assert.notDeepEqual(compare(headerPolicy(headers), `${CSP}; worker-src 'self'`), []);
});

test('the site turns passkeys off', () => {
  assert.match(headers, /publickey-credentials-get=\(\)/);
  assert.match(headers, /publickey-credentials-create=\(\)/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkPage, compare, headerPolicy, headersFor, servedPath } from '../check-headers.mjs';
import { CSP, page } from '../build.mjs';
import { COPY } from '../src/copy.mjs';
import { DEVELOPERS_CSP, developersPage, TESTNET_RPC } from '../developers.mjs';
import { postQuantumPage } from '../post-quantum.mjs';
import { termsPage } from '../terms.mjs';

const headers = readFileSync(new URL('../src/_headers', import.meta.url), 'utf8');

test('src/_headers carries the pages’ policy plus frame-ancestors', () => {
  assert.deepEqual(compare(headerPolicy(headers), CSP), []);
  assert.deepEqual(compare(headerPolicy(headers, '/'), CSP), []);
  assert.deepEqual(compare(headerPolicy(headers, '/zh-hans/'), CSP), []);
  assert.deepEqual(compare(headerPolicy(headers, '/developers'), DEVELOPERS_CSP), []);
});

test('a difference in any directive is caught', () => {
  assert.notDeepEqual(compare(headerPolicy(headers), CSP.replace("connect-src 'none'", 'connect-src https:')), []);
  assert.notDeepEqual(compare(headerPolicy(headers).replace("; frame-ancestors 'none'", ''), CSP), []);
  assert.notDeepEqual(compare(headerPolicy(headers), `${CSP}; worker-src 'self'`), []);
  assert.notDeepEqual(compare(headerPolicy(headers, '/developers'), CSP), []);
});

test('the landing pages stay as strict as they were: no connections, COOP same-origin', () => {
  for (const [path, html] of Object.values(COPY).map((t) => [t.path, page(t)])) {
    assert.deepEqual(checkPage(headers, path, html), []);
    const { headers: sent } = headersFor(headers, path);
    assert.equal(sent.get('cross-origin-opener-policy'), 'same-origin');
    assert.match(sent.get('content-security-policy'), /connect-src 'none'/);
    assert.match(sent.get('permissions-policy'), /clipboard-write=\(\)/);
  }
});

test('/post-quantum keeps the landing pages’ policy and headers: no connections, COOP same-origin', () => {
  const html = postQuantumPage();
  assert.deepEqual(checkPage(headers, '/post-quantum', html), []);
  assert.deepEqual(compare(headerPolicy(headers, '/post-quantum'), CSP), []);
  assert.equal(headersFor(headers, '/post-quantum').headers.get('cross-origin-opener-policy'), 'same-origin');
});

test('/terms keeps the landing pages’ policy and headers: no connections, COOP same-origin', () => {
  assert.deepEqual(checkPage(headers, '/terms', termsPage()), []);
  assert.deepEqual(compare(headerPolicy(headers, '/terms'), CSP), []);
  assert.equal(headersFor(headers, '/terms').headers.get('cross-origin-opener-policy'), 'same-origin');
});

test('/developers: its own policy, connecting to the testnet RPC only; a COOP that lets the wallet window answer', () => {
  assert.deepEqual(checkPage(headers, '/developers', developersPage()), []);
  const { headers: sent, problems } = headersFor(headers, '/developers');
  assert.deepEqual(problems, []);
  assert.equal(sent.get('cross-origin-opener-policy'), 'same-origin-allow-popups');
  assert.match(sent.get('content-security-policy'), new RegExp(`connect-src ${TESTNET_RPC.replace(/\./g, '\\.')};`));
  assert.match(sent.get('content-security-policy'), /script-src 'self';/);
  assert.match(sent.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(sent.get('permissions-policy'), /publickey-credentials-get=\(\)/);
  assert.match(sent.get('permissions-policy'), /clipboard-write=\(self\)/);
  // The headers that are not replaced still come from /*.
  assert.equal(sent.get('x-content-type-options'), 'nosniff');
  assert.equal(sent.get('referrer-policy'), 'no-referrer');
});

test('the checks catch a page that would cut the wallet off, or a landing page that connects', () => {
  const loose = headers.replace('Cross-Origin-Opener-Policy: same-origin-allow-popups', 'Cross-Origin-Opener-Policy: same-origin');
  assert.notDeepEqual(checkPage(loose, '/developers', developersPage()), []);
  const undropped = headers.replace('  ! Cross-Origin-Opener-Policy\n', '');
  assert.match(checkPage(undropped, '/developers', developersPage()).join('\n'), /set twice/);
  const connecting = headers.replace("connect-src 'none'", 'connect-src https:');
  assert.notDeepEqual(checkPage(connecting, '/', page(COPY.en).replace("connect-src 'none'", 'connect-src https:')), []);
});

test('built files map to the paths they are served at', () => {
  assert.equal(servedPath('index.html'), '/');
  assert.equal(servedPath('zh-hans/index.html'), '/zh-hans/');
  assert.equal(servedPath('developers.html'), '/developers');
  assert.equal(servedPath('post-quantum.html'), '/post-quantum');
  assert.equal(servedPath('terms.html'), '/terms');
  assert.equal(servedPath('404.html'), '/404');
});

test('the site turns passkeys off', () => {
  assert.match(headers, /publickey-credentials-get=\(\)/);
  assert.match(headers, /publickey-credentials-create=\(\)/);
});

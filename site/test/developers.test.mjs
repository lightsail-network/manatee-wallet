import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { developmentWallet, page } from '../build.mjs';
import { bundleDevelopers, cellCode, developersPage, highlight, regions, TESTNET_RPC } from '../developers.mjs';
import { COPY } from '../src/copy.mjs';

const source = readFileSync(new URL('../src/developers/page.js', import.meta.url), 'utf8');
const html = developersPage();
const text = (h) => h.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

test('each cell shows the code page.js runs, copied from it', () => {
  const found = regions(source);
  assert.deepEqual([...found.keys()].sort(), ['call', 'call-paste', 'connect', 'entry', 'errors']);
  for (const [name, code] of found) {
    const shown = text(cellCode(source, name)).replace('submit: false', 'submit: submit');
    assert.equal(shown, code, name);
    assert.ok(text(html).includes(shown.replace('submit: submit', 'submit: false')), `${name} is on the page`);
  }
  assert.equal(
    found.get('connect'),
    [
      '// Once, when your page loads.',
      'import { ManateeWallet } from "@lightsail-network/manatee-wallet-sdk";',
      'const wallet = new ManateeWallet({ network: "testnet" });',
      '',
      '// In a click handler.',
      'const { address, sourceAccount, error } = await wallet.getAddress();',
    ].join('\n'),
  );
  // The calls, as the cells show them.
  assert.match(found.get('call'), /new TransactionBuilder\(new Account\(sourceAccount, "0"\), \{\n {2}fee: "0",/);
  assert.match(found.get('call'), /await wallet\.signTransaction\(tx\.toXDR\(\), \{/);
  // signAuthEntry hands over the preimage, as SEP-43 says, and puts the answer in the entry as a ScVal.
  assert.match(found.get('entry'), /cred\.signatureExpirationLedger = sim\.latestLedger \+ 100;/);
  assert.match(found.get('entry'), /await pending\.signAuthEntry\(\n {2}preimage\.toXDR\("base64"\),/);
  assert.match(found.get('entry'), /cred\.signature = xdr\.ScVal\.fromXDR\(signedAuthEntry, "base64"\);$/);
  assert.match(found.get('errors'), /^const \{ error \} = await wallet\.signTransaction\(xdr, opts\);/);
});

test('Disconnect: hidden until connected; it forgets the address in the SDK and puts every cell back', () => {
  assert.match(html, /id="run-connect" data-run>Run<\/button><span class="aside">[^<]*<\/span><button class="link" type="button" id="disconnect" hidden>Disconnect<\/button>/);
  const fn = source.slice(source.indexOf('function disconnect()'), source.indexOf('\n}\n', source.indexOf('function disconnect()')));
  assert.match(fn, /wallet\.disconnect\(\);/);
  assert.match(fn, /connected\.address = undefined;/);
  assert.match(fn, /connected\.sourceAccount = undefined;/);
  assert.match(fn, /\['connect-out', 'call-out', 'entry-out', 'errors-out'\]/);
  assert.match(fn, /\$\('disconnect'\)\.hidden = true;/);
  assert.match(source, /\$\('disconnect'\)\.hidden = false;/);
  assert.match(source, /\$\('disconnect'\)\.addEventListener\('click', disconnect\)/);
});

test('a sent call: the answer shown as it came back, with its status and hash; no error means it succeeded', () => {
  assert.match(html, /answers once it’s on the ledger, with its hash: no <code>error<\/code> means it succeeded\./);
  const fn = source.slice(source.indexOf('function shown('), source.indexOf('\n}\n', source.indexOf('function shown(')));
  assert.match(fn, /JSON\.stringify\(value, null, 2\)/);
  assert.doesNotMatch(source, /returnValue|scValToNative/);
  // Failed and unknown outcomes come with their error: shown as failures, with the hash and status.
  assert.match(source, /show\(out, answer, Boolean\(answer\.error\)\)/);
});

test('one link to the documentation, by the install line: the SDK README on npm', () => {
  assert.match(html, /<button class="copy" type="button" id="copy">Copy<\/button>\n {4}<\/div>\n {4}<p class="hero-docs"><a href="https:\/\/www\.npmjs\.com\/package\/@lightsail-network\/manatee-wallet-sdk">Documentation<\/a><\/p>/);
  assert.equal(html.match(/>Documentation</g).length, 1);
});

test('the shown value of submit follows the switch', () => {
  assert.match(cellCode(source, 'call'), /submit: <span data-bind="submit">false<\/span>/);
  assert.match(source, /querySelectorAll\('\[data-bind="submit"\]'\)/);
});

test('code is marked up without letting anything through', () => {
  assert.equal(highlight('const a = "x<y"; // a <b>'), 'const a = <span class="s">&quot;x&lt;y&quot;</span>; <span class="c">// a &lt;b&gt;</span>');
  assert.equal(highlight('// one\n// two'), '<span class="c">// one\n// two</span>');
  assert.throws(() => regions('// #region a\nx'), /not closed/);
});

test('the page reads nothing from its address', () => {
  for (const word of ['location', 'URLSearchParams', 'document.URL', 'document.referrer', 'hash', 'searchParams', 'localStorage', 'sessionStorage']) {
    assert.doesNotMatch(source, new RegExp(word.replace('.', '\\.')), word);
  }
});

test('the page is the drawing: English, the three calls, the errors with -5 proposed, the SEP-43 table', () => {
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<h1 class="hero-title">Add Manatee Wallet to your site<\/h1>/);
  assert.match(html, /npm install @lightsail-network\/manatee-wallet-sdk/);
  for (const id of ['connect-title', 'call-title', 'entry-title', 'errors-title', 'sep-title']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /<tr class="new"><td>−5<\/td><td>This wallet doesn’t do that <span class="tag strong">Proposed<\/span>/);
  assert.match(html, /is not in SEP-43 yet: we are proposing it\. <code>reason<\/code> is Manatee’s own addition/);
  for (const method of ['getAddress', 'signTransaction', 'signAuthEntry', 'getNetwork', 'signMessage']) assert.match(html, new RegExp(`<tr><td>${method}</td>`));
  assert.match(html, /<td>The same input\. Returns the signature value a contract account needs<\/td>/);
  assert.match(html, /<td>Keeps your contract call exactly as it is\. Fills in the rest itself: sequence number, fee, resources, and the wallet’s signature\. With <code>submit<\/code>, answers once it’s on the ledger, with its hash<\/td>/);
  assert.match(html, /so with Manatee you don’t need to load the account or simulate first/);
  assert.match(html, /Opens testnet\.manateewallet\.com/);
  // One script, its own.
  assert.deepEqual([...html.matchAll(/<script[^>]*>/g)].map((m) => m[0]), ['<script src="/developers.js" defer>']);
  assert.doesNotMatch(html, /hreflang/);
});

test('the landing page links here from its top bar, in every language', () => {
  const labels = { en: 'Developers', es: 'Desarrolladores', ptBR: 'Desenvolvedores', fr: 'Développeurs', zhHans: '开发者', zhHant: '開發者' };
  assert.deepEqual(Object.keys(labels), Object.keys(COPY));
  for (const [key, label] of Object.entries(labels)) assert.match(page(COPY[key]), new RegExp(`<nav[\\s\\S]*<a href="/developers">${label}</a>[\\s\\S]*</nav>`));
});

test('the testnet RPC is the one the testnet wallet uses', () => {
  const networks = readFileSync(new URL('../../app/src/config/networks.ts', import.meta.url), 'utf8');
  const testnet = networks.slice(networks.indexOf('export const TESTNET'));
  assert.equal(/rpcUrl: '([^']+)'/.exec(testnet)?.[1], TESTNET_RPC);
});

test('a development wallet only by build setting: on localhost, or an https host', () => {
  assert.equal(developmentWallet(undefined), null);
  assert.equal(developmentWallet(''), null);
  assert.equal(developmentWallet('http://localhost:5173'), 'http://localhost:5173');
  assert.equal(developmentWallet('http://127.0.0.1:4000/'), 'http://127.0.0.1:4000');
  assert.equal(developmentWallet('https://wallet.example'), 'https://wallet.example');
  for (const bad of ['http://example.com', 'http://localhost:5173/connect', 'https://wallet.example/connect', 'https://user@wallet.example', 'ftp://wallet.example']) assert.throws(() => developmentWallet(bad), bad);
  assert.match(developersPage({ walletOrigin: 'http://localhost:5173' }), /Opens localhost:5173/);
});

test('the bundle runs under the page’s policy: no eval, and the wallet address only as built', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'developers-'));
  try {
    await bundleDevelopers({ outfile: join(dir, 'a.js') });
    const plain = readFileSync(join(dir, 'a.js'), 'utf8');
    assert.doesNotMatch(plain, /\beval\(|new Function\(/);
    assert.match(plain, /https:\/\/testnet\.manateewallet\.com/);
    assert.ok(plain.includes(TESTNET_RPC));
    assert.doesNotMatch(plain, /localhost:5173/);

    await bundleDevelopers({ outfile: join(dir, 'b.js'), walletUrl: 'http://localhost:5173' });
    assert.match(readFileSync(join(dir, 'b.js'), 'utf8'), /http:\/\/localhost:5173/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

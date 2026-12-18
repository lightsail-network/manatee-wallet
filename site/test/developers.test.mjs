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
  assert.deepEqual([...found.keys()].sort(), ['connect', 'entry', 'errors', 'send', 'status']);
  for (const [name, code] of found) {
    const shown = text(cellCode(source, name));
    assert.equal(shown, code, name);
    assert.ok(text(html).includes(shown), `${name} is on the page`);
  }
  // getAddress: the address and the error, nothing else.
  assert.equal(
    found.get('connect'),
    [
      '// Once, when your page loads.',
      'import { ManateeWallet } from "@lightsail-network/manatee-wallet-sdk";',
      'const wallet = new ManateeWallet({ network: "testnet" });',
      '',
      '// In a click handler.',
      'const { address, error } = await wallet.getAddress();',
    ].join('\n'),
  );
  // signAuthEntry hands over the preimage, as SEP-43 says, and puts the answer in the entry as a ScVal.
  assert.match(found.get('entry'), /cred\.signatureExpirationLedger = sim\.latestLedger \+ 100;/);
  assert.match(found.get('entry'), /await pending\.signAuthEntry\(\n {2}preimage\.toXDR\("base64"\),/);
  assert.match(found.get('entry'), /cred\.signature = xdr\.ScVal\.fromXDR\(signedAuthEntry, "base64"\);$/);
  // The failing buttons go through submitOperations; the sample shows the call and how the error is read.
  assert.match(found.get('errors'), /^const \{ error \} = await wallet\.submitOperations\(operations, opts\);\n\nif \(error\) \{/);
  // submitOperations hands over the operation alone, with the site's own requestId when given.
  assert.equal(
    found.get('send'),
    [
      'const operation = new Contract(contract).call(fn, ...args);',
      '',
      'const { requestId, error } = await wallet.submitOperations(',
      '  [operation.toXDR("base64")],',
      '  {',
      '    address,',
      '    networkPassphrase: Networks.TESTNET,',
      '    requestId: yourRequestId,',
      '  },',
      ');',
    ].join('\n'),
  );
  // getOperationsStatus: one line; the page's own abort signal is not shown.
  assert.equal(found.get('status'), 'const result = await wallet.getOperationsStatus(requestId);');
});

/** One function of page.js, from its first line to its closing brace. */
const fn = (head) => source.slice(source.indexOf(head), source.indexOf('\n}\n', source.indexOf(head)));
const at = (id) => html.indexOf(`id="${id}"`);
/** A section, from its heading to the next one's. */
const section = (id, next) => html.slice(html.lastIndexOf('<section', at(id)), next ? html.lastIndexOf('<section', at(next)) : undefined);

test('six sections, in order; nothing marked Proposed; signTransaction only in the last table; no sourceAccount anywhere', () => {
  const ids = ['connect-title', 'send-title', 'status-title', 'entry-title', 'errors-title', 'sep-title'];
  assert.deepEqual([...html.matchAll(/<h2 id="([^"]+)"/g)].map((m) => m[1]), ids);
  assert.doesNotMatch(html, /Proposed/);
  // No method or code is tagged: the word is only in the hero (the page says once that it follows a proposal) and in the last section's link.
  assert.deepEqual(html.slice(html.indexOf('<main>')).match(/propos[a-z]*/gi), ['proposed']);
  assert.match(html, /<a href="https:\/\/github\.com\/stellar\/stellar-protocol\/pull\/2081">the changes proposed for SEP-43<\/a>/);
  assert.doesNotMatch(html.replace(/<tr><td>signTransaction<\/td>/, ''), /signTransaction/);
  assert.doesNotMatch(source, /signTransaction|sourceAccount/);
  assert.doesNotMatch(html, /sourceAccount/);
  // The pull request is linked twice: in the hero, and in the last section.
  assert.equal(html.match(/https:\/\/github\.com\/stellar\/stellar-protocol\/pull\/2081/g).length, 2);
  assert.ok(html.indexOf('pull/2081') < html.indexOf('<main>'));
  assert.ok(html.lastIndexOf('pull/2081') > at('sep-title'));
});

test('getAddress: as it was, the sample taking only address and error', () => {
  const s = section('connect-title', 'send-title');
  assert.match(s, /<h2 id="connect-title">getAddress<\/h2>\n {8}<p class="plain">Connect, and get the wallet’s address<\/p>/);
  assert.match(s, /<p>The person sees your site’s address and agrees to share their wallet address\. Connecting gives your site nothing else\.<\/p>/);
  assert.match(s, /<p class="soft">Call every method straight from a click\. The browser blocks the window otherwise\.<\/p>/);
});

test('submitOperations: in the brief’s words, with the page’s one call form and the requestId field', () => {
  const s = section('send-title', 'status-title');
  assert.match(s, /<h2 id="send-title">submitOperations<\/h2>\n {8}<p class="plain">Ask for a contract call<\/p>/);
  assert.match(s, /<p>Give the wallet one contract call, as an operation\. The wallet builds the transaction around it, pays the fee, signs and sends it\.<\/p>/);
  assert.match(s, /<p class="soft">You get a <code>requestId<\/code> as soon as it’s on its way\. Give your own <code>requestId<\/code> to find it again after a reload\.<\/p>/);
  assert.match(s, /<label for="send-contract">Contract<\/label><input class="input" id="send-contract" value="CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC" spellcheck="false">/);
  assert.match(s, /<label for="send-fn">Function<\/label><input class="input" id="send-fn" value="transfer" spellcheck="false">/);
  assert.match(s, /<fieldset id="send-args">\n {16}<legend>Arguments, in order<\/legend>/);
  assert.match(s, /<div class="links"><button class="link" type="button" id="send-add-arg">Add an argument<\/button><\/div>/);
  assert.match(s, /<label for="send-request-id">Your requestId \(optional\)<\/label><input class="input" id="send-request-id" spellcheck="false">/);
  assert.match(s, /<div class="go"><button class="btn" type="button" id="run-send" data-run>Run<\/button><\/div>/);
  assert.match(s, /<pre class="out" id="send-out" aria-live="polite" hidden><\/pre>/);
  // What only the old signTransaction section had is gone, from the page and from its code.
  for (const gone of ['Paste a transaction instead', 'Wallet sends it', 'f-submit', 'f-xdr', 'call-out', 'data-bind']) {
    assert.doesNotMatch(html, new RegExp(gone), gone);
    assert.doesNotMatch(source, new RegExp(gone), gone);
  }
  assert.doesNotMatch(source, /pasting|walletSends|callCell|TransactionBuilder\(new Account\(sourceAccount/);
});

test('getOperationsStatus: in the brief’s words, with the requestId field and Run, nothing else', () => {
  const s = section('status-title', 'entry-title');
  assert.match(s, /<h2 id="status-title">getOperationsStatus<\/h2>\n {8}<p class="plain">Ask how it went<\/p>/);
  assert.match(
    s,
    new RegExp(
      [
        '<p>Ask with the <code>requestId</code> you got from <code>submitOperations</code>\\. The answer is one of three:</p>',
        '<p><code>pending</code>: not final yet\\. Ask again in a few seconds\\.</p>',
        '<p><code>success</code>: it happened\\. <code>txHash</code> is the transaction\\.</p>',
        '<p><code>failed</code>: it didn’t happen and never will, so it’s safe to try again\\.</p>',
        '<p class="soft">If the transaction fails on the ledger, you’ll see <code>pending</code> for a few minutes before <code>failed</code>\\. Until the approval expires, it could still go through\\.</p>',
      ].join('\\n {8}'),
    ),
  );
  assert.match(s, /<label for="status-request-id">requestId<\/label><input class="input" id="status-request-id" spellcheck="false">/);
  assert.match(
    s,
    /<div class="run">\n {10}<div class="form">\n {12}<div><label for="status-request-id">requestId<\/label><input class="input" id="status-request-id" spellcheck="false"><\/div>\n {10}<\/div>\n {10}<div class="go"><button class="btn" type="button" id="run-status" data-run>Run<\/button><\/div>\n {10}<pre class="out" id="status-out" aria-live="polite" hidden><\/pre>\n {8}<\/div>/,
  );
  assert.doesNotMatch(html, /Keep asking|status-keep|role="switch"/);
});

test('signAuthEntry: as it was, using the call from submitOperations', () => {
  const s = section('entry-title', 'errors-title');
  assert.match(s, /<h2 id="entry-title">signAuthEntry<\/h2>\n {8}<p class="plain">Ask for approval only<\/p>/);
  assert.match(s, /id="run-entry" data-run>Run<\/button><\/div>/);
  assert.match(fn('async function entryCell()'), /readForm\(callFields\)/);
});

test('when it doesn’t go through: six plain codes, the reason note, the four buttons through submitOperations', () => {
  const s = section('errors-title', 'sep-title');
  assert.match(s, /<h2 id="errors-title">When it doesn’t go through<\/h2>\n {8}<p>As in SEP-43, methods don’t throw\. Look at <code>error<\/code>: <code>code<\/code> says what kind of problem it was, <code>reason<\/code> says which one\.<\/p>/);
  const rows = [...s.matchAll(/<tr>(<td>[\s\S]*?)<\/tr>/g)].map((m) => m[1]);
  assert.deepEqual(rows, [
    '<td>−1</td><td>The wallet or its window</td><td>Show a button, ask again</td>',
    '<td>−2</td><td>The network</td><td>Try again later</td>',
    '<td>−3</td><td>The request can’t be accepted</td><td>Fix the request</td>',
    '<td>−4</td><td>The person said no</td><td>Stop</td>',
    '<td>−5</td><td>This wallet doesn’t do that</td><td>Take another path</td>',
    '<td>−6</td><td>The wallet can’t answer for this <code>requestId</code></td><td>Don’t take it as failed</td>',
  ]);
  assert.doesNotMatch(s, /class="new"/);
  assert.match(s, /<p class="soft added"><code>reason<\/code> is Manatee’s own addition\. Other wallets won’t have it\.<\/p>/);
  for (const name of ['mainnet', 'itself', 'reject', 'payment']) assert.match(s, new RegExp(`data-try="${name}"`));
  const tries = source.slice(source.indexOf('const TRIES = {'), source.indexOf('\n};\n', source.indexOf('const TRIES = {')));
  assert.equal(tries.match(/operations: \[/g).length, 4);
  assert.match(tries, /networkPassphrase: Networks\.PUBLIC/);
  assert.match(tries, /new Contract\(address\)\.call\('version'\)/);
  assert.match(tries, /Operation\.payment\(\{ destination: RECIPIENT, asset: Asset\.native\(\), amount: '1' \}\)\.toXDR\('base64'\)/);
});

test('Manatee and SEP-43: the brief’s words and table, the pull request linked here only', () => {
  const s = section('sep-title');
  assert.match(s, /<h2 id="sep-title">Manatee and SEP-43<\/h2>/);
  assert.match(s, /<p>SEP-43 was written for G accounts\. A Manatee wallet is a contract account, so it follows <a href="https:\/\/github\.com\/stellar\/stellar-protocol\/pull\/2081">the changes proposed for SEP-43<\/a>: you hand it operations, and it sends them itself\.<\/p>/);
  assert.match(s, /<p class="soft"><a href="[^"]+\/packages\/sdk\/docs\/protocol\.md">Read the whole protocol<\/a><\/p>/);
  assert.match(s, /<thead><tr><th>Method<\/th><th>SEP-43 today<\/th><th>Manatee<\/th><\/tr><\/thead>/);
  const rows = [...s.matchAll(/<tr>(<td>[\s\S]*?)<\/tr>/g)].map((m) => m[1]);
  assert.deepEqual(rows, [
    '<td>getAddress</td><td>A G address</td><td>A C address</td>',
    '<td>signTransaction</td><td>Signs the transaction as given</td><td>Not for a contract account: <code>−5</code></td>',
    '<td>submit<wbr>Operations</td><td>Not there yet</td><td>Takes your contract call, builds the transaction around it and sends it. Answers with a <code>requestId</code> as soon as it’s on its way</td>',
    '<td>getOperations<wbr>Status</td><td>Not there yet</td><td>Tells how a <code>requestId</code> went: <code>pending</code>, <code>success</code> or <code>failed</code></td>',
    '<td>signAuthEntry</td><td>Takes the entry’s preimage: the network, the nonce, the expiry and the whole call. Returns a 64-byte signature</td><td>The same input. Returns the signature value a contract account needs</td>',
    '<td>getNetwork</td><td colspan="2">The same</td>',
    '<td>signMessage</td><td>Signs a message</td><td>Not yet: <code>−5</code></td>',
    '<td>error</td><td><code>−1</code> to <code>−4</code>, with a message</td><td>Adds <code>−5</code> for what a wallet doesn’t do and <code>−6</code> for a <code>requestId</code> it can’t answer for, and its own <code>reason</code>, a fixed word a program can check</td>',
  ]);
});

test('submitOperations Run: the call in the form, with the requestId when given; on success the requestId goes to getOperationsStatus', () => {
  const cell = fn('async function sendCell()');
  assert.match(cell, /readForm\(callFields\)/);
  assert.match(cell, /const yourRequestId = \$\('send-request-id'\)\.value \|\| undefined;/);
  assert.match(cell, /if \(!error\) \$\('status-request-id'\)\.value = requestId;/);
  assert.doesNotMatch(cell, /getOperationsStatus|follow/);
  assert.match(source, /\$\('run-send'\)\.addEventListener\('click', \(\) => run\(\$\('send-out'\), sendCell\)\);/);
});

test('getOperationsStatus Run: asks once and shows the answer, like every other Run; nothing asks again by itself', () => {
  assert.equal(
    fn('async function statusCell()'),
    [
      'async function statusCell() {',
      "  const requestId = $('status-request-id').value;",
      '  // #region status',
      '  const result = await wallet.getOperationsStatus(requestId);',
      '  // #endregion',
      '  return result;',
    ].join('\n'),
  );
  // Its answer is recorded and shown by run(), as every method's.
  assert.match(source, /for \(const name of \[[^\]]*'getOperationsStatus'\]\)/);
  assert.match(source, /\$\('run-status'\)\.addEventListener\('click', \(\) => run\(\$\('status-out'\), statusCell\)\);/);
  for (const gone of ['following', 'keepAsking', 'askAgain', 'function follow', 'showMore', 'sleep(', 'setInterval', 'AbortController', 'status-keep']) {
    assert.ok(!source.includes(gone), gone);
  }
});

test('one call form: the form code finds its fields through the form it is given; the connected address goes into its first argument', () => {
  assert.equal(source.match(/= callForm\(\{/g).length, 1);
  assert.match(source, /const callFields = callForm\(\{ contract: 'send-contract', fn: 'send-fn', args: 'send-args', add: 'send-add-arg' \}\);/);
  for (const name of ['function argRow(', 'function readForm(']) assert.doesNotMatch(fn(name), /\$\('/, name);
  assert.match(fn('async function connectCell()'), /if \(first && first\.value === ''\) first\.value = address;/);
  assert.match(fn('function disconnect()'), /if \(first && first\.value === connected\.address\) first\.value = '';/);
  // submitOperations, signAuthEntry and two of the failing buttons read it.
  assert.equal(source.match(/readForm\(callFields\)/g).length, 4);
});

test('Disconnect: hidden until connected; it forgets the address in the SDK and puts every cell back', () => {
  assert.match(html, /id="run-connect" data-run>Run<\/button><button class="link" type="button" id="disconnect" hidden>Disconnect<\/button>/);
  assert.doesNotMatch(html, /class="aside"/);
  const f = fn('function disconnect()');
  assert.match(f, /wallet\.disconnect\(\);/);
  assert.match(f, /connected\.address = undefined;/);
  assert.match(f, /\['connect-out', 'send-out', 'status-out', 'entry-out', 'errors-out'\]/);
  assert.match(f, /\$\('disconnect'\)\.hidden = true;/);
  assert.match(source, /\$\('disconnect'\)\.hidden = false;/);
  assert.match(source, /\$\('disconnect'\)\.addEventListener\('click', disconnect\)/);
});

test('answers are shown as they came back', () => {
  assert.match(fn('function shown('), /JSON\.stringify\(value, null, 2\)/);
  assert.doesNotMatch(source, /returnValue|scValToNative/);
  assert.match(source, /show\(out, answer, Boolean\(answer\.error\)\)/);
});

test('the hero says it follows our SEP-43 proposal, links it, and says it may still change', () => {
  assert.match(html, /<p class="hero-lead">One small library with the methods of <a href="https:\/\/github\.com\/stellar\/stellar-protocol\/pull\/2081">our proposal for SEP-43<\/a>\. /);
  assert.match(html, /<p class="hero-beta"><span class="tag strong">Draft<\/span> The proposal isn’t settled yet, so these methods may still change\.<\/p>\n {4}<p class="hero-beta"><span class="tag strong">Testnet<\/span>/);
  assert.doesNotMatch(html, /with the SEP-43 methods/);
});

test('one link to the documentation, by the install line: the SDK README on npm', () => {
  assert.match(html, /<button class="copy" type="button" id="copy">Copy<\/button>\n {4}<\/div>\n {4}<p class="hero-docs"><a href="https:\/\/www\.npmjs\.com\/package\/@lightsail-network\/manatee-wallet-sdk">Documentation<\/a><\/p>/);
  assert.equal(html.match(/>Documentation</g).length, 1);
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

test('the page as a whole: English, its hero, one script of its own', () => {
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<h1 class="hero-title">Add Manatee Wallet to your site<\/h1>/);
  assert.match(html, /npm install @lightsail-network\/manatee-wallet-sdk/);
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
});

test('a wallet on this machine gets the testnet RPC for getOperationsStatus: the SDK has no default for it, and the policy allows only that one', () => {
  const dev = readFileSync(new URL('../src/developers/dev-wallet.js', import.meta.url), 'utf8');
  assert.match(dev, /super\(LOCAL \? \{ rpcUrl: TESTNET_RPC, \.\.\.options, walletUrl: DEV_WALLET_URL \} : options\);/);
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

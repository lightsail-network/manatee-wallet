// manateewallet.com/developers: the SDK, and a Run button for each call
// against the testnet wallet. English only. Built by build.mjs.
//
// Unlike the landing page this page has a script with dependencies: the SDK
// and @stellar/stellar-sdk, bundled by esbuild into /developers.js. Its
// Content-Security-Policy (DEVELOPERS_CSP) allows that script and connections
// to the testnet RPC, nothing more; the landing page's policy is unchanged.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LINKS } from './src/copy.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(ROOT, 'src', 'developers', 'page.js');
const SDK_SOURCE = join(ROOT, '..', 'packages', 'sdk', 'src', 'index.ts');

export const PATH = '/developers';
export const PACKAGE = '@lightsail-network/manatee-wallet-sdk';
/** The RPC the testnet wallet uses (packages/chain/src/networks.ts): the page's only connection. */
export const TESTNET_RPC = 'https://soroban-testnet.stellar.org';

export const DEVELOPERS_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  `connect-src ${TESTNET_RPC}`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

const LINKS_HERE = {
  // The SDK's README, as npm shows it.
  docs: `https://www.npmjs.com/package/${PACKAGE}`,
  // The SEP-43 pull request this page's wallet follows.
  sep: 'https://github.com/stellar/stellar-protocol/pull/2081',
  protocol: `${LINKS.github}/blob/main/packages/sdk/docs/protocol.md`,
};

const esc = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The cells' code: the lines of page.js between "// #region <name>" and
 * "// #endregion", without their common indent. Regions with the same name
 * are joined with a blank line.
 */
export function regions(source) {
  const found = new Map();
  let name = null;
  let lines = [];
  for (const line of source.split('\n')) {
    const start = /^\s*\/\/ #region (\S+)\s*$/.exec(line);
    if (start) {
      if (name) throw new Error(`region ${name} is not closed before ${start[1]}`);
      name = start[1];
      lines = [];
      continue;
    }
    if (/^\s*\/\/ #endregion\s*$/.test(line)) {
      if (!name) throw new Error('#endregion without #region');
      const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => /^ */.exec(l)[0].length));
      const text = lines.map((l) => l.slice(indent)).join('\n');
      found.set(name, found.has(name) ? `${found.get(name)}\n\n${text}` : text);
      name = null;
      continue;
    }
    if (name) lines.push(line);
  }
  if (name) throw new Error(`region ${name} is not closed`);
  return found;
}

/** Code as HTML: comments and strings marked, as in the landing page's code. */
export function highlight(code) {
  const out = [];
  for (const line of code.split('\n')) {
    let html = '';
    let i = 0;
    while (i < line.length) {
      const c = line[i];
      if (c === '/' && line[i + 1] === '/') {
        html += `<span class="c">${esc(line.slice(i))}</span>`;
        break;
      }
      if (c === '"' || c === "'") {
        let j = i + 1;
        while (j < line.length && line[j] !== c) j += line[j] === '\\' ? 2 : 1;
        html += `<span class="s">${esc(line.slice(i, j + 1))}</span>`;
        i = j + 1;
        continue;
      }
      html += esc(c);
      i += 1;
    }
    out.push(html);
  }
  // Consecutive comment lines read as one comment.
  return out.join('\n').replace(/<\/span>\n(\s*)<span class="c">/g, '\n$1');
}

/** A cell's code, ready for its <pre>. */
export function cellCode(source, name) {
  const code = regions(source).get(name);
  if (code === undefined) throw new Error(`no region ${name} in page.js`);
  return highlight(code);
}

function head({ title, description }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${DEVELOPERS_CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#f7eedc">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${LINKS.site}${PATH}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Manatee Wallet">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${LINKS.site}${PATH}">
<meta property="og:locale" content="en_US">
<meta property="og:image" content="${LINKS.site}/og/og-en.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Manatee Wallet">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" href="/icons/icon-small.svg" type="image/svg+xml">
<link rel="icon" href="/icons/icon-32.png" type="image/png" sizes="32x32">
<link rel="apple-touch-icon" href="/icons/icon-180.png">
<link rel="preload" href="/fonts/mplus-rounded-1c-800.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/css/manatee.css">
<link rel="stylesheet" href="/css/site.css">
<link rel="stylesheet" href="/css/developers.css">
<script src="/developers.js" defer></script>
</head>`;
}

/** The page. Which wallet it talks to is in its script (`bundleDevelopers`), not in the page. */
export function developersPage() {
  const source = readFileSync(SCRIPT, 'utf8');
  const code = (name) => cellCode(source, name);
  return `${head({
    title: 'Manatee Wallet for developers',
    description: 'Add Manatee Wallet to your site: one small library that follows our proposal for SEP-43. Try each call against the testnet wallet.',
  })}
<body class="site dev">

<header class="beach">
  <nav class="wrap top" aria-label="Site">
    <a class="brand" href="/"><img class="brand-icon" src="/icons/icon-small.svg" width="32" height="32" alt="">Manatee Wallet</a>
  </nav>

  <div class="wrap hero">
    <h1 class="hero-title">Add Manatee Wallet to your site</h1>
    <p class="hero-lead">One small library with the methods of <a href="https://github.com/stellar/stellar-protocol/pull/2081">our proposal for SEP-43</a>. It opens the wallet in its own window, the person confirms there, and your page gets the answer.</p>
    <div class="install">
      <code id="install">npm install ${PACKAGE}</code>
      <button class="copy" type="button" id="copy">Copy</button>
    </div>
    <p class="hero-docs"><a href="${LINKS_HERE.docs}">Documentation</a></p>
    <p class="hero-beta"><span class="tag strong">Draft</span> The proposal isn’t settled yet, so these methods may still change.</p>
    <p class="hero-beta"><span class="tag strong">Testnet</span> Everything you run on this page goes to the testnet wallet.</p>
  </div>
</header>

<main>
  <div class="water">
    <div class="surf" aria-hidden="true"></div>

    <section class="wrap band" aria-labelledby="connect-title">
      <div class="say">
        <h2 id="connect-title">getAddress</h2>
        <p class="plain">Connect, and get the wallet’s address</p>
        <p>The person sees your site’s address and agrees to share their wallet address. Connecting gives your site nothing else.</p>
        <p class="soft">Call every method straight from a click. The browser blocks the window otherwise.</p>
      </div>
      <div class="cell">
<pre>${code('connect')}</pre>
        <div class="run">
          <div class="go"><button class="btn" type="button" id="run-connect" data-run>Run</button><button class="link" type="button" id="disconnect" hidden>Disconnect</button></div>
          <pre class="out" id="connect-out" aria-live="polite" hidden></pre>
        </div>
      </div>
    </section>

    <section class="wrap band" aria-labelledby="send-title">
      <div class="say">
        <h2 id="send-title">submitOperations</h2>
        <p class="plain">Ask for a contract call</p>
        <p>Give the wallet one contract call, as an operation. The wallet builds the transaction around it, pays the fee, signs and sends it.</p>
        <p class="soft">You get a <code>requestId</code> as soon as it’s on its way. Give your own <code>requestId</code> to find it again after a reload.</p>
      </div>
      <div class="cell">
<pre>${code('send')}</pre>
        <div class="run">
          <div class="form">
            <div class="part">
              <div class="pair">
                <div><label for="send-contract">Contract</label><input class="input" id="send-contract" value="CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC" spellcheck="false"></div>
                <div><label for="send-fn">Function</label><input class="input" id="send-fn" value="transfer" spellcheck="false"></div>
              </div>
              <fieldset id="send-args">
                <legend>Arguments, in order</legend>
              </fieldset>
            </div>
            <div class="links"><button class="link" type="button" id="send-add-arg">Add an argument</button></div>
            <div><label for="send-request-id">Your requestId (optional)</label><input class="input" id="send-request-id" spellcheck="false"></div>
          </div>
          <div class="go"><button class="btn" type="button" id="run-send" data-run>Run</button></div>
          <pre class="out" id="send-out" aria-live="polite" hidden></pre>
        </div>
      </div>
    </section>

    <section class="wrap band" aria-labelledby="status-title">
      <div class="say">
        <h2 id="status-title">getOperationsStatus</h2>
        <p class="plain">Ask how it went</p>
        <p>Ask with the <code>requestId</code> you got from <code>submitOperations</code>. The answer is one of three:</p>
        <p><code>pending</code>: not final yet. Ask again in a few seconds.</p>
        <p><code>success</code>: it happened. <code>txHash</code> is the transaction.</p>
        <p><code>failed</code>: it didn’t happen and never will, so it’s safe to try again.</p>
        <p class="soft">If the transaction fails on the ledger, you’ll see <code>pending</code> for a few minutes before <code>failed</code>. Until the approval expires, it could still go through.</p>
      </div>
      <div class="cell">
<pre>${code('status')}</pre>
        <div class="run">
          <div class="form">
            <div><label for="status-request-id">requestId</label><input class="input" id="status-request-id" spellcheck="false"></div>
          </div>
          <div class="go"><button class="btn" type="button" id="run-status" data-run>Run</button></div>
          <pre class="out" id="status-out" aria-live="polite" hidden></pre>
        </div>
      </div>
    </section>

    <section class="wrap band" aria-labelledby="entry-title">
      <div class="say">
        <h2 id="entry-title">signAuthEntry</h2>
        <p class="plain">Ask for approval only</p>
        <p>For when your own account or relayer pays. Give the wallet the entry’s preimage, as SEP-43 says. It holds the network, the nonce, the expiry and the whole call, so the person sees exactly what they approve.</p>
        <p class="soft">Put the signature into the entry, simulate again, then build the transaction from that second result. The first simulation didn’t count the signature.</p>
      </div>
      <div class="cell">
<pre>${code('entry')}</pre>
        <div class="run">
          <div class="go"><button class="btn" type="button" id="run-entry" data-run>Run</button></div>
          <pre class="out" id="entry-out" aria-live="polite" hidden></pre>
        </div>
      </div>
    </section>
  </div>

  <div class="floor">
    <div class="grass-edge" aria-hidden="true"></div>

    <section class="wrap band" aria-labelledby="errors-title">
      <div class="say">
        <h2 id="errors-title">When it doesn’t go through</h2>
        <p>As in SEP-43, methods don’t throw. Look at <code>error</code>: <code>code</code> says what kind of problem it was, <code>reason</code> says which one.</p>
        <table class="codes">
          <thead><tr><th>code</th><th>What happened</th><th>What to do</th></tr></thead>
          <tbody>
            <tr><td>−1</td><td>The wallet or its window</td><td>Show a button, ask again</td></tr>
            <tr><td>−2</td><td>The network</td><td>Try again later</td></tr>
            <tr><td>−3</td><td>The request can’t be accepted</td><td>Fix the request</td></tr>
            <tr><td>−4</td><td>The person said no</td><td>Stop</td></tr>
            <tr><td>−5</td><td>This wallet doesn’t do that</td><td>Take another path</td></tr>
            <tr><td>−6</td><td>The wallet can’t answer for this <code>requestId</code></td><td>Don’t take it as failed</td></tr>
          </tbody>
        </table>
        <p class="soft added"><code>reason</code> is Manatee’s own addition. Other wallets won’t have it.</p>
      </div>
      <div class="cell">
<pre>${code('errors')}</pre>
        <div class="run">
          <div class="tries" role="group" aria-label="Make it fail">
            <button type="button" aria-pressed="false" data-try="mainnet">Ask for Mainnet</button>
            <button type="button" aria-pressed="false" data-try="itself">Call the wallet itself</button>
            <button type="button" aria-pressed="false" data-try="reject">Reject in the window</button>
            <button type="button" aria-pressed="false" data-try="payment">Send a classic payment</button>
          </div>
          <pre class="out" id="errors-out" aria-live="polite" hidden></pre>
        </div>
      </div>
    </section>

    <section class="wrap band" aria-labelledby="sep-title">
      <div class="say">
        <h2 id="sep-title">Manatee and SEP-43</h2>
        <p>SEP-43 was written for G accounts. A Manatee wallet is a contract account, so it follows <a href="${LINKS_HERE.sep}">the changes proposed for SEP-43</a>: you hand it operations, and it sends them itself.</p>
        <p class="soft"><a href="${LINKS_HERE.protocol}">Read the whole protocol</a></p>
      </div>
      <table class="codes sep">
        <thead><tr><th>Method</th><th>SEP-43 today</th><th>Manatee</th></tr></thead>
        <tbody>
          <tr><td>getAddress</td><td>A G address</td><td>A C address</td></tr>
          <tr><td>signTransaction</td><td>Signs the transaction as given</td><td>Not for a contract account: <code>−5</code></td></tr>
          <tr><td>submit<wbr>Operations</td><td>Not there yet</td><td>Takes your contract call, builds the transaction around it and sends it. Answers with a <code>requestId</code> as soon as it’s on its way</td></tr>
          <tr><td>getOperations<wbr>Status</td><td>Not there yet</td><td>Tells how a <code>requestId</code> went: <code>pending</code>, <code>success</code> or <code>failed</code></td></tr>
          <tr><td>signAuthEntry</td><td>Takes the entry’s preimage: the network, the nonce, the expiry and the whole call. Returns a 64-byte signature</td><td>The same input. Returns the signature value a contract account needs</td></tr>
          <tr><td>getNetwork</td><td colspan="2">The same</td></tr>
          <tr><td>signMessage</td><td>Signs a message</td><td>Not yet: <code>−5</code></td></tr>
          <tr><td>error</td><td><code>−1</code> to <code>−4</code>, with a message</td><td>Adds <code>−5</code> for what a wallet doesn’t do and <code>−6</code> for a <code>requestId</code> it can’t answer for, and its own <code>reason</code>, a fixed word a program can check</td></tr>
        </tbody>
      </table>
    </section>
  </div>
</main>

<footer class="deep">
  <div class="wrap foot">
    <p>Open source under the MIT licence, on <a href="${LINKS.github}">GitHub</a>.</p>
    <p>Built by Lightsail Network.</p>
  </div>
</footer>
</body>
</html>
`;
}

/**
 * Bundles page.js, with the SDK from packages/sdk and @stellar/stellar-sdk,
 * into one script. With `walletUrl` (a wallet on this machine, for working on
 * the wallet), the SDK is wrapped so every ManateeWallet uses it.
 */
export async function bundleDevelopers({ outfile, walletUrl = null }) {
  const { build } = await import('esbuild');
  const alias = walletUrl
    ? { [PACKAGE]: join(ROOT, 'src', 'developers', 'dev-wallet.js'), 'manatee-wallet-sdk-source': SDK_SOURCE }
    : { [PACKAGE]: SDK_SOURCE };
  const result = await build({
    entryPoints: [SCRIPT],
    outfile,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2022'],
    minify: true,
    legalComments: 'linked',
    alias,
    define: {
      TESTNET_RPC: JSON.stringify(TESTNET_RPC),
      DEV_WALLET_URL: JSON.stringify(walletUrl ?? ''),
      'process.env.NODE_ENV': '"production"',
    },
    logLevel: 'warning',
    metafile: true,
  });
  return result;
}

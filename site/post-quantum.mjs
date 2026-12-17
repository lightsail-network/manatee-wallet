// manateewallet.com/post-quantum: how the wallet signs with ML-DSA, with the
// real mainnet transactions that show it. English only. Built by build.mjs.
//
// Plain HTML under the landing page's policy (CSP, from build.mjs): no
// connections. Its one script, /post-quantum.js, draws the squares of the
// "drawn to scale" section; the byte counts are in the text without it.

import { CSP } from './build.mjs';
import { PATH as DEVELOPERS } from './developers.mjs';
import { LINKS } from './src/copy.mjs';

export const PATH = '/post-quantum';

const LINKS_HERE = {
  source: `${LINKS.github}/tree/main/contracts`,
  formats: `${LINKS.github}/blob/main/spec/formats.md`,
  vectors: `${LINKS.github}/tree/main/spec/vectors`,
};

const TITLE = 'Manatee Wallet: post-quantum signatures in use on Stellar';
const DESCRIPTION = 'Manatee Wallet signs with ML-DSA, the standard made to hold up against quantum computers. The transactions on this page are real, so you can check each one yourself.';

function head() {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#f7eedc">
<title>${TITLE}</title>
<meta name="description" content="${DESCRIPTION}">
<link rel="canonical" href="${LINKS.site}${PATH}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Manatee Wallet">
<meta property="og:title" content="${TITLE}">
<meta property="og:description" content="${DESCRIPTION}">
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
<link rel="stylesheet" href="/css/post-quantum.css">
<script src="/post-quantum.js" defer></script>
</head>`;
}

/** The page. Every transaction, size and fee on it was read from mainnet. */
export function postQuantumPage() {
  return `${head()}
<body class="site dev quantum">

<header class="beach">
  <nav class="wrap top" aria-label="Site">
    <a class="brand" href="/"><img class="brand-icon" src="/icons/icon-small.svg" width="32" height="32" alt="">Manatee Wallet</a>
    <span class="top-links"><a href="${DEVELOPERS}">Developers</a></span>
  </nav>

  <div class="wrap hero">
    <h1 class="hero-title">Post-quantum signatures, already in use on Stellar</h1>
    <p class="hero-lead">Manatee Wallet signs with ML-DSA, the standard made to hold up against quantum computers. The transactions on this page are real, so you can check each one yourself.</p>
  </div>
</header>

<main>
  <div class="water">
    <div class="surf" aria-hidden="true"></div>

    <section class="wrap band" id="stellar" aria-labelledby="stellar-title">
      <div class="say">
        <h2 id="stellar-title"><a href="#stellar">Stellar was ready first</a></h2>
        <p>Stellar’s smart contracts could check ML-DSA signatures before the NSA advised an immediate move to post-quantum cryptography.</p>
        <p class="soft">ML-DSA-87, the wallet’s default, is the signature algorithm in the NSA’s own suite.</p>
      </div>
      <ol class="dates">
        <li>
          <time datetime="2026-11-23">23 November 2026</time>
          <p>Protocol 30 takes effect on Stellar’s mainnet, at ledger 65,633,432. From then on a smart contract can verify ML-DSA signatures.</p>
          <p class="reads"><a href="https://stellar.org/blog/developers/introducing-bell-protocol-30-on-stellar">Stellar’s announcement</a></p>
        </li>
        <li>
          <time datetime="2026-12-02">2 December 2026</time>
          <p>The NSA advises an immediate move to post-quantum cryptography. With CISA and the Office of the National Cyber Director it says the upgrade should be made quickly, though it sees no immediate and widespread threat.</p>
          <p class="reads"><a href="https://www.nsa.gov/Press-Room/Press-Releases-Statements/Press-Release-View/Article/4662430/nsa-advises-immediate-transition-to-post-quantum-cryptography-to-protect-nation/">The NSA’s advice</a><a href="https://www.cisa.gov/news-events/news/joint-statement-recent-advances-cryptographic-and-cybersecurity-capabilities">The joint statement</a></p>
        </li>
        <li>
          <time datetime="2026-12-07">7 December 2026</time>
          <p>Manatee Wallet makes its first payment on mainnet signed with ML-DSA.</p>
          <p class="reads"><a href="https://stellar.expert/explorer/public/tx/f10a5704994d301f44a40b8d414d05291c4fe6575c99df0fee608d2ecc898b93">The payment</a></p>
        </li>
      </ol>
    </section>

    <section class="wrap band" id="protected" aria-labelledby="both-title">
      <div class="say">
        <h2 id="both-title"><a href="#protected">An ordinary passkey, with protection added</a></h2>
        <p>Most passkeys still use P-256, which is not post-quantum. The wallet can add an ML-DSA key that only that passkey can unlock. A payment then needs both signatures.</p>
        <p class="soft">Breaking P-256 alone is not enough to sign for that passkey.</p>
      </div>
      <article class="receipt">
        <h3>Sent 1 XLM</h3>
        <p class="when">10 December 2026, 02:12 UTC</p>
        <dl class="kv">
          <dt>Signed with</dt><dd class="signed"><span class="tag">P-256</span><span class="plus">+</span><span class="tag strong">ML-DSA-87</span></dd>
          <dt class="wide">Transaction</dt><dd class="wide hash">e5900c87ac4518b2c93e96fa2bab8dd30677af97dbc20e13e6d8bb9a528cb329</dd>
        </dl>
        <a class="btn" href="https://stellar.expert/explorer/public/tx/e5900c87ac4518b2c93e96fa2bab8dd30677af97dbc20e13e6d8bb9a528cb329">See it on StellarExpert</a>
      </article>
    </section>

    <section class="wrap band" id="passkey" aria-labelledby="native-title">
      <div class="say">
        <h2 id="native-title"><a href="#passkey">A passkey that is post-quantum itself</a></h2>
        <p>Password managers are starting to make ML-DSA passkeys. With one of those, the passkey’s own signature is post-quantum and nothing is added.</p>
        <p class="soft">1Password can make them today, at all three strengths of ML-DSA. For now you need the <a href="https://chromewebstore.google.com/detail/1password-beta-%E2%80%93-password/khgocmkkpikpnmmkgmdnfckapcdkgfaf">beta of its browser extension</a>. We tested this on macOS.</p>
      </div>
      <article class="receipt">
        <h3>Sent 1 XLM</h3>
        <p class="when">10 December 2026, 02:11 UTC</p>
        <dl class="kv">
          <dt>Signed with</dt><dd class="signed"><span class="tag strong">ML-DSA-87</span></dd>
          <dt class="wide">Transaction</dt><dd class="wide hash">fd567db53d56c2d752b0373b535b74dce746d8fa32b86220fededa76dfec08d0</dd>
        </dl>
        <a class="btn" href="https://stellar.expert/explorer/public/tx/fd567db53d56c2d752b0373b535b74dce746d8fa32b86220fededa76dfec08d0">See it on StellarExpert</a>
      </article>
    </section>

    <section class="wrap band" id="recovery" aria-labelledby="code-title">
      <div class="say">
        <h2 id="code-title"><a href="#recovery">The recovery code</a></h2>
        <p>The 24 words you write down are an ML-DSA key too. The way back into the wallet is post-quantum from day one.</p>
      </div>
      <article class="receipt">
        <h3>Added a passkey using the recovery code</h3>
        <p class="when">7 December 2026, 14:34 UTC</p>
        <dl class="kv">
          <dt>Signed with</dt><dd class="signed"><span class="tag strong">ML-DSA-87</span></dd>
          <dt class="wide">Transaction</dt><dd class="wide hash">7e89ed343f7a96a399458847991cf2946d3c279310d34c3d77c1b8be96c88273</dd>
        </dl>
        <a class="btn" href="https://stellar.expert/explorer/public/tx/7e89ed343f7a96a399458847991cf2946d3c279310d34c3d77c1b8be96c88273">See it on StellarExpert</a>
      </article>
    </section>
    <section class="wrap band" id="cost" aria-labelledby="adds-title">
      <div class="say">
        <h2 id="adds-title"><a href="#cost">What it adds to a payment</a></h2>
        <p>The same payment, five times: 1 XLM from one wallet, minutes apart, each signed a different way. With post-quantum signing the fee was 1.6 to 2.4 times as much: 0.0008 to 0.0018 XLM more.</p>
        <p>It stays small. 1 XLM pays for more than 300 of the most expensive ones.</p>
        <p class="soft">These are the fees for processing each payment, as the network charged them. The fee for a place in the ledger is left out: it depends on how busy the network is, not on the signature.</p>
      </div>
      <figure class="receipt cost">
        <figcaption>Fee for processing the payment, with a P-256 passkey as 1</figcaption>
        <ul class="bars">
          <li class="p256" title="P-256 passkey: 0.0013267 XLM">
            <span class="name">P-256 passkey <small>Not post-quantum</small></span>
            <span class="track"><span class="bar"><i class="base"></i></span><b class="val">1×</b><span class="xlm">0.0013267 XLM</span></span>
          </li>
          <li class="mldsa44" title="ML-DSA-44 passkey: 0.0020948 XLM, 0.0007681 more than a P-256 passkey">
            <span class="name">ML-DSA-44 passkey</span>
            <span class="track"><span class="bar"><i class="base"></i><i class="extra"></i></span><b class="val">1.6×</b><span class="xlm">0.0020948 XLM</span></span>
          </li>
          <li class="mldsa65" title="ML-DSA-65 passkey: 0.0024597 XLM, 0.0011330 more than a P-256 passkey">
            <span class="name">ML-DSA-65 passkey</span>
            <span class="track"><span class="bar"><i class="base"></i><i class="extra"></i></span><b class="val">1.9×</b><span class="xlm">0.0024597 XLM</span></span>
          </li>
          <li class="mldsa87" title="ML-DSA-87 passkey: 0.0029393 XLM, 0.0016126 more than a P-256 passkey">
            <span class="name">ML-DSA-87 passkey</span>
            <span class="track"><span class="bar"><i class="base"></i><i class="extra"></i></span><b class="val">2.2×</b><span class="xlm">0.0029393 XLM</span></span>
          </li>
          <li class="both" title="P-256 + ML-DSA-87: 0.0031206 XLM, 0.0017939 more than a P-256 passkey">
            <span class="name">P-256 + ML-DSA-87 <small>Two signatures</small></span>
            <span class="track"><span class="bar"><i class="base"></i><i class="extra"></i></span><b class="val">2.4×</b><span class="xlm">0.0031206 XLM</span></span>
          </li>
        </ul>
        <ul class="key-line">
          <li class="base">What a P-256 passkey pays</li>
          <li class="extra">What post-quantum signing adds</li>
        </ul>
      </figure>
    </section>
  </div>

  <div class="floor">
    <div class="grass-edge" aria-hidden="true"></div>

    <section class="wrap band" id="cost-details" aria-labelledby="cost-title">
      <div class="say">
        <h2 id="cost-title"><a href="#cost-details">Where the cost comes from</a></h2>
        <p>The same five payments, measured. The fee follows the size of the transaction more than the computation.</p>
        <p class="soft">Checking an ML-DSA-44 passkey took fewer instructions than checking a P-256 one, and still cost more, because the transaction is three times the size.</p>
        <p class="soft">Rent and events cost the same 0.000224 XLM in all five. The whole difference is size and computation.</p>
      </div>
      <table class="ledger">
        <thead><tr><th>Signed with</th><th class="num">Bytes</th><th class="num">Instructions, millions</th><th class="num">Resource fee, XLM</th></tr></thead>
        <tbody>
          <tr><td>P-256 passkey <span class="what"><a class="hx" href="https://stellar.expert/explorer/public/tx/de4e24bfb415fe97249e7f5ee406059d03d6981ef3b572fe89b3f6bcb32f0d6b">de4e24bf…</a></span></td><td class="num">1,860</td><td class="num">5.17</td><td class="num">0.0013267</td></tr>
          <tr><td>ML-DSA-44 passkey <span class="what"><a class="hx" href="https://stellar.expert/explorer/public/tx/33486fc9e22822abf13d67b5e41db2b210e6dfe1d0b7fb1cd8d526a972fb9c0f">33486fc9…</a></span></td><td class="num">5,548</td><td class="num">4.02</td><td class="num">0.0020948</td></tr>
          <tr><td>ML-DSA-65 passkey <span class="what"><a class="hx" href="https://stellar.expert/explorer/public/tx/8233411241fdf5d4de0acb7532c4ad574cd883a9c227e8b9360347b42f558738">82334112…</a></span></td><td class="num">7,064</td><td class="num">5.13</td><td class="num">0.0024597</td></tr>
          <tr><td>ML-DSA-87 passkey <span class="what"><a class="hx" href="https://stellar.expert/explorer/public/tx/fd567db53d56c2d752b0373b535b74dce746d8fa32b86220fededa76dfec08d0">fd567db5…</a></span></td><td class="num">9,012</td><td class="num">6.89</td><td class="num">0.0029393</td></tr>
          <tr><td>P-256 + ML-DSA-87 <span class="what"><a class="hx" href="https://stellar.expert/explorer/public/tx/e5900c87ac4518b2c93e96fa2bab8dd30677af97dbc20e13e6d8bb9a528cb329">e5900c87…</a></span></td><td class="num">9,360</td><td class="num">10.26</td><td class="num">0.0031206</td></tr>
        </tbody>
      </table>
    </section>

    <section class="wrap band" id="size" aria-labelledby="scale-title">
      <div class="say">
        <h2 id="scale-title"><a href="#size">A signature, drawn to scale</a></h2>
        <p>Each square is one byte. ML-DSA is FIPS 204, the post-quantum signature standard NIST published in 2024, and it comes in three sizes. Its largest key and signature together are about 56 times the size of P-256’s.</p>
        <p class="soft">The protection key and the recovery code are always ML-DSA-87. An ML-DSA passkey can be any of the three. The fees above already pay for carrying them.</p>
      </div>
      <figure class="scale">
        <div class="scale-item">
          <div class="dots" data-parts="65:key 64:sig" role="img" aria-label="129 squares: 65 for the public key, then 64 for the signature"></div>
          <p><b>129 bytes</b> P-256: a 65-byte public key and a 64-byte signature</p>
        </div>
        <div class="scale-item">
          <div class="dots" data-parts="1312:key 2420:sig" role="img" aria-label="3,732 squares: 1,312 for the public key, then 2,420 for the signature"></div>
          <p><b>3,732 bytes</b> ML-DSA-44, security category 2: a 1,312-byte public key and a 2,420-byte signature</p>
        </div>
        <div class="scale-item">
          <div class="dots" data-parts="1952:key 3309:sig" role="img" aria-label="5,261 squares: 1,952 for the public key, then 3,309 for the signature"></div>
          <p><b>5,261 bytes</b> ML-DSA-65, security category 3: a 1,952-byte public key and a 3,309-byte signature</p>
        </div>
        <div class="scale-item">
          <div class="dots" data-parts="2592:key 4627:sig" role="img" aria-label="7,219 squares: 2,592 for the public key, then 4,627 for the signature"></div>
          <p><b>7,219 bytes</b> ML-DSA-87, security category 5, the wallet’s default: a 2,592-byte public key and a 4,627-byte signature</p>
        </div>
        <ul class="legend">
          <li class="key">The public key</li>
          <li class="sig">The signature</li>
        </ul>
      </figure>
    </section>

    <section class="wrap band" id="keys" aria-labelledby="keys-title">
      <div class="say">
        <h2 id="keys-title"><a href="#keys">Where the keys come from</a></h2>
        <p>There is nothing new to back up. The protection key comes from the passkey, and the recovery code’s key from the 24 words.</p>
        <p class="soft">The protection key’s derivation includes the wallet’s contract ID, so a protection key belongs to one wallet only.</p>
      </div>
      <div class="cell">
<pre><span class="c">// A P-256 passkey: the protection key added to it
// (“hardening” in the protocol). prf is 32 bytes and
// needs user verification.</span>
prf    = WebAuthn PRF(<span class="s">"manatee-wallet/prf/v1"</span>)
seed   = HKDF-SHA-512(prf, info =
           <span class="s">"manatee-wallet/hardening/ml-dsa-87/v1"</span> ‖ contract_id)
key    = ML-DSA-87.KeyGen_internal(seed)

<span class="c">// An ML-DSA passkey: its own key.
// COSE algorithm -48, -49 or -50 (RFC 9964).</span>
key    = made inside the authenticator

<span class="c">// The recovery code</span>
seed64 = PBKDF2-HMAC-SHA512(24 BIP-39 words, <span class="s">"mnemonic"</span>, 2048)
seed   = HKDF-SHA-512(seed64, info =
           <span class="s">"manatee-wallet/recovery/ml-dsa-87/v1"</span>)
key    = ML-DSA-87.KeyGen_internal(seed)</pre>
      </div>
    </section>

    <section class="wrap band" id="signed" aria-labelledby="signed-title">
      <div class="say">
        <h2 id="signed-title"><a href="#signed">What gets signed</a></h2>
        <p>Every signer of a rule signs the same 32 bytes. They cover the network, the nonce, the expiry and the whole call, so a signature cannot be reused on another call.</p>
        <p class="soft">The protection key and the recovery code use pure ML-DSA, not HashML-DSA: the digest is the message, and signing is hedged. An ML-DSA passkey signs as WebAuthn says, with an empty context.</p>
      </div>
      <div class="cell">
<pre><span class="c">// Stellar protocol: Soroban’s payload for the entry.
// It covers the network, the nonce, the expiry and the call.</span>
signature_payload = SHA-256(XDR(HashIDPreimage))

<span class="c">// OpenZeppelin’s smart account: adds this wallet and the rule.</span>
digest = SHA-256(XDR({account, context_rule_ids,
                      signature_payload}))

<span class="c">// OpenZeppelin’s P-256 passkey verifier, standard WebAuthn</span>
<b>P-256 passkey</b>     WebAuthn challenge = digest

<span class="c">// Manatee’s ML-DSA verifier: its own context string</span>
<b>Protection key</b>    ML-DSA.Sign(digest, ctx = <span class="s">"manatee-wallet/v1"</span>)
<b>Recovery code</b>     ML-DSA.Sign(digest, ctx = <span class="s">"manatee-wallet/v1"</span>)

<span class="c">// Manatee’s ML-DSA passkey verifier, standard WebAuthn:
// the passkey signs authenticator_data ‖ SHA-256(client_data)</span>
<b>ML-DSA passkey</b>    WebAuthn challenge = digest</pre>
      </div>
    </section>

    <section class="wrap band" id="on-chain" aria-labelledby="chain-title">
      <div class="say">
        <h2 id="chain-title"><a href="#on-chain">What is on chain</a></h2>
        <p>The wallet is a smart account, a thin wrapper around OpenZeppelin’s. Each passkey is a rule, and a rule names the contracts that check its signatures. In this wallet, a rule with two signers needs both.</p>
        <p class="soft">A rule stores only a hash of an ML-DSA public key. The key itself comes with each signature and is checked against the hash.</p>
        <p class="soft">In OpenZeppelin’s stellar-accounts 0.8, a rule can hold 256 bytes for a signer. The smallest ML-DSA public key is 1,312 bytes.</p>
        <p class="reads"><a href="https://stellar.expert/explorer/public/tx/e5900c87ac4518b2c93e96fa2bab8dd30677af97dbc20e13e6d8bb9a528cb329">See this authorization on StellarExpert</a></p>
      </div>
      <div class="cells">
        <div class="cell">
<pre><span class="c">// The authorization in the 1 XLM payment signed with
// both signatures (e5900c87…)</span>
address                    CBQEZ3RR…XFQBU6KY
signature
  context_rule_ids         [2]
  signers
    <b>ML-DSA verifier</b>        CA53SESK…EN6ANNGW
      key_data              35 bytes
        <span class="c">// hash of the public key (32): what the verifier reads
        // then the wallet’s notes (3): version, parameter set, role</span>
      sig_data           <span class="s">7,219 bytes</span>
        <span class="c">// public key (2,592) + signature (4,627)</span>
    <b>P-256 passkey verifier</b> CB7HENHJ…LOKRQ5YR
      key_data             117 bytes
        <span class="c">// the public key (65): the only part the verifier reads
        // then the wallet’s own notes: this passkey’s key
        // for the Relay account (32) and the passkey’s ID
        // (credential_id, 20)</span>
      sig_data             352 bytes
        <span class="c">// the passkey’s response</span></pre>
        </div>
        <div class="cell">
<pre><span class="c">// key_data: what a rule stores for each kind of signer</span>
<b>P-256 passkey</b>     public_key(65) ‖ fee_pk(32) ‖ credential_id
<b>Protection key</b>    SHA-256(public_key) ‖ 0x01 ‖ 0x57 ‖ 0x02
<b>Recovery code</b>     SHA-256(public_key) ‖ 0x01 ‖ 0x57 ‖ 0x01
                    ‖ backup_fee_signer_pk(32) ‖ fee_account_pk(32)
<b>ML-DSA passkey</b>    SHA-256(public_key) ‖ 0x01 ‖ param ‖ 0x03
                    ‖ fee_pk(32) ‖ credential_id

<span class="c">// 0x01 is the layout version. Then the parameter set:
// 0x2C, 0x41 or 0x57 for ML-DSA-44, 65 or 87. Then the role.
// Only the ML-DSA passkey verifier enforces the set.</span>

<span class="c">// fee_pk is specific to Manatee. A wallet pays network fees
// from a small classic account, and each passkey has an
// Ed25519 key pair that signs for it. fee_pk is its public key.</span>

<span class="c">// sig_data: what travels with each signature</span>
<b>P-256 passkey</b>     XDR{authenticator_data, client_data, signature(64)}
<b>Protection key</b>    public_key(2592) ‖ signature(4627)
<b>Recovery code</b>     public_key(2592) ‖ signature(4627)
<b>ML-DSA passkey</b>    XDR{authenticator_data, client_data,
                      public_key, signature}</pre>
        </div>
      </div>
    </section>

    <section class="wrap band" id="checked" aria-labelledby="check-title">
      <div class="say">
        <h2 id="check-title"><a href="#checked">How it is checked</a></h2>
        <p>The 1 XLM payment signed with both signatures, in the order the network recorded the calls. If any of them fails, the whole transaction fails.</p>
      </div>
      <ol class="path">
        <li>
          <h3><code>transfer</code> on the XLM contract</h3>
          <p>It moves the wallet’s XLM, so it asks the wallet to authorize it.</p>
        </li>
        <li>
          <h3><code>__check_auth</code> on the wallet</h3>
          <p>It rebuilds the digest, finds rule 2, and requires a signature from each of the rule’s two signers.</p>
        </li>
        <li>
          <h3><code>verify</code> on the ML-DSA verifier</h3>
          <p>It checks the public key against the stored hash, then verifies the signature with <code>verify_sig_ml_dsa_87</code>, the host function Stellar added in Protocol 30 (CAP-87).</p>
        </li>
        <li>
          <h3><code>verify</code> on the P-256 passkey verifier</h3>
          <p>It checks the passkey’s response: the challenge, the user-verified flag and the signature.</p>
        </li>
      </ol>
    </section>

    <section class="wrap band" id="contracts" aria-labelledby="contracts-title">
      <div class="say">
        <h2 id="contracts-title"><a href="#contracts">The contracts</a></h2>
        <p>As deployed on mainnet. None of them has an admin.</p>
        <p class="reads"><a href="${LINKS_HERE.source}">Source</a><a href="${LINKS_HERE.formats}">Formats</a><a href="${LINKS_HERE.vectors}">Test vectors</a></p>
      </div>
      <table class="ledger tall">
        <thead><tr><th>Contract</th><th>What it does</th></tr></thead>
        <tbody>
          <tr><td>ML-DSA verifier <a class="where" href="https://stellar.expert/explorer/public/contract/CA53SESKTNBJ67RVSGGSJNMOBY6NEC76UNGY24QTVDNTBBFCEN6ANNGW">CA53SESKTNBJ67RVSGGSJNMOBY6NEC76UNGY24QTVDNTBBFCEN6ANNGW</a></td><td>Checks a plain ML-DSA signature from the protection key or the recovery code</td></tr>
          <tr><td>ML-DSA passkey verifier <a class="where" href="https://stellar.expert/explorer/public/contract/CCO6JMCVONWS75KUR7YMPXR6E2FTJ6U3K6ZPYHSFTKO3YXWLNQTCEAHO">CCO6JMCVONWS75KUR7YMPXR6E2FTJ6U3K6ZPYHSFTKO3YXWLNQTCEAHO</a></td><td>Checks the signature of a passkey whose own key is ML-DSA</td></tr>
          <tr><td>Key registry <a class="where" href="https://stellar.expert/explorer/public/contract/CAHBONSOCIRHQQIUNXOSBUEKDSF555ZJKYUHBVDA65XOBSJHXXSYACH7">CAHBONSOCIRHQQIUNXOSBUEKDSF555ZJKYUHBVDA65XOBSJHXXSYACH7</a></td><td>Keeps the public keys of ML-DSA passkeys, so that another device can fetch them. The verifiers do not read it</td></tr>
          <tr><td>P-256 passkey verifier <a class="where" href="https://stellar.expert/explorer/public/contract/CB7HENHJ7NF34I5FFXQK7D5I3WWQRGB5O5XO77D3NXMT7LM7LOKRQ5YR">CB7HENHJ7NF34I5FFXQK7D5I3WWQRGB5O5XO77D3NXMT7LM7LOKRQ5YR</a></td><td>Checks a P-256 passkey’s signature. OpenZeppelin’s instance</td></tr>
        </tbody>
      </table>
    </section>

    <section class="wrap band" id="verify" aria-labelledby="self-title">
      <div class="say">
        <h2 id="self-title"><a href="#verify">Check a signature yourself</a></h2>
        <p>You need the transaction and the network passphrase. Any FIPS 204 library that takes a context will do.</p>
        <p class="soft">We ran these steps on the payment signed with both signatures: OpenSSL 3.5 and @noble/post-quantum accept the signature, and reject it without the context.</p>
        <p class="soft">These steps are for the protection key and the recovery code. An ML-DSA passkey signs through WebAuthn.</p>
      </div>
      <div class="cell">
<pre><span class="c">// 1. From the transaction, the signer for the ML-DSA verifier</span>
key_data, sig_data

<span class="c">// 2. Split sig_data</span>
public_key = sig_data[0 .. 2592]
signature  = sig_data[2592 .. 7219]

<span class="c">// 3. The key is the one key_data commits to. The network
// has checked key_data against the wallet’s rule.</span>
SHA-256(public_key) == key_data[0 .. 32]

<span class="c">// 4. The digest, from the authorization entry and the
// network’s passphrase</span>
digest = SHA-256(XDR({account, context_rule_ids,
                      signature_payload}))

<span class="c">// 5. Verify</span>
ML-DSA-87.Verify(public_key, digest, signature,
                 ctx = <span class="s">"manatee-wallet/v1"</span>)

<span class="c">// With OpenSSL 3.5. public_key.der is the 22-byte
// SubjectPublicKeyInfo prefix followed by the key.</span>
openssl pkeyutl -verify -pubin \\
  -inkey public_key.der -keyform DER \\
  -in digest.bin -sigfile signature.bin \\
  -pkeyopt context-string:<span class="s">manatee-wallet/v1</span></pre>
      </div>
    </section>

    <section class="wrap band try" id="try" aria-labelledby="try-title">
      <div class="say">
        <h2 id="try-title"><a href="#try">Set up a wallet yourself</a></h2>
        <p>It takes about three minutes. A testnet wallet comes with free test XLM.</p>
      </div>
      <div class="try-go">
        <a class="btn" href="${LINKS.app}">Open Manatee Wallet</a>
        <a class="testnet" href="${LINKS.testnet}">Try the testnet first</a>
      </div>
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

# Manatee Wallet

A passkey-only smart-account wallet for the Stellar network.

- Your XLM and the wallet's listed assets live in a Soroban smart account (a `C...` address). Every payment is confirmed with a passkey.
- Post-quantum by default: native ML-DSA passkeys where the password manager supports them (1Password today), otherwise P-256 passkeys with ML-DSA-87 post-quantum protection added. The recovery code is ML-DSA-87.
- No second wallet to connect. The built-in Relay account pays network fees. On Send, choose **To an exchange, or with a memo** to send XLM or a listed asset to a G or M address as a classic payment.
- A 24-word recovery code that works without the website, through an open-source recovery tool.
- Sites ask it for an address, to send a contract call, or for a signature, through a small SDK with the SEP-43 methods. Each request opens the wallet's own window, where it is shown and confirmed with a passkey.
- Static front end, no backend.

## Receiving through the Relay account

Receive shows the smart account by default. Turn on **Sender needs a G address** for the Relay account’s address, QR code and copy button. The list below the address shows which assets it takes. Choose **Add an asset** there or in **Settings → Relay account** before receiving another listed asset.

Each added asset locks 0.5 XLM, reducing the available fee balance. Removing it in Settings moves any remaining balance to the wallet first, then releases the 0.5 XLM. Adding and removing use the Relay account’s signing key without a passkey prompt.

The wallet waits for 24 quiet ledgers (about two minutes) before moving funds in. It checks the account and the individual asset balances, so a payment to an issued asset also restarts the wait. Listed assets move in full. The Relay account keeps the XLM locked by the network plus 2 XLM for fees. As before, XLM moves when the excess after fees exceeds 0.1 XLM.

## Sending from the Relay account

Send and Review show the exchange name for [deposit accounts listed on the selected network](app/src/lib/exchanges.ts). For a listed G address, **Send to an exchange** stays on and a memo is required. Copy it from the exchange’s deposit page. For an M address based on a listed account, the switch starts on and can be changed. The wallet keeps the full M address, including its ID, and a separate memo is optional.

On Testnet, paste `GATESTEXCHANGEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEWLZ` into **To** to try the **Test** exchange. Use a sample memo such as `123456` and review the transfer without signing. This address has no known signing key. Never send real funds to it.

For other G addresses, the wallet checks the recipient’s [SEP-29 declaration](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0029.md) through the selected Stellar RPC. If `config.memo_required` is set to `1`, **To an exchange, or with a memo** starts on. Otherwise it starts off, including for other M addresses and when the lookup fails. The switch and memo remain optional for these addresses.

With the switch off, a send goes directly from the smart account. With it on, one passkey confirmation authorizes the transfer into the Relay account. On the first send of a listed asset through this account, the wallet adds the asset after confirmation and before the transfer. After it lands, the wallet reads the next sequence number and signs a classic payment with the session’s fee key. XLM going to a new account creates it. The memo goes on this second transaction. A decimal integer is a memo ID. Text and references with leading zeroes are preserved as entered.

The wallet saves the signed payment before submitting it. If the network does not answer, it checks the same payment again. If the first transfer lands but the classic payment fails or the app closes before signing it, the same automatic return applies. The wallet checks for funds on sign-in and while refreshing balances.

## Status

Beta. The contracts are on mainnet and testnet ([mainnet](contracts/deployments/mainnet.json), [testnet](contracts/deployments/testnet.json)). They have not been audited by an outside firm yet: keep amounts small.

Everything below runs today on a local network and on testnet: creating a wallet, paying, adding and removing passkeys, adding a passkey from another device, native ML-DSA passkeys, post-quantum protection, replacing the recovery code, recovering from the 24 words alone, and sending a site's contract call through the SDK.

| Directory | What is there |
|---|---|
| [spec](spec) | Data formats, key derivation and test vectors, for anyone who wants to implement recovery independently |
| [contracts](contracts) | The smart account and the five small contracts around it, with scripts to deploy them, keep them alive and run a local network |
| [packages/core](packages/core) | What the wallet and the recovery tool share and that needs no network: derivation, encodings, signing |
| [packages/chain](packages/chain) | What they share that talks to the network: RPC, transactions, the Relay account |
| [packages/sdk](packages/sdk) | What a site uses to ask the wallet for an address, to send a contract call, or for a signature: the SEP-43 methods over a popup window, published as `@lightsail-network/manatee-wallet-sdk` |
| [app](app) | The wallet's web app, in English, Spanish, Brazilian Portuguese, French, and Simplified and Traditional Chinese, and the page a site's request opens (`/connect`) |
| [recovery](recovery) | The recovery tool: one HTML file that works from disk |
| [site](site) | The landing page, the developers page where each SDK call can be tried, the post-quantum page and the Terms of Use |

## Run it locally

We use Node 26 for development. You also need npm 11.10 or later, Rust with the `wasm32v1-none` target, the [Stellar CLI](https://developers.stellar.org/docs/tools/cli), and Docker. Start in the repository root.

```
# The contracts, and a local network with them on it (http://localhost:8121)
make -C contracts test
make -C contracts local

# Install dependencies
npm --prefix packages/core ci
npm --prefix packages/chain ci
npm --prefix packages/sdk ci
npm --prefix app ci
npm --prefix recovery ci
npm --prefix site ci

# The packages
npm --prefix packages/core test
npm --prefix packages/chain test
npm --prefix packages/chain run test:e2e
npm --prefix packages/sdk test

# The wallet, with a mock wallet behind the screens
npm --prefix app run dev

# The wallet for real, against the local network
VITE_WALLET=real VITE_NETWORK=local npm --prefix app run dev
```

With the real wallet, open `http://localhost:5173` in a browser whose password manager supports the WebAuthn PRF extension (iCloud Keychain or 1Password), create a wallet, and when it shows its Relay account address send it XLM from the local faucet:

```
contracts/scripts/local-network.sh fund G...
```

To use testnet instead of the local network, run `VITE_WALLET=real VITE_NETWORK=testnet npm --prefix app run dev` and fund the Relay account from `https://friendbot.stellar.org?addr=G...`. A wallet made this way keeps its passkey under `localhost` and opens only on that machine.

The recovery tool is built with `npm run build` in `recovery/`, which writes `dist/manatee-recovery.html` and its SHA-256. The build takes the wallet's own stylesheets, fonts and coin icons from `app/` and puts them inside the file, so the tool looks like the wallet and loads nothing. `npm run test:browser` there runs the file in Chrome against the local network and saves every screen, at phone and desktop width, to `dist/screenshots`.

The developers page talks to the testnet wallet. To try it against a wallet on this machine instead, build the site with `MANATEE_WALLET_URL=http://localhost:5173 npm run build` in `site/` and serve `site/dist`.

## Dependencies and CI

Each project's [`min-release-age=7`](https://docs.npmjs.com/cli/v11/using-npm/config/#min-release-age) setting tells npm to skip versions released in the last seven days when adding or updating dependencies. The root `.npmrc` covers commands run from there, such as `npx wrangler`. `npm ci` uses the versions already in the lockfile and can skip the age check.

[Dependabot](.github/dependabot.yml) checks all six npm projects every Tuesday at 09:00 Taipei time. It groups routine version updates into one pull request after the same seven-day wait.

[GitHub Actions](.github/workflows/ci.yml) verifies [npm registry signatures](https://docs.npmjs.com/verifying-registry-signatures/), runs unit tests, builds the SDK, recovery tool, site and both wallets, and tests the mock wallet in Chrome. It also builds the contracts to Wasm and runs their integration tests in an in-memory ledger. Tests that need a running Stellar network stay separate.

## Deploy the contracts

The contracts have no administrator. The account that deploys them only pays: it gets no power over them. Use a separate account for each network, and keep the mainnet one offline.

**1. Add the paying account to the Stellar CLI, once.** From a 24-word recovery phrase, kept in the macOS Keychain:

```
stellar keys add manatee-testnet --secure-store
stellar keys address manatee-testnet
```

The first command asks for the words; they do not end up in your shell history. If the phrase's account is not the first one, add `--hd-path <n>`. For mainnet, a Ledger is better: `stellar keys add manatee-mainnet --ledger`.

**2. Deploy.** From a clean checkout (the script refuses uncommitted changes under `contracts/`):

```
cd contracts
scripts/deploy.sh testnet --source manatee-testnet
```

It builds the contracts and shows where each one will be and whether it is already there. You type the network's name to confirm. Then it:

- funds a new testnet account from the faucet;
- deploys what is missing and reads every contract's code back;
- writes `contracts/deployments/testnet.json`;
- extends every contract's lifetime as far as the network allows.

On testnet it takes a few minutes and costs only test XLM. On mainnet it costs about 150 XLM at the rent of December 2026.

**3. Point the wallet at the new addresses**, if they changed: the table in `packages/chain/src/networks.ts`, which both the app and the recovery tool read, and section 12 of `spec/formats.md`. The table takes the P-256 passkey verifier from `P256_VERIFIER` in `packages/core/src/constants.ts`. A test in `packages/chain` compares both networks with `contracts/deployments/`.

**After a testnet reset**, run step 2 again with the same account. The addresses depend only on the account and a fixed salt per contract, so everything comes back at the same addresses and step 3 is not needed. **To deploy new contract code**, add `--generation 2` (then 3, and so on): new code gets new addresses, and step 3 is needed.

**Keep them alive.** Nothing extends the contracts' lifetimes by itself, and every wallet stops working once the shared code is archived. Check every day, and extend every month or two, with any funded account:

```
scripts/renew.sh testnet --check --days 60
scripts/renew.sh testnet --source manatee-testnet
```

`contracts/README.md` has the details, including what keeping them alive costs.

## Build for hosting

Each site is static assets on its own Cloudflare Worker, with no `workers.dev` address; the custom domain is added in the dashboard. The wallets' passkeys are bound to their domain, so each works only when served from there. A production wallet build must name its wallet and network: a plain `npm run build` fails on purpose.

**Testnet wallet.** Worker `manatee-wallet-testnet`, custom domain `testnet.manateewallet.com`, deployed on every push to `main`.

```
bash app/scripts/build-for-cloudflare.sh testnet
npx wrangler deploy --config app/wrangler.testnet.jsonc
```

**Mainnet wallet.** Worker `manatee-wallet-mainnet`, custom domain `app.manateewallet.com`. It deploys from the `prod` branch only: a release is `git push origin main:prod`, a fast-forward of `main`.

```
bash app/scripts/build-for-cloudflare.sh mainnet
npx wrangler deploy --config app/wrangler.mainnet.jsonc
```

The wallet script installs, runs the unit tests and builds into `app/dist`, with its `_headers` and `_redirects`.

**Landing page and developers page.** Worker `manatee-wallet-site`, custom domain `manateewallet.com` (and `www.manateewallet.com` if wanted), deployed on every push to `main`.

```
bash site/scripts/build-for-cloudflare.sh
npx wrangler deploy --config site/wrangler.jsonc
```

The site script installs the site's build tools, runs its tests and builds into `site/dist`. The developers page bundles the SDK from `packages/sdk`, and the base stylesheet, fonts and most icons are the wallet's, from `app/`, so the build needs the whole repository, not `site/` alone. A missing path gets `404.html` with status 404.

**Recovery tool.** Worker `manatee-wallet-recovery`, custom domain `recovery.manateewallet.com`. It deploys from the `recovery` branch only, so it changes only when released on purpose: a release is `git push origin main:recovery`, a fast-forward of `main`.

```
bash recovery/scripts/build-for-cloudflare.sh
npx wrangler deploy --config recovery/wrangler.jsonc
```

The script installs, runs the unit tests and builds the one file, then serves it from `recovery/dist/site` as `index.html` and as `manatee-recovery.html`, with its SHA-256 and `recovery/_headers`. The page carries its own Content-Security-Policy; the header adds `frame-ancestors 'none'`, which only a header can.

**SDK.** Published to npm by hand: `npm run release` in `packages/sdk`, which type-checks, tests and builds it, then publishes. Not a bare `npm publish`: the package's `.npmrc` turns install and publish scripts off, so nothing would build it first. The developers page does not wait for a release: it is built from the SDK's source.

## License

[MIT](LICENSE)

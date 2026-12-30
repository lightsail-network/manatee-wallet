# Development

How to run, test and release what is in this repository. Each part has its own notes: [contracts](contracts/README.md), [app](app/README.md), [recovery](recovery/README.md), [site](site/README.md), [packages/sdk](packages/sdk/README.md).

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

[app/README.md](app/README.md) says how to fund a wallet made this way and how to use testnet instead. The recovery tool and the website are built and tested from their own directories: [recovery/README.md](recovery/README.md), [site/README.md](site/README.md).

## Dependencies and CI

Each project's [`min-release-age=7`](https://docs.npmjs.com/cli/v11/using-npm/config/#min-release-age) setting tells npm to skip versions released in the last seven days when adding or updating dependencies. The root `.npmrc` covers commands run from there, such as `npx wrangler`. `npm ci` uses the versions already in the lockfile and can skip the age check.

[Dependabot](.github/dependabot.yml) checks all six npm projects every Tuesday at 09:00 Taipei time. It groups routine version updates into one pull request after the same seven-day wait.

[GitHub Actions](.github/workflows/ci.yml) verifies [npm registry signatures](https://docs.npmjs.com/verifying-registry-signatures/), runs unit tests, builds the SDK, recovery tool, site and both wallets, and tests the mock wallet in Chrome. It also builds the contracts to Wasm and runs their integration tests in an in-memory ledger. Tests that need a running Stellar network stay separate.

## Releases

Each site is static assets on its own Cloudflare Worker. The build and deploy commands are in each part's notes.

| What | Where | Released by |
|---|---|---|
| Testnet wallet | `testnet.manateewallet.com` | every push to `main` |
| Website | `manateewallet.com` | every push to `main` |
| Mainnet wallet | `app.manateewallet.com` | `git push origin main:prod`, a fast-forward of `main` |
| Recovery tool | `recovery.manateewallet.com` | `git push origin main:recovery`, a fast-forward of `main` |
| SDK | npm | `npm run release` in `packages/sdk` |
| Contracts | mainnet and testnet | `contracts/scripts/deploy.sh`, see [contracts/README.md](contracts/README.md) |

**SDK.** Published to npm by hand: `npm run release` in `packages/sdk`, which type-checks, tests and builds it, then publishes. Not a bare `npm publish`: the package's `.npmrc` turns install and publish scripts off, so nothing would build it first. The developers page does not wait for a release: it is built from the SDK's source.

### Checking a release

On every push to `prod` or `recovery`, [GitHub Actions](.github/workflows/attest.yml) builds the mainnet wallet or the recovery tool a second time, apart from the build Cloudflare deploys, and signs the SHA-256 of every file as a [GitHub attestation](https://docs.github.com/en/actions/concepts/security/artifact-attestations). The build is reproducible, so the live site must match the signed list. The testnet wallet and the website are not signed. Right after a release, the signature can come a few minutes later than the site, or the other way round.

To check a live site against the signed list, with `curl`, `jq` and the [GitHub CLI](https://cli.github.com), which must be logged in, to any GitHub account:

```
scripts/verify-live.sh mainnet
scripts/verify-live.sh recovery
```

To check it against a build of your own instead, with Node 26 and no GitHub account:

```
git fetch origin

git switch --detach origin/prod
bash app/scripts/build-for-cloudflare.sh mainnet
scripts/verify-live.sh mainnet --dist app/dist

git switch --detach origin/recovery
bash recovery/scripts/build-for-cloudflare.sh
scripts/verify-live.sh recovery --dist recovery/dist/site
```

To check a single file, here the wallet's page:

```
curl -sS -o index.html https://app.manateewallet.com/
gh attestation verify index.html --repo lightsail-network/manatee-wallet \
  --signer-workflow lightsail-network/manatee-wallet/.github/workflows/attest.yml \
  --source-ref refs/heads/prod
```

For a file of the recovery tool, the last line is `--source-ref refs/heads/recovery`.

The [nightly run](.github/workflows/nightly.yml) makes the first check for both sites and reports a mismatch to Slack.

A check shows what the site served to you at that moment. It cannot stop a changed file from running, and it does not cover `_headers` and `_redirects`, which Cloudflare reads and does not serve.

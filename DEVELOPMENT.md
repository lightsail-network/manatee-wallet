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

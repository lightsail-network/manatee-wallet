# The website

The landing page, the developers page where each SDK call can be tried, the post-quantum page and the Terms of Use.

## Build and test

Install the packages first, as [DEVELOPMENT.md](../DEVELOPMENT.md#run-it-locally) shows. Then, in `site/`:

```
npm test
npm run build   # writes dist/
```

The developers page bundles the SDK from `packages/sdk`, and the base stylesheet, fonts and most icons are the wallet's, from `app/`, so the build needs the whole repository, not `site/` alone.

The developers page talks to the testnet wallet. To try it against a wallet on this machine instead, build with `MANATEE_WALLET_URL=http://localhost:5173 npm run build` and serve `dist`.

## Build for hosting

Worker `manatee-wallet-site`, custom domain `manateewallet.com` (and `www.manateewallet.com` if wanted), deployed on every push to `main`.

```
bash site/scripts/build-for-cloudflare.sh
npx wrangler deploy --config site/wrangler.jsonc
```

Both commands run from the repository root. The script installs the site's build tools, runs its tests and builds into `site/dist`. A missing path gets `404.html` with status 404.

# The recovery tool

One HTML file that works from disk. With the 24-word recovery code alone, and without the wallet's website, it moves a wallet's assets to another Stellar wallet or adds a passkey on a new device.

## Build and test

Install the packages first, as [DEVELOPMENT.md](../DEVELOPMENT.md#run-it-locally) shows. Then, in `recovery/`:

```
npm run build          # writes dist/manatee-recovery.html and its SHA-256
npm test               # unit tests
npm run test:browser   # the file in Chrome against the local network
```

The build takes the wallet's own stylesheets, fonts and coin icons from `app/` and puts them inside the file, so the tool looks like the wallet and loads nothing.

`npm run test:browser` needs the local network running (`make -C ../contracts local`). It saves every screen, at phone and desktop width, to `dist/screenshots`.

## Build for hosting

Worker `manatee-wallet-recovery`, custom domain `recovery.manateewallet.com`. It deploys from the `recovery` branch only, so it changes only when released on purpose: a release is `git push origin main:recovery`, a fast-forward of `main`.

```
bash recovery/scripts/build-for-cloudflare.sh
npx wrangler deploy --config recovery/wrangler.jsonc
```

Both commands run from the repository root. The script installs, runs the unit tests and builds the one file, then serves it from `recovery/dist/site` as `index.html` and as `manatee-recovery.html`, with its SHA-256 and `recovery/_headers`. The page carries its own Content-Security-Policy; the header adds `frame-ancestors 'none'`, which only a header can.

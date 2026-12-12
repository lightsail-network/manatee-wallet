#!/usr/bin/env bash
# Workers Builds: test and build the site into site/dist. The developers page
# bundles the SDK (from packages/sdk, which has no runtime dependencies) and
# @stellar/stellar-sdk, so the site's packages are installed first.
set -euo pipefail
cd "$(dirname "$0")/.."
node ../scripts/npm-ci.mjs site
npm test
npm run build

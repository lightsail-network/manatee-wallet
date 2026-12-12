#!/usr/bin/env bash
# Workers Builds: install, run the unit tests, and build the wallet for <testnet|mainnet> into app/dist.
set -euo pipefail
network="${1:?usage: build-for-cloudflare.sh <testnet|mainnet>}"
case "$network" in testnet | mainnet) ;; *) echo "unknown network: $network" >&2; exit 1 ;; esac
root="$(cd "$(dirname "$0")/../.." && pwd)"
node "$root/scripts/npm-ci.mjs" packages/core packages/chain app
for dir in packages/core packages/chain app; do (cd "$root/$dir" && npm test); done
# The commit the site is built from, shown in Settings: Workers Builds gives it; elsewhere, git.
export VITE_BUILD_COMMIT="${WORKERS_CI_COMMIT_SHA:-$(git -C "$root" rev-parse HEAD 2>/dev/null || true)}"
cd "$root/app" && npm run build:"$network"

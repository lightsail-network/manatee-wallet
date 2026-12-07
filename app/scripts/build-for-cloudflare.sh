#!/usr/bin/env bash
# Workers Builds: install, run the unit tests, and build the wallet for <testnet|mainnet> into app/dist.
set -euo pipefail
network="${1:?usage: build-for-cloudflare.sh <testnet|mainnet>}"
case "$network" in testnet | mainnet) ;; *) echo "unknown network: $network" >&2; exit 1 ;; esac
root="$(cd "$(dirname "$0")/../.." && pwd)"
for dir in packages/core packages/chain app; do (cd "$root/$dir" && npm ci && npm test); done
cd "$root/app" && npm run build:"$network"

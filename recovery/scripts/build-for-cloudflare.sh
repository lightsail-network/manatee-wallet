#!/usr/bin/env bash
# Workers Builds: install, run the unit tests, build the recovery tool, and lay
# out recovery/dist/site for recovery.manateewallet.com: the one file as
# index.html and under its own name, its SHA-256, and the headers.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
for dir in packages/core packages/chain recovery; do (cd "$root/$dir" && npm ci && npm test); done
cd "$root/recovery"
npm run build
site=dist/site
rm -rf "$site" && mkdir -p "$site"
cp dist/manatee-recovery.html "$site/index.html"
cp dist/manatee-recovery.html dist/manatee-recovery.html.sha256 "$site/"
cp _headers "$site/_headers"
# What is served is byte for byte the file that was built.
cmp "$site/index.html" dist/manatee-recovery.html
cat dist/manatee-recovery.html.sha256

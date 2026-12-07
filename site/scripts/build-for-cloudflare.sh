#!/usr/bin/env bash
# Workers Builds: test and build the landing page into site/dist. No npm dependencies to install.
set -euo pipefail
cd "$(dirname "$0")/.."
npm test
npm run build

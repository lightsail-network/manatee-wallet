#!/usr/bin/env bash
# Checks that a live site serves, byte for byte, the files that were built from this repository.
#   verify-live.sh <mainnet|recovery>               against the list GitHub Actions signed (.github/workflows/attest.yml)
#   verify-live.sh <mainnet|recovery> --dist <dir>  against a build you made yourself
# Needs curl, shasum and jq; without --dist also gh, logged in to any GitHub account.
set -euo pipefail

repo=lightsail-network/manatee-wallet
usage="usage: verify-live.sh <mainnet|recovery> [--dist <dir>]"

case "${1:-}" in
  mainnet) site=https://app.manateewallet.com branch=prod ;;
  recovery) site=https://recovery.manateewallet.com branch=recovery ;;
  *) echo "$usage" >&2; exit 2 ;;
esac
if [ $# -ne 1 ] && { [ $# -ne 3 ] || [ "$2" != --dist ]; }; then echo "$usage" >&2; exit 2; fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

fetch() { curl -sS --fail --connect-timeout 10 --max-time 60 -o "$2" "$site$1"; }

# Compares the site with a list of "<sha256>  <name>" lines; succeeds only when every file matches.
compare() {
  local expected name path actual total=0 matched=0
  while read -r expected name; do
    case "$name" in
      # Cloudflare reads these two and does not serve them.
      _headers | _redirects) echo "skipped: $name (settings for Cloudflare, not served)"; continue ;;
      # Cloudflare serves pages without "index.html" and ".html".
      index.html | */index.html) path="/${name%index.html}" ;;
      *.html) path="/${name%.html}" ;;
      *) path="/$name" ;;
    esac
    total=$((total + 1))
    if ! fetch "$path" "$tmp/file"; then
      echo "NOT DOWNLOADED: $name ($site$path)"
      continue
    fi
    actual="$(shasum -a 256 < "$tmp/file" | cut -d ' ' -f 1)"
    if [ "$actual" = "$expected" ]; then
      matched=$((matched + 1))
    else
      echo "DIFFERENT: $name ($site$path)"
    fi
  done < "$1"
  echo "$site: $matched of $total files match"
  [ "$total" -gt 0 ] && [ "$matched" -eq "$total" ]
}

if [ $# -eq 3 ]; then
  (cd "$3" && find . -type f -exec shasum -a 256 {} +) | sed 's|  \./|  |' | LC_ALL=C sort -k 2 > "$tmp/list"
  compare "$tmp/list"
  exit
fi

fetch / "$tmp/index.html" || { echo "$site could not be downloaded." >&2; exit 1; }
if ! gh attestation verify "$tmp/index.html" --repo "$repo" --signer-workflow "$repo/.github/workflows/attest.yml" \
  --source-ref "refs/heads/$branch" --format json > "$tmp/verified.json"; then
  echo "No attestation could be verified for the page $site serves; what gh said is above." >&2
  exit 1
fi

# One line per signed build: its commit and its files. The site has to match one of them in full.
jq -c '[.[].verificationResult | {
    commit: .signature.certificate.sourceRepositoryDigest,
    files: [.statement.subject[] | "\(.digest.sha256)  \(.name)"]
  }] | unique | .[]' "$tmp/verified.json" > "$tmp/builds"
while read -r build; do
  jq -r '.files[]' <<< "$build" > "$tmp/list"
  echo "Signed build of commit $(jq -r .commit <<< "$build")"
  if compare "$tmp/list"; then exit 0; fi
done < "$tmp/builds"
exit 1

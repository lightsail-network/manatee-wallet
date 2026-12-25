#!/usr/bin/env bash
# What to tell people when the nightly check of the contracts' lifetimes fails:
# reads what contracts/scripts/renew.sh <network> --check printed and says in
# one message what is wrong and what to run.
#
#   .github/scripts/lifetimes-report.sh <network> <file with the check's output>
set -euo pipefail

NETWORK="$1"
OUTPUT="$2"
DAYS="${DAYS:-30}"

if grep -q "The network has no" "$OUTPUT"; then
  if [ "$NETWORK" = testnet ]; then
    WHAT="The wallet's contracts are not on testnet. It looks as if testnet was reset: the testnet wallet does not work until they are deployed again. From contracts/, with the same account as before, so the addresses stay the same: scripts/deploy.sh testnet --source <identity>. Then check that the assets and the swap service the testnet wallet lists are back too."
  else
    WHAT="A contract the wallet needs is not on $NETWORK."
  fi
elif grep -q "archived" "$OUTPUT"; then
  WHAT="A contract the wallet needs is archived on $NETWORK: what depends on it has stopped working. Restore and extend it from contracts/: scripts/renew.sh $NETWORK --source <identity>."
elif grep -q "fewer than" "$OUTPUT"; then
  WHAT="A contract the wallet needs has fewer than $DAYS days left on $NETWORK. Extend them from contracts/: scripts/renew.sh $NETWORK --source <identity>."
else
  WHAT="The contracts' lifetimes on $NETWORK could not be read. If this repeats, the RPC server is down or the check is broken."
fi

echo "$WHAT"
# The lines that say which: the shortest lifetimes first, and anything that is not a row of the table.
# In a code block, so the columns line up where the message is read.
echo '```'
{
  grep -E "archived|The network has no|Could not read" "$OUTPUT" || true
  grep -E " days " "$OUTPUT" | sort -t' ' -k1,1 | awk '{ for (i = 1; i <= NF; i++) if ($i == "days") print $(i - 1), $0 }' | sort -n | head -3 | cut -d' ' -f2-
} | sed 's/^ *//' | cut -c1-160 | awk '!seen[$0]++' | head -8
echo '```'

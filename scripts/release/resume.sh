#!/bin/bash
# Goes on with the newest release run on main, when it ended only because Apple had not answered, and now has.
# Needs GH_TOKEN (may run a workflow again), GH_REPO and the three APPLE_API_ values of ask-apple.mjs.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
# Only the newest run: an older one that is still waiting has been overtaken.
RUN=$(gh run list --workflow release.yml --branch main --limit 1 --json databaseId,attempt,status,conclusion,createdAt --jq '.[0] // empty')
[[ -n $RUN ]] || { echo "No run yet"; exit 0; }
read -r ID ATTEMPT STATUS CONCLUSION AGE < <(jq -r '[.databaseId, .attempt, .status, (.conclusion | if . == "" then "-" else . end), (now - (.createdAt | fromdateiso8601) | floor)] | @tsv' <<< "$RUN")
[[ $STATUS == completed && $CONCLUSION == failure ]] || { echo "The newest run is $STATUS ($CONCLUSION): nothing to ask"; exit 0; }
WAITS=$(gh api "repos/$GH_REPO/actions/runs/$ID/artifacts?name=waiting-$ATTEMPT" --jq .total_count)
[[ $WAITS -gt 0 ]] || { echo "Run $ID did not fail because of waiting for Apple: somebody has to look"; exit 0; }
W=$(mktemp -d); trap 'rm -rf "$W"' EXIT
gh run download "$ID" --name "waiting-$ATTEMPT" --dir "$W"
rc=0; node "$HERE/ask-apple.mjs" "$W" || rc=$?
if [[ $rc == 75 ]]; then
  [[ $AGE -lt 604800 ]] || { echo "::error::Apple has not answered for run $ID in a week"; exit 1; }
  echo "Run $ID goes on waiting"; exit 0
fi
[[ $rc == 0 || $rc == 65 ]] || { echo "::error::Apple could not be asked about run $ID"; exit 1; }
# A yes goes on to the release. After a no the run shows Apple's log, and waits no more.
gh run rerun "$ID" --failed

#!/bin/bash
# The number of the version that release.yml makes, as "version=20270101.1": the day (UTC) and the next number of that day.
set -euo pipefail
DAY=$(date -u +%Y%m%d)
# A dry run takes a number far from the releases of the day, so the two are never mixed up.
if [[ $GITHUB_REF != refs/heads/main ]]; then echo "version=$DAY.$((1000 + RUN))"; exit 0; fi
TAGS=$(gh api --paginate "repos/$GH_REPO/git/matching-refs/tags/v$DAY." --jq '.[].ref')
LAST=$(sed 's/.*\.//' <<< "$TAGS" | sort -n | tail -1)
echo "version=$DAY.$((${LAST:-0} + 1))"

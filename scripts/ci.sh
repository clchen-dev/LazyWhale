#!/bin/bash
# What GitHub runs for "/ci" on a pull request, before it is merged (.github/workflows/checks.yml), on Linux, where
# more jobs may run at once than on its Macs: typecheck, page build, and the tests in four parts at the same time.
# The tests below need a Mac (its tmux, processes, Keychain or sandbox) or a real pull request (follow): run them with
# scripts/test.sh on your own.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
MAC_ONLY='accountroute|blank|executors|follow|jiravia|ownership|sentonce|stopnow|straytmux|talkexport|termcopy|voicedict'

# Some tests make commits.
export GIT_AUTHOR_NAME=ci GIT_AUTHOR_EMAIL=ci@example.com GIT_COMMITTER_NAME=ci GIT_COMMITTER_EMAIL=ci@example.com
(cd app && npm run typecheck && npm run build) || exit 1

out=$(mktemp -d); tests=(); parts=()
for f in app/server/test/*.mts; do t=$(basename "$f" .mts); [[ $t =~ ^($MAC_ONLY)$ ]] || tests+=("$t"); done
for i in 0 1 2 3; do
  part=(); for ((k = i; k < ${#tests[@]}; k += 4)); do part+=("${tests[k]}"); done
  scripts/test.sh "${part[@]}" > "$out/$i" 2>&1 & parts+=($!)
done
bad=0; for p in "${parts[@]}"; do wait "$p" || bad=1; done
cat "$out"/*; rm -rf "$out"
echo; [ $bad -eq 0 ] && echo "all ${#tests[@]} passed" || echo "some tests failed: look for FAIL above"
exit $bad

#!/bin/bash
# Runs the tests in app/server/test, each on its own throwaway data folder, memory folder and tmux socket, with the
# environment its file header asks for. Never touches the real data: see AGENTS.md, "Tests".
#
#   scripts/test.sh              every test
#   scripts/test.sh gate slots   only these
#
# A test that needs more than the common environment gets it in the `case` below; a new test with such needs is added
# there, or it fails here with its own "run with …" message.
cd "$(dirname "$0")/.." || exit 1
tests=("$@")
if [ ${#tests[@]} -eq 0 ]; then for f in app/server/test/*.mts; do tests+=("$(basename "$f" .mts)"); done; fi
pass=0; failed=()
for t in "${tests[@]}"; do
  T=$(mktemp -d); mkdir "$T/data" "$T/memory" "$T/bin"
  sock="lazywhale-test-$t-$$"
  conf='{"me":{"slackUserId":"U0ME"},"signals":{"notify":false}}'
  claude=/usr/bin/false
  extra=()
  case "$t" in
    ask) conf='{"workspace":{"repo":"/nonexistent/repo"},"signals":{"notify":false,"context":false}}'; extra=(LAZYWHALE_RUNNING=0);;
    ownership) conf='{"signals":{"notify":false},"workspace":{"repo":"/nonexistent/repo","taskRoot":"'$T'/tasks"}}'; extra=(LAZYWHALE_RUNNING=0);;
    blank) conf='{"signals":{"notify":false},"update":{"enabled":false}}'; claude="$T/bin/fake-claude";;
    accountroute) conf='{"signals":{"notify":false},"workspace":{"repo":"/nonexistent/repo","taskRoot":"'$T'/tasks"}}'; claude="$T/bin/fake-claude";;
    accounts|claudejson|llmlog) claude="$T/bin/fake-claude";;
    apps) conf='{"signals":{"notify":false,"slack":false}}';;
    watch) conf='{"me":{"slackUserId":"U0ME","name":"Me Person","jiraAccountId":"me-1"},"signals":{"notify":false,"threadSummary":false,"inbox":false}}';;
    gate) extra=(LAZYWHALE_PORT=8860);;
    gateharden) conf='{"me":{"slackUserId":"U0ME"},"signals":{"notify":false},"gate":{"forceHeld":["devstack"]}}'; extra=(LAZYWHALE_PORT=8860);;
    dailystatus) conf='{"signals":{"notify":false},"status":{"repoAliases":{"web-platform":"fp"},"areas":[{"id":"prod","label":"Production issues","projects":["INC","OPS"]},{"id":"app","label":"App","projects":["APP"]},{"id":"qa","label":"QA","projects":["QA"]}]}}';;
    cron) extra=(LAZYWHALE_RUNNING=0);;
    executors|codex) conf='{"signals":{"notify":false},"update":{"enabled":false}}';;
    sleepers) conf='{"me":{"short":"Sam","slackUserId":"U0ME"},"signals":{"notify":false}}';;
  esac
  echo "$conf" > "$T/config.json"
  # No test may run longer than four minutes.
  out=$(env -u CLAUDE_CONFIG_DIR -u ANTHROPIC_CONFIG_DIR LAZYWHALE_DATA="$T/data" LAZYWHALE_MEMORY="$T/memory" LAZYWHALE_TMUX="$sock" LAZYWHALE_CONFIG="$T/config.json" LAZYWHALE_CLAUDE="$claude" "${extra[@]}" \
    perl -e 'alarm 240; exec @ARGV' node app/node_modules/tsx/dist/cli.mjs "app/server/test/$t.mts" 2>&1)
  code=$?
  tmux -L "$sock" kill-server 2>/dev/null
  rm -rf "$T"
  if [ $code -eq 0 ]; then pass=$((pass + 1)); echo "ok    $t"
  else failed+=("$t"); echo "FAIL  $t (exit $code)"; echo "$out" | grep -v '^    at ' | tail -25 | sed 's/^/      /'; fi
done
echo
echo "passed $pass, failed ${#failed[@]}${failed[*]:+: ${failed[*]}}"
[ ${#failed[@]} -eq 0 ]

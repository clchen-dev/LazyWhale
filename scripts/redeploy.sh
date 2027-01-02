#!/bin/zsh
# Puts this checkout's working tree live, safely (committed or not): typecheck, build the page beside the live one,
# restart, then check that LazyWhale really serves (the API, the page, the snapshot). If it does not within 60 s, the last
# tree that came up (git ref refs/lazywhale/last-good) is put back, rebuilt and restarted, and the failed work is kept in a
# stash. For whoever develops LazyWhale on the checkout that serves their own page; an ordinary install updates from the
# page instead (scripts/update.sh). Claude sessions live in tmux and keep running through it.
#   scripts/redeploy.sh          deploy the working tree
#   scripts/redeploy.sh --check  only check the running server
set -eu
ROOT=${0:A:h:h}
cd $ROOT
PORT=${LAZYWHALE_PORT:-8860}
BASE=http://127.0.0.1:$PORT
DATA=${LAZYWHALE_DATA:-$HOME/.local/state/lazywhale}
LOG=$DATA/dev.log
REF=refs/lazywhale/last-good
CFG=${LAZYWHALE_HOME:-$HOME/.config/lazywhale}/lazywhale.json
[[ -f $CFG ]] || CFG=$ROOT/lazywhale.config.json
[[ -f $CFG || ! -f $ROOT/moss.config.json ]] || CFG=$ROOT/moss.config.json   # its older name
LABEL=$(node -e 'try { const c = require(process.argv[1]); console.log((c.service && c.service.label) || "local.lazywhale"); } catch { console.log("local.lazywhale"); }' $CFG)

healthy() {
  for _ in {1..60}; do
    if curl -sf -m3 -o /dev/null $BASE/api/version && curl -sf -m3 $BASE/ | grep -q 'id="root"' \
      && curl -sf -m15 -o /dev/null $BASE/api/snapshot; then return 0; fi
    sleep 1
  done
  return 1
}

restart() {
  if launchctl print gui/$UID/$LABEL >/dev/null 2>&1; then
    launchctl kickstart -k gui/$UID/$LABEL
  else
    # Not a launchd service: stop whatever listens on the port (only that), then start it the way launchd would.
    for p in $(lsof -nP -tiTCP:$PORT -sTCP:LISTEN 2>/dev/null); do kill $p 2>/dev/null; done
    for _ in {1..20}; do lsof -nP -tiTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1 || break; sleep 0.5; done
    for p in $(lsof -nP -tiTCP:$PORT -sTCP:LISTEN 2>/dev/null); do kill -9 $p 2>/dev/null; done
    NODE_ENV=production nohup node $ROOT/app/node_modules/tsx/dist/cli.mjs $ROOT/app/server/src/index.ts >> $LOG 2>&1 &
    disown
  fi
}

# The whole working tree (tracked + untracked, minus ignored) as a commit, without touching the index or HEAD.
snapshot() {
  local idx=$(mktemp) tree
  cp $(git rev-parse --git-path index) $idx
  GIT_INDEX_FILE=$idx git add -A
  tree=$(GIT_INDEX_FILE=$idx git write-tree)
  rm -f $idx
  git commit-tree $tree -p HEAD -m "lazywhale last good $(date '+%F %T')"
}

if [[ ${1:-} == --check ]]; then
  healthy && { echo "LazyWhale is serving at $BASE"; exit 0; }
  echo "LazyWhale is NOT serving at $BASE; last log lines:"; tail -n 30 $LOG; exit 1
fi

echo "== typecheck"; npm run -s typecheck --prefix app || { echo "Typecheck failed: nothing was restarted."; exit 1; }
echo "== build"; scripts/build-page.sh || { echo "Build failed: nothing was restarted, the live page is unchanged."; exit 1; }
echo "== restart"; restart
if healthy; then
  git update-ref $REF $(snapshot)
  echo "OK: LazyWhale is serving the new version at $BASE"
  exit 0
fi

echo "!! The new version did not come up within 60 s. Last log lines:"
tail -n 40 $LOG
GOOD=$(git rev-parse -q --verify $REF || git rev-parse -q --verify refs/moss/last-good || true)   # the second: its older name
if [[ -z $GOOD ]]; then echo "No last good version recorded yet, so nothing to go back to. Fix forward."; exit 1; fi
STAMP=$(date +%Y%m%d-%H%M%S)
STASHED=no
if [[ -n $(git status --porcelain) ]]; then git stash push -u -q -m "redeploy failed $STAMP" && STASHED=yes; fi
git read-tree --reset -u $GOOD^{tree}   # working tree = the last good one; HEAD and the branch stay where they were
echo "== going back to ${GOOD:0:10}"
scripts/build-page.sh && restart
if healthy; then echo "Back: LazyWhale serves the last good version again."; else echo "!! Even the last good version did not come up: check $LOG"; fi
cat <<EOT
The working tree now holds the last good version (shown as staged changes against HEAD $(git rev-parse --short HEAD)).
To get the failed work back:  git read-tree --reset -u HEAD$( [[ $STASHED == yes ]] && echo " && git stash pop  (stash: redeploy failed $STAMP)" )
EOT
exit 1

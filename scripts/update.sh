#!/bin/zsh
# Restarts the LazyWhale server after an update pulled new code, and goes back to the old commit when the new one does
# not answer. Started by the server itself (app/server/src/update.ts); Claude sessions live in tmux and keep running.
#   scripts/update.sh <old-sha> <server-pid> <port> <log>
set -u
ROOT=${0:A:h:h}
OLD=$1; PID=$2; PORT=$3; LOG=$4
cd $ROOT
say() { print -r -- "$(date '+%F %T') update: $*" >> $LOG }
# Your settings: the config home's lazywhale.json, else an older install's lazywhale.config.json (docs/CONFIG.md).
CFG=${LAZYWHALE_HOME:-$HOME/.config/lazywhale}/lazywhale.json
[[ -f $CFG ]] || CFG=$ROOT/lazywhale.config.json
[[ -f $CFG || ! -f $ROOT/moss.config.json ]] || CFG=$ROOT/moss.config.json   # its older name
LABEL=$(node -e 'try { const c = require(process.argv[1]); console.log((c.service && c.service.label) || "local.lazywhale"); } catch { console.log("local.lazywhale"); }' $CFG)

# The server answers on its port within 90 s, runs the commit it should ($1) and serves the page, or it didn't come up.
up() {
  for i in {1..90}; do
    curl -sf -m 2 http://127.0.0.1:$PORT/api/version | grep -q "\"commit\":\"$1\"" && curl -sf -m 2 -o /dev/null http://127.0.0.1:$PORT/api/snapshot && curl -sf -m 3 http://127.0.0.1:$PORT/ | grep -q 'id="root"' && return 0
    sleep 1
  done
  return 1
}

restart() {
  if launchctl print gui/$UID/$LABEL >/dev/null 2>&1; then
    launchctl kickstart -k gui/$UID/$LABEL
  else
    # Not a launchd service: stop whatever listens on the port (the old server), then start it the way launchd would.
    for p in $PID $(lsof -nP -tiTCP:$PORT -sTCP:LISTEN 2>/dev/null); do kill $p 2>/dev/null; done
    for i in {1..20}; do lsof -nP -tiTCP:$PORT -sTCP:LISTEN >/dev/null 2>&1 || break; sleep 0.5; done
    for p in $(lsof -nP -tiTCP:$PORT -sTCP:LISTEN 2>/dev/null); do kill -9 $p 2>/dev/null; done
    NODE_ENV=production nohup node $ROOT/app/node_modules/tsx/dist/cli.mjs $ROOT/app/server/src/index.ts >> $LOG 2>&1 &
    disown
  fi
}

NEW=$(git rev-parse HEAD)
say "restarting on ${NEW[1,7]} (was ${OLD[1,7]})"
restart
if up $NEW; then say "up on ${NEW[1,7]}"; exit 0; fi

say "${NEW[1,7]} did not come up: going back to ${OLD[1,7]}"
git diff --quiet $OLD $NEW -- app/package-lock.json; LOCK=$?
git reset --hard $OLD >> $LOG 2>&1
# When the new one changed the database's tables, the old one puts the copy from before back (core/migrations.ts).
: > ${LOG:h}/update-undone
# --include=dev: started by the server, this runs under NODE_ENV=production, which would remove tsx and the build tools.
[[ $LOCK -ne 0 ]] && npm install --prefix app --include=dev --ignore-scripts --no-audit --no-fund >> $LOG 2>&1 && npm run --prefix app -s postinstall >> $LOG 2>&1
# Beside the live page and swapped in: if even this build fails, the page the new commit built stays.
scripts/build-page.sh >> $LOG 2>&1
PID=0
restart
if up $OLD; then say "back up on ${OLD[1,7]}"; else say "still down after going back: start it by hand (cd app && npm run start)"; fi

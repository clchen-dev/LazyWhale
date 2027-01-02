#!/bin/bash
# The stable LazyWhale (port 8860): its own copy of the program, so work in this folder never reaches it by itself.
#   scripts/stable.sh update | start | stop | status | logs
# update: typecheck and build here, copy, restart; the copy before it is kept in lazywhale-app.previous.
# launchd restarts it when it dies. It is not in LaunchAgents, so it does not start at login.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
APP=$HOME/.local/share/lazywhale-app
LABEL=local.lazywhale
PLIST=$HOME/.local/share/lazywhale-app.plist
LOG=$HOME/Library/Logs/lazywhale.log
stop() {
  launchctl bootout "gui/$UID/$LABEL" 2>/dev/null || return 0
  for _ in $(seq 50); do launchctl print "gui/$UID/$LABEL" >/dev/null 2>&1 || return 0; sleep .2; done
}
start() {
  launchctl print "gui/$UID/$LABEL" >/dev/null 2>&1 && { echo "already running"; return; }
  local node; node=$(command -v node)
  cat > "$PLIST" <<P
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$node</string><string>$APP/app/node_modules/tsx/dist/cli.mjs</string><string>$APP/app/server/src/index.ts</string></array>
  <key>WorkingDirectory</key><string>$APP</string>
  <key>EnvironmentVariables</key><dict><key>NODE_ENV</key><string>production</string><key>HOME</key><string>$HOME</string><key>LANG</key><string>en_US.UTF-8</string>
    <key>PATH</key><string>$(dirname "$node"):$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/share/lazywhale-tools/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>AbandonProcessGroup</key><true/><key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOG</string><key>StandardErrorPath</key><string>$LOG</string>
</dict></plist>
P
  launchctl bootstrap "gui/$UID" "$PLIST"
  for _ in $(seq 60); do curl -fs http://127.0.0.1:8860/api/version >/dev/null && { echo "running: http://localhost:8860"; return; }; sleep .5; done
  echo "it did not answer within 30 s; see $LOG"; return 1
}
case ${1:-status} in
  update)
    cd "$ROOT/app"; npm run -s typecheck; npm run -s build >/dev/null
    rm -rf "$APP.new"; cp -cR "$ROOT" "$APP.new"
    # A copy, not a checkout: without the Git history, and it says where it came from (app/server/src/feedback.ts).
    rm -rf "$APP.new/.git"; printf '%s\n' "$ROOT" > "$APP.new/SOURCE"
    # The open pages then say "starting the new version" (app/server/src/core/leaving.ts); the mark goes away with the old copy.
    rm -f "$APP.new/UPDATING"; [ ! -d "$APP" ] || touch "$APP/UPDATING"
    stop
    rm -rf "$APP.previous"; [ ! -d "$APP" ] || mv "$APP" "$APP.previous"; mv "$APP.new" "$APP"
    start ;;
  start) start ;;
  stop) stop; echo stopped ;;
  status) launchctl print "gui/$UID/$LABEL" 2>/dev/null | grep -E '^[[:space:]]*(state|pid) =' || echo "not running" ;;
  logs) tail -n 100 -f "$LOG" ;;
  *) echo "usage: $0 update|start|stop|status|logs"; exit 64 ;;
esac

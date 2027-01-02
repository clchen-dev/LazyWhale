#!/bin/zsh
# Runs the LazyWhale server 24/7 as a launchd agent (starts at login, restarts if it dies).
#   scripts/service.sh install | uninstall | start | stop | restart | status | logs
# stop / start: the server only; Claude sessions live in tmux and keep running.
set -eu
ROOT=${0:A:h:h}
# The newest nvm Node (24+), unless NODE is set.
NODE=${NODE:-$(ls -d $HOME/.nvm/versions/node/v*/bin/node 2>/dev/null | sort -V | tail -1)}
# The launchd label: service.label in your settings, else local.lazywhale.
# Your settings: the config home's lazywhale.json, else an older install's lazywhale.config.json (docs/CONFIG.md).
CFG=${LAZYWHALE_HOME:-$HOME/.config/lazywhale}/lazywhale.json
[[ -f $CFG ]] || CFG=$ROOT/lazywhale.config.json
[[ -f $CFG || ! -f $ROOT/moss.config.json ]] || CFG=$ROOT/moss.config.json   # its older name
LABEL=$($NODE -e 'try { const c = require(process.argv[1]); console.log((c.service && c.service.label) || "local.lazywhale"); } catch { console.log("local.lazywhale"); }' $CFG)
PLIST=$HOME/Library/LaunchAgents/$LABEL.plist
LOGDIR=$HOME/Library/Logs/lazywhale

# The desktop pet window runs in its own process (app/desktop/, started by LazyWhale): stop and uninstall end it too.
DATA=${LAZYWHALE_DATA:-$HOME/.local/state/lazywhale}
# Asks a process (or, with a minus, a group) to end and makes it after 3 s; fails when it is still there, so its file stays.
end_it() {
  local i
  kill -TERM -- $1 2>/dev/null || return 0
  for i in {1..30}; do kill -0 -- $1 2>/dev/null || return 0; sleep 0.1; done
  kill -KILL -- $1 2>/dev/null
  for i in {1..10}; do kill -0 -- $1 2>/dev/null || return 0; sleep 0.1; done
  echo "process ${1#-} did not end" >&2; return 1
}
stop_pet() {
  local f=$DATA/desktop-pet.pid pid
  [[ -f $f ]] || return 0
  pid=$(sed -E 's/.*"pid":([0-9]+).*/\1/; s/[^0-9]//g' $f)
  if [[ -n $pid ]] && ps -o command= -p $pid 2>/dev/null | grep -qF "$ROOT/app/desktop"; then end_it $pid || return 0; fi
  rm -f $f
}
# The same for what LazyWhale's plugins may leave running (app/packages/plugin-host/src/programs.ts), the pet's window among it:
# each in a process group of its own, and only while that process started when its file says.
stop_programs() {
  local f pid at
  for f in $DATA/plugins/*/programs/*.json(N); do
    pid=$(sed -nE 's/.*"pid":([0-9]+).*/\1/p' $f); at=$(sed -nE 's/.*"started":"([^"]*)".*/\1/p' $f)
    if [[ -n $pid && -n $at && "$(LC_ALL=C TZ=UTC ps -o lstart= -p $pid 2>/dev/null | sed 's/ *$//')" == $at ]]; then end_it -$pid || continue; fi
    rm -f $f
  done
}

# bootout returns before the old server is gone, and a bootstrap in that moment fails: wait for it.
unload() {
  launchctl bootout gui/$UID/$LABEL 2>/dev/null || return 0
  for i in {1..100}; do launchctl print gui/$UID/$LABEL >/dev/null 2>&1 || return 0; sleep 0.2; done
  echo "$LABEL did not stop within 20 s" >&2; return 1
}
load() {
  local out i
  [[ -f $PLIST ]] || { echo "not installed: run scripts/service.sh install" >&2; return 1; }
  for i in 1 2 3; do
    out=$(launchctl bootstrap gui/$UID $PLIST 2>&1) && return 0
    sleep 1
  done
  echo "launchd did not start $LABEL: $out" >&2; return 1
}
loaded() { launchctl print gui/$UID/$LABEL >/dev/null 2>&1 }

case ${1:-status} in
  install)
    mkdir -p $LOGDIR ${PLIST:h}
    [[ -d $ROOT/app/web/dist ]] || { echo "Build the web app first: cd app && npm run build"; exit 1; }
    # Folders of your own (docs/CONFIG.md) have to reach the server too, not only the scripts.
    own=
    for v in LAZYWHALE_HOME LAZYWHALE_DATA; do
      if [[ -n ${(P)v:-} ]]; then own+=$'\n    '"<key>$v</key><string>$(print -rn -- ${${(P)v}:a} | sed 's/&/\&amp;/g; s/</\&lt;/g; s/>/\&gt;/g')</string>"; fi
    done
    cat > $PLIST <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array>
    <string>$NODE</string><string>$ROOT/app/node_modules/tsx/dist/cli.mjs</string><string>$ROOT/app/server/src/index.ts</string>
  </array>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>EnvironmentVariables</key><dict>
    <key>NODE_ENV</key><string>production</string>
    <key>HOME</key><string>$HOME</string>
    <key>LANG</key><string>en_US.UTF-8</string>
    <key>PATH</key><string>${NODE:h}:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/share/lazywhale-tools/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>$own
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>AbandonProcessGroup</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOGDIR/server.log</string>
  <key>StandardErrorPath</key><string>$LOGDIR/server.log</string>
</dict></plist>
EOF
    unload
    load
    echo "Installed. http://localhost:${LAZYWHALE_PORT:-8860} — logs: $LOGDIR/server.log" ;;
  uninstall)
    unload
    stop_pet; stop_programs
    rm -f $PLIST; echo "Removed $LABEL" ;;
  stop) if loaded; then unload; echo stopped; else echo "not running"; fi; stop_pet; stop_programs ;;
  start) if loaded; then echo "already running"; else load; echo started; fi ;;
  restart) launchctl kickstart -k gui/$UID/$LABEL && echo restarted ;;
  status) launchctl print gui/$UID/$LABEL 2>/dev/null | grep -E '^\s*(state|pid|last exit code) =' || echo "not installed" ;;
  logs) tail -n 100 -f $LOGDIR/server.log ;;
  *) echo "usage: $0 install|uninstall|start|stop|restart|status|logs"; exit 64 ;;
esac

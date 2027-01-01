#!/bin/zsh
# Runs the LazyWhale server 24/7 as a launchd agent (starts at login, restarts if it dies).
#   scripts/service.sh install | uninstall | start | stop | restart | status | logs
# stop / start: the server only; Claude sessions live in tmux and keep running.
set -eu
ROOT=${0:A:h:h}
. $ROOT/scripts/find-node.sh
NODE=$(find_node)
[[ -n $NODE ]] || { echo 'Node 24 or newer is missing: run scripts/setup.sh'; exit 1; }
# The launchd label: service.label in your settings, else local.lazywhale.
# Your settings: the config home's lazywhale.json, else an older install's lazywhale.config.json (docs/CONFIG.md).
CFG=${LAZYWHALE_HOME:-$HOME/.config/lazywhale}/lazywhale.json
[[ -f $CFG ]] || CFG=$ROOT/lazywhale.config.json
[[ -f $CFG || ! -f $ROOT/moss.config.json ]] || CFG=$ROOT/moss.config.json   # its older name
LABEL=$($NODE -e 'try { const c = require(process.argv[1]); console.log((c.service && c.service.label) || "local.lazywhale"); } catch { console.log("local.lazywhale"); }' $CFG)
PLIST=$HOME/Library/LaunchAgents/$LABEL.plist
LOGDIR=$HOME/Library/Logs/lazywhale

# The desktop pet window runs in its own process (desktop/, started by LazyWhale): stop and uninstall end it too.
DATA=${LAZYWHALE_DATA:-$HOME/.local/state/lazywhale}
stop_pet() {
  local f=$DATA/desktop-pet.pid pid
  [[ -f $f ]] || return 0
  pid=$(sed -E 's/.*"pid":([0-9]+).*/\1/; s/[^0-9]//g' $f)
  [[ -n $pid ]] && ps -o command= -p $pid 2>/dev/null | grep -q "$ROOT/desktop" && kill $pid 2>/dev/null
  rm -f $f
}

case ${1:-status} in
  install)
    mkdir -p $LOGDIR ${PLIST:h}
    [[ -d $ROOT/app/web/dist ]] || { echo "Build the web app first: cd app && npm run build"; exit 1; }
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
    <key>PATH</key><string>${NODE:h}:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/share/lazywhale-tools/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>AbandonProcessGroup</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOGDIR/server.log</string>
  <key>StandardErrorPath</key><string>$LOGDIR/server.log</string>
</dict></plist>
EOF
    launchctl bootout gui/$UID/$LABEL 2>/dev/null || true
    launchctl bootstrap gui/$UID $PLIST
    for _ in {1..60}; do
      curl -fs -o /dev/null http://127.0.0.1:8860/api/version && { echo "Running: http://localhost:8860 (log: $LOGDIR/server.log)"; exit 0; }
      sleep 1
    done
    echo "LazyWhale did not answer within a minute. Its log: $LOGDIR/server.log"; exit 1 ;;
  uninstall)
    launchctl bootout gui/$UID/$LABEL 2>/dev/null || true
    stop_pet
    rm -f $PLIST; echo "Removed $LABEL" ;;
  stop) launchctl bootout gui/$UID/$LABEL 2>/dev/null && echo stopped || echo "not running"; stop_pet ;;
  start) launchctl bootstrap gui/$UID $PLIST 2>/dev/null; echo started ;;
  restart) launchctl kickstart -k gui/$UID/$LABEL && echo restarted ;;
  status) launchctl print gui/$UID/$LABEL 2>/dev/null | grep -E '^\s*(state|pid|last exit code) =' || echo "not installed" ;;
  logs) tail -n 100 -f $LOGDIR/server.log ;;
  *) echo "usage: $0 install|uninstall|start|stop|restart|status|logs"; exit 64 ;;
esac

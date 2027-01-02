#!/bin/bash
# A LazyWhale for trying the first setup: as on a new Mac, beside the one in use and apart from it.
#   scripts/test-copy.sh start | stop | status | reset
# It has its own home folder, data, memory, tmux server, Keychain and port (8870), so it finds no Claude Code and no sign-in of yours,
# and nothing done in it reaches your tasks. It reads no mail, Slack or GitHub and never touches Tailscale.
# start: two finished example tasks are in it, to see that setting up keeps them. reset: stop, and delete all of it.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
T=$HOME/.local/share/lazywhale-test-copy
PORT=8870 SOCK=lazywhale-test-copy
pid() { [ -f "$T/pid" ] && ps -o command= -p "$(cat "$T/pid")" 2>/dev/null | grep -q 'server/src/index.ts' && cat "$T/pid"; }
up() { (exec 3<>"/dev/tcp/127.0.0.1/$PORT") 2>/dev/null; }
stop() {
  local p; if p=$(pid); then kill "$p"; for _ in $(seq 50); do pid >/dev/null || break; sleep .2; done; fi
  tmux -L "$SOCK" kill-server 2>/dev/null || true; rm -f "$T/pid"
}
start() {
  if pid >/dev/null; then echo "already running: http://localhost:$PORT"; return; fi
  ! up || { echo "something else answers on port $PORT"; return 1; }
  local node c; node=$(command -v node)
  for c in {/opt/homebrew,/usr/local}/bin/{codex,opencode}; do
    [ ! -e "$c" ] || echo "note: $c is there, so the test copy finds it too. For a Mac without it: brew uninstall $(basename "$c")"
  done
  local new=1; [ ! -d "$T/data" ] || new=
  mkdir -p "$T"/{data,memory,tasks,home/.claude}; chmod 700 "$T"
  # Another home folder has no login Keychain: the API keys typed in here go to one of its own, deleted with the rest.
  local k=$T/home/keys.keychain-db
  [ -f "$k" ] || HOME="$T/home" security create-keychain -p test-copy "$k"
  HOME="$T/home" security unlock-keychain -p test-copy "$k"; HOME="$T/home" security set-keychain-settings "$k"
  [ -f "$T/config.json" ] || cat > "$T/config.json" <<J
{ "signals": { "notify": false, "github": false, "jira": false, "slack": false, "confluence": false, "gmail": false, "mygmail": false, "qqmail": false }, "update": { "enabled": false }, "workspace": { "taskRoot": "$T/tasks" } }
J
  # CLAUDE_CONFIG_DIR: Claude Code then keeps a sign-in of its own, so yours cannot be replaced from here.
  local e=(env -i PATH="$(dirname "$node"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" HOME="$T/home" USER="$USER" TMPDIR="${TMPDIR:-/tmp}"
    LANG=en_US.UTF-8 NODE_ENV=production CLAUDE_CONFIG_DIR="$T/home/.claude" LAZYWHALE_DATA="$T/data" LAZYWHALE_MEMORY="$T/memory"
    LAZYWHALE_CONFIG="$T/config.json" LAZYWHALE_HOME="$T/home/.config/lazywhale" LAZYWHALE_CLAUDE="$T/home/.local/bin/claude"
    LAZYWHALE_TMUX="$SOCK" LAZYWHALE_PORT="$PORT" LAZYWHALE_TAILSCALE=/nowhere/tailscale LAZYWHALE_KEYCHAIN="$k"
    LAZYWHALE_SYSTEM_LANG="$(defaults read -g AppleLanguages 2>/dev/null | sed -n '2s/[^A-Za-z-]//gp')")
  cd "$ROOT/app"
  if [ -n "$new" ]; then
    cat > "$T/seed.mts" <<J
const { db } = await import('$ROOT/app/server/src/db.ts');
const at = new Date(Date.now() - 3_600_000).toISOString();
for (const [n, t] of [[1, 'Example: tidy the release notes'], [2, 'Example: look into the slow search page']] as const)
  db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, summary, created_at, updated_at) VALUES (?, ?, ?, ?, 'quick', 'archived', 'Done.', ?, ?)").run('M-' + n, n, t, t, at, at);
process.exit(0);
J
    "${e[@]}" "$node" node_modules/tsx/dist/cli.mjs "$T/seed.mts"
  fi
  nohup "${e[@]}" "$node" --import tsx server/src/index.ts > "$T/server.log" 2>&1 < /dev/null &
  echo $! > "$T/pid"
  for _ in $(seq 60); do up && { echo "running: http://localhost:$PORT"; return; }; sleep .5; done
  echo "it did not answer within 30 s; see $T/server.log"; return 1
}
case ${1:-status} in
  start) start ;;
  stop) stop; echo stopped ;;
  status) if pid >/dev/null; then echo "running: http://localhost:$PORT"; else echo "not running"; fi ;;
  reset) stop; rm -rf "$T"; echo "stopped and deleted" ;;
  *) echo "usage: $0 start|stop|status|reset"; exit 64 ;;
esac

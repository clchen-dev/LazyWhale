#!/bin/bash
# Does a tmux really hold sessions? `tmux -V` says nothing about that: a build whose server ended at the first session
# went out in a package (20270101.3), and no task could start. Used by scripts/mac-app.sh on the tmux it packs.
#   scripts/try-tmux.sh <tmux> [rounds]
# Each round is a server of its own, started cold: a session, a second window, text typed and read back, a client that
# leaves, and the same server still there at the end.
set -euo pipefail
TMUX_BIN=${1:?tmux} ROUNDS=${2:-5}
D=$(mktemp -d "${TMPDIR:-/tmp}/lw-tmux.XXXXXX")
t() { env -i HOME="$D" PATH=/usr/bin:/bin LANG=en_US.UTF-8 TERM=xterm-256color "$TMUX_BIN" -S "$D/s$n" -f /dev/null "$@"; }
n=0; trap 't kill-server 2>/dev/null || true; rm -rf "$D"' EXIT
fail() { echo "round $n: $*"; exit 1; }
for ((n = 1; n <= ROUNDS; n++)); do
  t new-session -d -s a -n one -x 200 -y 50 "echo first > '$D/first$n'; exec cat" || fail "no session"
  pid=$(t display-message -p '#{pid}') || fail "the server ended after its first session"
  t new-window -d -t a: -n two "exec cat" || fail "no second window"
  t send-keys -t a:two -l "typed 中文 $n"; t send-keys -t a:two Enter
  seen=; for _ in {1..50}; do if t capture-pane -p -t a:two | grep -q "typed 中文 $n"; then seen=1; break; fi; sleep .1; done
  [[ -n $seen ]] || fail "what was typed is not on the screen"
  [[ -f $D/first$n ]] || fail "the first window's command did not run"
  # A client that attaches and leaves: what it held is freed.
  printf 'list-windows\n' | t -C attach-session -t a > "$D/client" || fail "a client could not attach"
  [[ $(t list-windows -t a | wc -l) -eq 2 && $(t display-message -p '#{pid}') = "$pid" ]] || fail "the server is not the same one any more"
  t kill-server || fail "it did not end"
done
n=0; echo "tmux holds sessions ($ROUNDS cold starts)"

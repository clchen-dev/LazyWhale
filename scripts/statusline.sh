#!/bin/zsh
# Claude Code status line: shows model · folder · 5-hour usage, and forwards the usage numbers to the
# LazyWhale server (POST /api/usage) in the background. Never blocks: if the server is down, nothing happens.
input=$(cat)
print -r -- "$input" | curl -s -m 1 -o /dev/null -X POST -H 'content-type: application/json' -H "x-claude-dir: ${CLAUDE_CONFIG_DIR:-}" -H "x-lazywhale-session: ${LAZYWHALE_SESSION:-${MOSS_SESSION:-}}" --data-binary @- "${LAZYWHALE_URL:-${MOSS_URL:-http://127.0.0.1:8860}}/api/usage" >/dev/null 2>&1 &!
print -r -- "$input" | jq -r '
  [ (.model.display_name // "Claude"),
    ((.workspace.current_dir // .cwd // "") | split("/") | last),
    (if .rate_limits.five_hour.used_percentage then "5h \(.rate_limits.five_hour.used_percentage | floor)%" else empty end)
  ] | join(" · ")' 2>/dev/null

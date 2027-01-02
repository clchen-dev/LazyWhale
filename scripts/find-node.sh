# The Node programs here run on: 24 or newer. NODE when set, else the newest of nvm's, Homebrew's and the one on PATH.
# Sourced by setup.sh, service.sh and doctor.sh (bash and zsh); find_node prints its path, or nothing.
# Where there is no Homebrew, setup.sh puts Node, tmux and git in this folder.
if [ -d "$HOME/.local/share/lazywhale-tools/bin" ]; then PATH=$HOME/.local/share/lazywhale-tools/bin:$PATH; fi
find_node() {
  if [ -n "${NODE:-}" ]; then echo "$NODE"; return; fi
  local n v best='' bestv=0
  while read -r n; do
    [ -x "$n" ] || continue
    v=$("$n" -p 'const [a, b] = process.versions.node.split("."); a * 1000 + Number(b)' 2>/dev/null) || continue
    if [ "$v" -ge 24000 ] && [ "$v" -gt "$bestv" ]; then best=$n; bestv=$v; fi
  done <<EOF
$(find "$HOME/.nvm/versions/node" -maxdepth 3 -path '*/bin/node' 2>/dev/null)
$(command -v node 2>/dev/null)
/opt/homebrew/opt/node@24/bin/node
/usr/local/opt/node@24/bin/node
/opt/homebrew/bin/node
/usr/local/bin/node
EOF
  echo "$best"
}

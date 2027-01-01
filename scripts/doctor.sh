#!/bin/zsh
# Checks what LazyWhale needs on this Mac and says what is missing. Changes nothing.
#   scripts/doctor.sh
ROOT=${0:A:h:h}
ok() { print -P "%F{green}ok%f   $1"; }
bad() { print -P "%F{red}miss%f $1"; FAIL=1; }
warn() { print -P "%F{yellow}warn%f $1"; }
FAIL=0

. $ROOT/scripts/find-node.sh
NODE=$(find_node)
if [[ -n $NODE ]] && [[ $($NODE -p 'process.versions.node.split(".")[0]') -ge 24 ]]; then ok "Node $($NODE -v) ($NODE)"; else bad "Node 24 or newer (scripts/setup.sh installs it)"; exit 1; fi
command -v tmux >/dev/null && ok "tmux $(tmux -V)" || bad "tmux (scripts/setup.sh installs it)"
if command -v gh >/dev/null && gh auth status >/dev/null 2>&1; then ok "GitHub signed in as $(gh api user --jq .login 2>/dev/null)"
else warn "GitHub is not connected, so tasks cannot open pull requests (optional: install gh from https://cli.github.com, then gh auth login)"; fi

# Your config home (docs/CONFIG.md); an older install's lazywhale.config.json in the repo still works.
HOMECFG=${LAZYWHALE_HOME:-$HOME/.config/lazywhale}
CFG=$HOMECFG/lazywhale.json
[[ -f $CFG ]] || CFG=$ROOT/lazywhale.config.json
[[ -f $CFG || ! -f $ROOT/moss.config.json ]] || CFG=$ROOT/moss.config.json   # its older name
if [[ ! -f $CFG ]]; then bad "$HOMECFG/lazywhale.json (mkdir -p $HOMECFG && cp app/lazywhale.config.example.json $HOMECFG/lazywhale.json, then edit)"; exit 1; fi
ok "settings: $CFG"
[[ ${CFG:h} == $ROOT ]] && warn "settings still in the repo's ${CFG:t}: node scripts/config-migrate.mjs ${CFG:t} moves them to $HOMECFG"
if [[ -d $HOMECFG/secrets ]]; then
  [[ $(stat -f %Lp $HOMECFG/secrets) == 700 ]] && ok "secrets folder $HOMECFG/secrets (700)" || warn "secrets folder $HOMECFG/secrets should be mode 700 (chmod 700 $HOMECFG/secrets)"
  for f in $HOMECFG/secrets/*(N); do [[ $(stat -f %Lp $f) == 600 ]] || warn "$f should be mode 600 (chmod 600 $f)"; done
fi
# The settings against their schema, and the running server's own report (app/server/src/core/doctor.ts), when it answers.
PORT=${LAZYWHALE_PORT:-8860}
REPORT=$(curl -sf -m 20 http://127.0.0.1:$PORT/api/doctor 2>/dev/null)
if [[ -n $REPORT ]]; then
  print -r -- "$REPORT" | $NODE -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s);const c={bad:"\x1b[31mmiss\x1b[0m",warn:"\x1b[33mwarn\x1b[0m",ok:"\x1b[32mok\x1b[0m  "};for(const p of r.config)console.log(`${p.level==="error"?c.bad:c.warn} settings: ${p.text}`);for(const k of r.checks)console.log(`${c[k.level]} ${k.text}${k.fix?" ("+k.fix+")":""}`);for(const p of r.plugins)if(p.state!=="running")console.log(`${p.state==="failed"?c.bad:c.warn} plugin ${p.id}: ${p.state}${p.why?" ("+p.why+")":""}`);})'
else
  warn "LazyWhale is not answering on :$PORT, so its own report (settings check, plugins) is not shown"
fi
get() { $NODE -e 'const c=require(process.argv[1]); const v=process.argv[2].split(".").reduce((o,k)=>o&&o[k],c); console.log(v===undefined?"":v)' $CFG $1; }
expand() { print -r -- ${1/#\~/$HOME}; }

CLAUDE=$(expand ${$(get claude.bin):-~/.local/bin/claude})
if [[ -x $CLAUDE ]]; then
  ok "Claude Code $($CLAUDE --version 2>/dev/null | head -1)"
  $CLAUDE auth status >/dev/null 2>&1 && ok "Claude Code is signed in" || bad "Claude Code is not signed in ($CLAUDE auth login)"
fi
# LazyWhale's own tested Codex, with a sign-in of its own (scripts/setup.sh --agent codex).
DATADIR=${LAZYWHALE_DATA:-$HOME/.local/state/lazywhale}; CODEX=$DATADIR/plugins/lazywhale.codex/cli/codex
[[ -x $CODEX ]] || CODEX=$(command -v codex)
if [[ -n $CODEX ]]; then
  ok "$($CODEX --version 2>/dev/null | head -1) ($CODEX)"
  if [[ -d $DATADIR/executors/codex ]] && CODEX_HOME=$DATADIR/executors/codex $CODEX login status >/dev/null 2>&1; then ok "Codex is signed in for LazyWhale"
  else warn "Codex is not signed in for LazyWhale (scripts/setup.sh --agent codex)"; fi
fi
if [[ ! -x $CLAUDE ]]; then
  [[ -n $CODEX ]] && warn "Claude Code is not installed: tasks can run on Codex, but the chat, summaries and connections need it (scripts/setup.sh --agent claude)" \
    || bad "no agent is installed: scripts/setup.sh --agent claude (or codex)"
fi

v=$(get me.name); [[ -n $v && $v != Your* ]] && ok "me.name = $v" || warn "me.name is not set in $CFG: agents will call you \"the user\""
[[ $(get signals.slack) == false || -n $(get me.slackUserId) ]] || warn "me.slackUserId is empty: Slack mentions of you are not recognised"
[[ $(get signals.jira) == false || -n $(get me.jiraAccountId) ]] || warn "me.jiraAccountId is empty: Jira mentions of you are not recognised"
VOICE=$(get me.voiceFile); [[ -z $VOICE || -f $(expand $VOICE) ]] || bad "me.voiceFile points at a missing file: $VOICE"

# Without one of yours LazyWhale keeps an empty one itself, and your projects are in the folder picked in Settings → General.
if [[ -n $(get workspace.repo) ]]; then
REPO=$(expand $(get workspace.repo))
BASE=${$(get workspace.base):-origin/main}
if git -C $REPO rev-parse --git-dir >/dev/null 2>&1; then
  ok "workspace repo $REPO"
  if git -C $REPO rev-parse --verify --quiet "$BASE^{commit}" >/dev/null; then ok "workspace.base $BASE"
  else bad "workspace.base: $REPO has no $BASE (git fetch there, or change workspace.base)"; fi
else bad "workspace.repo: no git checkout at $REPO (every task runs in a worktree of it)"; fi
fi

if [[ $(get signals.jira) != false ]]; then
  KC=${$(get signals.jiraKeychain):-lazywhale-jira}
  TF=$(expand ${$(get signals.jiraTokenFile):-${LAZYWHALE_DATA:-$HOME/.local/state/lazywhale}/jira-token})
  if [[ -f $TF && -r $TF && -s $TF ]]; then
    ok "Jira token in $TF"
    (( 8#$(stat -f %Lp $TF) & 8#077 )) && warn "$TF can be read by other users: chmod 600 $TF"
  elif security find-generic-password -s $KC -a "$(get me.email)" -w >/dev/null 2>&1; then
    ok "Jira token in Keychain ($KC)"
  else
    ok "no Jira token: Jira is read through Claude's Atlassian connector"
  fi
fi
if [[ $(get voice.enabled) != false ]]; then
  WB=${$(get voice.whisper):-whisper-cli}; FB=${$(get voice.ffmpeg):-ffmpeg}; VD=${LAZYWHALE_DATA:-$HOME/.local/state/lazywhale}
  VM=$(expand ${$(get voice.model):-$VD/models/ggml-large-v3-q5_0.bin})
  [[ -z $(get voice.model) && ! -f $VM && -f $VD/models/ggml-large-v3-turbo.bin ]] && VM=$VD/models/ggml-large-v3-turbo.bin
  QM=$(expand ${$(get voice.qwenModel):-$VD/models/Qwen3-ASR-1.7B-8bit})
  QP=$(expand ${$(get voice.qwenPython):-$VD/voice-qwen/bin/python3}); QOWN=; QOK=
  [[ -n $(get voice.qwenModel)$(get voice.qwenPython) ]] && QOWN=1
  if [[ -x $QP && -f $QM/config.json && -f $QM/model.safetensors ]]; then
    # LazyWhale's own environment is complete once it holds the checksum of its package list (scripts/voice-qwen.sh).
    [[ -n $QOWN || $(cat $VD/voice-qwen/lazywhale-packages 2>/dev/null || cat $VD/voice-qwen/moss-packages 2>/dev/null) == ${$(shasum -a 256 $ROOT/plugins/voice/src/qwen-requirements.txt)[1]} ]] && QOK=1
  fi
  if ! command -v $FB >/dev/null; then warn "voice input is off until ffmpeg is there: brew install ffmpeg (docs/AFTER-INSTALL.md)"
  elif [[ $(uname -m) == arm64 && -n $QOK ]]; then ok "voice input: $FB, ${QM:t}"
  elif command -v $WB >/dev/null && [[ -f $VM ]]; then ok "voice input: $FB, $WB, ${VM:t}"
  elif [[ $(uname -m) == arm64 && -n $QOWN ]]; then warn "voice input is off until these are there: $QP and the model in $QM (voice.qwenPython, voice.qwenModel)"
  elif [[ $(uname -m) == arm64 ]]; then ok "voice input: $FB; LazyWhale downloads its speech model (2.7 GB) the first time you use a mic"
  else warn "voice input is off until these are there: brew install whisper-cpp, and the model at $VM (docs/AFTER-INSTALL.md)"; fi
fi
[[ -d $ROOT/app/node_modules ]] && ok "npm install done" || bad "cd app && npm install"
[[ -d $ROOT/app/web/dist ]] && ok "page built" || bad "cd app && npm run build"
if lsof -ti tcp:${LAZYWHALE_PORT:-8860} -sTCP:LISTEN >/dev/null 2>&1; then ok "server listening on :${LAZYWHALE_PORT:-8860}"; else warn "server not running (scripts/service.sh install)"; fi
[[ $(get signals.slack) == false ]] || print "Slack: LazyWhale reads it through your claude.ai Slack connector. Check it once with: $CLAUDE -p 'list my 3 latest Slack DMs' --allowedTools mcp__claude_ai_Slack__slack_search_public_and_private"
exit $FAIL

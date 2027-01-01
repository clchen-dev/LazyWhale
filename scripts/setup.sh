#!/bin/bash
# Installs LazyWhale on a Mac, step by step. Safe to run again: it does only what is still missing.
#   scripts/setup.sh                    in a terminal: says what it will do, asks once, then does it
#   scripts/setup.sh --check            only says what is there and what is missing; changes nothing
#   scripts/setup.sh --window           opens a Terminal window that runs it (for an agent, or from a desktop app)
#   scripts/setup.sh --yes              does not ask; stops with exit code 10 at a step only a person can do
# Options:
#   --agent claude|codex|both           which coding agent to set up (default: the one you have, else claude)
#   --workspace DIR                     the git repo tasks work in (default ~/lazywhale-workspace, made when missing)
#   --no-start                          do not start LazyWhale at the end
# Exit codes: 0 done, 1 something failed, 2 --check found something missing, 10 a person has to do the step it printed.
# The guides are in docs/INSTALL.md and docs/INSTALL.zh.md. Written for macOS' own bash 3.2.
set -u

# One function, run at the end: under `curl … | bash` nothing runs before the whole file is there.
main() {
REPO_URL=https://github.com/clchen-dev/LazyWhale.git
YES='' CHECK='' AGENT='' WORK='' START=1 WINDOW='' ARGS=''
ALL=$(printf '%q ' "$@")
while [ $# -gt 0 ]; do
  case $1 in
    --yes|-y) YES=1 ;;
    --check) CHECK=1 ;;
    --window) WINDOW=1 ;;
    --no-start) START='' ;;
    --agent) AGENT=${2:-}; shift ;;
    --workspace) WORK=${2:-}; shift ;;
    -h|--help) sed -n '2,13s/^# \{0,1\}//p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)"; exit 1 ;;
  esac
  [ $# -gt 0 ] && shift
done
case $AGENT in ''|claude|codex|both) ;; *) echo "--agent is claude, codex or both"; exit 1 ;; esac

# ----- words -----

ZH=''; case "${LC_ALL:-}${LANG:-} $(defaults read -g AppleLocale 2>/dev/null)" in *zh_*|*zh-*) ZH=1 ;; esac
t() { if [ -n "$ZH" ]; then printf '%s' "$2"; else printf '%s' "$1"; fi; }
step() { printf '\n\033[1m%s\033[0m\n' "$(t "$1" "$2")"; }
ok() { printf '  ok       %s\n' "$(t "$1" "$2")"; }
info() { printf '  %s\n' "$(t "$1" "$2")"; }
die() { printf '\n%s\n' "$(t "$1" "$2")" >&2; exit 1; }
MISSING=0
miss() { MISSING=$((MISSING + 1)); printf '  missing  %s\n' "$(t "$1" "$2")"; }
# A step only a person can do: the command, and exit code 10, so an agent knows to hand over.
person() {
  printf '\n%s\n\n    %s\n\n%s\n' "$(t "$1" "$2")" "$3" \
    "$(t "Then run this setup again. Easiest: 'scripts/setup.sh --window' opens a Terminal window that leads through it." "完成后再运行一次本安装脚本。最省事的做法：运行 scripts/setup.sh --window，会打开一个「终端」窗口，按提示操作即可。")"
  exit 10
}
# A person is there when the output is a terminal and it can be read from, also under `curl … | bash`.
TTY=''; if [ -t 1 ] && (: < /dev/tty) 2>/dev/null; then TTY=1; fi
yes_no() { # question, 问题: yes unless the answer is no
  [ -n "$YES" ] && return 0
  local a; printf '\n%s [Y/n] ' "$(t "$1" "$2")"; read -r a < /dev/tty; case $a in [nN]*) return 1 ;; *) return 0 ;; esac
}

[ "$(uname)" = Darwin ] || die 'LazyWhale runs on macOS only.' '懒鲸只能在 macOS 上运行。'
[ "$(id -u)" != 0 ] || die 'Run this as yourself, without sudo.' '请用你自己的账户运行，不要加 sudo。'
[ "$(sw_vers -productVersion | cut -d. -f1)" -ge 13 ] || die 'macOS 13 or newer is needed.' '需要 macOS 13 或更高版本。'

ROOT=''
SELF=${BASH_SOURCE[0]:-}
if [ -n "$SELF" ] && [ -f "$SELF" ]; then
  D=$(cd "$(dirname "$SELF")/.." && pwd)
  [ -f "$D/app/server/src/index.ts" ] && ROOT=$D
fi

if [ -n "$WINDOW" ]; then
  [ -n "$ROOT" ] || die 'Download LazyWhale first; --window works from its folder.' '请先下载懒鲸，再在它的文件夹中使用 --window。'
  F=$(mktemp -d "${TMPDIR:-/tmp}/lazywhale-setup.XXXXXX")/LazyWhale-setup.command
  printf '#!/bin/bash\ncd %q && bash scripts/setup.sh %s\necho\nread -r -p "%s" _\n' "$ROOT" "${ALL/--window/}" "$(t 'Press Return to close.' '按回车键结束。')" > "$F"
  chmod 700 "$F"
  open -a Terminal "$F" || die "The window could not be opened. Open Terminal and run: cd $ROOT && scripts/setup.sh" "无法打开窗口。请打开「终端」并运行：cd $ROOT && scripts/setup.sh"
  t 'A Terminal window is open and leads through the setup. When it says LazyWhale is running, check with: scripts/setup.sh --check' '已打开「终端」窗口，请按其中的提示完成安装。显示懒鲸已运行后，可用 scripts/setup.sh --check 检查。'; echo
  exit 0
fi

# ----- what is there -----

DATA=${LAZYWHALE_DATA:-$HOME/.local/state/lazywhale}
CONF=${LAZYWHALE_HOME:-$HOME/.config/lazywhale}
CFG=$CONF/lazywhale.json
CODEX_DIR=$DATA/plugins/lazywhale.codex/cli    # LazyWhale's own Codex, in a version it was tested with
CODEX_LOGIN=$DATA/executors/codex              # and its own sign-in
WORK=${WORK:-$HOME/lazywhale-workspace}
case $WORK in '~'/*) WORK=$HOME/${WORK#'~'/} ;; /*) ;; *) WORK=$PWD/$WORK ;; esac

find_brew() { local b; for b in "$(command -v brew 2>/dev/null)" /opt/homebrew/bin/brew /usr/local/bin/brew; do [ -x "$b" ] && { echo "$b"; return; }; done; }
find_claude() { local c; for c in "$(command -v claude 2>/dev/null)" "$HOME/.local/bin/claude" /opt/homebrew/bin/claude /usr/local/bin/claude; do [ -x "$c" ] && { echo "$c"; return; }; done; }
have_tmux() { command -v tmux >/dev/null 2>&1; }
have_git() { xcode-select -p >/dev/null 2>&1 || [ -x /opt/homebrew/bin/git ] || [ -x /usr/local/bin/git ]; }
# Before the folder is there (curl … | bash), only the plain places are looked at.
find_node() {
  local n; for n in /opt/homebrew/opt/node@24/bin/node /usr/local/opt/node@24/bin/node "$(command -v node 2>/dev/null)"; do
    [ -x "$n" ] && [ "$("$n" -p 'parseInt(process.versions.node)' 2>/dev/null || echo 0)" -ge 24 ] && { echo "$n"; return; }
  done
}
# shellcheck source=/dev/null
[ -n "$ROOT" ] && . "$ROOT/scripts/find-node.sh"
paths() {
  BREW=$(find_brew)
  [ -n "$BREW" ] && PATH=$(dirname "$BREW"):$PATH
  NODE=$(NODE='' find_node)
  [ -n "$NODE" ] && PATH=$(dirname "$NODE"):$PATH
  export PATH=$PATH:$HOME/.local/bin
  CLAUDE=$(find_claude)
}
paths

if [ -z "$AGENT" ]; then
  AGENT=claude
  if [ -z "$CLAUDE" ]; then
    if [ -n "$TTY" ] && [ -z "$YES$CHECK" ]; then
      printf '\n%s\n' "$(t 'Which coding agent do you have a subscription for?' '你订阅的是哪一个编程助手？')"
      info '1  Claude (Pro, Max, Team or Enterprise): everything in LazyWhale works' '1  Claude（Pro、Max、Team 或 Enterprise）：懒鲸的全部功能都能使用'
      info '2  ChatGPT (Codex): tasks work; the chat, summaries and connections need Claude' '2  ChatGPT（Codex）：可以执行任务；对话、摘要和连接功能需要 Claude'
      info '3  Both' '3  两个都有'
      printf '[1] '; read -r A < /dev/tty
      case $A in 2) AGENT=codex ;; 3) AGENT=both ;; esac
    elif command -v codex >/dev/null 2>&1 || [ -x "$CODEX_DIR/codex" ]; then AGENT=codex; fi
  elif [ -x "$CODEX_DIR/codex" ]; then AGENT=both; fi
fi
WANT_CLAUDE='' WANT_CODEX=''
case $AGENT in claude|both) WANT_CLAUDE=1 ;; esac
case $AGENT in codex|both) WANT_CODEX=1 ;; esac

claude_in() { [ -n "$CLAUDE" ] && "$CLAUDE" auth status >/dev/null 2>&1; }
# Its first start asks for a colour theme; a task's session would stand still at that question.
claude_begun() { grep -q '"hasCompletedOnboarding": *true' "${CLAUDE_CONFIG_DIR:-$HOME}/.claude.json" 2>/dev/null; }
tested() { sed -n "s/^export const TESTED = \['\([0-9.]*\)'.*/\1/p" "$ROOT/plugins/codex/src/settings.ts"; }
codex_ok() { [ -x "$CODEX_DIR/codex" ] && "$CODEX_DIR/codex" --version 2>/dev/null | grep -qF " $(tested)"; }
codex_in() { [ -d "$CODEX_LOGIN" ] && CODEX_HOME=$CODEX_LOGIN "$CODEX_DIR/codex" login status >/dev/null 2>&1; }
work_ok() { git -C "$WORK" rev-parse --verify -q HEAD >/dev/null 2>&1; }
built() { [ -f "$ROOT/app/web/dist/index.html" ] && [ -d "$ROOT/node_modules" ] && [ ! "$ROOT/package-lock.json" -nt "$ROOT/node_modules/.package-lock.json" ] &&
  [ -z "$(cd "$ROOT" && find app/web/src app/web/index.html app/shared/src app/themes app/pets -type f -newer app/web/dist/index.html 2>/dev/null | head -1)" ]; }
answers() { curl -fs --max-time 3 http://127.0.0.1:8860/api/version 2>/dev/null | grep -q '"lazywhale"'; }
busy() { lsof -nP -iTCP:8860 -sTCP:LISTEN >/dev/null 2>&1; }
# The running one belongs to this folder (and may be restarted), or to another one (and is left alone).
mine() { launchctl print "gui/$(id -u)/local.lazywhale" 2>/dev/null | grep -qF "$ROOT/app/server/src/index.ts"; }

step 'What is there' '检查当前环境'
if [ -n "$BREW" ]; then ok "Homebrew" "Homebrew"; elif [ -n "$NODE" ] && have_tmux; then ok 'Homebrew is not needed' '不需要 Homebrew'; else miss 'Homebrew (installs the tools below)' 'Homebrew（用来安装下面的工具）'; fi
if have_git; then ok 'git' 'git'; else miss 'git' 'git'; fi
if [ -n "$NODE" ]; then ok "Node $("$NODE" -v)" "Node $("$NODE" -v)"; else miss 'Node 24' 'Node 24'; fi
if have_tmux; then ok 'tmux' 'tmux'; else miss 'tmux (keeps task sessions running)' 'tmux（让任务会话持续运行）'; fi
if [ -n "$WANT_CLAUDE" ]; then
  if [ -z "$CLAUDE" ]; then miss 'Claude Code, the command-line program (the Claude app alone is not enough)' 'Claude Code 命令行程序（只有 Claude 桌面应用还不够）'
  elif claude_in && claude_begun; then ok 'Claude Code, signed in' 'Claude Code，已登录'
  elif claude_in; then miss 'Claude Code is signed in, but was never started' 'Claude Code 已登录，但还没有启动过'; else miss 'Claude Code is installed but not signed in' 'Claude Code 已安装，尚未登录'; fi
fi
if [ -n "$ROOT" ]; then
  if [ -n "$WANT_CODEX" ]; then
    if ! codex_ok; then miss "Codex $(tested), LazyWhale's own copy (yours is not touched)" "懒鲸专用的 Codex $(tested)（不影响你自己的 Codex）"
    elif codex_in; then ok 'Codex, signed in' 'Codex，已登录'; else miss 'Codex is installed but not signed in for LazyWhale' 'Codex 已安装，尚未为懒鲸登录'; fi
  fi
  if [ -f "$CFG" ]; then ok "Settings: $CFG" "设置文件：$CFG"
  else
    miss "Settings: $CFG" "设置文件：$CFG"
    if work_ok; then ok "Workspace: $WORK" "工作区：$WORK"; else miss "Workspace, a git repo for tasks: $WORK" "工作区（任务使用的 git 仓库）：$WORK"; fi
  fi
  if built; then ok 'LazyWhale is built' '懒鲸已构建'; else miss 'LazyWhale is not built yet' '懒鲸尚未构建'; fi
else miss 'LazyWhale itself' '懒鲸本身'; fi
if answers; then ok 'LazyWhale is running: http://localhost:8860' '懒鲸正在运行：http://localhost:8860'
elif busy; then die 'Another program uses port 8860, which LazyWhale needs. Quit it first (lsof -nP -iTCP:8860 shows which).' '8860 端口被其他程序占用，而懒鲸需要这个端口。请先退出那个程序（用 lsof -nP -iTCP:8860 查看）。'
elif [ -n "$START" ]; then miss 'LazyWhale is not running' '懒鲸未运行'; fi

if [ -n "$CHECK" ]; then [ "$MISSING" = 0 ] && exit 0 || exit 2; fi
if [ "$MISSING" = 0 ]; then step 'Everything is there. Open http://localhost:8860' '已全部就绪。请打开 http://localhost:8860'; exit 0; fi
if [ -z "$TTY$YES" ]; then
  printf '\n%s\n' "$(t "Nothing was changed. Show this list to the person; when they agree, run it again with --window (they follow it in Terminal) or --yes." "尚未做任何更改。请把这份清单给用户看；用户同意后，用 --window（用户在「终端」中操作）或 --yes 再次运行。")"
  exit 2
fi

step 'Before it starts' '开始之前'
info 'It installs what is missing above, from Homebrew, npm and the makers of the agents.' '脚本会安装上面缺少的部分，来源是 Homebrew、npm 和各助手的官方渠道。'
info 'LazyWhale runs only on this Mac and starts when you log in (scripts/service.sh uninstall ends that).' '懒鲸只在这台 Mac 上运行，登录后自动启动（运行 scripts/service.sh uninstall 可取消）。'
info 'Tasks read and write files and run commands here without asking each time. What goes out (messages, pushes,' '任务可以在本机读写文件、运行命令，不会逐次询问；对外的操作（发消息、推送、'
info 'pull requests) waits for your approval on the page. Tasks use your own subscription.' 'pull request）会在页面上等你批准。任务使用你自己的订阅额度。'
yes_no 'Go on?' '继续吗？' || { info 'Nothing was changed.' '未做任何更改。'; exit 1; }

# ----- the tools -----

need_brew() {
  [ -n "$BREW" ] && return
  step 'Homebrew' 'Homebrew'
  local how='/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'
  [ -n "$TTY" ] || person "Homebrew asks for the Mac's password, so a person has to install it, in Terminal:" '安装 Homebrew 需要输入 Mac 的登录密码，请用户在「终端」中运行：' "$how"
  info "It asks for your Mac's password; nothing shows while you type it." '安装时会要求输入 Mac 的登录密码，输入时屏幕上不会显示。'
  local f; f=$(mktemp) && curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh -o "$f" && /bin/bash "$f" < /dev/tty
  paths
  [ -n "$BREW" ] || die 'Homebrew was not installed; see above. Its own guide: https://brew.sh' 'Homebrew 安装失败，原因见上。官方说明：https://brew.sh'
}
brew_get() { # package, name
  need_brew
  step "Installing $2" "正在安装 $2"
  "$BREW" install "$1" < /dev/null || die "$2 was not installed; see above, then run this again." "$2 安装失败，原因见上。解决后请重新运行。"
  paths
}
have_git || brew_get git git
[ -n "$NODE" ] || brew_get node@24 'Node 24'
[ -n "$NODE" ] || die 'Node 24 was installed but is not found.' '已安装 Node 24，但没有找到它。'
have_tmux || brew_get tmux tmux

if [ -z "$ROOT" ]; then
  step 'Downloading LazyWhale' '正在下载懒鲸'
  ROOT=${LAZYWHALE_DIR:-$HOME/lazywhale}
  [ -d "$ROOT/.git" ] || git clone "$REPO_URL" "$ROOT" < /dev/null || die 'The download failed; see above.' '下载失败，原因见上。'
  [ -n "$YES" ] && ARGS=--yes
  [ -n "$START" ] || ARGS="$ARGS --no-start"
  # shellcheck disable=SC2086
  exec bash "$ROOT/scripts/setup.sh" --agent "$AGENT" --workspace "$WORK" $ARGS
fi

# ----- where tasks work, and the settings -----

if [ ! -f "$CFG" ]; then
  if ! work_ok; then
    step "Workspace: $WORK" "工作区：$WORK"
    if [ -d "$WORK" ] && [ -n "$(ls -A "$WORK")" ] && [ ! -d "$WORK/.git" ]; then
      die "$WORK has files but is not a git repo. Name another folder with --workspace, or run git init there and commit." "$WORK 中已有文件，但它不是 git 仓库。请用 --workspace 指定其他文件夹，或在其中运行 git init 并提交。"
    fi
    mkdir -p "$WORK" && { [ -d "$WORK/.git" ] || git -C "$WORK" init -q -b main; } || die 'It could not be made.' '无法创建。'
    [ -f "$WORK/README.md" ] || printf '# Workspace\n\nLazyWhale starts each task in its own copy (a git worktree) of this repo.\nAdd an AGENTS.md or CLAUDE.md with what every task should know.\n' > "$WORK/README.md"
    git -C "$WORK" add README.md && git -C "$WORK" -c user.name=LazyWhale -c user.email=lazywhale@localhost commit -q --no-verify -m 'Start the workspace' || die 'The first commit failed.' '首次提交失败。'
    ok 'made' '已创建'
  fi
  step 'Settings' '设置'
  BASE=$(git -C "$WORK" symbolic-ref -q --short refs/remotes/origin/HEAD || git -C "$WORK" symbolic-ref -q --short HEAD || echo HEAD)
  NAME=$(git config --global user.name 2>/dev/null || id -F 2>/dev/null || true)
  GITHUB=false; command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1 && GITHUB=true
  mkdir -p "$CONF/plugins" "$CONF/secrets" && chmod 700 "$CONF" "$CONF/secrets"
  # The apps start turned off: each is turned on, and connected, on the Connections page.
  W_NAME=$NAME W_WORK=$WORK W_BASE=$BASE W_CLAUDE=${CLAUDE:-$HOME/.local/bin/claude} W_GITHUB=$GITHUB "$NODE" -e '
    const e = process.env, off = { slack: false, gmail: false, jira: false, confluence: false };
    require("fs").writeFileSync(process.argv[1], JSON.stringify({
      me: { name: e.W_NAME, short: e.W_NAME.split(" ")[0] },
      workspace: { repo: e.W_WORK, base: e.W_BASE, taskRoot: "~/lazywhale-tasks" },
      claude: { bin: e.W_CLAUDE },
      signals: { github: e.W_GITHUB === "true", ...off },
    }, null, 2) + "\n", { mode: 0o600, flag: "wx" });' "$CFG" || die 'The settings could not be written.' '无法写入设置。'
  ok "$CFG" "$CFG"
fi

# ----- LazyWhale itself -----

if ! built; then
  step 'Building LazyWhale (a few minutes the first time)' '正在构建懒鲸（首次需要几分钟）'
  # Not npm's "production" mode, which would leave out what the build needs.
  (cd "$ROOT" && export NODE_ENV=development && npm ci --include=dev --no-audit --no-fund && npm run -s build) || die 'The build failed; see above.' '构建失败，原因见上。'
fi

# ----- the agents -----

if [ -n "$WANT_CLAUDE" ]; then
  if [ -z "$CLAUDE" ]; then
    step 'Installing Claude Code' '正在安装 Claude Code'
    F=$(mktemp) && curl -fsSL https://claude.ai/install.sh -o "$F" && bash "$F"
    paths
    [ -n "$CLAUDE" ] || die 'Claude Code was not installed; see above. Its own guide: https://code.claude.com/docs/en/setup' 'Claude Code 安装失败，原因见上。官方说明：https://code.claude.com/docs/en/setup'
  fi
  if ! claude_in; then
    step 'Signing in to Claude Code' '登录 Claude Code'
    [ -n "$TTY" ] || person 'A person signs in, in Terminal (it opens the browser):' '请用户在「终端」中登录（会打开浏览器）：' "$CLAUDE auth login"
    info 'Your browser opens; sign in with the account that has the subscription (the free plan has no Claude Code).' '浏览器会自动打开，请用已订阅的账号登录（免费版不包含 Claude Code）。'
    "$CLAUDE" auth login < /dev/tty
    claude_in || die 'Not signed in yet. Run this setup again to try once more.' '尚未登录成功。请重新运行本脚本再试一次。'
  fi
  if ! claude_begun; then
    step "Claude Code's first start" '首次启动 Claude Code'
    [ -n "$TTY" ] || person 'A person starts Claude Code once, in Terminal, answers its first questions and types /exit:' '请用户在「终端」中启动一次 Claude Code，回答开头的几个问题，然后输入 /exit：' "cd $(printf %q "$WORK") && $CLAUDE"
    info 'It opens now and asks a few questions, such as the colours. Answer them, then type /exit to come back here.' '接下来会打开 Claude Code，并询问配色等几个问题。回答完后输入 /exit 回到这里。'
    printf '%s' "$(t 'Press Return to open it.' '按回车键打开。')"; read -r _ < /dev/tty
    (cd "$WORK" && "$CLAUDE" < /dev/tty)
  fi
fi

if [ -n "$WANT_CODEX" ]; then
  if ! codex_ok; then
    V=$(tested)
    step "Installing Codex $V for LazyWhale" "正在为懒鲸安装 Codex $V"
    mkdir -p "$CODEX_DIR" && (cd "$CODEX_DIR" && npm install --prefix "$CODEX_DIR" --no-audit --no-fund "@openai/codex@$V") || die 'Codex was not installed; see above.' 'Codex 安装失败，原因见上。'
    # The program itself, not npm's starter, which needs node on the PATH.
    BIN=$(find "$CODEX_DIR/node_modules/@openai" -path '*/vendor/*/bin/codex' -type f | head -1)
    [ -n "$BIN" ] && ln -sf "$BIN" "$CODEX_DIR/codex"
    codex_ok || die 'Codex was installed but does not start.' 'Codex 已安装，但无法启动。'
  fi
  if ! codex_in; then
    step 'Signing in to Codex' '登录 Codex'
    mkdir -p "$CODEX_LOGIN" && chmod 700 "$CODEX_LOGIN"
    [ -n "$TTY" ] || person "A person signs in, in Terminal (it opens the browser). LazyWhale's Codex keeps a sign-in of its own:" '请用户在「终端」中登录（会打开浏览器）。懒鲸的 Codex 使用单独的登录：' "CODEX_HOME=$(printf %q "$CODEX_LOGIN") $(printf %q "$CODEX_DIR/codex") login"
    info "Your browser opens; sign in with ChatGPT. This sign-in is LazyWhale's own; the one in your Codex or ChatGPT app stays as it is." '浏览器会自动打开，请用 ChatGPT 账号登录。这是懒鲸单独的登录，不影响你的 Codex 或 ChatGPT 应用。'
    CODEX_HOME=$CODEX_LOGIN "$CODEX_DIR/codex" login < /dev/tty
    codex_in || die 'Not signed in yet. Run this setup again to try once more.' '尚未登录成功。请重新运行本脚本再试一次。'
  fi
fi

# ----- start -----

if [ -n "$START" ]; then
  step 'Starting LazyWhale' '正在启动懒鲸'
  if answers && ! mine; then info 'LazyWhale already runs from another folder; it was left as it is.' '另一个文件夹中的懒鲸正在运行，未做更改。'
  else NODE=$NODE "$ROOT/scripts/service.sh" install || die 'It did not start; see above.' '启动失败，原因见上。'; fi
  [ -n "$TTY" ] && open http://localhost:8860
fi
step 'Done.' '安装完成。'
[ -n "$START" ] && info 'The page: http://localhost:8860' '页面地址：http://localhost:8860'
[ -n "$WANT_CLAUDE" ] && info 'Write in the chat what you want done; it becomes a task.' '在对话框中写下要做的事，懒鲸会为它建立任务。'
[ -z "$WANT_CLAUDE" ] && info 'Start a task with the arrow beside + and choose Codex. The chat needs Claude Code (scripts/setup.sh --agent both).' '点击 + 旁边的箭头，选择 Codex 新建任务。对话功能需要 Claude Code（运行 scripts/setup.sh --agent both）。'
command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1 || info 'For pull requests on GitHub, later: brew install gh && gh auth login' '以后需要在 GitHub 上提交 pull request 时：brew install gh && gh auth login'
info 'If something does not work: scripts/doctor.sh' '遇到问题时：scripts/doctor.sh'
exit 0
}
main "$@"

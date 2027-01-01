# Installing LazyWhale

English · [中文](INSTALL.zh.md)

**The easiest way: let your coding agent do it.** Give it this message:

> Install LazyWhale on this Mac for me. Read
> https://github.com/clchen-dev/LazyWhale/blob/main/docs/INSTALL-FOR-AGENTS.md and follow it.

It shows you what is missing, asks before it installs, and opens a window for the sign-in. Where to paste it:

| You have | Guide |
|---|---|
| Claude Code in a terminal | [A](#a-claude-code-in-a-terminal) |
| Codex in a terminal | [B](#b-codex-in-a-terminal) |
| The Claude app | [C](#c-the-claude-app) |
| The ChatGPT app with Codex | [D](#d-the-chatgpt-app-with-codex) |
| None of them yet, or you prefer to do it yourself | [E](#e-by-yourself-in-terminal) |

## What you need

- A Mac with macOS 13 or newer. LazyWhale has been tested on macOS only; Windows, Ubuntu and other systems have not been
  tested and are not supported yet.
- A subscription with a coding agent: **Claude** (Pro, Max, Team, Enterprise; the free plan has no Claude Code), or
  **ChatGPT** with Codex. With Claude everything works. With ChatGPT only, tasks run on Codex, but the chat, the
  summaries and the connections (Slack, Gmail, Jira) do not: they need Claude.
- About 15 minutes, most of it waiting for downloads.

You do not need to install anything else first. The setup adds what is missing: Homebrew, Node 24, tmux, and the
command-line program of your agent.

## What you agree to

- **It runs only on your Mac**, at http://localhost:8860, with your own sign-ins. It starts when you log in.
- **Tasks work without asking at every step.** They read and write files and run commands on your Mac. Whatever goes
  out (a message, a push, a pull request) is held as a card until you approve it on the page.
- **Tasks use your subscription.** Background work (summaries, memory notes, reading Slack or Jira once you connect
  them) uses it too.
- LazyWhale never merges a pull request.

## A. Claude Code in a terminal

1. Start `claude` in any folder.
2. Paste the message from the top, and allow the commands it asks for.
3. A Terminal window opens: press Return to agree, and follow it. You are already signed in, so it has little to ask.

## B. Codex in a terminal

1. Start `codex` in any folder.
2. Paste the message from the top. Codex works in a sandbox, so it asks before it downloads or installs: allow it.
3. A Terminal window opens. It asks you to sign in to ChatGPT once more: LazyWhale runs a Codex of its own, in a version
   it was tested with and with its own sign-in. Yours stays as it is.

## C. The Claude app

1. Open the **Code** tab (not the normal chat, which cannot install anything) and choose a folder; an empty one is fine.
2. Paste the message from the top, and allow the commands it asks for.
3. A Terminal window opens. It installs the Claude Code command-line program, which LazyWhale needs beside the app, and
   your browser opens to sign in: use the same account as in the app.
4. Claude Code starts once and asks a few questions, such as the colours. Answer them, type `/exit`, and the setup goes on.

## D. The ChatGPT app with Codex

1. Choose **Codex** in the sidebar (not the normal chat, which cannot install anything) and open a folder; an empty one
   is fine.
2. Paste the message from the top, and allow the commands it asks for.
3. A Terminal window opens. It installs a Codex for LazyWhale, and your browser opens to sign in: use the same account as
   in the app.

## E. By yourself, in Terminal

Open **Terminal** (press ⌘ Space, type "Terminal", press Return), paste this line and press Return:

```sh
curl -fsSL https://raw.githubusercontent.com/clchen-dev/LazyWhale/main/scripts/setup.sh | bash
```

It lists what is missing, asks once, then leads you through. If you would rather read the script first:

```sh
git clone https://github.com/clchen-dev/LazyWhale.git ~/lazywhale
cd ~/lazywhale
scripts/setup.sh
```

You may be asked for:

| What | Why |
|---|---|
| Your Mac's password | Homebrew needs it. Nothing shows while you type |
| To sign in, in the browser | Claude or ChatGPT; only their own page sees your password |
| A few questions from Claude Code | Its first start. Type `/exit` afterwards |

If it stops, run it again: it does only what is still missing. `scripts/setup.sh --help` lists its options, for example
`--workspace` to have tasks work in a git repo you already have.

## First steps

1. Open http://localhost:8860. Settings → General switches the language.
2. With Claude Code: write in the chat what you want done; it becomes a task. With Codex only: the arrow beside **+**.
3. Connect Slack, Gmail, Jira and others on the **Connections** page when you want them. They are off at first.
4. For pull requests on GitHub: `brew install gh`, then `gh auth login`.

Voice input, tokens, more accounts and other settings: [AFTER-INSTALL.md](AFTER-INSTALL.md).

## Troubleshooting

`scripts/doctor.sh`, in LazyWhale's folder, checks everything and changes nothing.

| What you see | What to do |
|---|---|
| The page does not open | `scripts/service.sh status`, then `scripts/service.sh restart`. The log: `scripts/service.sh logs` |
| "Another program uses port 8860" | `lsof -nP -iTCP:8860` shows which one; quit it and run the setup again |
| Claude Code: "not signed in" | `claude auth login` in Terminal, with the account that has the subscription |
| "Codex … has not been tested" | `scripts/setup.sh --agent codex` installs the tested version for LazyWhale |
| No task starts, and the workspace is shown in red | The folder in `workspace.repo` is gone or is not a git repo. Fix it in `~/.config/lazywhale/lazywhale.json` |
| `Host … is not allowed` | Open it at http://localhost:8860 |

## Updating

Settings → Updates shows what is new and has the button. By hand:

```sh
cd ~/lazywhale && git pull && scripts/setup.sh && scripts/service.sh restart
```

Running tasks go on during a restart.

## Removing

```sh
cd ~/lazywhale
scripts/service.sh uninstall         # stops it, and no longer starts it at login
tmux -L lazywhale kill-server        # ends every task session
```

Your data stays until you delete it: `~/.local/state/lazywhale` (tasks, cards, conversations), `~/.config/lazywhale`
(settings and tokens), `~/lazywhale-tasks` and `~/lazywhale-workspace` (the files tasks worked on: look for anything you
still need first). Homebrew, Node, tmux and your agents are ordinary programs; other things may use them.

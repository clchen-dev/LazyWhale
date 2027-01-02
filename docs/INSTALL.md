# Installing LazyWhale

English · [中文](INSTALL.zh.md)

**The easiest way: let your coding agent do it.** Open it and paste this:

```text
Install LazyWhale on this Mac for me and get it running. Follow this guide:
https://raw.githubusercontent.com/clchen-dev/LazyWhale/main/docs/INSTALL-FOR-AGENTS.md
```

It tells you what it is doing, installs what is missing, opens your browser if you have to sign in, and ends with
LazyWhale open at http://localhost:8860. Where to paste it:

| You have | Paste it into | Good to know |
|---|---|---|
| Claude Code | `claude`, in any folder | You are already signed in, so there is usually nothing to do |
| The Claude app | The **Code** tab, with any folder (not the normal chat, which cannot install anything) | It adds the command-line program of Claude Code, which LazyWhale needs beside the app, and your browser opens to sign in: use the same account as in the app |
| Codex | `codex`, in any folder | Codex asks before it leaves its sandbox: allow it. LazyWhale has a Codex of its own, in a version it was tested with, so your browser opens to sign in to ChatGPT once more. Yours stays as it is |
| The ChatGPT app | **Codex** in the sidebar, with any folder (not the normal chat) | As for Codex |
| Another agent, such as Grok or Gemini | Where you give it work on your Mac | It can install LazyWhale, but tasks need a Claude or ChatGPT subscription |

If your agent asks to run a command, allow it. No agent yet? See [By yourself](#by-yourself-in-terminal).

## What you need

- A Mac with macOS 13 or newer. LazyWhale has been tested on macOS only; Windows, Ubuntu and other systems have not been
  tested and are not supported yet.
- A subscription with a coding agent: **Claude** (Pro, Max, Team, Enterprise; the free plan has no Claude Code), or
  **ChatGPT** with Codex. Either one is enough for the chat, the background work and the tasks. Only the apps read through
  a claude.ai connector (Slack, Gmail, Jira, Confluence) need Claude; Slack and Jira also work with a token of yours.
- A few minutes, most of it waiting for downloads.

You do not need to install anything else first. The setup adds what is missing: Node 24, tmux, git and the command-line
program of your agent. With Homebrew it uses that; without it, they go into a folder of LazyWhale's own
(`~/.local/share/lazywhale-tools`), so your Mac's password is not needed.

## What you agree to

- **It runs only on your Mac**, at http://localhost:8860, with your own sign-ins. It starts when you log in.
- **Tasks read and write files and run commands on your Mac.** With Claude Code they ask first; the setup guide and
  Settings → Autopilot also offer "Ask only for risky steps" and "Bypass permissions". Whatever LazyWhale recognises as
  going out (a message, a push, a pull request) is held as a card until you approve it. What it cannot see: [SECURITY.md](SECURITY.md).
- **Tasks use your subscription.** Background work (summaries, memory notes, reading Slack or Jira once you connect
  them) uses it too.
- LazyWhale never merges a pull request.

## By yourself, in Terminal

Open **Terminal** (press ⌘ Space, type "Terminal", press Return), paste this line and press Return:

```sh
curl -fsSL https://raw.githubusercontent.com/clchen-dev/LazyWhale/main/scripts/setup.sh | bash
```

It lists what is missing, asks once, then does the rest. Your browser opens if you have to sign in to Claude or ChatGPT;
only their own page sees your password. If you would rather read the script first:

```sh
git clone https://github.com/clchen-dev/LazyWhale.git ~/lazywhale
cd ~/lazywhale
scripts/setup.sh
```

If it stops, run it again: it does only what is still missing. `scripts/setup.sh --help` lists its options.

Your projects go in `~/lazywhale-workspace`, which LazyWhale makes. To use a folder you already have, pick it in Settings →
General. A task works on its own copy of a project (a git worktree), so the project itself stays as it is.

The setup also answers the question Claude Code asks at its first start (the colours), when it was never started before:
a task would stand still there. `/theme` in Claude Code changes them at any time.

## First steps

1. Open http://localhost:8860. Settings → General switches the language.
2. The setup guide opens by itself. Then write in the chat what you want done; it becomes a task.
3. Connect Slack, Gmail, Jira and others on the **Settings → Connectors** page when you want them. They are off at first.
4. For pull requests on GitHub: install [`gh`](https://cli.github.com), then run `gh auth login`.

Voice input, tokens, more accounts and other settings: [AFTER-INSTALL.md](AFTER-INSTALL.md).

## Troubleshooting

`scripts/doctor.sh`, in LazyWhale's folder, checks everything and changes nothing.

| What you see | What to do |
|---|---|
| The page does not open | `scripts/service.sh status`, then `scripts/service.sh restart`. The log: `scripts/service.sh logs` |
| "Another program uses port 8860" | `lsof -nP -iTCP:8860` shows which one; quit it and run the setup again |
| Claude Code: "not signed in" | `claude auth login` in Terminal, with the account that has the subscription |
| "Codex … has not been tested" | `scripts/setup.sh --agent codex` installs the tested version for LazyWhale |
| No task starts, and "Workspace repo" is shown in red | Only when you named a repo of your own in `workspace.repo`: it is gone or is not a git repo. Fix or remove it in `~/.config/lazywhale/lazywhale.json` |
| `Host … is not allowed` | Open it at http://localhost:8860 |

## On your phone (optional)

LazyWhale shows these steps too: on the Mac in Settings → Plugins → Remote access, and on the phone itself.

1. On the Mac, turn on Settings → Plugins → Remote access and follow its list (Tailscale on the Mac and on the phone,
   signed in to the same account), then scan its code with the phone.
2. For the microphone and notifications, turn on "Enable Tailscale HTTPS access" on that page, then scan the code again:
   the address is new.
3. **iPhone** (iOS 16.4 or later): open LazyWhale in Safari (Edge and Chrome work too) and tap Share (behind `···` when you do not see it) →
   Add to Home Screen → Add. Where there is an "Open as Web App" switch, leave it on. Open LazyWhale from its new icon,
   tap "Turn on" when it asks about notifications, then "Allow". An iPhone gives notifications only to an app on the
   home screen.
   **Android** (needs Google services; not tried on a real phone yet): open LazyWhale in Chrome, tap "Turn on", then "Allow". The home screen is optional.
4. On the Mac, "Send a test" on the same page checks it.

When nothing arrives:

- LazyWhale did not ask: turn notifications on under More on the phone. If More shows the steps again, LazyWhale is open in
  the browser, not from the home screen icon.
- You tapped "Don't Allow": allow LazyWhale in the phone's Settings → Notifications.
- It was on the home screen before HTTPS was turned on: remove that icon and add it again, since the address is new.
- The Mac has to be on and awake, and a Focus mode on the phone can hide notifications.

The icon's name is LazyWhale, or 懒鲸 when the language is Chinese. It keeps the name it was added with.

## Updating

Settings → Updates shows what is new and has the button. By hand:

```sh
cd ~/lazywhale && git pull && scripts/setup.sh && scripts/service.sh restart
```

Running tasks go on during a restart.

## Removing

Remove the APIs (Settings → Models) and the added tools (Settings → Connectors) on the page first: that deletes their keys from
the Keychain.

```sh
cd ~/lazywhale
scripts/service.sh uninstall         # stops it, and no longer starts it at login
tmux -L lazywhale kill-server        # ends every task session still running
```

Your data stays until you delete it: `~/.local/state/lazywhale` (tasks, cards, conversations), `~/.config/lazywhale`
(settings and tokens), `~/lazywhale-tasks` (the files tasks worked on: look for anything you still need first), `~/lazywhale-workspace` (your
projects: keep it), `~/.local/share/lazywhale-workspace` and, if it is there, `~/.local/share/lazywhale-tools` (LazyWhale's own Node, tmux and git). What came
from Homebrew, and your agents, are ordinary programs; other things may use them.

# Installing LazyWhale: instructions for a coding agent

You are Claude Code, Codex or another coding agent, and a person gave you this page to install LazyWhale on their Mac.
Follow it in order. Speak to the person in their language, in plain words: they may never have used a terminal.
(给用户的中文说明在 [INSTALL.zh.md](INSTALL.zh.md)。)

LazyWhale is a local page for running coding agents on tasks. It needs macOS 13 or newer, Node 24, tmux, and the
command-line program of Claude Code or Codex, signed in. One script does all of it: `scripts/setup.sh`.

It has been tested on macOS only. On Windows, Ubuntu or any other system, stop here and tell the person that it is not
supported yet.

## Rules

- **Say what will be installed and get a yes before you install anything.** Step 2 gives you the list.
- **Never ask for a password, a code or an API key in the chat**, and never type one for the person. They sign in
  themselves, in their browser or in Terminal.
- Do not use `sudo`, and do not change their own Claude Code or Codex settings.
- Run the script instead of doing its steps by hand. When it fails, read its message, fix that one thing, run it again:
  it does only what is still missing.
- If your sandbox blocks the network, or writing outside your folder, ask the person to allow the command. Do not look
  for a way around it.

## 1. Get LazyWhale

If you are not already in a copy of it:

```sh
git clone https://github.com/clchen-dev/LazyWhale.git ~/lazywhale
cd ~/lazywhale
```

If macOS offers to install the "command line developer tools", ask the person to accept, wait until that is done, and
run the command again. If `~/lazywhale` is already there, use it; do not delete it.

## 2. See what is missing, and ask

```sh
scripts/setup.sh --check
```

It changes nothing. Exit code 0 means everything is there and running: go to step 4. Exit code 2 means the lines marked
`missing` are to be done.

Ask the person which subscription they have, if it is not clear:

| They have | Use | What they get |
|---|---|---|
| Claude (Pro, Max, Team, Enterprise) | `--agent claude` | Everything |
| ChatGPT with Codex only | `--agent codex` | Tasks run on Codex. The chat, summaries and connections (Slack, Gmail, Jira) need Claude |
| Both | `--agent both` | Everything, and tasks can also run on Codex |

Having the Claude app or the ChatGPT app is not enough by itself: LazyWhale starts the command-line programs, and the
script installs them. The app stays as it is.

Then tell them, in a few lines:

- what is missing and will be installed;
- that LazyWhale runs only on their Mac and starts when they log in;
- that its tasks read and write files and run commands without asking each time, while whatever goes out (messages,
  pushes, pull requests) waits for their approval on the page;
- that tasks use their own subscription.

## 3. Install

**The easy way, when the person is at the Mac.** This opens a Terminal window where they answer the questions and sign
in. Add the `--agent` from step 2:

```sh
scripts/setup.sh --window --agent claude
```

Tell them: a Terminal window is open; press Return to agree; the Mac's password does not show while it is typed; the
browser opens to sign in. Wait until they say it is done, then go to step 4.

**Or run it yourself**, after their yes:

```sh
scripts/setup.sh --yes --agent claude
```

It can take several minutes: give it a long time limit. Its exit code says what comes next:

| Exit code | Meaning | What you do |
|---|---|---|
| 0 | Done | Step 4 |
| 10 | Only a person can do the next step (Homebrew's password, a sign-in, Claude Code's first start) | Show them the command it printed, or run the `--window` form above. When they are done, run it again |
| 1 | Something failed; the reason is above the last line | Fix that, run it again |

To have tasks work in a git repo the person already has, add `--workspace /path/to/repo`. Without it the script makes
an empty one, `~/lazywhale-workspace`.

## 4. Check

```sh
scripts/setup.sh --check --agent claude    # exit code 0: all there and running
scripts/doctor.sh                          # more detail; "ok" and "warn" are fine, "MISSING" is not
```

Then open http://localhost:8860 for them (`open http://localhost:8860`) and tell them:

- The page is in English; Settings → General switches it to 中文.
- With Claude Code: write in the chat what should be done, and it becomes a task. With Codex only: the arrow beside
  **+** starts a task on Codex.
- Slack, Gmail, Jira and others are off until they connect them on the Connections page.

Do not press buttons on the page for them, and do not approve anything there: that page is where the person decides.

## When something goes wrong

| What you see | What to do |
|---|---|
| "Another program uses port 8860" | `lsof -nP -iTCP:8860` shows which. Ask the person before you quit anything |
| LazyWhale did not answer within a minute | Read the end of `~/Library/Logs/lazywhale/server.log` |
| The browser did not open for a sign-in | The address is in the Terminal window; the person can open it by hand |
| Signed in, but the script says not | They may have used an account without a subscription. `claude auth status` shows the account |
| Anything else | `scripts/doctor.sh`, then [INSTALL.md](INSTALL.md#troubleshooting) |

To remove what was installed: [INSTALL.md](INSTALL.md#removing).

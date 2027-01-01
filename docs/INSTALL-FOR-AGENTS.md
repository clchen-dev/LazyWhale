# AI installation guide

For the coding agent that was asked to install LazyWhale: Claude Code, Codex, Grok, Gemini or any other. One command does
the whole install. The person who asked you should have nothing to do but sign in, if they are not signed in yet.

(给人看的安装说明：[INSTALL.zh.md](INSTALL.zh.md)。请用用户的语言和用户交流。)

LazyWhale is a local page for running coding agents on tasks. It needs macOS 13 or newer. It has not been tested on any
other system: on Windows or Linux, stop here and say so.

## 1. Tell them what is coming

If they asked you to install LazyWhale, that is the go-ahead: do not wait for another yes. Say this in their language, in
a few plain lines:

- You are installing LazyWhale and what it needs. That takes a few minutes and no password.
- **Their browser may open once to sign in.** They sign in there, and the install goes on by itself.
- LazyWhale runs only on this Mac, starts when they log in, and uses their own subscription.
- Its tasks read and write files and run commands without asking each time. Whatever goes out (messages, pushes, pull
  requests) waits for their approval on the page.

## 2. Run one command

```sh
curl -fsSL https://raw.githubusercontent.com/clchen-dev/LazyWhale/main/scripts/setup.sh -o /tmp/lazywhale-setup.sh
bash /tmp/lazywhale-setup.sh --yes --agent claude
```

You may read the script first. Choose `--agent`, and how you run it, by who you are:

| You are | `--agent` | How to run it |
|---|---|---|
| Claude Code, in a terminal or in the Code tab of the Claude app | `claude` | With the longest time limit (10 minutes), or in the background |
| Codex, in a terminal or in the ChatGPT app | `codex` | Outside your sandbox: it needs the network and writes in the home folder, so ask for that permission at the start. Allow it 15 minutes |
| Grok, Gemini or another agent | see below | With a long time limit, outside your sandbox if you have one (ask for that) |

LazyWhale works with a **Claude** subscription (everything), a **ChatGPT** subscription (tasks run on Codex; the chat,
the summaries and the connections to Slack, Gmail and Jira need Claude), or both (`--agent both`). If you are neither
Claude Code nor Codex, look for them (`command -v claude codex`, the Claude or ChatGPT app in `/Applications`). Only when
that does not tell, ask which subscription they have.

Their projects go in `~/lazywhale-workspace`, which LazyWhale makes. Tell them where it is at the end, and that they can
pick another folder in Settings → General, for example one that already holds their projects.

The script downloads LazyWhale to `~/lazywhale`, adds what is missing (Node 24, tmux, git, the command-line program of
Claude Code or Codex), writes the settings, opens the browser when a sign-in is needed, starts LazyWhale and opens its
page. It may be run again at any time: it does only what is still missing.

## 3. What its exit code says

| Exit code | Meaning | What you do |
|---|---|---|
| 0 | LazyWhale is running | Step 4 |
| 10 | Nobody signed in within eight minutes | Ask them to sign in when the browser opens, then run the same command again |
| 1 | Something failed; the reason is at the end | Fix that one thing, then run the same command again |
| Your time limit ended it | It was still working, or waiting for the sign-in | Run the same command again |

Do not hand the person commands to type while there is something you can do yourself.

## 4. Finish

The page is open in their browser. Check it (exit code 0: everything is there and running):

```sh
bash ~/lazywhale/scripts/setup.sh --check --agent claude   # the same --agent as above
```

Then tell them, in their language:

> **LazyWhale is ready. Open http://localhost:8860**

and, in a line each:

- With Claude: write in the chat what should be done, and it becomes a task. With Codex only: the arrow beside **+**
  starts a task.
- The page is in English; Settings → General switches it to 中文.
- Slack, Gmail, Jira and others are off until they connect them on the Connections page.

## Rules

- **Never ask for a password, a code or an API key in the chat**, and never type one for them. They sign in themselves,
  in their browser.
- Do not use `sudo`. Do not do the script's steps by hand.
- If your sandbox blocks a command, ask the person to allow it. Do not look for a way around it.
- Do not delete `~/lazywhale` or anything else that is already there.
- Do not press buttons on LazyWhale's page, and do not approve anything there: that page is where the person decides.

## When something goes wrong

| What you see | What to do |
|---|---|
| "Another program uses port 8860" | `lsof -nP -iTCP:8860` shows which. Ask the person before you quit anything |
| LazyWhale did not answer within a minute | Read the end of `~/Library/Logs/lazywhale/server.log` |
| The browser did not open for the sign-in | The address is in the script's output: give it to them as a link |
| Signed in, but the script says not | They may have used an account without a subscription. `claude auth status` shows the account |
| The sign-in does not work from here at all | `bash ~/lazywhale/scripts/setup.sh --window --agent claude` opens a Terminal window that leads them through it |
| Anything else | `~/lazywhale/scripts/doctor.sh`, then [INSTALL.md](INSTALL.md#troubleshooting) |

To remove what was installed: [INSTALL.md](INSTALL.md#removing).

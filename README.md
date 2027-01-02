<div align="center">

**English** | [简体中文](docs/README.zh.md)

# LazyWhale

**A generic, highly customizable, plugin-based agent harness**

You hand it tasks. It manages each one from start to finish, and holds every outward action for your approval.
It runs on top of the coding agents you already have.

![Node 24](https://img.shields.io/badge/node-24-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white)
![React 19](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?logo=sqlite&logoColor=white)
![Runs locally](https://img.shields.io/badge/runs-127.0.0.1%20only-555)

[Install](#how-to-install) · [Config](docs/CONFIG.md) · [Architecture](docs/ARCHITECTURE.md) · [Plugins](docs/PLUGINS.md) · [UI styles](docs/THEMES.md) · [Pets](docs/PETS.md) · [Security](docs/SECURITY.md)

</div>

---

## How to install

**1. Open your coding agent**: Claude Code, Codex, the Code tab of the Claude app, or Codex in the ChatGPT app.

**2. Paste this:**

```text
Install LazyWhale on this Mac for me and get it running. Follow this guide:
https://raw.githubusercontent.com/clchen-dev/LazyWhale/main/docs/INSTALL-FOR-AGENTS.md
```

**3. That's it.** Your agent installs everything and starts LazyWhale. If your browser asks you to sign in, do that; the
rest goes on by itself. When it is done, LazyWhale opens in your browser at **http://localhost:8860**.

It takes a few minutes and no password. You need a Mac and a Claude or ChatGPT subscription that includes Claude Code or
Codex.

> [!NOTE]
> **Tested on macOS only.** LazyWhale has not been tested on Windows, Ubuntu or any other system, and does not support
> them yet. Support for more systems may come later.

<details>
<summary><b>As a Mac app</b> (new, still being tested)</summary>

<br>

Download the `.dmg` of the release marked **Latest** from [Releases](https://github.com/clchen-dev/LazyWhale/releases) (`macos-arm64` for an Apple chip, `macos-x64` for Intel), open it and drag LazyWhale onto
Applications. The app is not signed with an Apple developer account, so macOS stops it the first time: allow it in System
Settings → Privacy & Security → **Open Anyway**. Claude Code or Codex still has to be installed and signed in. More:
[docs/MAC-APP.md](docs/MAC-APP.md).

</details>

<details>
<summary><b>Without an agent</b></summary>

<br>

Paste this line into Terminal. It asks once, then does the same:

```sh
curl -fsSL https://raw.githubusercontent.com/clchen-dev/LazyWhale/main/scripts/setup.sh | bash
```

</details>

What gets installed, first steps, updating and removing: [docs/INSTALL.md](docs/INSTALL.md).

## What LazyWhale is

LazyWhale is a harness for AI agents: the layer around an agent that gives it work, keeps it on track, and decides what it
may do on its own. It runs on your Mac and is built for everyday work.

- **Tasks, managed through their whole life.** Every piece of work is a task. LazyWhale starts it, gives it an agent and a
  copy of the project to work in, puts it to sleep and wakes it, follows up, and cleans up after it.
- **One approval gate for every action.** A message, a comment, a push or a pull request waits in one place until you
  approve, edit or reject it, whichever agent wrote it.
- **On top of the agents you have.** Tasks run on Claude Code or Codex, with your own subscription. You can also add models
  through an API with your own key; running tasks on those comes next.
- **Made of plugins.** Agents, connected apps, voice, automations and the pet are plugins. Turn on what you need, or write
  your own: [docs/PLUGINS.md](docs/PLUGINS.md).

## What it does

| | |
|---|---|
| **A task per piece of work** | Say what you want in the LazyWhale chat, or press **+** for an empty task. LazyWhale makes a task from a template (PR review, fix, reply, report …) or hands your message to a task that already exists. Each task has its own agent session in its own git worktree. |
| **Nothing goes out without you** | Anything a session wants to send (Slack, Jira, Confluence, GitHub comments and reviews, `git push`) is held by the **action gate** as a card. Each card shows the session's confidence and the claims behind it. You approve, edit or reject. Questions come the same way. |
| **One list** | Tasks sit under state tabs (Needs you, In progress, Suggested, Asleep, Closed), with labels, pins and keep-awake. Each task page has its timeline, actions, resources and a live terminal on the session. |
| **It watches for you** | Slack, GitHub, Jira and Confluence are watched on their own cadence, which speeds up when messages come and slows down when it is quiet; Slack is checked most often. Each new message is stored once and grouped with its conversation. It is then routed to the right task, suggested as a new one, or shown to you, with a desktop notification when someone waits. |
| **It cleans up** | When a task ends, LazyWhale releases what it took: the process, the tmux window, the worktree and the branch. Unpushed work stops the cleanup, and LazyWhale asks first. |
| **A pet to talk to** | LazyWhale as a small character on your desktop, above every app, or in a corner of the page. Click it to talk to LazyWhale by typing or voice. It mostly stays in place, breathing and blinking: it shows what LazyWhale is doing, makes a small move now and then or when you point at it, and says a word now and then. You can add your own look: [docs/PETS.md](docs/PETS.md). |
| **And more** | Memory notes learned from your corrections. A daily status that shows today live and each past day's done list. Voice input that runs on your Mac (a small recognizer is built in, more accurate ones are a click away) with your own vocabulary. Automations on a schedule. Export of every conversation. Light and dark. Self-update with release notes. |

## How it works

```mermaid
flowchart LR
  subgraph You
    B["Browser<br/>React page"]
    T["Terminal<br/>tmux attach"]
  end

  subgraph LazyWhale["LazyWhale server · 127.0.0.1:8860"]
    API["HTTP + WebSocket<br/>Fastify"]
    G{{"Action gate"}}
    D["Dispatcher"]
    W["Watch hub"]
    DB[("SQLite<br/>lazywhale.db")]
  end

  subgraph Sessions["tmux socket 'lazywhale'"]
    S1["Claude Code<br/>task M-12<br/>own worktree"]
    S2["Claude Code<br/>task M-13<br/>own worktree"]
  end

  subgraph Outside
    SL["Slack"]
    GH["GitHub"]
    JI["Jira · Confluence"]
  end

  B <-->|"/api · /ws"| API
  T <--> S1
  API --- DB
  D -->|"start / wake"| S1 & S2
  S1 & S2 -->|"hooks: every tool call"| G
  S1 & S2 -->|"MCP: propose_action,<br/>ask_user, report_done"| API
  G -->|"held as a card"| B
  B -->|"approve / edit / reject"| G
  G -.->|"allowed once"| SL & GH & JI
  W -->|"poll"| SL & GH & JI
  W -->|"new messages"| D
```

Every session is wired back to the server two ways:

- **Claude Code hooks** post every tool call, prompt and stop to the server.
- **An MCP server** gives the session tools to declare intent and report progress.

The `PreToolUse` hook runs in every permission mode. That makes the gate the one place every outward write must pass.

### The action gate

```mermaid
sequenceDiagram
  autonumber
  participant S as Task session
  participant G as Gate (PreToolUse hook)
  participant P as LazyWhale page
  participant U as You
  S->>G: propose_action (content, confidence, claims)
  S->>G: the outward call itself (e.g. Slack post)
  G-->>S: refused for now: held as A-42
  G->>P: card A-42 with the exact text
  U->>P: approve (or edit, or reject with a reason)
  P->>S: "A-42 approved"
  S->>G: the same call again
  G-->>S: allowed once, within 30 minutes
```

The rules:

- Reads and local edits pass without a card.
- `gh pr merge`, `kubectl` and similar commands are always refused.
- A changed draft replaces its older card, so you never approve an outdated version.

### A task's life

```mermaid
stateDiagram-v2
  direction LR
  [*] --> proposed: from a message
  [*] --> running: + on the board
  proposed --> ready: you press Go
  ready --> running: a session slot is free
  running --> waiting: a card or question for you
  waiting --> running: you answer
  running --> sleeping: idle 5 min
  sleeping --> running: any message wakes it
  running --> done: report_done
  done --> [*]: teardown after 10 min
  done --> running: you put it back to work
```

### Watching messages

```mermaid
flowchart LR
  H["Watch hub<br/>cadence · deadline · backoff"] -->|look| P["Pollers<br/>Slack · GitHub · Jira · Confluence"]
  P -->|PollResult + commit| I["ingest<br/>one transaction"]
  I -->|"each message once<br/>(INSERT OR IGNORE)"| C[("signals +<br/>conversations")]
  I -->|then| K["move the source's cursor"]
  I -->|publish| L1["Notify<br/>one per conversation"]
  I -->|publish| L2["Route<br/>task · suggestion · note"]
  I -->|publish| L3["Card freshness ·<br/>review tasks · summaries"]
  H -.->|"hung look: abort, retry<br/>3 failures: down, notify"| H
```

Each source's wait adjusts by itself: back to the shortest after a look that brought something new (or after you sent
a message there), then 1.5 times longer with each look that brought nothing, up to the longest. The chip shows the
longest; its tooltip shows the wait now.

| Source | Work hours | Otherwise | What counts |
|---|---|---|---|
| Slack | 2 → 10 min | 5 → 30 min | @mentions, DMs, new replies in threads you take part in |
| Gmail | 5 → 30 min | 15 min → 1 h | mail to you, replies in threads you wrote in |
| Personal Gmail, QQ Mail | 5 → 15 min | 10 → 30 min | the same, read straight from the mailbox (IMAP, read only) once you connect it on the Connections page |
| GitHub | 5 → 30 min | 15 min → 1 h | review requests, mentions, assignments, activity on your PRs |
| Jira | 10 → 30 min | 30 min → 1 h | assignments, comments that mention you or land on your tickets |
| Confluence | 30 min → 1 h | 1 h | mentions, comments on your pages |

How the watch hub keeps every source looking, and keeps a message from being missed or counted twice:

- **Deadline.** A hung look is stopped by a watchdog, and its late answer is dropped.
- **Cursor after storage.** A source's cursor moves only after its messages are stored.
- **Once by id.** Each message is stored once, by its id.

A conversation keeps a summary of its earlier messages and its last three messages as written. A new reply in a
thread already on the page is notified like the first message. Details:
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## What it runs on

`scripts/setup.sh` puts all of this in place; `scripts/doctor.sh` checks it.

| | |
|---|---|
| macOS 13 or newer | The only system it has been tested on. LazyWhale uses launchd, the Keychain and macOS notifications, so Windows and Linux do not work yet. |
| Node 24 | Runs the server and builds the page. |
| Claude Code or Codex | Your own sign-in. The chat, the summaries and the message watchers need Claude Code; tasks run on either. |
| A folder for your projects | `~/lazywhale-workspace`, which LazyWhale makes. Pick another one in Settings → General. |
| Optional | `gh` for GitHub; your claude.ai connectors for Slack, Gmail, Jira and Confluence. |

Everything you can add later is in [docs/AFTER-INSTALL.md](docs/AFTER-INSTALL.md).

## Develop

```sh
cd app
npm install
npm run dev              # server with reload on :8861, page with hot reload
npm run typecheck        # before every commit
npm test -- <name>       # a test, an area or a plugin, on throwaway data; --all: every test
```

- Read [AGENTS.md](AGENTS.md) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) first. Together they cover:
  - the rules (the gate, secrets, tests on throwaway data);
  - where each concern lives;
  - how to add a source, a setting or a UI style.
- Commit messages are release notes. Settings → Updates shows them to every teammate, and a commit hook checks them.
- Check page changes in a browser at desktop and phone width, light and dark.

### Layout

Four folders: the app itself, and the three you may want to open on their own.

```
app/                 LazyWhale itself
  app/server/src/          the server (Fastify, SQLite)
    index.ts             HTTP, WebSockets, timers
    gate.ts              the action gate
    tasks.ts             task states and teardown
    sessions.ts          tmux, hooks, transcripts
    core/                message bus, extension host, coding agents, connections
    signals/             readers for Slack, Jira, GitHub, Confluence
    plugins/             LazyWhale chat, message watchers, daily status
    …                    memory, inbox, UI styles, self-update
  app/server/test/         one test script per feature
  app/web/src/             the page (React 19, TanStack Router and Query, xterm.js)
  app/shared/src/          types shared by server and page
  packages/            the plugin SDK and the process plugins run in
  themes/              the built-in UI style (lazywhale)
  pets/                the built-in pet look, the logo's whale (lazywhale)
  looks/               how coding agents look in the terminal
  desktop/             the pet's desktop window (Electron, installed on its own)
  mac/                 the Mac app, a window around the server (Tauri)
plugins/             Codex, Slack, Gmail, GitHub, Jira, Confluence, other mail, voice, pets, automations, history
docs/                install guides, config, architecture, plugins, themes, pets
scripts/             setup, doctor, service, update, tests, commit-message check, pet drawings
```

## Update

LazyWhale checks the branch its checkout follows every hour. When there are new commits, a line at the foot of the left column says so.
Settings → Updates lists what each commit brings and has the button that pulls, rebuilds and restarts the server. If
the new commit does not come up, LazyWhale goes back to the old one.

## Licence

[MIT](LICENSE). The font and the price list below keep their own.

## Credits

The session plumbing (tmux, hooks, transcript tailing, sleep and wake, the web terminal) comes from the earlier cockpit
projects LazyWhale grew out of.

The terminal font is Meslo LGS (`app/web/src/fonts/`), copyright 2009, 2010, 2013 André Berg, Apache License 2.0
(`app/web/src/fonts/LICENSE.txt`).

Model prices (`app/server/src/core/apiPrices.json`) come from [models.dev](https://models.dev), MIT licence, copyright 2025 models.dev (`apiPrices.LICENSE`).

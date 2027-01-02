# LazyWhale architecture

A map of the code for an engineer or an AI agent that is new to it. It says what runs, where each concern lives, how
the main flows go, and how to extend LazyWhale. When this file and
the code disagree, the code wins and this file should be fixed.

## In one paragraph

LazyWhale is a local task cockpit for coding agents (Codex, Claude Code, or a model API through OpenCode: any one is
enough), one install per person on their Mac. A Node server (Fastify, SQLite) runs on 127.0.0.1:8860 and serves a React
page. Each task gets its own session of the agent in use; the steps of a plugin's agent reach the gate through
`core/executors.ts`. A Claude Code session is started by the server in
tmux (socket `lazywhale`) inside a git worktree. It is wired back to the server two ways: Claude Code **hooks**
(every tool call, prompt and stop is posted to the server) and an **MCP server** (tools such as `propose_action`,
`ask_user` and `report_done`). The hooks feed the **action gate**, which holds every outward write (Slack, Jira,
Confluence, GitHub, git push, CI and deploy jobs) until the user approves it on the page. Around that core sit **plugins**
(`app/server/src/plugins/`), each in its own folder, talking to the core and to each other only through a message bus
(topics and requests, docs/PLUGINS.md): LazyWhale chat (the dispatcher that turns chat messages into tasks), the message
watchers (Slack, Gmail, QQ Mail, Jira, GitHub, Confluence), voice input, pets, the daily status and automations. The core keeps
tasks, sessions, the gate, the inbox, follow-ups, memory notes, UI styles and self-update.

## What runs

```
 Browser (React page, web/)                         Your terminal (optional)
   │  HTTP /api/*   WebSocket /ws (live events)        │  tmux -L lazywhale attach -t M-12
   │                WebSocket /ws/term (terminals)     │
   ▼                                                   ▼
 LazyWhale server (app/server/src/index.ts, Fastify, 127.0.0.1:8860) ── SQLite ~/.local/state/lazywhale/lazywhale.db
   │  starts / wakes / sleeps                     ▲            + files in ~/.local/state/lazywhale/
   ▼                                              │
 tmux socket "lazywhale": one session per task         │ hooks: POST /api/hooks/:event  (claude-hooks.json, gate-hook.sh)
   └─ claude (Claude Code CLI) in the task's      │ MCP:   mcp-stdio.ts ─▶ POST /api/mcp/*  (mcp.json)
      worktree, --settings hooks --mcp-config ────┘ both carry X-WS-Secret (dataDir/hook-secret)
   │
   ▼ outward calls (gh, Slack/Jira MCP, git push …) pass the PreToolUse hook → the gate holds or allows them
```

Other processes the server starts for short jobs: `claude -p` (tool-less, JSON-schema output) for the dispatcher,
briefs, the daily status, memory drafts and voice cleanup; `git` and `gh`; for voice, TinyASR's own program, `sherpa-onnx-offline` (X-ASR), a Python worker (Qwen3-ASR) or `whisper-cli`.

## Repository map

LazyWhale itself is in `app/`. `plugins/`, `docs/` and `scripts/` sit beside it. The npm
workspace is `app/` too (`package.json`, the lock file, `node_modules`), so npm runs there; its postinstall links
`plugins/node_modules` to `app/node_modules`, because a plugin finds its packages from its own folder up. The top holds only
the README, `AGENTS.md` and the licence, which GitHub recognises only there.

| Path | What is there |
|------|---------------|
| `app/server/src/` | The server: one module per concern (table below). Entry point `index.ts`. |
| `app/server/test/<area>/`, `app/web/test/`, `plugins/<name>/test/`, `packages/<name>/test/` | Tests, beside the module they test, one `.mts` file per feature: a script that asserts and exits with an error when something is wrong. `scripts/test.mjs` runs them (see Testing). Shared stand-ins are in `app/server/test/lib/`. |
| `app/shared/src/index.ts` | Types and constants shared by server and page: task states, `Settings`, `ServerEvent`, the daily status and UI style shapes. Change a shape here first. |
| `app/shared/src/shortcuts.ts` | The keyboard shortcuts: the first keys, matching a press, and which keys are refused. The page listens through `app/web/src/lib/shortcuts.ts`; the page to change them is `app/web/src/components/Shortcuts.tsx`. |
| `app/web/src/` | The page: React 19, TanStack Router and Query, xterm.js, one stylesheet `styles.css`. |
| `app/themes/` | The built-in UI style (`lazywhale`): `theme.json` plus `theme.css`. Format: `docs/THEMES.md`. |
| `app/pets/` | The built-in look of LazyWhale's pet (the logo's whale, `lazywhale`): `pet.json` plus frames, drawn by `scripts/pets.py`. Format: `docs/PETS.md`. |
| `app/desktop/` | The pet's desktop window: a small Electron app (`main.cjs`, `preload.cjs`, `watchdog.cjs` which reloads a page that goes quiet) that loads `/pet`; installed on its own (`npm install --prefix desktop`) and run by `plugins/pets/src/desktopPet.ts`. |
| `app/mac/` | The Mac app (Tauri, Rust): a window around the LazyWhale server, which it starts, watches, updates and stops, or only shows when one already runs. Built by `scripts/mac-app.sh`; `.github/workflows/release.yml` makes every merge a test version, `release-resume.yml` goes on with one whose check at Apple takes long, and `release-promote.yml` makes one the stable version (test: `macrelease`). See `docs/MAC-APP.md`. |
| `scripts/` | `doctor.sh` (setup check), `service.sh` (launchd), `update.sh` (restart after an update, with rollback), `commit-msg.mjs` and `hooks/` (the release-note commit check), `statusline.sh`, `ci.sh` (typecheck, page build and tests on GitHub, `.github/workflows/_test.yml`: on `/ci` in a pull request and for every release), `release/` (the steps of a release, used by the `release*.yml` and `_mac-*.yml` workflows: number, certificate, Apple's check, publish, make stable), `audit.mjs` (reported security problems in every lock file; weekly in `.github/workflows/security.yml`, with CodeQL; test: `audit`). |
| `docs/` | `INSTALL.md` and `INSTALL.zh.md` (setup, per agent), `INSTALL-FOR-AGENTS.md` (the page a person hands to their agent), `AFTER-INSTALL.md` (apps, voice, settings), `MAC-APP.md` (the Mac app and how it is built), `ARCHITECTURE.md` (this map), `THEMES.md` (UI styles), `PETS.md` (pets). |
| `app/lazywhale.config.example.json` | Every config key with an example. The real `lazywhale.config.json` is git-ignored. |

### One repository, several clients

The Mac app, the page and the server stay where they are. A phone app, when there is one, gets a folder of its own,
`app/mobile/`; today a phone uses the page (`app/web/src/phone/`), and `plugins/mobile/` is only the switch for that.

| Shared by every client | A client's own |
|------------------------|----------------|
| `app/shared/` (types, states, words), `app/packages/*-contract`, `app/packages/language`, `languages/`, `app/themes/*/theme.json`, the server's `/api` and its live events | Its screens, the permissions it asks for, its build files and lock file, its workflow, its signing |

- Shared code imports neither Node nor a browser; `app/server/test/system/sharedcode.mts` checks it.
- A client is not in the npm workspace list unless it is an npm package, and its native build never runs in `scripts/ci.sh`.
  `scripts/mac-app.sh` leaves `app/mobile/` out of the Mac app.
- Plugins stay in `plugins/`. They run beside the server, on the Mac; a client shows what they offer and never loads them.
- Signing keys belong to a client's own GitHub environment. `release` is the Mac app's.
- `release.yml` runs on every merge, with no path filter: the Mac app holds the server, the page, the plugins and the
  languages, so nearly every change is in it. Once `app/mobile/` exists, a merge that touches only that folder or `docs/`
  can skip it (`paths-ignore`).

## Server modules

Grouped by concern. "Go here when" says which file to open for a kind of change.

| Concern | Files | Go here when |
|---------|-------|--------------|
| HTTP, WebSockets, timers | `index.ts`, `core/webGuard.ts` (who may call: this Mac, its Host, its Origin, Fetch Metadata, an allowed browser's key; the security headers and the page's CSP), `core/browsers.ts` (the browsers the user allowed: the dialog, their keys; the page's side is `app/web/src/lib/browser.ts` and `components/LetIn.tsx`), `core/remote.ts` (the user's own phone, over a private network: which name, which account; opened by `plugins/tailscale`) | A core endpoint, a live event, or a core periodic job (the `every(...)` list near the end). It starts the plugins before it listens. A route that a program (not the page) must write to without an Origin goes in `NO_ORIGIN`. |
| Plugin host | `core/bus.ts` (topics and requests), `core/plugins.ts` (start, context, timers, routes, on/off), `core/contracts.ts` (every bus name with its types), `core/http.ts`; the built-ins listed in `plugins/index.ts` | A new plugin, a new request between core and a plugin, or a new topic (docs/PLUGINS.md). A plugin's `paths` let its routes answer 503 while it is off. |
| Config and settings | `config.ts` (the config home `~/.config/lazywhale`: `lazywhale.json`, `plugins/<id>.json`, `secrets/`; read once at start; docs/CONFIG.md), `settings.ts` (page switches, stored in the `kv` table) | A new config key or page setting. |
| Database | `db.ts`, `core/migrations.ts` (versions, backups), `core/migrations/` (the numbered migrations) | A new table or column (`CREATE TABLE IF NOT EXISTS`, `addColumn`); a change that rewrites data is a migration. |
| Tasks | `tasks.ts` | Task states, the queue of what waits on you, reopen, finish, teardown. |
| Chat model and reasoning | `core/sessionModel.ts`, `app/web/src/components/ModelPick.tsx` | A button in the chat's message box, and in Settings → Models, opens a menu with both. Settings saves a default for each agent and remembers the effort for each model. A task can pin its own pair per agent or follow the default. The next message waits for the current turn to finish before resuming with the new choice. Claude Code takes CLI flags, Codex reports models and efforts, OpenCode reports its free models and those of the subscription. An agent that says which model runs when none was chosen (`standard`) has it checked in the menu; when that changes, by a sign-in or a sign-out, sessions that follow it start again with the new one. |
| Microphone | `app/web/src/lib/microphone.ts`, `app/mac/src/main.rs`, `app/desktop/main.cjs` | The recording button asks the host for microphone permission before web capture. macOS prompts once per app. Only a denied decision leads to a System Settings button. Browsers use their own prompt. |
| Sessions | `sessions.ts`, `tmux.ts` | Starting, resuming, sleeping, waking Claude Code; hooks; transcript tailing; the web terminal. |
| Claude accounts | `core/accounts.ts` (the accounts, signing in, which one is next, which one is the primary), `core/accountStrategy.ts` (the strategies: the order they are used in), `core/accountUsage.ts` (how much is used), `core/loginExpiry.ts` (the daily reminder before a login runs out), `core/accountRoute.ts` (which one a session is on, the pause), `core/accountConnector.ts` (connector calls through the primary, or through another signed-in account the call names: its card says so (`actions.account`), and no rule, grant, plan or approval made for the primary lets such a write through), `core/borrowed.ts` (the apps each account of each agent is connected to, by name and state, for the Connectors page; other agents answer through the SDK's `apps`; and which of them the message watcher may read, each as a part of its own, `via:<agent>:<account>:<app>`), `core/claudeTools.ts` (which tools such an app has and which only read, asked without a model), `core/lentReads.ts` (one look at such an app, as its account, with those tools only), `core/reportHelper.ts` (report calls through it, each in a short interactive session), `app/web/src/components/Accounts.tsx` | Several Claude accounts: adding one, the order they are used in, what only the primary does. |
| Templates | `templates.ts` | Kinds of task (`pr-review`, `own-fix`, `reply`, `ai-developer`, …), their kickoff prompts, and the role every session gets. |
| The gate | `gate.ts`, `core/actions.ts` (the action classes: ceilings, refusals, old names), `core/classify.ts` (a call in neutral shape, the adapters asked in order, fail closed), `adapters/` (one file per system: its classify and fixtures), `core/gateHarden.ts` (the second look: LazyWhale's own API and hook files, writes the classifier missed), `core/gateShadow.ts` and `gateLegacy.ts` (shadow comparison until the switch), `core/ghWords.ts` (a gh command read as gh reads it), `core/gitCalls.ts` (the git commands of a shell command, each with its folder), `core/diff.ts` (a diff with its place kept), `core/sentFiles.ts` (the files a command writes and sends), `secrets.ts` (the secret check, first in PreToolUse; with LazyWhale's own API, `system.self`, the hard rules), `core/workspaceScript.ts` (the workspace's own script, run only from the base branch), `core/harnessStamp.ts` (the harness stamp rule for reviews and other GitHub and Jira writes, off by default), `cards.ts`, `permitReview.ts`, `recheck.ts`, `freshness.ts`, `brief.ts`, `reviewDigest.ts`, `app/web/src/lib/preview.ts` (the text of a card as its readers will see it, nothing hidden) | What is held, how a card is built and decided, levels and promotion, permission prompts. |
| MCP tools | `mcp-stdio.ts` (the stdio server sessions run), `mcpRoutes.ts` (its HTTP routes: secret, which task a call is for), `mcpApi.ts` (the server side), `core/longWait.ts` (a long wait in requests short enough to come back) | A new tool for task sessions. |
| One question to an AI | `core/askAi.ts` (to the agent or API in use, or another when that one is not set up), `core/inUse.ts` (which one is in use), `claudeJson` in `uploads.ts`, `agentAsk` in `core/executors.ts` (a plugin's `ask`), `askApi` in `core/modelApis.ts`, `llmLog.ts` (the records) | Anything LazyWhale itself wants answered: the chat, briefs, memory, titles. Never start one agent's program for it directly; docs/MODEL-ACCESS.md. |
| Model APIs | `core/modelApis.ts` (the model APIs the user added on Settings → Models: testing, keeping, changing), `core/apiProviders.ts` (one entry per provider), `core/apiUse.ts` (tokens and cost per day in `api_use`), `core/apiPrices.json` (from models.dev, renewed with `scripts/api-prices.mjs`), `core/keychain.ts` (keys typed in on the page, shared with the added tools), `modelApiRoutes.ts`; page: `app/web/src/components/ModelApis.tsx` |
| Added tools | `core/addedTools.ts` (the servers the user pasted in on the Connectors page: keys in the Keychain, connecting, calls on a task's behalf, releases), `core/toolPaste.ts` (reading a link, a command or JSON), `core/toolLogin.ts` (signing in in the browser), `addedToolRoutes.ts` (the page's routes) | Tools from outside that tasks may use; docs/CONNECTIONS.md. |
| Local tools | `core/localPreset.ts` (what a description of one holds), `core/chromeTool.ts` (Chrome), `core/localTools.ts` (their states on the page, the routes), `local-tools/<id>/` (the exact package to install) | Programs on this Mac that LazyWhale sets up; they run as added tools, but their own rules say which call waits; docs/LOCAL-TOOLS.md. |
| Resources | `ledger.ts` | What a task holds (worktree, window, port, process) and releasing it; the sweeper. |
| Talking to LazyWhale | `plugins/dispatcher/` (the LazyWhale chat), `taskChat.ts` (a task's LazyWhale tab), `inbox.ts` | How a message becomes a task or reaches one. |
| Requests and feedback | `feedback.ts` (the one task that changes LazyWhale, and what it is told), `plugins/feedback/` (shows the page), `app/web/src/routes/Feedback.tsx`, `app/web/src/components/Side.tsx` (`FootRow`, its button), `app/web/src/components/FeedbackButton.tsx` (whether it shows, and Back) | Every request about LazyWhale itself goes to one task; docs/DESIGN.md, "Requests and feedback". |
| Setup guide | `core/guide.ts` (when it shows by itself, what each agent still needs), `core/agentInstall.ts` (fetching, checking and unpacking an agent; Claude Code's own installer), `plugins/guide/` (shows the page), `app/web/src/routes/Guide.tsx`, `app/web/src/components/GuideButton.tsx` (its row in Settings) | A new agent: `install`, `need` and `signIn` in its plugin; docs/DESIGN.md, "Setup guide". |
| Signals | `core/connectorList.ts` (the apps and their parts, from the plugins' manifests), `core/filledIn.ts` (what an app must know about the user first, filled in on the Connectors page). The watchers plugin `plugins/watchers/` (`connections.ts` the connectors: one row per sign-in with its parts, `ways.ts` how each is signed in, `watches.ts` what is watched and how often, `hub.ts` the scheduler and watchdog, `watchers.ts` ingest and listeners, `conversations.ts`, `rank.ts`, `context.ts`); the source readers in core `signals/` (`slack.ts` + `slackApi.ts`, `gmail.ts`, `github.ts`, `jira.ts` + `jiraClaude.ts`, `confluence.ts`, `claudeJson.ts`, `types.ts`) and `signals/connectors.ts` (whether the claude.ai connectors the readers use are set up: `claude mcp get`, no model call), `slackNames.ts`, `prFollow.ts`, `follow.ts` | Watching Slack, Gmail, GitHub, Jira, Confluence; the connector check; follow-ups. Jira is read with an API token or, without one, through Claude Code's Atlassian connector (`signals.jiraVia`); read tickets with `ticketFacts`, never with `api` directly. |
| Memory | `memory.ts` | Notes drafted from your corrections, confirmed on the page, read by prompts; the nightly limits on the index and on long notes. |
| Daily status | `plugins/daily-status/` | The Work stats tab: one versioned JSON file per day in `dataDir/agents/daily-status/`. |
| Automations | `plugins/cron/` at the top of the repo, in the extension host (docs/PLUGIN-SPEC.md): `store.ts` its own database, `runner.ts` the scheduler, runs and cards; `understand.ts` what your words mean; `app/server/src/automation.ts` the talk in the chat before one is made; `app/packages/cron-contract` the expression, `app/shared/src/cronWords.ts` the same in words; `app/web/src/routes/Cron.tsx` the tab; `core/zone.ts` the Mac's time zone rules for Node. That a dry run sends nothing is held by the core: `core/noOutward.ts`. |
| Plugin search | `core/pluginCatalog.ts` (lists the plugins on the main branch of LazyWhale's GitHub repository), `app/web/src/components/PluginSearch.tsx`, `app/web/src/lib/pluginMatch.ts` | Settings → All plugins → Find plugins on GitHub. It reads manifests and languages of one commit, never code, and only when somebody searches; the list is kept in the data folder. It installs nothing: installing a plugin apart from LazyWhale, with its source and commit checked, is not built. |
| Extension host | `app/packages/plugin-sdk` (what a plugin sees), `app/packages/plugin-host` (its process; `programs.ts` the programs plugins run and how they are ended), `app/server/src/core/extensions.ts` (what plugins may do here), `app/server/src/core/pluginUsage.ts` (what each plugin does and uses) |
| Is the network up | `core/reach.ts` | The internet first (Apple's captive-portal page, over whatever the Mac is connected to), then the service of every agent that is on (`service` in its plugin's manifest) and of each model API. `collectors/status.ts` asks every 10 minutes, every minute while something fails, and at once when the Mac joins another network. |
| Other coding agents | `app/server/src/core/executors.ts` (starts their sessions, turns each step they ask about into a gate call), `plugins/codex/` (how to talk to Codex). `plugins/opencode/` runs a task on a model API of the user's, in LazyWhale's own sandbox (`core/box.ts`) and through its model port (`core/modelPort.ts`); docs/MODEL-ACCESS.md. Its second agent, `opencode-go`, is OpenCode on its own models: the free ones without an account, more with the account's Go subscription (`models.ts`: which are offered, never one paid by use). It is confined like Grok and answers the main chat able to do nothing (`question.ts`): its one tool, `read`, is always refused, and is there because OpenCode's server turns down a free request without it. An agent on free models (`ExecutorCheck.free`) is not changed to unasked: only the end of the setup guide or the user chooses it. `plugins/grok/` runs one on the user's Grok account: its sandbox reaches only LazyWhale's port, whose proxy lets it through to the hosts its manifest names (`box: { hosts }`), and it has no shell: its commands are LazyWhale's tool `run`, in a second sandbox without network. Claude is still built in: `sessions.ts`. Which one does the work is one choice in Settings → Models (`core/inUse.ts`); when it changes, every task, also a resident one, is handed over at its next message (`core/handover.ts`). A message sent during a reply is kept until that reply ends (`keptFor` in `sessions.ts`); if the new agent cannot start, the message stays, with the reason, and never goes to the one before. The page's terminal for a session that is not Claude's is `app/server/src/agentTerminal.ts`: the agent's own program where its plugin can attach one to a running session (`Executor.terminal`), else the conversation drawn as a terminal (`core/talkTerminal.ts`); what is typed in either is the user's message, and steps go through the gate as before Codex's own program is Codex's screen, connected to the session's server through `plugins/codex/src/terminal.ts`: that server does whatever a connection asks, so the screen gets a socket of its own where only reading the conversation, the user's words and stopping a turn go through, and it is never sent a question about a step. |
| Voice | `plugins/voice/src/` (`voice.ts`, `qwen.ts` with `qwen_worker.py`, `small.ts` with `small/hear.c`, `xasr.ts`, `modelInstall.ts`, `qwenInstall.ts`, `wav.ts`, `voiceDict.ts`, `voiceRecordings.ts`) | The speech recognizers (`ENGINES` in `voice.ts`; [below](#voice-input)), downloading the ones that do not come with LazyWhale, the optional Claude cleanup, the team dictionary, kept recordings. |
| UI styles | `themes.ts` | Loading `app/themes/` folders and building the stylesheet. |
| Pets | `plugins/pets/src/` (`pets.ts` looks, `desktopPet.ts` the desktop window's supervisor) | Loading `app/pets/` looks; starting, adopting, restarting and stopping the Electron window in `app/desktop/`. |
| Conversations export | `plugins/history/src/` (`index.ts` the commands and the zip, `write.ts` the files in it) | Reads the kept conversations through `ctx.conversations`, writes them as Markdown and JSON with the notes for other agents, and puts one zip in Downloads. The page is `app/web/src/components/TalkExport.tsx`. |
| Self-update | `update.ts` | Checking the followed branch, release notes, pulling and restarting. |
| Notifications | `notify.ts`, `push.ts` | Desktop notifications: the Mac app first, then a browser page, macOS' osascript otherwise; the page's side is `app/web/src/lib/notify.ts`, the settings `app/web/src/components/Notifications.tsx`. `push.ts`: the same ones, and each card that waits on the user, to the phones that joined (Web Push; `app/web/public/push.js` shows them, `app/web/src/lib/push.ts` joins). |
| Machine status | `collectors/status.ts`, `core/budget.ts` (LazyWhale's own budgets), `core/llmSlots.ts` (the limit on background model calls), `core/retention.ts` (what is kept, nightly), `core/viewers.ts` (who is looking), `core/snapshot.ts` (what the page loads) | CPU, memory, disk, claude processes; the status strip's connections (workspace, WARP, GitHub, each claude.ai connector in use, each watcher); LazyWhale's own use against its budgets. |
| Logs | `core/log.ts` (`logger('<module>')`: every line of LazyWhale and its plugins), `core/secretText.ts` (finds and masks secrets in text), `app/web/src/components/Logs.tsx` | What is written down when something goes wrong, and where it is read. |
| A task's web pages | `pages.ts` | Reports a session made for the user: kept in `pagesDir` (`<task>-<name>/`), listed on the overview, opened as files in the user's browser. Never served by LazyWhale: a page's script would run beside the Approve buttons. |
| Search, links, uploads, harness | `search.ts`, `taskLinks.ts`, `uploads.ts`, `harness.ts`, `workspace.ts`, `projects.ts` | The ⌘K palette, a task's tickets and PRs, pasted images, which harness drove a run, the workspace repo check. |
| Shell helpers, i18n | `sh.ts` (`run`), `languages.ts` (the language files), `core/systemLanguage.ts` (this computer's language, for "System"), `core/phoneApp.ts` (the name on a phone's home screen), `i18n.ts` (`tr('key', { values })`), `bus.ts` (`broadcast`, `changed`, `onChanged`) | Running a command; the text in the set language; publishing a change. |

## Voice input

The page makes a 16 kHz WAV of each recording (`web/src/lib/wav.ts`), so nothing on the Mac has to convert it; `ffmpeg` is only asked for what
is something else, such as an older kept recording. One of four recognizers turns it into text, all on this Mac:

| | Size | Words wrong, mixed / Chinese / English | How it runs |
|---|---|---|---|
| TinyASR, built in | 52 MB, 37 MB of the download | 20 / 14 / 31 % | `small/hear.c`, a process per recording, 130 MB of memory. Takes the words to expect |
| X-ASR | 170 MB download | 13 / 10 / 18 % | `sherpa-onnx-offline`, a process per recording, 700 MB. Long recordings go in pieces of 5 to 14 s, cut in the pauses |
| Qwen3-ASR 1.7B | 2.7 GB download | 12 / 10 / 19 % | A Python worker that stays for 10 minutes, 2 to 4 GB. Takes the words to expect. Apple chips only |
| Whisper | Installed by hand | Depends on its model | `whisper-cli`, a process per recording |

The numbers are from 2027-01-02, on public recordings of real conversations with much noise and slang (clear speech is far better for all of
them); measure again on the same files when one changes. `settings.voiceEngine` is `auto` until you pick one: the best one that is on the Mac,
so a new install works at once and downloads nothing by itself. Picking one that is not there downloads it (`scripts/voice-xasr.sh`, `voice-qwen.sh`).
When the one picked is missing, fails or hears no words, `standIn` asks another one, and the recording keeps why. TinyASR is built from its source by
`scripts/voice-small.sh`, inside `scripts/mac-app.sh`; from source LazyWhale has it after running that script once.

## Data

**SQLite** (`dataDir/lazywhale.db`, WAL). Tables: `tasks`, `sessions`, `events` (each task's timeline), `actions` (gate
cards), `proposals` (what a session declared before a held call), `asks` (questions to the user), `resources` (the
ledger), `dispatch` (the LazyWhale chat), `inbox`, `signals`, `conversations`, `memory`, `memory_log`, `memory_use`, `harness`,
`harness_runs`, `resolved`, `task_keys`, and `kv` (settings and small state).

**Files** in `dataDir` (`~/.local/state/lazywhale`, `LAZYWHALE_DATA` in tests; the folder is set to 0700 at every start): `claude-hooks.json`, `gate-hook.sh`, `mcp.json`
and `hook-secret` (written at start, used by sessions); `sessions/` (role prompts); `uploads/`; `voice/` (dictionary,
recordings); `accounts/<id>/` (an added Claude account's own Claude Code profile); `agents/daily-status/<date>.json`; `models/` (whisper, X-ASR, Qwen3-ASR); `voice-qwen/`, `voice-qwen-uv/` (the Python of Qwen3-ASR); `app/themes/` (your own UI styles); `jira-token`
(optional, mode 600, never copied anywhere; without it Jira is read through Claude Code's Atlassian connector).

**Logs** (`dataDir/logs/<day>.jsonl`, days in UTC, folder 0700, files 0600): one JSON object a line with the time, the level, who
wrote it (a module or a plugin) and, for a plugin, the call and its task. Secrets are masked before a line is kept, one source
writes at most 120 lines a minute, and a day's file goes after 7 days. Warnings and errors are also printed to the server's own
log. Read in Settings → About, and for one plugin on its page (`GET /api/logs`).

**Outside LazyWhale**: task worktrees under `taskRoot`; the folder of the user's projects (`projects.ts`, `~/lazywhale-workspace`), or their own workspace repo (`workspace.repo`) instead; LazyWhale's own empty repo that task folders are cut from without it (`~/.local/share/lazywhale-workspace`); the user's Claude Code memory
folder (`memory.dir`), written when the user confirms a note on the page, and in automatic mode by LazyWhale, which keeps the old text for Undo.

## Main flows

**1. A message becomes a task.** The user types in the LazyWhale chat → `POST /api/dispatch` → `plugins/dispatcher/dispatcher.ts` makes one
tool-less `claude -p` call that picks: answer, new task (with a template), pass to an existing task, or a request about
LazyWhale itself (`feedback.ts`, always the same task) → `tasks.ts`
creates the task (state `proposed`, or `ready` when started) → `sessions.ts` creates a worktree and starts
`claude` in tmux with the template's kickoff prompt and the role (`--append-system-prompt`).

**2. A session works.** Claude Code runs in the worktree. Every tool call posts `PreToolUse` to
`/api/hooks/PreToolUse`; prompts post `UserPromptSubmit`; stops post `Stop`. `sessions.pollTranscripts()` tails the
transcript every 2 s for the page's console. The session reports with MCP tools (`report_progress`, `add_evidence`,
`request_resource`), which land as `events` and `resources`. Idle sessions sleep after `sleepAfterMin`; any message
wakes them (`--resume`).

**3. An outward write is held.** The session calls `propose_action` (exact content, confidence, claims), then makes
the call → the `PreToolUse` hook reaches `gate.ts`, which classifies it through the action adapters into a neutral class and its adapter (`code.push` · git, `chat.post` · slack, `ticket.comment` · jira …),
matches it to the proposal, and refuses it with an action id → a card appears under "Your call" →
the user approves, edits or rejects → LazyWhale messages the session; on approval the hook lets that one call through.
Some classes go out without a card (own branches, Loki reads). What else goes out with no card is the table of auto rules, each with its own switch (Settings → Auto rules). A session may hand in a set of writes as one plan (`plans.ts`), decided on one card; whether its approved items then go out with no card each is one of those rules.

**4. A question.** `ask_user` creates an `asks` row and a card; the user's answer is typed into the session
(`deliverAnswer`), which also reopens a finished task.

**5. A task ends.** `report_done` (with `left` when work remains, which keeps it open and sets a follow-up) → `done`
→ after a grace period `teardownDue()` releases what the ledger holds, in order (process, window, worktree, branch).
Unpushed work blocks the teardown and asks first. A task that never started (`neverStarted` in `tasks.ts`: blocked and not
closed) has no such work: its card offers Try again and Drop, and a message to it starts it again. Test: `notstarted`.

**6. Signals.** At start and once a day the watchers plugin checks the claude.ai connectors the sources read through
(`signals/connectors.ts`); a look through a missing one fails at once with what to do. The watch hub
(`plugins/watchers/hub.ts`) runs each source's look on its cadence, with a deadline, backoff
and health → `ingest` (`plugins/watchers/watchers.ts`) stores each message once and adds it to its conversation, then moves the
source's cursor, in one transaction → `onArrival` listeners act on what is new: a desktop notification per
conversation, routing through the inbox (a card, a suggested task, a note to an existing task), Slack card freshness,
review tasks, summaries.

**7. Live updates.** A module calls `changed('tasks' | 'actions' | 'queue' | …)` → `index.ts` rebuilds what changed
and `broadcast`s a `ServerEvent` on `/ws` → `app/web/src/api.ts` (`useLiveEvents`) updates the TanStack Query cache.
`onChanged` is the same feed for server modules (the daily status listens to it).

**8. The page loads.** `sendIndex` serves `app/web/dist/index.html` with the base URL and the UI style's stylesheet link
(`/api/ui/theme.css`) injected → `main.tsx` mounts the router → `Shell` loads the snapshot (`/api/snapshot`) and
opens `/ws`.

**Quit and recovery.** A plain stop (SIGTERM: an update, a restart) leaves the sessions running in tmux. Quit in the Mac app writes
`quit` to the server's input (`onAppQuit`): `sessions.endAll` puts every session to sleep, ends what they started and the tmux
server, and keeps a message (`CUT_OFF`) for the ones that were at work or are kept awake; `deliverQueued` types it in at the next
start. `pickUpCutOff` does the same at the start for sessions whose process ended without LazyWhale (the Mac restarted). Test: `quit`.

Before it stops, the server says why on `/ws` (`{type:'leaving', why}`, `core/leaving.ts`): `update` when an update
stops it, else `restart`. For two minutes the page then says that the new version is starting, or that LazyWhale is
restarting, instead of that the link is lost. Once it is back, a page whose files are older than the server's
(`app/web/src/lib/newer.ts`) loads itself again (`app/web/src/lib/newPage.ts`): not during a recording, nor while a box without a
draft is being typed in; until then it shows a Refresh button.

## The page

| Path | What is there |
|------|---------------|
| `router.tsx` | Routes: `/` (the LazyWhale page, `routes/Inbox.tsx`), `/task/$id` (a task, `routes/Task.tsx`), `/settings/$section` (`/settings/machine` is this computer, `/settings/diagnostics` LazyWhale itself), `/settings/$section/$item` (one thing of a section: a past conversation, `routes/History.tsx`). `/t/$id` and `/machine`, the old addresses, still open (`lib/taskPath.ts`). |
| `phone/` (`phone.html`) | The phone's own page: chat, needs you, tasks, more. Same API, same data, the full page's cards and conversations; its own frame, router and CSS. `lib/view.ts` says which page this is; `app/server/src/core/device.ts` picks it while `plugins/mobile` is on. Nothing in it may pull in xterm. |
| `components/Pictures.tsx`, `components/TermPictures.tsx` | Pictures in conversations: small ones you open, and the viewer over the page (zoom, next, the phone's Back closes it). In the terminal a layer over the `[Image: …/uploads/…]` lines. Pictures pasted into the agent's own terminal come from `GET /api/sessions/:id/pictures/:at/:i`. |
| `components/Shell.tsx` | The frame: the board on the left, the route on the right, the menu button's row on a phone; live events; the UI style link. |
| `components/Side.tsx` | What the left column says about LazyWhale itself: the name and light / dark on top; at the foot 设置 and one status button (a dot, the 5-hour usage) whose panel has the connections, the usage and this computer, and a line above them for each thing that needs a look. |
| `components/Board.tsx` | The task list: state tabs, tags, rows, the + button, ⌘K. |
| `routes/Inbox.tsx` | LazyWhale page tabs: Chat, Your call (cards), Messages (watcher health and conversations, `components/Messages.tsx`), and Background, with a second row: Automations (`routes/Cron.tsx`), Memory (`routes/Memory.tsx`), Work stats (the daily status, `routes/Status.tsx`). |
| `routes/Connectors.tsx`, `routes/Watches.tsx` | Settings → Connectors (every sign-in by category, and the tools the user added) and Settings → Message watcher (what is looked at for new messages, its switches and intervals: `settings.watching`, `channels`, `watchEvery`). docs/CONNECTORS.md. |
| `routes/Task.tsx` | A task: Your call, Overview, LazyWhale, Actions, Timeline, Resources, Terminal (`components/XTerm.tsx`; every agent has one, on the computer only: the phone page keeps the conversation). |
| `components/Cards.tsx` | Gate cards and question cards. |
| `api.ts`, `queries.ts`, `store.ts` | HTTP calls and the live-event handler; the snapshot query; toasts and focus state. |
| `lib/` | `lang.ts` and `i18n.ts` (`tr('key', { values })`), `theme.ts` (light or dark, `data-mode`), `uiTheme.ts` (UI style), `termTheme.ts` (terminal colors), `voice.ts`, `drafts.ts` (unsent text per box and form, kept in the browser), `composing.ts` (the Enter of an input method), `notify.ts`, `labels.ts`, `connections.ts` (the connection checks grouped by service). |
| `styles.css` | One stylesheet drawn with tokens (colors, shape, type). A UI style overrides tokens; it never edits this file. |

Text is never written in the code: `tr('area.key')` names a text in `languages/<code>.json` ([LANGUAGES.md](LANGUAGES.md)); the language is a setting.

## How to extend

| You want to add | Do this |
|-----------------|---------|
| A kind of task | An entry in `templates.ts` (id, kickoff prompt, tags). |
| An MCP tool for sessions | The tool in `mcp-stdio.ts`, its endpoint in `mcpRoutes.ts` (`/api/mcp/*`), its logic in `mcpApi.ts`; mention it in the role prompt in `templates.ts`. |
| A gate rule | A new system: a file in `app/server/src/adapters/` with its `classify` and fixtures, one line in `adapters/index.ts`. A new kind of action: one entry in `core/actions.ts` (and in `LEGACY` if it renames one). `app/server/test/gate/gate.mts` runs every fixture through `POST /api/hooks/PreToolUse`. |
| A page setting | The field in `Settings` (`shared`), default and check in `settings.ts`, a `Row` in `routes/Settings.tsx`. |
| A config key | `config.ts` and `app/lazywhale.config.example.json`; a plugin's key goes in its section (`PLUGIN_SECTIONS`), which can live in `plugins/<id>.json`. |
| A token LazyWhale needs | A file in the secrets folder (`config.secretsDir`), read at run time; never a value in the repo (`secrets.ts` refuses it). |
| A feature at the edge (a watcher, an integration, a panel's backend) | A plugin: `plugins/<id>/index.ts` exporting a `Plugin` (with `paths`, the prefixes of its routes), one line in `plugins/index.ts`; it talks to the rest only through its context (docs/PLUGINS.md). |
| A periodic job | In a plugin, `ctx.every(ms, fn, firstDelay)`; in the core, `every(...)` in `index.ts`. |
| Work for a session on a schedule | Not a timer and not a kept-awake session: an automation (said in the chat or on the Automations tab, or `cron_create`), whose runs are ordinary tasks. |
| A live update | `changed('<topic>')` where the data changes; handle the event in `app/web/src/api.ts`. |
| An app to connect, and messages to watch | A plugin with `contributes.connectors` (docs/ADD-A-CONNECTOR.md, with an example and a checker): its name, category, ways to sign in, parts and intervals are in the manifest, and `ctx.connectors.provide(part, { look, test })` reads it. `core/connectorList.ts` builds the one list everything else uses (pages, settings, hub), so nothing in the server names it. `look` throws `RateLimited` or `SignInNeeded` when the app says so; `hub.ts` waits or stops. Read through a claude.ai connector: also an entry in `CONNECTORS` (`signals/connectors.ts`) and its reads in `core/appReads.ts`. Writes through that connector: a class in `gate.ts`. |
| Something that reacts to new messages | Another plugin: `ctx.on('messages.arrived', …)`. Inside the watchers plugin: `onArrival(name, fn)` in `watchers.ts`. Either runs on its own and must not assume it runs first. |
| A UI style | A folder under `app/themes/` or the user's themes folder; no code (`docs/THEMES.md`). |
| A strategy for switching Claude accounts | An entry in `STRATEGIES` (`core/accountStrategy.ts`): a name, its steps in words, and `pick`. Settings lists it by itself, under Automatic; the pause and what is kept of the primary hold for every strategy. In Manual (`accounts.mode`) no strategy is asked: `choose` in `core/accounts.ts` takes the account the user picked. |
| A pet | A folder under `app/pets/` or the user's pets folder; no code (`docs/PETS.md`). |
| A table | `db.ts`; add columns with `addColumn` so existing databases upgrade. A change that rewrites or removes data: a numbered migration in `core/migrations/` (a backup is taken first). |

## Rules that must hold

- The core never imports a plugin, and a plugin never imports another; they talk through the bus (`app/packages/plugin-host/test/plugins.mts` checks it).
- The gate is the safety line: every tool call passes `PreToolUse`. Never add a path around it. What it cannot see is in docs/SECURITY.md.
- A route that changes something, and a WebSocket, needs an allowed browser's key. A program's own route is listed in `NO_ORIGIN` (`core/webGuard.ts`) and checks a secret of its own.
- The page never calls `confirm`, `alert` or `prompt`: the Mac app answers them by itself. Use `app/web/src/lib/confirmed.ts` and await it (`app/web/test/confirms.mts`).
- LazyWhale never merges a PR.
- Server code logs through `logger('<module>')` (`core/log.ts`) and a plugin through `ctx.log`, not `console`: only then is a line kept with its source and its secrets masked.
- No secret in the repo, a commit, a push, a PR or a message: tokens live in `~/.config/lazywhale/secrets/` or the Keychain, and the gate refuses them anywhere else.
- Secrets (the Jira token, the hook secret) never go into the repo, a log, a prompt, a test or a card.
- Tests use a throwaway `LAZYWHALE_DATA` (and `LAZYWHALE_TMUX`, `LAZYWHALE_MEMORY` when they touch those). Never start a second
  server on a test folder: it would start that folder's tasks for real.
- LazyWhale removes only what is in its own folders (`taskRoot`, `dataDir`); everything else gets a command for the user.
- Every commit message is a release note, checked by `scripts/commit-msg.mjs` (AGENTS.md).
- A change to a component, a table, a flow or an extension point updates this file in the same commit.

## Testing

```sh
npm test                    # what changed since each test last passed
npm test -- --all           # every test: before an update, a release or a pull request
npm test -- cron gate       # a plugin, an area (the folder under test/), or single tests
npm test -- --list          # which tests there are, and how long each took
```

- **Where a test goes**: beside what it tests. A plugin's in `plugins/<name>/test/`, the plugin host's in
  `app/packages/plugin-host/test/`, page logic in `app/web/test/`, the server's in `app/server/test/` under `gate`, `sessions`,
  `tasks`, `signals` or `system`. File names are unique across all of them.
- **Each test is a program of its own**, on a throwaway home, data, memory and tasks' folder and tmux socket, and several run
  at once. So it never reads the real ones, and never relies on another test or on a fixed port. What it leaves running
  is ended with it.
- **What it needs besides, it says itself**, in one line: `// needs: {"config": {…}, "env": {…}, "claude": "fake", "limit": 120}`
  (`scripts/test.mjs` explains each). The limit is 60 seconds.
- **No test waits for real time.** Waits in the server go through `pause()` and `paced()` (`core/pace.ts`);
  `"env": {"LAZYWHALE_PACE": "0.1"}` makes them ten times as short.
- **What changed** goes by the content of every file a test can reach through its imports, and a test that starts the plugins
  depends on all of them. It cannot see everything (a script run by name, a file found at run time): `--all` decides.
- Never start a second server (`index.ts`) on a test folder.

## Words used in the code

| Word | Meaning |
|------|---------|
| task | One piece of work with its own session and worktree; id `M-<n>`. |
| session | A Claude Code process in tmux; a task can have several over time. |
| action / card | A held outward call waiting for a decision; id `A-<n>`. |
| ask | A question from a session to the user. |
| resident | A task that never ends on its own (watchers); "keep awake" on the page. |
| dispatch | The LazyWhale chat and the call that routes a message. |
| signal | An item from Slack, a mailbox, GitHub, Jira or Confluence. |
| ledger | The list of what each task holds, for release. |
| automation / run | Work LazyWhale starts on a schedule (`C-<n>`); each firing is a run, which makes one task. |
| auto rule | One case in which an outward write goes out with no card, with its own switch. A rule that is off still records what it would have done. |
| `ME`, `ROLE` | The user's short name and role from `lazywhale.config.json`; prompts use them, the code names no real person. |

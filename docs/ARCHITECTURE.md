# LazyWhale architecture

A map of the code for an engineer or an AI agent that is new to it. It says what runs, where each concern lives, how
the main flows go, and how to extend LazyWhale. When this file and
the code disagree, the code wins and this file should be fixed.

## In one paragraph

LazyWhale is a local task cockpit for Claude Code, one install per person on their Mac. A Node server (Fastify, SQLite)
runs on 127.0.0.1:8860 and serves a React page. Each task gets its own Claude Code session, started by the server in
tmux (socket `lazywhale`) inside a git worktree. Every session is wired back to the server two ways: Claude Code **hooks**
(every tool call, prompt and stop is posted to the server) and an **MCP server** (tools such as `propose_action`,
`ask_user` and `report_done`). The hooks feed the **action gate**, which holds every outward write (Slack, Jira,
Confluence, GitHub, git push) until the user approves it on the page. Around that core sit **plugins**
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
briefs, the daily status, memory drafts and voice cleanup; `git` and `gh`; `ffmpeg`, a Python worker (Qwen3-ASR) and `whisper-cli` for voice.

## Repository map

LazyWhale itself is in `app/`. `plugins/`, `docs/` and `scripts/` sit beside it. The npm
workspace is `app/` too (`package.json`, the lock file, `node_modules`), so npm runs there; its postinstall links
`plugins/node_modules` to `app/node_modules`, because a plugin finds its packages from its own folder up. The top holds only
the README, `AGENTS.md` and the licence, which GitHub recognises only there.

| Path | What is there |
|------|---------------|
| `app/server/src/` | The server: one module per concern (table below). Entry point `index.ts`. |
| `app/server/test/*.mts` | Tests, one file per feature, run through the modules on a throwaway data folder. No test runner: each file is a script that asserts and prints "all passed". |
| `app/shared/src/index.ts` | Types and constants shared by server and page: task states, `Settings`, `ServerEvent`, the daily status and UI style shapes. Change a shape here first. |
| `app/shared/src/shortcuts.ts` | The keyboard shortcuts: the first keys, matching a press, and which keys are refused. The page listens through `app/web/src/lib/shortcuts.ts`; the page to change them is `app/web/src/components/Shortcuts.tsx`. |
| `app/web/src/` | The page: React 19, TanStack Router and Query, xterm.js, one stylesheet `styles.css`. |
| `app/themes/` | The built-in UI style (`lazywhale`): `theme.json` plus `theme.css`. Format: `docs/THEMES.md`. |
| `app/pets/` | The built-in look of LazyWhale's pet (the logo's whale, `lazywhale`): `pet.json` plus frames, drawn by `scripts/pets.py`. Format: `docs/PETS.md`. |
| `app/desktop/` | The pet's desktop window: a small Electron app (`main.cjs`, `preload.cjs`, `watchdog.cjs` which reloads a page that goes quiet) that loads `/pet`; installed on its own (`npm install --prefix desktop`) and run by `plugins/pets/src/desktopPet.ts`. |
| `app/mac/` | The Mac app (Tauri, Rust): a window around the LazyWhale server, which it starts, watches, updates and stops, or only shows when one already runs. Built by `scripts/mac-app.sh` and `.github/workflows/mac-app.yml`. See `docs/MAC-APP.md`. |
| `scripts/` | `doctor.sh` (setup check), `service.sh` (launchd), `update.sh` (restart after an update, with rollback), `commit-msg.mjs` and `hooks/` (the release-note commit check), `statusline.sh`, `ci.sh` (typecheck, page build and tests on GitHub, `.github/workflows/checks.yml`: on `/ci` in a pull request, and before each release). |
| `docs/` | `INSTALL.md` and `INSTALL.zh.md` (setup, per agent), `INSTALL-FOR-AGENTS.md` (the page a person hands to their agent), `AFTER-INSTALL.md` (apps, voice, settings), `MAC-APP.md` (the Mac app and how it is built), `ARCHITECTURE.md` (this map), `THEMES.md` (UI styles), `PETS.md` (pets). |
| `app/lazywhale.config.example.json` | Every config key with an example. The real `lazywhale.config.json` is git-ignored. |

## Server modules

Grouped by concern. "Go here when" says which file to open for a kind of change.

| Concern | Files | Go here when |
|---------|-------|--------------|
| HTTP, WebSockets, timers | `index.ts`, `core/webGuard.ts` (who may call: this Mac, its Host, its Origin, Fetch Metadata; the security headers and the page's CSP) | A core endpoint, a live event, or a core periodic job (the `every(...)` list near the end). It starts the plugins before it listens. A route that a program (not the page) must write to without an Origin goes in `NO_ORIGIN`. |
| Plugin host | `core/bus.ts` (topics and requests), `core/plugins.ts` (start, context, timers, routes, on/off), `core/contracts.ts` (every bus name with its types), `core/http.ts`; the built-ins listed in `plugins/index.ts` | A new plugin, a new request between core and a plugin, or a new topic (docs/PLUGINS.md). A plugin's `paths` let its routes answer 503 while it is off. |
| Config and settings | `config.ts` (the config home `~/.config/lazywhale`: `lazywhale.json`, `plugins/<id>.json`, `secrets/`; read once at start; docs/CONFIG.md), `settings.ts` (page switches, stored in the `kv` table) | A new config key or page setting. |
| Database | `db.ts`, `core/migrations.ts` (versions, backups), `core/migrations/` (the numbered migrations) | A new table or column (`CREATE TABLE IF NOT EXISTS`, `addColumn`); a change that rewrites data is a migration. |
| Tasks | `tasks.ts` | Task states, the queue of what waits on you, reopen, finish, teardown. |
| Sessions | `sessions.ts`, `tmux.ts` | Starting, resuming, sleeping, waking Claude Code; hooks; transcript tailing; the web terminal. |
| Claude accounts | `core/accounts.ts` (the accounts, signing in, which one is next, which one is the primary), `core/accountStrategy.ts` (the strategies: the order they are used in), `core/accountUsage.ts` (how much is used), `core/loginExpiry.ts` (the daily reminder before a login runs out), `core/accountRoute.ts` (which one a session is on, the pause), `core/accountConnector.ts` (connector calls through the primary), `core/reportHelper.ts` (report calls through it, each in a short interactive session), `app/web/src/components/Accounts.tsx` | Several Claude accounts: adding one, the order they are used in, what only the primary does. |
| Templates | `templates.ts` | Kinds of task (`pr-review`, `own-fix`, `reply`, `ai-developer`, …), their kickoff prompts, and the role every session gets. |
| The gate | `gate.ts`, `core/actions.ts` (the action classes: ceilings, refusals, old names), `core/classify.ts` (a call in neutral shape, the adapters asked in order, fail closed), `adapters/` (one file per system: its classify and fixtures), `core/gateHarden.ts` (the second look: LazyWhale's own API and hook files, writes the classifier missed), `core/gateShadow.ts` and `gateLegacy.ts` (shadow comparison until the switch), `secrets.ts` (the secret check, first in PreToolUse; with LazyWhale's own API, `system.self`, the hard rules), `core/harnessStamp.ts` (the harness stamp rule for reviews and other GitHub and Jira writes, off by default), `cards.ts`, `permitReview.ts`, `recheck.ts`, `freshness.ts`, `brief.ts`, `reviewDigest.ts` | What is held, how a card is built and decided, levels and promotion, permission prompts. |
| MCP tools | `mcp-stdio.ts` (the stdio server sessions run), `mcpRoutes.ts` (its HTTP routes: secret, which task a call is for), `mcpApi.ts` (the server side) | A new tool for task sessions. |
| Model APIs | `core/modelApis.ts` (the model APIs the user added on Settings → Models: testing, keeping, changing), `core/apiProviders.ts` (one entry per provider), `core/apiUse.ts` (tokens and cost per day in `api_use`), `core/apiPrices.json` (from models.dev, renewed with `scripts/api-prices.mjs`), `core/keychain.ts` (keys typed in on the page, shared with the added tools), `modelApiRoutes.ts`; page: `app/web/src/components/ModelApis.tsx` |
| Added tools | `core/addedTools.ts` (the servers the user pasted in on the Connections page: keys in the Keychain, connecting, calls on a task's behalf, releases), `core/toolPaste.ts` (reading a link, a command or JSON), `core/toolLogin.ts` (signing in in the browser), `addedToolRoutes.ts` (the page's routes) | Tools from outside that tasks may use; docs/CONNECTIONS.md. |
| Resources | `ledger.ts` | What a task holds (worktree, window, port, process) and releasing it; the sweeper. |
| Talking to LazyWhale | `plugins/dispatcher/` (the LazyWhale chat), `taskChat.ts` (a task's LazyWhale tab), `inbox.ts` | How a message becomes a task or reaches one. |
| Signals | The watchers plugin `plugins/watchers/` (`hub.ts` the scheduler and watchdog, `watchers.ts` ingest and listeners, `conversations.ts`, `rank.ts`, `context.ts`); the source readers in core `signals/` (`slack.ts` + `slackApi.ts`, `gmail.ts`, `github.ts`, `jira.ts` + `jiraClaude.ts`, `confluence.ts`, `claudeJson.ts`, `types.ts`) and `signals/connectors.ts` (whether the claude.ai connectors the readers use are set up: `claude mcp get`, no model call), `slackNames.ts`, `prFollow.ts`, `follow.ts` | Watching Slack, Gmail, GitHub, Jira, Confluence; the connector check; follow-ups. Jira is read with an API token or, without one, through Claude Code's Atlassian connector (`signals.jiraVia`); read tickets with `ticketFacts`, never with `api` directly. |
| Memory | `memory.ts` | Notes drafted from your corrections, confirmed on the page, read by prompts; the nightly limits on the index and on long notes. |
| Daily status | `plugins/daily-status/` | The Work stats tab: one versioned JSON file per day in `dataDir/agents/daily-status/`. |
| Automations | `plugins/cron/` at the top of the repo, in the extension host (docs/PLUGIN-SPEC.md): `store.ts` its own database, `runner.ts` the scheduler, runs and cards; `app/packages/cron-contract` the expression; `app/web/src/routes/Cron.tsx` the tab. That a dry run sends nothing is held by the core: `core/noOutward.ts`. |
| Extension host | `app/packages/plugin-sdk` (what a plugin sees), `app/packages/plugin-host` (its process), `app/server/src/core/extensions.ts` (what plugins may do here) |
| Other coding agents | `app/server/src/core/executors.ts` (starts their sessions, turns each step they ask about into a gate call), `plugins/codex/` (how to talk to Codex). Claude is still built in: `sessions.ts` |
| Voice | `plugins/voice/src/` (`voice.ts`, `qwen.ts` with `qwen_worker.py`, `qwenInstall.ts`, `voiceDict.ts`, `voiceRecordings.ts`) | Qwen3-ASR and its automatic install, whisper.cpp as the fallback, the optional Claude cleanup, the team dictionary, kept recordings. |
| UI styles | `themes.ts` | Loading `app/themes/` folders and building the stylesheet. |
| Pets | `plugins/pets/src/` (`pets.ts` looks, `desktopPet.ts` the desktop window's supervisor) | Loading `app/pets/` looks; starting, adopting, restarting and stopping the Electron window in `app/desktop/`. |
| Conversations export | `plugins/history/src/` (`index.ts` the commands and the zip, `write.ts` the files in it) | Reads the kept conversations through `ctx.conversations`, writes them as Markdown and JSON with the notes for other agents, and puts one zip in Downloads. The page is `app/web/src/components/TalkExport.tsx`. |
| Self-update | `update.ts` | Checking the followed branch, release notes, pulling and restarting. |
| Notifications | `notify.ts` | Desktop notifications (page first, macOS otherwise). |
| Machine status | `collectors/status.ts`, `core/budget.ts` (LazyWhale's own budgets), `core/llmSlots.ts` (the limit on background model calls), `core/retention.ts` (what is kept, nightly), `core/viewers.ts` (who is looking), `core/snapshot.ts` (what the page loads) | CPU, memory, disk, claude processes; the status strip's connections (workspace, WARP, GitHub, each claude.ai connector in use, each watcher); LazyWhale's own use against its budgets. |
| Search, links, uploads, harness | `search.ts`, `taskLinks.ts`, `uploads.ts`, `harness.ts`, `workspace.ts`, `projects.ts` | The ⌘K palette, a task's tickets and PRs, pasted images, which harness drove a run, the repo tasks are cut from and the folder of the user's projects. |
| Shell helpers, i18n | `sh.ts` (`run`), `i18n.ts` (`L(zh, en)`), `bus.ts` (`broadcast`, `changed`, `onChanged`) | Running a command; text in both languages; publishing a change. |

## Data

**SQLite** (`dataDir/lazywhale.db`, WAL). Tables: `tasks`, `sessions`, `events` (each task's timeline), `actions` (gate
cards), `proposals` (what a session declared before a held call), `asks` (questions to the user), `resources` (the
ledger), `dispatch` (the LazyWhale chat), `inbox`, `signals`, `conversations`, `memory`, `memory_log`, `memory_use`, `harness`,
`harness_runs`, `resolved`, `task_keys`, and `kv` (settings and small state).

**Files** in `dataDir` (`~/.local/state/lazywhale`, `LAZYWHALE_DATA` in tests; the folder is set to 0700 at every start): `claude-hooks.json`, `gate-hook.sh`, `mcp.json`
and `hook-secret` (written at start, used by sessions); `sessions/` (role prompts); `uploads/`; `voice/` (dictionary,
recordings); `accounts/<id>/` (an added Claude account's own Claude Code profile); `agents/daily-status/<date>.json`; `models/` (whisper, Qwen3-ASR); `voice-qwen/`, `voice-qwen-uv/` (the Python of Qwen3-ASR); `app/themes/` (your own UI styles); `jira-token`
(optional, mode 600, never copied anywhere; without it Jira is read through Claude Code's Atlassian connector).

**Outside LazyWhale**: task worktrees under `taskRoot`; the folder of the user's projects (`projects.ts`, `~/lazywhale-workspace`), or their own workspace repo (`workspace.repo`) instead; LazyWhale's own empty repo that task folders are cut from without it (`~/.local/share/lazywhale-workspace`); the user's Claude Code memory
folder (`memory.dir`), written only when the user confirms a note on the page.

## Main flows

**1. A message becomes a task.** The user types in the LazyWhale chat → `POST /api/dispatch` → `plugins/dispatcher/dispatcher.ts` makes one
tool-less `claude -p` call that picks: answer, new task (with a template), or pass to an existing task → `tasks.ts`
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
Unpushed work blocks the teardown and asks first.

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

## The page

| Path | What is there |
|------|---------------|
| `router.tsx` | Routes: `/` (the LazyWhale page, `routes/Inbox.tsx`), `/task/$id` (a task, `routes/Task.tsx`), `/settings/$section` (`/settings/machine` is this computer, `/settings/diagnostics` LazyWhale itself), `/settings/$section/$item` (one thing of a section: a past conversation, `routes/History.tsx`). `/t/$id` and `/machine`, the old addresses, still open (`lib/taskPath.ts`). |
| `components/Shell.tsx` | The frame: the board on the left, the route on the right, the menu button's row on a phone; live events; the UI style link. |
| `components/Side.tsx` | What the left column says about LazyWhale itself: the name and light / dark on top; at the foot 设置 and one status button (a dot, the 5-hour usage) whose panel has the connections, the usage and this computer, and a line above them for each thing that needs a look. |
| `components/Board.tsx` | The task list: state tabs, tags, rows, the + button, ⌘K. |
| `routes/Inbox.tsx` | LazyWhale page tabs: Chat, Your call (cards), Messages (watcher health and conversations, `components/Messages.tsx`), and Background, with a second row: Automations (`routes/Cron.tsx`), Memory (`routes/Memory.tsx`), Work stats (the daily status, `routes/Status.tsx`). |
| `routes/Task.tsx` | A task: Your call, Overview, LazyWhale, Actions, Timeline, Resources, Terminal (`components/XTerm.tsx`). |
| `components/Cards.tsx` | Gate cards and question cards. |
| `api.ts`, `queries.ts`, `store.ts` | HTTP calls and the live-event handler; the snapshot query; toasts and focus state. |
| `lib/` | `i18n.ts` (`tr(zh, en)`), `theme.ts` (light or dark, `data-mode`), `uiTheme.ts` (UI style), `termTheme.ts` (terminal colors), `voice.ts`, `drafts.ts` (unsent text per box, kept in the browser), `notify.ts`, `labels.ts`, `connections.ts` (the connection checks grouped by service). |
| `styles.css` | One stylesheet drawn with tokens (colors, shape, type). A UI style overrides tokens; it never edits this file. |

Text on the page is always written twice, `tr('中文', 'English')`; the language is a setting.

## How to extend

| You want to add | Do this |
|-----------------|---------|
| A kind of task | An entry in `templates.ts` (id, kickoff prompt, tags). |
| An MCP tool for sessions | The tool in `mcp-stdio.ts`, its endpoint in `mcpRoutes.ts` (`/api/mcp/*`), its logic in `mcpApi.ts`; mention it in the role prompt in `templates.ts`. |
| A gate rule | A new system: a file in `app/server/src/adapters/` with its `classify` and fixtures, one line in `adapters/index.ts`. A new kind of action: one entry in `core/actions.ts` (and in `LEGACY` if it renames one). `app/server/test/gate.mts` runs every fixture through `POST /api/hooks/PreToolUse`. |
| A page setting | The field in `Settings` (`shared`), default and check in `settings.ts`, a `Row` in `routes/Settings.tsx`. |
| A config key | `config.ts` and `app/lazywhale.config.example.json`; a plugin's key goes in its section (`PLUGIN_SECTIONS`), which can live in `plugins/<id>.json`. |
| A token LazyWhale needs | A file in the secrets folder (`config.secretsDir`), read at run time; never a value in the repo (`secrets.ts` refuses it). |
| A feature at the edge (a watcher, an integration, a panel's backend) | A plugin: `plugins/<id>/index.ts` exporting a `Plugin` (with `paths`, the prefixes of its routes), one line in `plugins/index.ts`; it talks to the rest only through its context (docs/PLUGINS.md). |
| A periodic job | In a plugin, `ctx.every(ms, fn, firstDelay)`; in the core, `every(...)` in `index.ts`. |
| Work for a session on a schedule | Not a timer and not a kept-awake session: an automation (`cron_create`, or the Automations tab), whose runs are ordinary tasks. |
| A live update | `changed('<topic>')` where the data changes; handle the event in `app/web/src/api.ts`. |
| A signal source | A reader in `signals/` that returns a `PollResult` (`signals/types.ts`; cursor moves in `commit`, ids stable); one entry in `SOURCES` (`plugins/watchers/watchers.ts`), a cadence in `config.ts`, its kinds' priorities in `plugins/watchers/rank.ts`, its place in `SIGNAL_SOURCES` (`shared`, the chip order) and its label in `SRC` (`app/web/src/components/Cards.tsx`). Read through a claude.ai connector: an entry in `CONNECTORS` (`signals/connectors.ts`), `requireConnector` before the look, and the source in `connectorsInUse`. Writes through that connector: a class in `gate.ts`. |
| Something that reacts to new messages | Another plugin: `ctx.on('messages.arrived', …)`. Inside the watchers plugin: `onArrival(name, fn)` in `watchers.ts`. Either runs on its own and must not assume it runs first. |
| A UI style | A folder under `app/themes/` or the user's themes folder; no code (`docs/THEMES.md`). |
| A strategy for switching Claude accounts | An entry in `STRATEGIES` (`core/accountStrategy.ts`): a name, its steps in words, and `pick`. Settings lists it by itself, under Automatic; the pause and what is kept of the primary hold for every strategy. In Manual (`accounts.mode`) no strategy is asked: `choose` in `core/accounts.ts` takes the account the user picked. |
| A pet | A folder under `app/pets/` or the user's pets folder; no code (`docs/PETS.md`). |
| A table | `db.ts`; add columns with `addColumn` so existing databases upgrade. A change that rewrites or removes data: a numbered migration in `core/migrations/` (a backup is taken first). |

## Rules that must hold

- The core never imports a plugin, and a plugin never imports another; they talk through the bus (`app/server/test/plugins.mts` checks it).
- The gate is the safety line: nothing outward leaves without passing `PreToolUse`. Never add a path around it.
- LazyWhale never merges a PR.
- No secret in the repo, a commit, a push, a PR or a message: tokens live in `~/.config/lazywhale/secrets/` or the Keychain, and the gate refuses them anywhere else.
- Secrets (the Jira token, the hook secret) never go into the repo, a log, a prompt, a test or a card.
- Tests use a throwaway `LAZYWHALE_DATA` (and `LAZYWHALE_TMUX`, `LAZYWHALE_MEMORY` when they touch those). Never start a second
  server on a test folder: it would start that folder's tasks for real.
- LazyWhale removes only what is in its own folders (`taskRoot`, `dataDir`); everything else gets a command for the user.
- Every commit message is a release note, checked by `scripts/commit-msg.mjs` (AGENTS.md).
- A change to a component, a table, a flow or an extension point updates this file in the same commit.

## Testing

```sh
cd app
npm run typecheck
LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CONFIG=<a temp file with {"signals":{"notify":false}}> npx tsx server/test/<name>.mts
```

Each test file says at the top what it covers and which variables it needs. The page is checked by hand in a browser
at desktop and phone width, light and dark, against a running LazyWhale (or an isolated demo instance with its own
`LAZYWHALE_CONFIG`, `LAZYWHALE_DATA`, `LAZYWHALE_MEMORY`, `LAZYWHALE_TMUX` and `LAZYWHALE_PORT`).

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

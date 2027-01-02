# Plugins

> This page is about the older plugins that still run inside the server. New plugins, and `cron`, `codex`, `pets` and `voice`, run in the extension
> host, a separate process: see [PLUGIN-SPEC.md](PLUGIN-SPEC.md).

LazyWhale is a **core** plus **plugins**. The core keeps what every task needs: tasks, sessions, the action gate, the
inbox, follow-ups, memory notes, UI styles, self-update and the page's live updates. Everything at the edge is a
plugin in its own folder under `app/server/src/plugins/<id>/`. The plugins and the core talk through a message bus, never
by importing each other. A plugin can be turned off, and the rest keeps working.

```
                    ┌──────────────── core ─────────────────┐
  page  ── HTTP ──▶ │ index.ts   tasks  sessions  gate      │
                    │            inbox  follow   memory     │
                    │      core/bus.ts  (topics, requests)  │
                    └───────▲───────────▲───────────▲───────┘
                            │ ctx       │ ctx       │ ctx
                 ┌──────────┴──┐ ┌──────┴──────┐ ┌──┴──────────┐
                 │ dispatcher  │ │  watchers   │ │ work,       │
                 │ (LazyWhale chat) │ │ Slack, Jira,│ │ daily status│
                 │   core      │ │ GitHub, …   │ │ …           │
                 └─────────────┘ └─────────────┘ └─────────────┘
```

## The built-in plugins

| Id | Name | What it does | Offers on the bus |
|----|------|--------------|-------------------|
| `dispatcher` | LazyWhale chat (core) | Decides what each chat message and each group of new messages means. Routes `POST /api/dispatch`, `POST /api/tasks/:id/chat`. | `dispatch.message`, `dispatch.retitle`, `dispatch.nameBlank`, `dispatch.classify` |
| `watchers` | Message watchers | Looks at Slack, Gmail, QQ Mail, Jira, GitHub and Confluence on a schedule; stores, ranks and groups what it finds; checks at start and daily that the claude.ai connectors it reads through are set up. Routes `/api/signals/*`. Publishes `messages.arrived`. | `watchers.route`, `watchers.check`, `watchers.health`, `watchers.view`, `watchers.dismiss` |
| `daily-status` | Daily status | The Work stats tab's daily status. Routes `/api/status/daily/*`. | — |
| `heavy` | Heavy runs | Builds and test runs that task sessions start take turns through `scripts/lazywhale-heavy` (the "Heavy runs at once" setting): the gate sends a direct one to the line, and a run that ended wakes its session. Route `/api/heavy`. | — |

Settings → Plugins shows each one, whether it runs, what it offers, and how to turn it off.

Settings → All plugins → **Find plugins on GitHub** searches the plugins on the main branch of LazyWhale's repository by
name, description, tag (`keywords` in the plugin's `package.json`) and kind, and shows what each may do and its source at
that commit. It only finds: plugins come with LazyWhale's updates, and a separate install does not exist yet.

## The bus

`app/server/src/core/bus.ts` has two kinds of message:

- **Topics:** something happened. `publish(topic, payload)`; any number of listeners (`on`), or none. A listener that
  throws is logged, and the others still run.
- **Requests:** a named service with exactly one owner. `request(name, ...args)` is async and rejects with
  `NoHandler` when no plugin handles the name (it is off, or did not start). `ask(name, ...args)` is the synchronous
  form for quick reads (the page's snapshot); it returns undefined when nobody answers, so the caller keeps a default.

Every name, with its argument and result types, is in `app/server/src/core/contracts.ts`. Callers use the typed helpers
there (`classifySignals(groups)`, `watchHealth()`, `desktopPetState()`), never a plugin's module. The topics today:

| Topic | Published by | Payload |
|-------|--------------|---------|
| `settings.changed` | the core, when the page saves settings | `{ before, after }` |
| `messages.arrived` | watchers, after a look stored new messages | `{ source, ids }` |

## Writing a plugin

1. Make a folder `app/server/src/plugins/<id>/` and put its modules there.
2. Write `index.ts` that exports a `Plugin`:

   ```ts
   export const examplePlugin: Plugin = {
     id: 'example',
     name: every('example.name'),       // texts are in languages/*.json
     description: every('example.description'),
     section: 'example',            // its settings: lazywhale.json "example", or plugins/example.json
     paths: ['/api/example'],       // its routes' prefixes: they answer 503 while it is off
     start(ctx) {
       ctx.handle('example.count', () => 3);               // a request others may make
       ctx.on('messages.arrived', ({ ids }) => { … });     // a topic it reacts to
       ctx.get('/api/example', async () => ({ ok: true })); // its own routes, under /api/
       ctx.every(60_000, tick, 10_000);                    // its own timers
     },
   };
   ```

3. Add one line to `BUILT_IN` in `app/server/src/plugins/index.ts`. The order is the start order: a plugin that makes a
   request while it starts must come after the plugin that offers it.
4. A new request or topic that others use goes in `core/contracts.ts`, with its types and a typed helper.

**The context** (`PluginContext` in `core/plugins.ts`):

| | |
|---|---|
| `handle`, `request`, `ask`, `publish`, `on` | The bus. What it offers and listens to is taken back when it stops or fails. |
| `get`, `post` | HTTP routes under `/api/`. They are made before LazyWhale listens. While the plugin is off or failed they answer 503. A plugin that is off never starts, so it makes no routes: list their prefixes in `paths` (below) and those answer 503 with the reason too. |
| `every(ms, f, first)`, `after(ms, f)` | Timers. They start once LazyWhale listens, never run twice at once, log errors with the plugin's id, and stop with the plugin. |
| `dataDir` | `dataDir/plugins/<id>/`, made on first use. |
| `log` | LazyWhale's log (`core/log.ts`), with the plugin's id: `log.info`, `log.warn`, `log.error`, each with a text and, if it helps, an object or the error caught. |

**Rules** (checked by `app/packages/plugin-host/test/plugins.mts`):

- A plugin may use the core's modules (`db.ts`, `tasks.ts`, `config.ts`, the readers in `signals/`, …).
- The core never imports a plugin. Only the entry point (`index.ts`) reads the list of built-ins.
- A plugin never imports another plugin. It asks through the bus.
- `start` must not wait on the network. Do slow work in a timer, so a slow service never holds up LazyWhale's start.

## What a plugin declares

Beside `id`, `name`, `description`, `section` and `paths`, a plugin may say (all optional; `core/plugins.ts`):

| Field | Meaning |
|---|---|
| `requires: string[]` | Plugins it needs. It stays off, with the reason, while one of them is off or failed. List it after them in `plugins/index.ts`. |
| `missing: () => string \| null` | Why it cannot run with the settings as they are (a required setting is not there). Checked at start; it stays off with "not set up: …". |
| `tools: string[]` | Its MCP tools. `mcp-stdio.ts` asks `GET /api/plugins/tools-off` once at start, disables those tools and drops their lines from the tool instructions, so a session never sees a tool whose plugin is not running. |
| `cards: string[]` | The kinds of card it puts on the waiting list (`ctx.cards(() => items)` supplies them). `buildQueue` leaves them out while it is not running. |
| `observes: true` | Safe in watch-only mode: it only reads. A plugin without it does not start there. |

`GET /api/plugins` and the doctor report (`GET /api/doctor`) list each plugin with these and its state.

## Off, failed and running

- **Off:** the switch in Settings → All plugins, at once, for those in the plugin process (docs/PLUGIN-SPEC.md). For the
  older ones inside the server: `"plugins": { "<id>": false }` in `lazywhale.json` (docs/CONFIG.md), then restart. A core plugin cannot be
  turned off.
- **Failed:** its `start` threw. The error shows in Settings → Plugins and the log; what it had offered is taken back;
  the other plugins run.
- Either way, its routes answer 503 with the reason (for one that is off, the prefixes in its `paths`), its requests
  reject with `NoHandler`, and the `ask` helpers give their defaults. An owner whose `ask` answer throws is logged and
  gives the default too, so one broken read never breaks the page. A watchers plugin that failed shows as a red
  Message watchers row on the status strip. For example, with the watchers off the page shows no messages, and Sync says it could not look.

## Tests

A test that uses the core's code paths which reach a plugin (the inbox routing messages, a blank task being named)
starts the built-ins first, without routes or timers:

```ts
await (await import('../src/core/plugins.ts')).startPlugins((await import('../src/plugins/index.ts')).BUILT_IN);
```

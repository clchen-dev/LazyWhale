# Working on LazyWhale

For every coding agent. Claude Code reads it through `.claude/CLAUDE.md`, which only points here.

- Read `docs/ARCHITECTURE.md` first (what runs, where each concern lives, the main flows, how to extend LazyWhale), and
  keep it current: a new module, table, flow or extension point updates it in the same commit. The docs map is in
  `README.md`.
- Your setup lives outside the repo, in your config home `~/.config/lazywhale/` (`lazywhale.json`, `plugins/<id>.json`, `secrets/`;
  docs/CONFIG.md). An older install's git-ignored `lazywhale.config.json` still works. Never commit either.
- **Secrets never go into the repo**: not in a file, a commit, a push, a PR, a test, an example or a log. That covers API
  tokens, passwords, private keys, cookies and webhook URLs. A token lives in your config home's `secrets/` folder
  (`~/.config/lazywhale/secrets/<name>`, mode 600) or the Keychain; code reads it at run time and only its path is
  written down. Every LazyWhale session gets this rule in its role, and the gate enforces it (`app/server/src/secrets.ts`): it
  refuses a file write, commit, push or outward write that carries one. Tests build fake tokens at run time
  (`app/server/test/gate/secrets.mts`), so no token-shaped string is ever committed.
- The Jira API token is optional (without it, Jira is read through Claude Code's Atlassian connector,
  `signals.jiraVia`). When there is one, it lives outside the repo, in `~/.config/lazywhale/secrets/jira-token` (mode 600) or the Keychain item `lazywhale-jira`; `app/server/src/signals/jira.ts` reads it. Never copy it into the repo, a log, a test, a
  prompt or a card. Read tickets through `ticketFacts` / `priorities`, which work both ways, not `api`.
- Node 24 or newer. npm runs in `app/` (`cd app`): `npm run typecheck` before committing; `npm run build` rebuilds the page.
- The LazyWhale you use runs on port 8860, tmux socket `lazywhale`, data folder `~/.local/state/lazywhale`, launchd label
  `local.lazywhale`. Work on the code never touches it; the dev server (`npm run dev`) has its own port, 8861.
- The gate (`app/server/src/gate.ts`) is the safety line. A change there needs a test through the hook endpoint
  (`POST /api/hooks/PreToolUse`) for both a held and an allowed call before it goes live.
- Tests run on a throwaway data folder through the modules (`LAZYWHALE_DATA=<temp dir>`), and sit in the `test/` folder of what they test. `cd app && npm test -- [names]`
  runs them, each with what its `// needs:` line asks for; `--all` runs every one. Never start
  a second server (`index.ts`) on such a folder: `LAZYWHALE_DATA` moves only the database. The workspace repo, `taskRoot`
  and the tmux socket stay the real ones, so that server starts the test data's tasks for real. A test that drives tmux windows sets `LAZYWHALE_TMUX` to a
  throwaway socket name (`app/server/test/sessions/resident.mts`). To look at a page state, use the running LazyWhale.
- To try a build beside the live LazyWhale, start it watch-only: `LAZYWHALE_OBSERVE=1` with its own `LAZYWHALE_DATA`,
  `LAZYWHALE_PORT` and `LAZYWHALE_TMUX`. It reads and changes nothing; a new timer that changes something is started with
  `acting`, and a new plugin is marked `observes` only when everything it does is a read.
- **Never block the server.** One Node process serves the page, every terminal and the hooks, so anything synchronous
  and slow freezes them all. Code that walks many files or a large one reads through `app/server/src/core/fileLines.ts`
  (a stream, or only the head or tail); programs run through `run()`, never `execSync`. `/machine` shows the event
  loop's delay against its budget.
- On the checkout that serves your own page, put changes live with `scripts/redeploy.sh` (typecheck, build beside the
  live page, restart, health check, back to the last good tree if it does not come up).
- The memory notes are the user's real Claude Code memory folder (`memory.dir`). A test that writes notes sets
  `LAZYWHALE_MEMORY=<temp dir>` as well (`app/server/test/tasks/memory.mts` refuses to run otherwise). In manual mode LazyWhale writes a note
  there only when the user confirms it on the page; in automatic mode (`settings.memoryAuto`, on by default) only through
  `noteAuto` and `archiveUnused` in `memory.ts`, which keep the old text and record each change for Undo. Never write,
  edit or delete notes in that folder from a script.
- The sweeper only lists. Removal by LazyWhale is limited to its own folders (`taskRoot`, `dataDir`); everything else gets
  a command for the user to run.
- Check the page yourself in a browser at desktop and phone width, light and dark, when you
  change `app/web/src/styles.css`. Quit the browser you used when the check is done.
- The page draws with tokens (CSS custom properties in `app/web/src/styles.css`); a UI style (`app/themes/<id>/`) only sets
  tokens and adds `theme.css`. A new color or shape is a token, not a value in a rule. A new token goes in
  `app/themes/lazywhale/theme.json` with the same value (`app/server/test/system/themes.mts` fails on drift) and in `docs/THEMES.md`.

## Commit messages

A commit message is a release note. Settings → Updates shows every teammate the messages of the commits they do not
have yet, and they decide from that text whether to update. Write for that reader, not for a code reviewer.

```
Memory: tell LazyWhale what to change in a note

New:
- An input box on the Memory tab takes your words; LazyWhale drafts the change and you confirm it.
Changed:
- Board: the lanes are now tabs with counts under the search box.
Fixed:
- A recheck result on a card no longer loses the start of its sentence.
After updating:
- Add `voice.model` to your lazywhale.json (see app/lazywhale.config.example.json).
Internal:
- Gate: one function builds a card from a proposal; test in app/server/test/gate/gate.mts.
```

- **Subject:** what changed, in plain English, at most 72 characters, no period, no `feat:` / `fix:` prefix. Start
  with the area when it helps (`Memory:`, `Board:`, `Gate:`). When a commit holds several things, name the biggest.
- **Body:** only `- ` bullets under these headings, in this order, leaving out the ones with nothing to say:
  `New:` (something the user can now do), `Changed:` (something that works differently), `Fixed:` (something that was
  wrong), `After updating:` (only what the user must do by hand: a config key, a login, a command), `Internal:`
  (what changes nothing in use but an engineer wants to know: a refactor, a new test, how something is built). The
  page shows it last, more quietly: the readers are engineers and read it too.
- **Each bullet:** one sentence. Under New, Changed and Fixed: what the user sees or can do, naming where it is on
  the page, not how it was built. File and function names belong under `Internal:`, where a bullet says what was
  done and why it matters to someone reading or changing the code. No ticket history anywhere. At most 10 user-facing bullets; a
  commit that needs more is two commits.
- **English only.** Name a button or tab by its English label (the page has both languages).
- A commit that changes nothing in use has only `Internal:` bullets. That is fine.
- One commit is one thing a user could be told about. Do not commit half a feature with "WIP", and do not hide an
  unrelated fix inside a feature commit without its own bullet.

The `commit-msg` hook (`scripts/hooks/commit-msg`, set up by `npm install` and by the server at start) runs
`scripts/commit-msg.mjs` and refuses a message that breaks these rules, with the reason. Fix the message; never pass
`--no-verify`. To check commits already made: `node scripts/commit-msg.mjs --range origin/main..HEAD`. A pull
request that is squash-merged on GitHub gets no hook: write its title and description in this same shape, because
they become the commit message.

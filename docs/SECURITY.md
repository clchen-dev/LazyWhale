# Security

## What LazyWhale can do on your Mac

- Task sessions run with your rights. Claude Code asks before it runs a command or changes a file, and the question is a
  card. "Don't ask again" on that card covers what the card names, for that session only.
- In Settings → Autopilot you can choose **Ask only for risky steps**: a card then comes only before it deletes files outside
  the task's folder, touches keys or secret folders, downloads or installs software, or changes this Mac's settings. It reads
  the command, not what a script file does inside, so it helps against accidents and does not stop a program that hides.
- Or **Bypass permissions**. It then runs any command and
  reads, changes and deletes any file you can, also outside the task's folder and while you are away. Choose it only for
  code you trust. An install from before this choice existed keeps working without asking until you change it.
- These levels are Claude Code's. Codex, OpenCode and Grok run their commands in a sandbox without network. A command they
  run outside it goes through the action gate: what it recognises as going out waits for you, an ordinary one runs.
- Your data stays in `~/.local/state/lazywhale` and `~/.config/lazywhale`. What a task reads goes to the maker of the
  agent it runs on. The whole list: [PRIVACY.md](PRIVACY.md).

## What leaves your Mac

Every tool call of a session passes the action gate, a hook. Messages, comments, pushes, pull requests, uploads and
other writes it recognises wait for your approval whichever of the two you chose, or go out by a rule you turned on (Settings → Autopilot). A connector
tool whose name does not say that it reads counts as a write.

**The gate reads what a call says. It is a strong check against mistakes, not a sandbox.** It does not see:

- what a script file, a `make` target or a program does once it runs. A script is read only when the same command writes
  it and runs it;
- a program it does not know that sends something.

Do not run tasks on code you would not run yourself. A real boundary needs a separate account or machine for the sessions.

A message from somebody else does not start a session unless you turn on "Start replies by itself" (Settings →
Autopilot). Such a session can only read until you take part in it, and everything it wants to send waits for you.

## The page

The page approves cards, starts tasks and types in terminals. The server listens on `127.0.0.1` only. A change, the live
connection and every terminal need all of these:

- the address of this Mac, or the one your own Tailscale account opens (docs/PHONE.md);
- a request that comes from LazyWhale's own page;
- the key of a browser you allowed. You allow each browser once, in a dialog on the Mac that shows the same number as the
  page. Settings → About → Allowed browsers lists them, and removing one cuts it off at once.

The first page opened on a LazyWhale that holds no data yet is allowed without a question. If a browser you have just
opened on a new install asks for permission, another program was there first: open the list and remove what you do not know.

What remains:

- **Reading needs no key.** Any program and any other account on this Mac can read what the page shows: tasks, cards,
  messages. Do not use LazyWhale on a Mac you share with people who must not see that.
- A program that runs with your rights, a session included, can read your browser's files, change LazyWhale's database, or
  click a dialog if you allowed it to control the Mac. The gate refuses sessions the ways it knows; that is a check on
  the text of their commands, not a wall.

## Secrets

Tokens belong in `~/.config/lazywhale/secrets/` (mode 600) or the Keychain, never in the repo. LazyWhale refuses a file
write, a commit or a push by a task that carries one it recognises, and a command that sends a file holding one. When it
cannot read what a commit, a push or a sent file holds, the call waits as a card.

## How LazyWhale is checked

| Check | Covers | Does not cover | When |
|---|---|---|---|
| `node scripts/audit.mjs` (osv.dev) | Reported problems in the npm packages (also of the pet's window and the browser tool), the Mac app's crates and the voice plugin's Python packages. High or critical fails; a reasoned exception ends on a date | Node, tmux and ripgrep inside the Mac app; coding agents you install; problems nobody reported. Some entries are about Windows or functions LazyWhale does not use | Every Monday, and by hand (`.github/workflows/security.yml`) |
| CodeQL | Mistakes in LazyWhale's own TypeScript, Rust and workflows | Shell scripts and Python; whether the action gate catches a command. It also reports code that is safe for a reason it cannot see | The same |
| `scripts/mac-verify.sh` (codesign, spctl, syspolicy_check) | Every program in the Mac app: signature, team, hardened runtime, Apple's ticket | What the programs do | Every Mac build |
| The gate's tests (`app/server/test/gate`) | Held and allowed calls, through the real hook | Ways out nobody thought of | "/ci" on every pull request |

Packages are installed from a lock file with checksums, and a new version only when it has been out for a week (`app/.npmrc`).
Programs that LazyWhale or its setup script fetches have a fixed version and a checksum. Two do not: Claude Code comes
through Anthropic's own installer, which LazyWhale runs only from an address of Anthropic's, and Homebrew's packages come as
Homebrew checks them.

A tool you add runs with the command you pasted. A key inside that command can be read by other accounts on this Mac while the
tool runs; the page says so and how to avoid it.

## Reporting a problem

Please do not open a public issue for a security problem. Use **Security → Report a vulnerability** on
https://github.com/clchen-dev/LazyWhale.

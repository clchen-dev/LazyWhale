# The Mac app

LazyWhale in a window of its own, with everything it needs inside: its own Node and tmux. It is new and still being
tested; the [usual install](INSTALL.md) stays the recommended one.

## Install

1. Download the `.dmg` from [Releases](https://github.com/clchen-dev/LazyWhale/releases): `macos-arm64` for a Mac with an Apple chip, `macos-x64` for Intel. macOS 13 or newer.
2. Open it and drag LazyWhale onto Applications.
3. Open LazyWhale. macOS stops it, because it is not signed with an Apple developer account. Close the message, then press
   **Open Anyway** in System Settings → Privacy & Security.

Tasks need Claude Code or Codex on this Mac, signed in. The app does not install them.

## Good to know

- **Is LazyWhale already installed here?** Then the app only shows that one. It does not start a second one, and it does
  not stop or update yours.
- Closing the window keeps LazyWhale running; the Dock icon brings it back. Quitting stops LazyWhale; tasks that are
  running go on and are picked up when you open it again.
- **Update:** LazyWhale menu → Check for Updates… fetches the newest release, checks it against its checksum and starts it. If
  it does not start, the version before comes back. This works once the repository is public.
- **Your own code:** Version → My Own Folder… runs a checkout of yours (after `npm install` and `npm run build` in its `app/`)
  with the app's Node and tmux. Version → Released Version goes back.
- Your data and settings are where they always are (`~/.local/state/lazywhale`, `~/.config/lazywhale`). The app keeps its
  engines, settings and logs in `~/.local/share/lazywhale-mac`.

## How it is built

`.github/workflows/mac-app.yml` builds it on GitHub's own Macs:

| What starts it | What comes out |
|---|---|
| A push to `main` (a merged pull request) | A release for both chips; installed apps update to it |
| Actions → Mac app → **Run workflow**, on any branch | A test build, marked as a pre-release |
| `[build app]` in the message of the last commit pushed | The same, for Apple chips; `[build app all]` adds Intel |

A version is the day (UTC) and which build of that day it is: `20270101.1`, then `20270101.2`. Test builds count along. A file is
named `LazyWhale-<version>-<system>-<chip>`, such as `LazyWhale-20270101.1-macos-arm64.dmg`; only macOS is built so far. The app
updates itself from the same `.dmg`, checked against the checksum GitHub lists for it.

The **Run workflow** button appears once the workflow is on `main`. On your own Mac, with Rust installed:

```sh
cd app && npm ci && npm run build && cd ..
scripts/mac-app.sh 20270101.1 out
```

The script checks its own work: the engine has to start with nothing but its own folder, and the app has to open the page.
`app/mac/src/main.rs` is the app. What it takes from outside (Node, tmux and its libraries) has a fixed version and checksum
at the top of the script.

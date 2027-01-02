# The Mac app

LazyWhale in a window of its own, with everything it needs inside: its own Node, tmux and ripgrep. It is new and still being
tested; the [usual install](INSTALL.md) stays the recommended one.

## Install

1. Download the `.dmg` of the release marked **Latest** from [Releases](https://github.com/clchen-dev/LazyWhale/releases) (a **Pre-release** is a test version): `macos-arm64` for a Mac with an Apple chip, `macos-x64` for Intel. macOS 13.5 or newer.
2. Open it and drag LazyWhale onto Applications.
3. Open LazyWhale. macOS stops it, because it is not signed with an Apple developer account. Close the message, then press
   **Open Anyway** in System Settings → Privacy & Security.

Tasks need one way to an AI: Claude Code, Codex, Grok, OpenCode (its free models need no account), or an API key. The setup guide that opens the first time
connects one, and installs the program for it where that is possible.

## Good to know

- **Is LazyWhale already installed here?** Then the app only shows that one. It does not start a second one, and it does
  not stop or update yours.
- **Closing the window** keeps LazyWhale and its tasks running; the Dock icon brings it back.
- **Quitting** (⌘Q, or Quit in the Dock) stops everything the app started: the tasks, the programs they started, the automations
  and LazyWhale itself. That takes a few seconds. Opened again, tasks that were at work, and the ones you keep awake, go on by
  themselves, told to look first at what is already done and to do nothing twice; the others wait for your next message. An
  approved message or push goes out once, as always: the approval is used up by the first try. The same happens after the Mac
  restarted. An update, or Version → Restart, leaves the tasks running.
- **Open at login** and **Keep this Mac awake** are in Settings → General, both off at first. macOS tells you when an app
  adds itself to the login items; turned off in System Settings, only you can turn it on again there. Keep this Mac awake stops
  only the sleep for want of use, and only while the app is open: the screen may turn off, and a closed lid, an empty battery
  or Sleep in the Apple menu still puts the Mac to sleep. macOS lets a closed MacBook run only with power and an external display.
- **Talking:** macOS asks once whether LazyWhale may use the microphone. After a no, turn it on in System Settings → Privacy &
  Security → Microphone; the message in the app has a button that opens it.
- **Update:** LazyWhale menu → Check for Updates… fetches the newest stable version, checks that the maker of this app signed it
  ("Signing" below) and starts it. If anything is wrong with it, nothing changes; if it does not start, the version before
  comes back. An update replaces what runs inside the app. When the app around it is newer too, the message says so:
  download it then and drag it onto Applications.
- **Test versions:** with LazyWhale menu → Get Test Versions on, Check for Updates… fetches the newest version of all, test
  versions included. Turned off again, the app stays on the version it has until a newer stable one is out: it never goes back.
- **Your own code:** Version → My Own Folder… runs a checkout of yours (after `npm install` and `npm run build` in its `app/`)
  with the app's Node and tmux. Version → Released Version goes back.
- Your data and settings are where they always are (`~/.local/state/lazywhale`, `~/.config/lazywhale`). The app keeps its
  engines, settings and logs in `~/.local/share/lazywhale-mac`.

## What macOS asks for

LazyWhale itself needs no permission. Each of these is asked for only when you use what needs it:

| Permission | When | Shown as | After a no |
|---|---|---|---|
| Microphone | You press the voice button | LazyWhale | A message with a button that opens the right page of System Settings |
| Notifications | You press Turn on in Settings → Notifications, or in the setup guide | LazyWhale | The same page says so and opens System Settings. The bell in LazyWhale works without |
| Files in Desktop, Documents, Downloads, iCloud or on another disk | A task, or LazyWhale, reads a folder there | LazyWhale | That folder cannot be used; the message names it |
| Screen Recording, Accessibility, Automation | LazyWhale never asks. A program a task runs may (`screencapture`, `osascript`) | The program macOS holds responsible, as a rule LazyWhale | Only that command fails |

## How it is built

GitHub builds it, on its own Macs. In `.github/workflows/`, a file that starts something is named after what it does, and a file
that starts with `_` is a part others are put together from:

| Workflow | Starts | Put together from |
|---|---|---|
| **CI** (`ci.yml`) | `/ci` on a pull request | 1 Request → 2 Test (`_test.yml`) → 3 Report |
| **Release** (`release.yml`) | A merge to `main`, or by hand | 1 Version → 2 Test (`_test.yml`) and 3 Build (`_mac-build.yml`) → 4 Notarize (`_mac-notarize.yml`) → 5 Publish, or 5 Dry run on another branch |
| **Release: go on after Apple** (`release-resume.yml`) | Every half hour | Asks Apple about a release that waits for it, and goes on with that release after the answer |
| **Release: make stable** (`release-promote.yml`) | By hand | Makes a test version the stable one |
| **Security** (`security.yml`) | Every Monday | Packages, Code (docs/SECURITY.md) |

What a stage does is in `scripts/ci.sh`, `scripts/mac-app.sh` and `scripts/release/`; the workflows only say when, where and with
which keys.

| When | What happens |
|---|---|
| A push to a pull request | Nothing |
| A comment `/ci` on a pull request, by someone with write access | Typecheck, page build and tests (`scripts/ci.sh`); the result shows as `checks` on the commit that was tested. Ask for it when the pull request is ready: a later push needs a new `/ci` |
| A merge to `main` | The same checks, then a test version for both chips, by itself: a release marked Pre-release. Only apps with Get Test Versions on update to it. If a check, a build or the signing fails, there is no release |
| Actions → **Release** → Run workflow, on another branch | A dry run: the same checks, builds, signatures and Apple's check. Nothing is published; the files are in the run's artifact `notarized`. The environment `release` has to allow the branch meanwhile; take it off again afterwards. Several may run side by side |
| Actions → **Release: make stable** → Run workflow, with a test version's number | That test version becomes the stable one: GitHub's latest release, which every app updates to and the website offers. The files stay the same ones, nothing is built again. It refuses a version that is older than the stable one or whose files are not the signed ones |

A version is the day (UTC) and which build of that day it is: `20270101.1`, then `20270101.2`. A file is
named `LazyWhale-<version>-<system>-<chip>`, such as `LazyWhale-20270101.1-macos-arm64.dmg`; only macOS is built so far. The app
updates itself from the same `.dmg`.

To try the app from a branch, build it on your own Mac, with Rust installed:

```sh
cd app && npm ci && npm run build && cd ..
scripts/mac-app.sh 20270101.1 out
```

The script checks its own work: the packed tmux has to hold sessions (`scripts/try-tmux.sh`), the engine has to start with
nothing but its own folder, the app has to open the page, and every program in the image has to be whole, under the hardened
runtime and for the right chip (`scripts/mac-verify.sh`).
`app/mac/src/main.rs` is the app. Every text it shows is in `app/mac/src/words.rs`, in English and Chinese, and a test fails when one
is missing. It follows LazyWhale's language: the server writes it to `~/.local/share/lazywhale-mac/language`
(`tellAppLanguage` in `app/server/src/core/leaving.ts`), and the menu changes within two seconds. What it takes from outside (Node, tmux and its libraries, ripgrep) has a fixed version and checksum
at the top of the script.

## Signing

Two signatures, for two questions.

**Is this update from the maker of the app?** Each release's notes end with a line that `scripts/sign-release.mjs` writes: the
version, both files with their SHA-256, and an Ed25519 signature over that. The app has the public half of the key inside
(`app/mac/update-key.txt`) and takes an update only when the signature, the version, the file for this chip and the sum all
match, the app in the image is whole and is LazyWhale, and its engine says the same version. Someone who can change a release on
GitHub, sums included, cannot make an app take it without the private key.

- The private key is the secret `UPDATE_SIGNING_KEY` of the GitHub environment `release`. Keep a second copy somewhere safe:
  without it no installed app can be updated, only downloaded again. `scripts/sign-release.mjs key <file>` makes a new pair.
- Apps from before 20270101.2 only compared GitHub's checksum and do not know the key. Download the app once more instead of
  updating those.
- Count `app/mac/shell.txt` up when something in `app/mac` changes that an update of the engine does not bring.

**Does macOS open it without a warning?** Only when Apple knows who made it. That needs a paid Apple Developer account, and
is off until it is set up; releases are then signed "ad hoc" and say how to open them. To turn it on, add to the environment
`release`:

| Kind | Name | What |
|---|---|---|
| Variable of the repository | `APPLE_SIGN_ID` | `Developer ID Application: <name> (<team>)`; this turns it on |
| Secret | `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD` | The certificate with its key, exported as .p12, in base64, and its password |
| Secret | `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | A key of App Store Connect (.p8, as text) that may notarize |

Then every program inside is signed with the Developer ID, and Apple checks both images and the
programs inside the engine, in three steps (`_mac-notarize.yml`): a Mac sends them, a Linux machine waits for the answer, and a
Mac puts Apple's ticket on. Only files Apple accepted are released, and their sums are signed after Apple's ticket is stapled
on, after a last look at each image (`scripts/mac-verify.sh`: every program in it, also in the packed engine, signed by this
team, with Apple's time and ticket). Apple answers 98 of 100 files within 15 minutes, but can take days, above all for
an account's first ones. It can report only to a public address, which GitHub's machines do not have, so LazyWhale asks. After
half an hour the run lets go: it ends as failed, with the warning "Apple has not answered yet", no machine waits, and the version
before stays the newest. From then on `release-resume.yml` asks every half hour and goes on with the same run once there is an
answer; nothing is built or sent twice. That works on `main` only: a dry run is run again by hand (Re-run failed jobs). After a no from
Apple nothing is tried again: its log is in the output of "Wait for Apple". Apple takes 75
files a day; a release is four. The app
then also takes only updates of the same Apple team. A dry run on 2027-01-02 went through it with the real certificate: Apple accepted both engines and both disk images.

Every build runs under macOS' hardened runtime, with or without the account. What it lifts is in `app/mac/signing`: the
microphone for the app, and for Node what its compiler and native modules need.

## Not the Mac App Store

This app cannot go there as it is. A store app runs in a sandbox, and may not install programs, start other companies' agents in
your folders, or update itself. A store version would be another product with its own build: a window onto a LazyWhale that runs
elsewhere, updated by the store, which asks before it sends anything personal to an AI (guideline 5.1.2(i)). Nothing of that is
mixed into this build.

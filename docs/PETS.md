# Pets (beta)

LazyWhale as a small character. Click it to talk to LazyWhale, by typing or by voice. It shows what LazyWhale is doing, and it
nudges you when something waits on you. It is always called **LazyWhale**, and looks like the whale of the LazyWhale logo.
Add a **look** of your own and you can pick it in **Settings → Pets**; a pick shows at once, in the page and in the
desktop window.
Pets are on by default.

## Where it shows

| Setting | What you get |
|---------|--------------|
| **Desktop** | A small see-through window above every app and on every Space, there even when the browser is closed. Clicks pass through it to the apps below, except on LazyWhale itself, its bubble, its box and its menu. |
| **In the page** (default) | LazyWhale in a corner of the LazyWhale page only. Settings → Pets → Where it shows switches it to the desktop. |

Only one LazyWhale is shown at a time. While the desktop window runs, the page's own pet stays away. If the desktop window
cannot run, LazyWhale shows in the page meanwhile. That happens while Electron is being installed, or when the window kept
stopping. Settings → Pets says which, and how to fix it.

The desktop window is a small Electron app in `app/desktop/`. LazyWhale starts it, watches it and stops it, so you never run it
yourself (`plugins/pets/src/desktopPet.ts`):

- **Installed by itself.** The first time you choose Desktop, LazyWhale installs Electron (about 200 MB, from
  `app/desktop/package-lock.json`) and opens the window; there is nothing to run. It is kept in the data folder
  (`<data>/electron`), so an update of LazyWhale does not remove it, and it is installed again only when
  `app/desktop/package.json` asks for another version. It is built in `electron.new` and moved in when complete, so half an
  install is never started. If it fails, Settings → Pets says why and has **Try again**.
- **One copy.** A second copy refuses to start. After LazyWhale restarts (an update), it takes over the window that is
  still running instead of opening another.
- **Crashes.** A window that stops is started again after 5 s, 30 s, 2 min, then every 5 min. After five stops in
  ten minutes it is marked failed; Settings → Pets has **Try again**.
- **Stuck.** A window whose processes keep a CPU core busy for three minutes is ended and started fresh (LazyWhale checks
  once a minute). An idle pet uses a few percent.
- **Permissions.** It may use the microphone (voice input) and nothing else. The first time you talk to it, macOS
  asks whether "Electron" may use the microphone. If you said no, go to System Settings → Privacy & Security →
  Microphone and turn on Electron. Settings → Pets has a button that opens that pane. The pet needs no Screen
  Recording or Accessibility access, and nothing for your terminal (Terminal or iTerm2).
- **Links.** Its buttons open LazyWhale's own pages in your browser, and only those. "LazyWhale's own" means exactly LazyWhale's
  origin (scheme, host and port), not any address that starts with it; the microphone is given on the same terms, and
  the window acts only on messages from its own page (`app/desktop/main.cjs` `ours`, `fromPet`).
- **Never lost.** While the window runs, LazyWhale stays visible. The page tells the window every 15 s what it shows. If it
  goes quiet for a minute, or is still waiting for LazyWhale after 90 s (it loaded while LazyWhale restarted), the window loads
  it again. The same happens when the page crashes or hangs, or the graphics process restarts. While LazyWhale is down it
  tries once every 5 s. Waking the Mac from sleep does not reload it. When you unplug or move a monitor, LazyWhale comes
  back onto the nearest screen.

## What it does

| State | When | What you see |
|-------|------|--------------|
| `idle` | Nothing is going on. | Still. Every 2 to 5 minutes, one small move. |
| `listening` | The microphone is on, in its box or any other box. | Wide eyes, one lean in, sound arcs. |
| `thinking` | LazyWhale is working on what you said. | Eyes up, one slow sway, thinking dots. |
| `talking` | LazyWhale answered. | The start of the answer in its bubble for 10 s; its mouth moves for a moment (the fish blows a spout), then it is still. |
| `needs-you` | A card, a question, or a conversation where someone waits on you. | One hop, then still with a "!" and a count. After 10 minutes still waiting: one more move, and it says so. |
| `happy` | A task finished, or you patted it (long press). | One happy hop with sparkles. |
| `sleeping` | No click or key on the page for 20 minutes. | Closed eyes and a "z". It says something when it wakes. |

**How often it moves.** LazyWhale stays in its place almost all the time, so it does not pull your eye away from what you
read. It is never frozen either: while it rests it breathes slowly, drifts by about a degree, and blinks every few
seconds (now and then it glances aside). Asleep, it only breathes, more slowly. It makes one short, bigger move:

- when it appears, and when you pick another look (a wave or a hop);
- when the pointer goes over it, at most once every 20 s;
- when its state changes (the table above);
- every 2 to 5 minutes while idle, never right after another move.

Each move is picked at random and is never the same as the one before. Moves are the look's own gestures (a blink,
a glance, a wave, the fish's tail flick) plus moves every look gets: a hop, a bob, a stretch, a turn, a nod and a
wiggle. The marks around it (dots, arcs, "!", sparkles) pulse a few times when they appear and then stay still.

The first state on that list that applies wins. Urgent states (listening, talking, needs-you, happy) show at once.
The others wait 0.7 s and do not replace a state shown less than 3 s ago, so a quick flip never flickers.

**What you can do with it**

- **Click** it to open a small box. The box shows LazyWhale's last answer and has a text box with the paperclip and the
  microphone (or hold the talk key, the right Option key unless you changed it). Below that are buttons to Your call, Messages and the full chat. What you type goes to the
  same LazyWhale chat as on the LazyWhale page.
- **Drag** it to move it. Your browser remembers the spot in the page; the desktop window remembers its own spot.
  On the desktop it goes anywhere on a screen, right up to the menu bar, and always stays fully on one. Dropped near
  the top of a screen, its bubble, box and menu open below it instead of above.
- **Scroll** on it to resize it (60–160%). This is the same Size setting as in Settings → Pets, where the slider
  saves once you let go.
- **Long-press** it to pat it.
- **Right-click** it for these choices:
  - Hide for an hour.
  - Hide for today (back at 7:00 tomorrow).
  - Put it on the desktop, or in the page.
  - Back to the corner.
  - Change its look and more settings.

**Settings → Pets**

- On or off: the switch at the top. Off by default, and then nothing of it is loaded.
- Its look.
- Where it shows.
- Size.
- **Talking:** Chatty, Now and then (default), Only when needed, Off.
- **Motion:** off keeps it fully still, with no breathing or blinking. The system's Reduce motion does the same.
- **Hidden until:** with **Show it now**.
- Your own looks folder.

**Talking** sets how much it says on its own. That covers greetings (the first time it shows each day), small talk,
nudges and waking up. At Now and then it makes small talk at most every 12 minutes; at Chatty, every 4. At Only when
needed it speaks only when something waits on you. LazyWhale's answers always show, unless Talking is Off. A bubble stays
3 to 6.5 s, longer for a longer line. It never repeats one of its last 8 lines.

## The look

One look comes with it: LazyWhale (懒鲸, id `lazywhale`), the whale from the logo. Asleep, it is the logo; now and then it
yawns. It is original smooth line art in the logo's own shapes and colors (`app/web/public/icon.png`), drawn by
`scripts/pets.py` (`class Whale`). Settings lists it first, then your own looks. Three earlier ones (Claude, Tide, Big
Chubby Fish) were removed on 2026-12-31; whoever had picked one sees the whale.

LazyWhale ships no other company's mascot or logo art. A look of your own can use any image you have the right to use.

What makes a pet feel alive is mostly not the drawings. Each look has one or two frames per state, and the page
adds three things:

- **Single moves:** a hop with squash and stretch, a bob, a lean, a sway, a stretch, a turn, a nod, a wiggle, each
  played once. A shadow under its feet shrinks with each hop.
- **Marks around it:** thinking dots, "z", "!", sound arcs, sparkles. These are drawn by the page, the same for
  every look.
- **Timing:** rare moves at random (above), smoothed state changes, and lines with long cooldowns.

These ideas come from studying desktop pets such as ds-local-pet. Their art and code are not used.

## Add your own look

1. Make a folder in your looks folder, `~/.local/state/lazywhale/pets/<id>/` (or `ui.petsDir`). Settings → Pets shows the
   exact path.
2. Put your frames in it: SVG, PNG, WebP or GIF, at most 512 kB each and 60 in all. Square frames look best. Draw them
   at 2 to 4 times the size they show at, so they stay sharp on a Retina screen.
3. Write `pet.json` (below) and reload the page. The look shows up in Settings. If it cannot be used, its card says why.

A look of yours with the id of a built-in one replaces the built-in one.

## pet.json

```json
{
  "schema": "lazywhale.pet",
  "version": 1,
  "id": "otter",
  "name": "Otter",
  "names": { "en": "Otter", "zh": "水獭" },
  "description": "Floats on its back while LazyWhale thinks.",
  "descriptions": { "zh": "LazyWhale 想事情的时候它仰着漂。" },
  "size": [112, 112],
  "pixelated": false,
  "accent": "#0f766e",
  "anchor": [0.5, 0.92],
  "states": {
    "idle":      { "frames": ["idle.png"], "motion": "breathe" },
    "listening": { "frames": ["listen-1.png", "listen-2.png"], "fps": 3, "motion": "lean" },
    "thinking":  { "frames": ["think.png"], "motion": "sway" },
    "talking":   { "frames": ["talk-1.png", "talk-2.png"], "fps": 6, "motion": "bob" },
    "needs-you": { "frames": ["alert-1.png", "alert-2.png"], "fps": 3, "motion": "hop" },
    "happy":     { "frames": ["happy.png"], "motion": "hop" },
    "sleeping":  { "frames": ["sleep.png"], "motion": "breathe-slow" }
  },
  "gestures": {
    "blink": { "frames": ["blink-1.png", "blink-2.png", "blink-1.png"], "fps": 8 },
    "wave":  { "frames": ["wave-1.png", "wave-2.png"], "fps": 5 }
  },
  "say": {
    "en": { "poke": ["Splash!"], "idle": ["Just floating here."] },
    "zh": { "poke": ["哗啦！"] }
  }
}
```

| Field | Meaning |
|-------|---------|
| `schema`, `version` | Always `"lazywhale.pet"` and `1`. |
| `id` | Lowercase letters, digits, dashes. Defaults to the folder name. |
| `name`, `names` | The look's name; `names` per language (`en`, `zh`). The pet itself is still called LazyWhale. |
| `order` | Optional. Where the look stands in Settings, lower first; looks without one come after, by name. |
| `description`, `descriptions` | Shown on its card in Settings. |
| `size` | Width and height in CSS pixels at 100% (16 to 400). Default `[96, 96]`. |
| `pixelated` | `true` for pixel art: scaled without smoothing. |
| `accent` | A color (`#rrggbb`) for its marks, its bubble's edge and its box. |
| `anchor` | Where its feet stand in the frame, x and y from 0 to 1. The shadow sits there. Default `[0.5, 0.95]`. |
| `states` | One entry per state (table above). Only `idle` is required. `frames` are files in the folder. The first frame shows while the state lasts; all of them play, in order, during the move into the state. `fps` defaults to 2. `motion` is the move made once on entering the state: `lean`, `sway`, `bob`, `hop` or `shake`; `breathe`, `breathe-slow` and `none` make no move. |
| `gestures` | Small moves with any names, each played once: picked at random with the page's own moves. |
| `say` | Lines per language and moment: `greet-morning`, `greet-afternoon`, `greet-evening`, `greet-night`, `idle`, `needs-you`, `needs-you-long`, `thinking`, `answered`, `poke`, `wake`. Lines are at most 140 characters, 50 per moment. A moment you leave out uses the English lines, if any. |

## How it is served

The pets plugin's command `view` lists the looks, with the one in use and your folder. The page fetches that list once and keeps it;
which look it draws comes from the settings (`pet`), which every open page and the desktop window get over the
live connection the moment they change. So a pick in Settings → Pets changes LazyWhale everywhere at once, with no
reload. The desktop window reloads itself when LazyWhale's version changes (an update), as the page does. `GET /api/plugins/lazywhale.pets/file/frame?pet=<id>&file=<file>` serves a frame,
and only a file its `pet.json` lists. An SVG frame is served with a sandbox Content-Security-Policy, so a script
inside it never runs on LazyWhale's page. The command `retry` is Try again for the desktop window.

## Changing the built-in looks

Edit the drawing functions or the phrase tables in `scripts/pets.py`, then run `python3 scripts/pets.py`. It rewrites
`pets/<id>/`: the frames and `pet.json`. `plugins/pets/test/pets.mts` checks that every built-in look has every state, both
names and its lines. `plugins/pets/test/petsettings.mts` checks that a stored look carries over an upgrade and that a pick is in use
at once. `plugins/pets/test/desktoppet.mts` checks the desktop window's supervisor.

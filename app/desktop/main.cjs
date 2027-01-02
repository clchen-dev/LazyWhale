// LazyWhale's pet on the desktop (docs/PETS.md): one small transparent window, above every app and on every Space, that
// shows LazyWhale's own page at /pet. LazyWhale's server starts and watches this process (plugins/pets/src/desktopPet.ts); you never
// run it by hand, though `npm start` here works for trying it.
//
// - One at a time: a second start hands over to the first and quits (requestSingleInstanceLock).
// - Clicks fall through to the apps below everywhere except over the pet, its bubble, box and menu: the page says
//   when the pointer is over one of them (preload.cjs, "interactive").
// - Dragging the pet moves the window; where it ends up is kept for next time. The window may reach above the menu
//   bar, so the pet can go anywhere on a screen, but the pet itself always stays on one. Near a screen's top the pet
//   sits at the window's top edge and its bubble, box and menu open below it (the page's "down" layout).
// - The page can use the microphone (voice input) and nothing else; it can only open LazyWhale's own pages in the browser.
// - No Dock icon. If LazyWhale's server is not up, it tries again every 5 seconds.
// - Never lost while it runs (watchdog.cjs): the page reports every 15 s what it shows, and the window reloads it when
//   it goes quiet, keeps waiting for LazyWhale, or its renderer or GPU process dies; a screen that goes away or changes
//   brings the pet back onto one.
const { app, BrowserWindow, ipcMain, screen, session, shell, systemPreferences } = require('electron');
const { readFileSync, writeFileSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { BEAT_MS, verdict, heard, slept, retryable, loader, onAnyDisplay } = require('./watchdog.cjs');

// LazyWhale's server reads what this process logs. It restarts without this window, and a line written after that fails
// with EPIPE: that is no reason to stop, nor for Electron's error window.
for (const s of [process.stdout, process.stderr]) s.on('error', () => { /* nobody reads it any more */ });

const BASE = (process.env.LAZYWHALE_URL || process.env.MOSS_URL || 'http://localhost:8860').replace(/\/$/, '');
// A URL is LazyWhale's only when its origin is exactly LazyWhale's: "http://localhost:8860.evil.example" starts with BASE but is
// another site (docs/SECURITY-UPGRADE.md S23).
const ORIGIN = new URL(BASE).origin;
const PET_PATH = new URL(`${BASE}/pet`).pathname;
/** The page's key, which LazyWhale's server writes to this process when it starts it; none when you start it by hand. */
let key = '';
const keyGiven = process.stdin.isTTY ? Promise.resolve() : new Promise((done) => {
  let s = '';
  const end = () => { key = /^[0-9a-f]{64}$/.test(s.trim()) ? s.trim() : ''; done(); };
  process.stdin.setEncoding('utf8').on('data', (d) => { s += d; }).on('end', end).on('error', end);
  setTimeout(end, 5000).unref();
});
const ours = (u) => { try { return new URL(String(u)).origin === ORIGIN; } catch { return false; } };
/** An IPC message counts only from the pet's own window, showing LazyWhale's page. */
const fromPet = (e) => !!win && e.sender === win.webContents && (!e.senderFrame || ours(e.senderFrame.url));
const W = 380;
const H = 560;
/** The page keeps the pet this far from the window's edge (app/web/src/styles.css, .pet-wrap.desktop). */
const INSET = 12;
/** Room the box needs above the pet; with less, the pet moves to the window's top and the box opens below it. */
const ROOM = 360;

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
app.dock?.hide();

let win = null;
let drag = null;
/** Which window edge the pet sits at: 'bottom' (the box opens above it) or 'top' (below it). */
let edge = 'bottom';
/** The pet's size as the page last reported it (it follows the Size setting). */
let pet = { w: 96, h: 96 };
const stateFile = () => join(app.getPath('userData'), 'window.json');

/** Where the pet is inside the window, by the edge it sits at. */
const petOffset = (e = edge) => ({ x: W - INSET - pet.w, y: e === 'top' ? INSET : H - INSET - pet.h });
/** The pet's rectangle on the screen for a window at (x, y). */
const petRect = (x, y, e = edge) => { const o = petOffset(e); return { x: x + o.x, y: y + o.y, width: pet.w, height: pet.h }; };
const center = (r) => ({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/** The window spot nearest to (x, y) that keeps the whole pet inside the usable area of the screen it is on. */
function onScreen(x, y) {
  const r = petRect(x, y);
  const a = screen.getDisplayNearestPoint(center(r)).workArea;
  const o = petOffset();
  return { x: clamp(r.x, a.x, a.x + a.width - r.width) - o.x, y: clamp(r.y, a.y, a.y + a.height - r.height) - o.y };
}

function savedBounds() {
  try {
    const b = JSON.parse(readFileSync(stateFile(), 'utf8'));
    edge = b.edge === 'top' ? 'top' : 'bottom';
    // Only if the pet is still on a screen (a monitor may be gone).
    if (Number.isFinite(b.x) && Number.isFinite(b.y) && onAnyDisplay(center(petRect(b.x, b.y)), screen.getAllDisplays())) return { x: b.x, y: b.y };
  } catch { /* first start */ }
  edge = 'bottom';
  const a = screen.getPrimaryDisplay().workArea;
  return { x: a.x + a.width - W - 8, y: a.y + a.height - H - 8 };
}
function saveBounds() {
  if (!win) return;
  try { mkdirSync(app.getPath('userData'), { recursive: true }); const [x, y] = win.getPosition(); writeFileSync(stateFile(), JSON.stringify({ x, y, edge })); } catch { /* not kept */ }
}

/**
 * After a drop: the edge the pet should sit at for where it is now. The box opens above the pet while there is room
 * for it there; otherwise it opens on whichever side has more room.
 */
function edgeFor(x, y) {
  const r = petRect(x, y);
  const a = screen.getDisplayNearestPoint(center(r)).workArea;
  const above = r.y - a.y;
  const below = a.y + a.height - (r.y + r.height);
  return above >= ROOM || above >= below ? 'bottom' : 'top';
}

/**
 * Moves the pet to the other window edge without moving it on the screen: the page lays itself out for the new edge,
 * says so (pet:edge-ready), and only then does the window shift, hidden for that moment so nothing jumps.
 */
let flip = null;
function setEdge(next) {
  if (!win || next === edge) return;
  const [x, y] = win.getPosition();
  const at = petRect(x, y);
  edge = next;
  const o = petOffset();
  clearTimeout(flip?.timer);
  flip = { x: at.x - o.x, y: at.y - o.y, timer: setTimeout(edgeReady, 500) };
  win.setOpacity(0);
  win.webContents.send('pet:edge', edge);
}
function edgeReady() {
  if (!flip) return;
  clearTimeout(flip.timer);
  if (win) { win.setPosition(flip.x, flip.y); win.setOpacity(1); }
  flip = null;
  saveBounds();
}

/** When the page was last (re)loaded, its last word, and when watch() last ran (watchdog.cjs). */
let navAt = Date.now();
let beat = null;
let lastCheck = null;
/**
 * Every (re)load goes through this one timer, so there is never more than one pending: a failed load is retried once
 * after 5 s (did-fail-load; the loadURL promise only swallows its error), and a load we cancelled is not retried.
 */
const pager = loader(() => {
  if (!win) return;
  navAt = Date.now();
  beat = null;
  win.loadURL(`${BASE}/pet${key ? `#browser=${key}` : ''}`).catch(() => { /* did-fail-load retries */ });
});
const load = () => pager.now();
/** Loads the page again soon, unless a load is already pending, for a reason the watchdog or a crash gives. */
function reloadSoon(why, ms = 1000) {
  if (win && pager.soon(ms)) console.error(`lazywhale pet: reloading the page (${why})`);
}

/**
 * Every BEAT_MS: the window is shown and opaque (a flip that never finished cannot leave it see-through), the pet is on
 * a screen, and the page still answers and shows what it should; otherwise it is loaded again.
 */
function watch() {
  if (!win) return;
  const now = Date.now();
  // Back from sleep: no beats came because nothing ran, so give the page a fresh minute instead of reloading it.
  if (slept(lastCheck, now)) navAt = now;
  lastCheck = now;
  if (!flip) {
    if (win.getOpacity() < 1) win.setOpacity(1);
    if (!win.isVisible()) win.showInactive();
  }
  keepOnScreen();
  const why = verdict({ now, navAt, beat });
  if (why) reloadSoon(why === 'stalled' ? 'no word from the page' : 'the page is still waiting for LazyWhale', 0);
}

/** Puts the pet back fully on the nearest screen (a monitor was unplugged, moved or changed resolution). */
function keepOnScreen() {
  if (!win || drag || flip) return;
  const [x, y] = win.getPosition();
  const to = onScreen(x, y);
  if (to.x === x && to.y === y) return;
  win.setPosition(to.x, to.y);
  saveBounds();
}

function create() {
  const { x, y } = savedBounds();
  win = new BrowserWindow({
    x, y, width: W, height: H, transparent: true, frame: false, resizable: false, movable: true, hasShadow: false,
    // Without this macOS keeps the window's top below the menu bar, and the pet, at the bottom of a tall window, could
    // not be dragged near the top of a screen.
    enableLargerThanScreen: true,
    alwaysOnTop: true, skipTaskbar: true, fullscreenable: false, minimizable: false, maximizable: false, show: false,
    backgroundColor: '#00000000', title: 'LazyWhale',
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.setAlwaysOnTop(true, 'floating');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(true, { forward: true });
  win.once('ready-to-show', () => win.showInactive());
  win.webContents.on('did-fail-load', (_e, code, _desc, _url, isMainFrame) => { if (retryable(code, isMainFrame)) pager.soon(5000); });
  // A renderer that died leaves the window blank; one that hangs for 30 s is ended and loaded again.
  win.webContents.on('render-process-gone', (_e, d) => reloadSoon(`renderer ${d.reason}`));
  let hung = null;
  win.webContents.on('unresponsive', () => { hung ??= setTimeout(() => { hung = null; win?.webContents.forcefullyCrashRenderer(); }, 30_000); });
  win.webContents.on('responsive', () => { clearTimeout(hung); hung = null; });
  // Stay on /pet; links go to the browser, and only LazyWhale's own pages.
  win.webContents.on('will-navigate', (e, url) => { if (!(ours(url) && new URL(url).pathname.startsWith(PET_PATH))) e.preventDefault(); });
  win.webContents.setWindowOpenHandler(({ url }) => { if (ours(url)) void shell.openExternal(url); return { action: 'deny' }; });
  win.on('closed', () => { win = null; });
  load();
}

Promise.all([app.whenReady(), keyGiven]).then(() => {
  // The microphone for voice input, for LazyWhale's page only; nothing else (camera, location, notifications…).
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) => cb(perm === 'media' && ours(details.requestingUrl) && !(details.mediaTypes || []).includes('video')));
  session.defaultSession.setPermissionCheckHandler((wc, perm, origin) => perm === 'media' && ours(origin));
  create();
  setInterval(watch, BEAT_MS);
  // A transparent window can stay blank after the GPU process restarts: draw the page again.
  app.on('child-process-gone', (_e, d) => { if (d.type === 'GPU') reloadSoon(`GPU ${d.reason}`); });
  for (const ev of ['display-removed', 'display-added', 'display-metrics-changed']) screen.on(ev, () => setTimeout(keepOnScreen, 500));
});

ipcMain.handle('pet:mic', async (e) => {
  if (!fromPet(e)) throw new Error('Not the pet window');
  const state = systemPreferences.getMediaAccessStatus('microphone');
  if (state === 'not-determined') return await systemPreferences.askForMediaAccess('microphone') ? 'granted' : 'denied';
  if (state === 'unknown') throw new Error('Unknown microphone authorization');
  return state;
});
ipcMain.handle('pet:mic-settings', (e) => {
  if (fromPet(e)) return shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone');
});

ipcMain.on('pet:interactive', (e, on) => { if (!fromPet(e)) return; win?.setIgnoreMouseEvents(!on, { forward: true }); });
// The page asks for the edge when it loads and tells the pet's size whenever it changes.
ipcMain.on('pet:hello', (e) => { if (!fromPet(e)) return; e.sender.send('pet:edge', edge); });
// The page's heartbeat: "shown", "hidden" (on purpose) or "waiting" (no settings or looks yet). See watch().
ipcMain.on('pet:alive', (e, state) => { if (!fromPet(e)) return; beat = heard(beat, String(state), Date.now()); });
ipcMain.on('pet:size', (e, w, h) => {
  if (!fromPet(e)) return;
  if (!(w > 0 && h > 0 && w <= W && h <= H)) return;
  pet = { w: Math.round(w), h: Math.round(h) };
});
ipcMain.on('pet:edge-ready', (e) => { if (fromPet(e)) edgeReady(); });
ipcMain.on('pet:drag', (e, what) => {
  if (!win || !fromPet(e)) return;
  if (what === 'start') {
    const c = screen.getCursorScreenPoint();
    const [x, y] = win.getPosition();
    clearInterval(drag?.timer);
    drag = { dx: c.x - x, dy: c.y - y, timer: setInterval(() => {
      if (!win) return;
      const p = screen.getCursorScreenPoint();
      const to = onScreen(Math.round(p.x - drag.dx), Math.round(p.y - drag.dy));
      win.setPosition(to.x, to.y);
    }, 16) };
  } else if (drag) {
    clearInterval(drag.timer);
    drag = null;
    const [x, y] = win.getPosition();
    const next = edgeFor(x, y);
    if (next !== edge) setEdge(next); else saveBounds();
  }
});
ipcMain.on('pet:open', (e, path) => {
  if (fromPet(e) && typeof path === 'string' && /^\/[\w\-/?=&.]*$/.test(path)) void shell.openExternal(`${BASE}${path}`);
});

app.on('second-instance', () => win?.showInactive());
app.on('window-all-closed', () => app.quit());
process.on('SIGTERM', () => { saveBounds(); app.quit(); });

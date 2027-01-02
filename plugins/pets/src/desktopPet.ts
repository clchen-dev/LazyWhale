import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import type { Program } from '@lazywhale/plugin-sdk';
import type { DesktopPetState } from '@lazywhale/pets-contract';
import { ctx } from './host.ts';

/*
 * LazyWhale's pet on the desktop (docs/PETS.md): the small Electron app in desktop/ that shows /pet in a transparent window
 * above every app. LazyWhale starts it, watches it and stops it, so you never manage it:
 * - It runs while the plugin is on and "Where it shows" is the desktop (settings.petWhere). Hiding it for an
 *   hour or for today keeps it running: its page shows nothing until then.
 * - One at a time: the app itself refuses a second copy (requestSingleInstanceLock), and LazyWhale keeps which process the
 *   window is (`ctx.programs`, `keep`), so after LazyWhale restarts it adopts the window that is still there instead of
 *   starting another. An update that changed the app's files (`desktopBuild`, the window's tag) restarts the window.
 * - `scripts/service.sh stop` and `uninstall` end the window too (it lives in its own process).
 * - A window that exits on its own is started again after 5 s, 30 s, 2 min, then 5 min; after five exits within ten
 *   minutes it is "failed" until the setting changes or you press Try again in Settings → Pets.
 * - Electron is not part of LazyWhale's own install (it is large). The first time the window is wanted, LazyWhale installs
 *   it by itself ("installing"; `install` below) and then opens the window. When that fails it is "missing" with the
 *   reason, and Try again installs again. The pet shows in the page meanwhile.
 * The page reads this state (the command `view`); while the window runs, the page's own pet stays away, so there is never
 * a second pet.
 */

const desktopDir = () => join(ctx.config.get<string>('root'), 'app', 'desktop');
/** The window's name among the plugin's programs. */
const WINDOW = 'window';
/** Where an older LazyWhale wrote down the window's process. */
const OLD_PID_FILE = () => join(ctx.config.get<string>('dataDir'), 'desktop-pet.pid');
const BACKOFF = [5000, 30_000, 120_000, 300_000];
const GIVE_UP = 5;

/**
 * Where Electron is installed: in the data folder, because an update replaces the program's folder. It is made beside it
 * and moved in when it is whole, so what is here can run.
 */
const electronDir = () => join(ctx.config.get<string>('dataDir'), 'electron');

/** The Electron binary: LAZYWHALE_ELECTRON (a test's stand-in), else ours, when it is the version app/desktop/package.json asks for. */
export function electronBin(): string | null {
  if (process.env.LAZYWHALE_ELECTRON) return process.env.LAZYWHALE_ELECTRON;
  const at = join(electronDir(), 'node_modules', 'electron');
  try {
    const has = (JSON.parse(readFileSync(join(at, 'package.json'), 'utf8')) as { version: string }).version;
    const wants = (JSON.parse(readFileSync(join(desktopDir(), 'package.json'), 'utf8')) as { dependencies: { electron: string } }).dependencies.electron;
    if (has !== wants) return null;
  } catch { return null; }
  return [join(at, 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron'), join(at, 'dist', 'electron')].find((f) => existsSync(f)) ?? null;
}

let installer: Program | null = null;
/** Why the last install failed; it is not tried again until Try again, or the setting changes. */
let installError: string | null = null;
const INSTALL_MS = 15 * 60_000;

/** Installs Electron from app/desktop/package-lock.json (npm checks what it downloads), then opens the window. */
function install() {
  if (installer) return;
  const to = `${electronDir()}.new`;
  const done = (error: string | null) => {
    installer = null;
    if (!error) {
      try { rmSync(electronDir(), { recursive: true, force: true }); renameSync(to, electronDir()); if (!electronBin()) error = 'Electron is not in what npm installed'; } catch (e) { error = (e as Error).message; }
    }
    if (error) { rmSync(to, { recursive: true, force: true }); ctx.log.warn(`desktop pet: Electron was not installed: ${error}`); }
    installError = error;
    if (wanted()) reconcile();
  };
  try {
    rmSync(to, { recursive: true, force: true });
    mkdirSync(to, { recursive: true });
    for (const f of ['package.json', 'package-lock.json', '.npmrc']) if (existsSync(join(desktopDir(), f))) copyFileSync(join(desktopDir(), f), join(to, f));
  } catch (e) { done((e as Error).message); return; }
  // npm sits beside the node LazyWhale runs on; LAZYWHALE_NPM is a test's stand-in.
  const beside = join(dirname(process.execPath), 'npm');
  const c = ctx.programs.start('install', process.env.LAZYWHALE_NPM || (existsSync(beside) ? beside : 'npm'), ['ci', '--no-audit', '--no-fund'],
    { cwd: to, env: { PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}` }, timeoutMs: INSTALL_MS });
  installer = c;
  void c.ended.then((e) => {
    if (installer !== c) { if (!installer) rmSync(to, { recursive: true, force: true }); return; }
    if (e.code === 0) { done(null); return; }
    const lines = e.said.split('\n').map((l) => l.trim()).filter(Boolean);
    const why = e.error ?? lines.find((l) => /^(Error|npm error (?!code|path|command|A complete log)\S)/.test(l)) ?? lines.at(-1) ?? '';
    done((why.replace(/^npm error /, '').replace(/\.$/, '') || `npm stopped (${e.signal ?? `exit ${e.code}`})`).slice(0, 300));
  });
}
function stopInstall() { const c = installer; installer = null; installError = null; void c?.stop(); }

let child: Program | null = null;
let adopted: number | null = null;
let state: DesktopPetState = { state: 'off', pid: null, error: null, since: null };
const exits: number[] = [];
let retryAt = 0;

const execFileAsync = promisify(execFile);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function set(next: Partial<DesktopPetState>) {
  const was = JSON.stringify(state);
  state = { ...state, ...next };
  if (JSON.stringify(state) === was) return;
  ctx.changed();
  ctx.health.set(state.state === 'failed' ? ctx.tr('windowKeepsStopping', { error: state.error ?? '' }) : null);
}

export const desktopPetState = (): DesktopPetState => state;

/** Whether the desktop window should run now. */
export const wanted = () => ctx.settings.get('petWhere') === 'desktop';

/** One pass: start, adopt, restart or stop the window so it matches the settings. Never throws. */
export function reconcile(at = Date.now()): DesktopPetState {
  try {
    const want = wanted();
    const pid = child?.pid ?? adopted;
    const running = pid != null && alive(pid);
    if (!running) { child = null; adopted = null; }
    if (!want) {
      if (running) stop();
      stopInstall();
      exits.length = 0;
      set({ state: 'off', pid: null, error: null, since: null });
      return state;
    }
    if (running) { if (state.state !== 'running') set({ state: 'running', pid, error: null, since: new Date(at).toISOString() }); return state; }
    // A window left by an earlier LazyWhale (it restarted): adopt it. One that runs app files an update has since changed
    // is ended and started again, so the new main.cjs / preload.cjs (and Electron) take effect.
    if (endOld()) { retryAt = at + 1500; set({ state: 'starting', pid: null, error: null }); return state; }
    const before = ctx.programs.running(WINDOW);
    if (before) {
      if (before.tag !== desktopBuild()) {
        void ctx.programs.stop(WINDOW);
        retryAt = at + 1500;
        set({ state: 'starting', pid: null, error: null });
        return state;
      }
      adopted = before.pid;
      set({ state: 'running', pid: before.pid, error: null, since: new Date(at).toISOString() });
      return state;
    }
    const bin = electronBin();
    if (!bin) {
      if (!installError) install();
      // What went wrong before npm even started is known by now.
      set({ state: installError ? 'missing' : 'installing', pid: null, error: installError, since: null });
      return state;
    }
    while (exits.length && at - exits[0]! > 10 * 60_000) exits.shift();
    if (exits.length >= GIVE_UP) { if (state.state !== 'failed') set({ state: 'failed', pid: null }); return state; }
    if (at < retryAt) return state;
    start(bin, at);
  } catch (e) {
    set({ state: 'failed', error: (e as Error).message });
  }
  return state;
}

/** A hash of the desktop app's own files: when an update changes them, the running window is restarted. */
export function desktopBuild(): string {
  const h = createHash('sha1');
  for (const f of ['main.cjs', 'preload.cjs', 'watchdog.cjs', 'package.json']) { try { h.update(readFileSync(join(desktopDir(), f))); } catch { h.update(`-${f}`); } }
  return h.digest('hex').slice(0, 12);
}

/** Ends the window of a LazyWhale that kept its process id in a file of its own (until 2027-01). */
function endOld(): boolean {
  let pid = NaN;
  try { pid = Number(/\d+/.exec(readFileSync(OLD_PID_FILE(), 'utf8'))?.[0]); } catch { return false; }
  const forget = () => { rmSync(OLD_PID_FILE(), { force: true }); return false; };
  if (!(pid > 1) || !alive(pid)) return forget();
  let cmd = '';
  try { cmd = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000 }); } catch { return forget(); }
  // The number may belong to something else by now.
  if (!cmd.includes(desktopDir()) && !(electronBin() && cmd.includes(electronBin()!))) return forget();
  try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
  setTimeout(() => { if (alive(pid)) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ } }, 1000).unref();
  // Its file stays until the process is gone: a window that hangs is found again at the next look.
  return true;
}

function start(bin: string, at: number) {
  const c = ctx.programs.start(WINDOW, bin, [desktopDir()], { env: { LAZYWHALE_URL: `http://localhost:${ctx.config.get<number>('port')}`, ELECTRON_RUN_AS_NODE: '' }, keep: true, tag: desktopBuild() });
  child = c;
  // Its key for LazyWhale's page, through a pipe: an argument or a variable can be read by other programs.
  void ctx.page.key().catch(() => '').then((key) => c.stdin.end(key));
  void c.ended.then((e) => {
    if (child !== c) return;
    child = null;
    if (!wanted()) { set({ state: 'off', pid: null }); return; }
    exits.push(Date.now());
    retryAt = Date.now() + BACKOFF[Math.min(exits.length - 1, BACKOFF.length - 1)]!;
    const why = (e.error ?? e.said.split('\n').filter(Boolean).at(-1) ?? '').slice(0, 300);
    set({ state: exits.length >= GIVE_UP ? 'failed' : 'starting', pid: null, error: `The desktop pet stopped (${e.signal ?? `exit ${e.code}`})${why ? `: ${why}` : ''}` });
  });
  set({ state: 'running', pid: c.pid, error: null, since: new Date(at).toISOString() });
}

// ---------- a window stuck at full CPU ----------
//
// On 2026-12-01 the window had run for nine days and for the last day or so its renderer and GPU processes each held a
// full core: their message threads spun on each other while the page itself was idle, and the window's main thread
// no longer answered (a stop signal was ignored; only SIGKILL ended it). A fresh window costs about 3% each. The
// window cannot be trusted to notice this itself, so LazyWhale checks from outside: once a minute it reads the CPU time of
// the window's processes, and when one of them used over half a core at each of three checks in a row, it ends the
// window and its helpers (SIGTERM, then SIGKILL) and the supervisor above starts a fresh one.

export const SPIN_EVERY_MS = 60_000;
export const SPIN_SHARE = 0.5;
export const SPIN_CHECKS = 3;

/** A CPU time as `ps` prints it (`[[dd-]hh:]mm:ss[.cc]`, minutes may run past 59) in seconds; NaN when it is not one. */
export function cpuTimeSec(s: string): number {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(s.trim());
  if (!m) return NaN;
  return ((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4]);
}

/** The window's process and its direct children (Electron's helpers), each with the CPU seconds it has used. */
export function petCpu(psOut: string, root: number): Map<number, number> {
  const out = new Map<number, number>();
  for (const line of psOut.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)/.exec(line);
    if (!m) continue;
    const pid = Number(m[1]), ppid = Number(m[2]), sec = cpuTimeSec(m[3]!);
    if ((pid === root || ppid === root) && Number.isFinite(sec)) out.set(pid, sec);
  }
  return out;
}

/**
 * Fed the processes' CPU seconds at each check, returns the process that used over SPIN_SHARE of a core at
 * SPIN_CHECKS checks in a row (then starts counting afresh), else null. A first look, a check more than three periods
 * after the last (the Mac slept), and a process not seen last time give no verdict.
 */
export function spinWatch() {
  let last: { at: number; cpu: Map<number, number> } | null = null;
  let streak = 0;
  return (at: number, cpu: Map<number, number>): { pid: number; share: number } | null => {
    const prev = last;
    last = { at, cpu };
    if (!prev || at <= prev.at || at - prev.at > 3 * SPIN_EVERY_MS) { streak = 0; return null; }
    const secs = (at - prev.at) / 1000;
    let top: { pid: number; share: number } | null = null;
    for (const [pid, used] of cpu) {
      const was = prev.cpu.get(pid);
      if (was == null) continue;
      const share = (used - was) / secs;
      if (!top || share > top.share) top = { pid, share };
    }
    streak = top && top.share >= SPIN_SHARE ? streak + 1 : 0;
    if (streak < SPIN_CHECKS) return null;
    streak = 0;
    last = null;
    return top;
  };
}

let spin = spinWatch();
let spinRoot: number | null = null;

/**
 * One check (every SPIN_EVERY_MS): ends the window and its helpers when one has spun, and returns what it found.
 * `at` is the time of the check (a test passes its own).
 */
export async function checkSpin(at = Date.now()): Promise<{ pid: number; share: number } | null> {
  const root = state.state === 'running' ? (child?.pid ?? adopted) : null;
  if (root !== spinRoot) { spin = spinWatch(); spinRoot = root; }
  if (root == null) return null;
  let out: string;
  try { out = (await execFileAsync('ps', ['-ax', '-o', 'pid=,ppid=,time='], { timeout: 5000 })).stdout; } catch { return null; }
  const cpu = petCpu(out, root);
  if (!cpu.has(root)) return null;
  const hot = spin(at, cpu);
  if (!hot) return null;
  ctx.log.warn(`desktop pet: process ${hot.pid} used ${Math.round(hot.share * 100)}% CPU at ${SPIN_CHECKS} checks in a row; ending the window and its helpers so a fresh one starts`);
  const pids = [...cpu.keys()];
  void ctx.programs.stop(WINDOW).then(() => { for (const p of pids) { try { process.kill(p, 'SIGKILL'); } catch { /* gone, as it should be */ } } });
  return hot;
}

/** Stops the window (the setting went off, or LazyWhale is stopping). */
export function stop() {
  stopInstall();
  child = null;
  adopted = null;
  endOld();
  void ctx.programs.stop(WINDOW);
}

/** Try again after "failed" or an install that did not work (Settings → Pets). */
export function retry() { exits.length = 0; retryAt = 0; installError = null; set({ state: 'starting', error: null }); return reconcile(); }


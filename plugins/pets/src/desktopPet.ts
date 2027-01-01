import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import type { DesktopPetState } from '@lazywhale/pets-contract';
import { ctx } from './host.ts';

/*
 * LazyWhale's pet on the desktop (docs/PETS.md): the small Electron app in desktop/ that shows /pet in a transparent window
 * above every app. LazyWhale starts it, watches it and stops it, so you never manage it:
 * - It runs while the plugin is on and "Where it shows" is the desktop (settings.petWhere). Hiding it for an
 *   hour or for today keeps it running: its page shows nothing until then.
 * - One at a time: the app itself refuses a second copy (requestSingleInstanceLock), and LazyWhale keeps its process id, the
 *   process's start time and a hash of the app's files in dataDir/desktop-pet.pid, so after LazyWhale restarts it adopts the
 *   window that is still there instead of starting another. It adopts only that same process (a reused pid after a
 *   reboot is not adopted, and never signalled), and an update that changed the app's files restarts the window.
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
// Not in the plugin's own folder: scripts/service.sh reads it too.
const PID_FILE = () => join(ctx.config.get<string>('dataDir'), 'desktop-pet.pid');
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

let installer: ChildProcess | null = null;
/** Why the last install failed; it is not tried again until Try again, or the setting changes. */
let installError: string | null = null;
const INSTALL_MS = 15 * 60_000;

/** Installs Electron from app/desktop/package-lock.json (npm checks what it downloads), then opens the window. */
function install() {
  if (installer) return;
  const to = `${electronDir()}.new`;
  let out = '';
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
  const c = spawn(process.env.LAZYWHALE_NPM || (existsSync(beside) ? beside : 'npm'), ['ci', '--no-audit', '--no-fund'],
    { cwd: to, env: { ...process.env, PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}` }, stdio: ['ignore', 'pipe', 'pipe'], timeout: INSTALL_MS });
  installer = c;
  for (const o of [c.stdout, c.stderr]) o?.on('data', (d) => { out = (out + String(d)).slice(-4000); });
  let over = false;
  const end = (error: string | null) => { if (over) return; over = true; if (installer === c) done(error); else rmSync(to, { recursive: true, force: true }); };
  c.on('error', (e) => end(e.message));
  c.on('close', (code, signal) => {
    if (code === 0) { end(null); return; }
    const lines = out.split('\n').map((l) => l.trim()).filter(Boolean);
    const why = lines.find((l) => /^(Error|npm error (?!code|path|command|A complete log)\S)/.test(l)) ?? lines.at(-1) ?? '';
    end((why.replace(/^npm error /, '').replace(/\.$/, '') || `npm stopped (${signal ?? `exit ${code}`})`).slice(0, 300));
  });
}
function stopInstall() { const c = installer; installer = null; installError = null; try { c?.kill('SIGTERM'); } catch { /* gone */ } }
process.on('exit', () => { try { installer?.kill('SIGTERM'); } catch { /* gone */ } });

let child: ChildProcess | null = null;
let adopted: number | null = null;
let state: DesktopPetState = { state: 'off', pid: null, error: null, since: null };
const exits: number[] = [];
let retryAt = 0;

const execFileAsync = promisify(execFile);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
function set(next: Partial<DesktopPetState>) {
  const was = JSON.stringify(state);
  state = { ...state, ...next };
  if (JSON.stringify(state) !== was) ctx.changed();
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
    // A window left by an earlier LazyWhale (it restarted): adopt it, if it is still that same process. One that runs app
    // files an update has since changed is ended and started again, so the new main.cjs / preload.cjs (and Electron)
    // take effect. An older pid file (the pid alone) does not say which files the window runs: restarted once too.
    const old = readPid();
    if (old && stillOurs(old)) {
      if (old.build !== desktopBuild()) {
        try { process.kill(old.pid, 'SIGTERM'); } catch { /* gone */ }
        try { rmSync(PID_FILE(), { force: true }); } catch { /* gone */ }
        retryAt = at + 1500;
        set({ state: 'starting', pid: null, error: null });
        return state;
      }
      adopted = old.pid;
      set({ state: 'running', pid: old.pid, error: null, since: new Date(at).toISOString() });
      return state;
    }
    if (old) { try { rmSync(PID_FILE(), { force: true }); } catch { /* gone */ } }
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

/** What the pid file holds: the window's process, when it started (as `ps` prints it) and the app files it runs. */
interface PidFile { pid: number; started: string | null; build: string | null }

/** A hash of the desktop app's own files: when an update changes them, the running window is restarted. */
export function desktopBuild(): string {
  const h = createHash('sha1');
  for (const f of ['main.cjs', 'preload.cjs', 'watchdog.cjs', 'package.json']) { try { h.update(readFileSync(join(desktopDir(), f))); } catch { h.update(`-${f}`); } }
  return h.digest('hex').slice(0, 12);
}

const ps = (pid: number, field: 'lstart' | 'command') => {
  try { return execFileSync('ps', ['-o', `${field}=`, '-p', String(pid)], { encoding: 'utf8', timeout: 2000 }).trim() || null; } catch { return null; }
};

function readPid(): PidFile | null {
  let text: string;
  try { text = readFileSync(PID_FILE(), 'utf8').trim(); } catch { return null; }
  try {
    const j = JSON.parse(text) as Partial<PidFile>;
    if (Number.isInteger(j.pid) && j.pid! > 0) return { pid: j.pid!, started: j.started ?? null, build: j.build ?? null };
  } catch { /* an older file: just the pid */ }
  const n = Number(text);
  return Number.isInteger(n) && n > 0 ? { pid: n, started: null, build: null } : null;
}

/** Whether the process in the pid file is still that window: the same start time, or (an older file) this app's Electron. */
function stillOurs(p: PidFile): boolean {
  if (!alive(p.pid)) return false;
  if (p.started) return ps(p.pid, 'lstart') === p.started;
  const cmd = ps(p.pid, 'command') ?? '';
  return cmd.includes(desktopDir()) || (!!electronBin() && cmd.includes(electronBin()!));
}

function writePid(pid: number) {
  writeFileSync(PID_FILE(), JSON.stringify({ pid, started: ps(pid, 'lstart'), build: desktopBuild() } satisfies PidFile));
}

function start(bin: string, at: number) {
  let err = '';
  const c = spawn(bin, [desktopDir()], { env: { ...process.env, LAZYWHALE_URL: `http://localhost:${ctx.config.get<number>('port')}`, ELECTRON_RUN_AS_NODE: '' }, stdio: ['ignore', 'ignore', 'pipe'] });
  child = c;
  c.stderr?.on('data', (d) => { err = (err + String(d)).slice(-2000); });
  c.on('error', (e) => { err = e.message; });
  c.on('exit', (code, signal) => {
    if (child !== c) return;
    child = null;
    try { rmSync(PID_FILE(), { force: true }); } catch { /* gone */ }
    if (!wanted()) { set({ state: 'off', pid: null }); return; }
    exits.push(Date.now());
    retryAt = Date.now() + BACKOFF[Math.min(exits.length - 1, BACKOFF.length - 1)]!;
    const why = (err.trim().split('\n').filter(Boolean).at(-1) ?? '').slice(0, 300);
    set({ state: exits.length >= GIVE_UP ? 'failed' : 'starting', pid: null, error: `The desktop pet stopped (${signal ?? `exit ${code}`})${why ? `: ${why}` : ''}` });
  });
  if (c.pid) writePid(c.pid);
  set({ state: 'running', pid: c.pid ?? null, error: null, since: new Date(at).toISOString() });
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
  for (const p of pids) { try { process.kill(p, 'SIGTERM'); } catch { /* gone */ } }
  setTimeout(() => { for (const p of pids) if (alive(p)) { try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } } }, 3000).unref();
  return hot;
}

/** Stops the window (the setting went off, or LazyWhale is stopping). */
export function stop() {
  stopInstall();
  const pid = child?.pid ?? adopted;
  child = null;
  adopted = null;
  if (pid && alive(pid)) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
  try { rmSync(PID_FILE(), { force: true }); } catch { /* gone */ }
}

/** Try again after "failed" or an install that did not work (Settings → Pets). */
export function retry() { exits.length = 0; retryAt = 0; installError = null; set({ state: 'starting', error: null }); return reconcile(); }


import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Program, ProgramEnd, Programs } from '@lazywhale/plugin-sdk';

/*
 * The programs plugins run (`ctx.programs`, docs/PLUGIN-SPEC.md). A plugin's process starts them, and each has a small file in
 * `<the plugin's folder>/programs/` while it runs: its process id and when that process started. So whoever is left can end
 * them: the plugin's process when it stops, and the server (host.ts) when that process crashed or was there before a
 * restart. A process id that now belongs to something else has another start time and is never signalled.
 *
 * Each runs in a process group of its own: what it started ends with it.
 */

interface Kept { pid: number; name: string; /** As `ps` prints it, in UTC. */ started: string; keep: boolean; tag: string | null }
export interface Running extends Kept { file: string }

const folder = (dataDir: string) => join(dataDir, 'programs');
const PS = { encoding: 'utf8' as const, timeout: 3000, env: { PATH: '/bin:/usr/bin', LC_ALL: 'C', TZ: 'UTC' } };
const startArgs = (pid: number) => ['-o', 'lstart=', '-p', String(pid)];
const startedAt = (pid: number): string | null => { try { return execFileSync('ps', startArgs(pid), PS).trim() || null; } catch { return null; } };
const startedNow = (pid: number) => new Promise<string | null>((ok) => { execFile('ps', startArgs(pid), PS, (e, out) => ok(e ? null : out.trim() || null)); });
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
const signal = (pid: number, how: NodeJS.Signals | 0) => { try { process.kill(-pid, how); return true; } catch { return false; } };
const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

/** The programs a plugin's folder names; they may have ended since. */
export function programsIn(dataDir: string): Running[] {
  let names: string[];
  try { names = readdirSync(folder(dataDir)).filter((f) => f.endsWith('.json')); } catch { return []; }
  return names.flatMap((f): Running[] => {
    const file = join(folder(dataDir), f);
    try {
      const k = JSON.parse(readFileSync(file, 'utf8')) as Kept;
      if (Number.isInteger(k.pid) && k.pid > 1 && typeof k.started === 'string' && typeof k.name === 'string') return [{ pid: k.pid, name: k.name, started: k.started, keep: k.keep === true, tag: typeof k.tag === 'string' ? k.tag : null, file }];
    } catch { /* not whole */ }
    rmSync(file, { force: true });
    return [];
  });
}

/** Asks a group to end and waits; what is still there after `ms` is ended. */
async function endGroup(pid: number, ms: number) {
  if (ms > 0 && signal(pid, 'SIGTERM')) for (const late = Date.now() + ms; signal(pid, 0) && Date.now() < late;) await wait(50);
  signal(pid, 'SIGKILL');
}

/** Ends these, where the process is still the one that was started. Returns the names of those that ran. */
export async function endPrograms(list: Running[], ms = 3000): Promise<string[]> {
  const ended = await Promise.all(list.map(async (p) => {
    const ours = alive(p.pid) && (await startedNow(p.pid)) === p.started;
    if (ours) await endGroup(p.pid, ms);
    rmSync(p.file, { force: true });
    return ours ? p.name : null;
  }));
  return ended.filter((n) => n !== null);
}

type Say = (level: 'info' | 'warn', text: string, data?: { [k: string]: unknown }) => void;

/** One plugin's programs, in the process the plugin runs in. */
export function programsOf(dataDir: string, say: Say): Programs & { /** `all`: those it may leave running too. */ endAll(all: boolean, atMost?: number): Promise<void> } {
  const here = new Map<number, { name: string; keep: boolean; p: Program }>();
  /** Told to end, but perhaps still there. */
  const ending = new Set<number>();
  const end = (list: Running[], ms?: number) => { for (const p of list) ending.add(p.pid); return endPrograms(list, ms).finally(() => { for (const p of list) ending.delete(p.pid); }); };

  const start: Programs['start'] = (name, command, args = [], o = {}) => {
    if (!/^[\w-]{1,60}$/.test(name)) throw new Error(`a program's name has letters, digits, - and _: ${name}`);
    const read = o.stdout === 'read';
    const c: ChildProcess = spawn(command, args, { cwd: o.cwd, env: { ...(!o.onlyEnv && process.env), ...o.env }, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const pid = c.pid ?? null;
    let file: string | null = null, said = '', over = false, stopping = false, late: NodeJS.Timeout | undefined;
    const keep = (s: NodeJS.ReadableStream) => {
      // Both: the last of it for whoever asks why it ended, and each line for the log.
      s.on('data', (d) => { said = (said + String(d)).slice(-4000); });
      createInterface({ input: s }).on('line', (l) => { if (l.trim()) say('info', l.slice(0, 2000), { program: name }); });
    };
    keep(c.stderr!);
    if (!read) keep(c.stdout!);
    c.stdin!.on('error', () => undefined); // it ended before reading: `ended` says why
    const ended = new Promise<ProgramEnd>((ok) => {
      const done = (code: number | null, sig: NodeJS.Signals | null, error: string | null) => {
        if (over) return;
        over = true;
        clearTimeout(late);
        if (pid) { here.delete(pid); ending.delete(pid); signal(pid, 'SIGKILL'); } // what it left behind
        if (file) rmSync(file, { force: true });
        const e: ProgramEnd = { code, signal: sig, error, said: said.trim(), stopped: stopping };
        if (!stopping && (error || code !== 0)) say('warn', `${name} ${error ? `did not start: ${error}` : `ended (${sig ?? `exit code ${code}`})`}`, { program: name, ...(e.said && { said: e.said.slice(-1000) }) });
        ok(e);
      };
      c.on('error', (e) => { if (!pid) done(null, null, e.message); });
      // `close` has its last words; something it started may hold them open, so not for long.
      c.on('exit', (code, sig) => { setTimeout(() => done(code, sig, null), 500); });
      c.on('close', (code, sig) => done(code, sig, null));
    });
    const p: Program = {
      pid, stdin: c.stdin!, stdout: c.stdout!, ended,
      async stop(ms = o.stopMs ?? 3000) {
        if (!over && pid) { stopping = true; ending.add(pid); await endGroup(pid, ms); }
        return ended;
      },
    };
    if (pid) {
      here.set(pid, { name, keep: o.keep === true, p });
      // One that has ended already has no start time and needs no file.
      const at = startedAt(pid);
      if (at) {
        mkdirSync(folder(dataDir), { recursive: true });
        file = join(folder(dataDir), `${name}-${pid}.json`);
        writeFileSync(`${file}.new`, JSON.stringify({ pid, name, started: at, keep: o.keep === true, tag: o.tag ?? null } satisfies Kept));
        renameSync(`${file}.new`, file);
      }
      if (o.timeoutMs) { late = setTimeout(() => { said += `\nit took over ${Math.round(o.timeoutMs! / 1000)} s`; void endGroup(pid, 3000); }, o.timeoutMs); late.unref(); }
    }
    return p;
  };

  return {
    start,
    running(name) {
      for (const p of programsIn(dataDir)) {
        if (p.name !== name || ending.has(p.pid)) continue;
        if (alive(p.pid) && startedAt(p.pid) === p.started) return { pid: p.pid, tag: p.tag };
        rmSync(p.file, { force: true });
      }
      return null;
    },
    async stop(name, ms) {
      const mine = [...here.values()].filter((x) => x.name === name);
      await Promise.all([...mine.map((x) => x.p.stop(ms)), end(programsIn(dataDir).filter((p) => p.name === name && !here.has(p.pid)), ms)]);
    },
    async endAll(all, atMost) {
      const mine = [...here.values()].filter((x) => all || !x.keep);
      await Promise.all([...mine.map((x) => x.p.stop(atMost)), ...(all ? [end(programsIn(dataDir).filter((p) => !here.has(p.pid)), atMost)] : [])]);
    },
  };
}

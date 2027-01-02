import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Disposable, Storage, Timers } from '@lazywhale/plugin-sdk';

type Say = (level: 'info' | 'warn' | 'error', text: string, data?: unknown) => void;

/*
 * ctx.storage: small values of a plugin, each a JSON file of its own in the plugin's folder. A value is written beside the old
 * one and then takes its place, so a power cut leaves the old or the new one, never half of one. One that cannot be read (edited
 * by hand) is put aside as `<name>.json.broken` and counts as not there, so the next write does not destroy it.
 */
export function storageOf(dataDir: string, say: Say): Storage {
  const fileOf = (name: string) => {
    // Parts like a file's name: nothing hidden, no way out of the folder.
    if (!/^[^/.\0][^/\0]*(\/[^/.\0][^/\0]*)*$/.test(name)) throw new Error(`"${name}" is not a name for a stored value`);
    return join(dataDir, `${name}.json`);
  };
  return {
    get: <T>(name: string) => {
      const file = fileOf(name);
      let text: string;
      try { text = readFileSync(file, 'utf8'); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null; throw e; }
      try { return JSON.parse(text) as T; } catch (e) {
        renameSync(file, `${file}.broken`);
        say('warn', `the stored value ${name} cannot be read; it is kept as ${name}.json.broken`, e);
        return null;
      }
    },
    set: (name, value) => {
      const file = fileOf(name), text = JSON.stringify(value), next = `${file}.new`;
      if (text === undefined) throw new Error(`${name}: nothing to store; use delete()`);
      mkdirSync(dirname(file), { recursive: true });
      // One left from a crash may have other rights.
      if (existsSync(next)) rmSync(next);
      const fd = openSync(next, 'w', 0o600);
      try { writeFileSync(fd, text); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(next, file);
    },
    delete: (name) => { rmSync(fileOf(name), { force: true }); },
  };
}

/** ctx.timers: they end with the plugin, and what goes wrong in one is a line in its log, not the end of the process all plugins share. */
export function timersOf(say: Say): Timers & { endAll(): void } {
  const all = new Set<Disposable>();
  let over = false;
  const run = async (f: () => unknown) => { try { await f(); } catch (e) { say('error', 'a timer failed', e); } };
  const add = (stop: () => void): Disposable => { const d = { dispose: () => { all.delete(d); stop(); } }; all.add(d); return d; };
  return {
    after: (ms, f) => {
      if (over) return { dispose() {} };
      const t = setTimeout(() => { all.delete(d); void run(f); }, ms), d = add(() => { clearTimeout(t); });
      return d;
    },
    every: (ms, f) => {
      if (over) return { dispose() {} };
      let busy = false;
      const t = setInterval(() => { if (busy) return; busy = true; void run(f).then(() => { busy = false; }); }, ms);
      return add(() => { clearInterval(t); });
    },
    endAll: () => { over = true; for (const d of [...all]) d.dispose(); },
  };
}

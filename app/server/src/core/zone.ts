import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/*
 * The local time, when this Mac knows a change of clocks that Node does not. Node brings its own list of time zones, as
 * old as its build; macOS keeps a newer one (Alberta stopped changing its clocks in late 2026: a Node from that spring is an hour off
 * there all winter). Then every local time LazyWhale works out is wrong, an automation's first of all. Node can read the
 * list macOS keeps, but only when it is told before it starts: so this runs first (index.ts), and when the two disagree
 * it unpacks macOS's list into the data folder and starts this process again in its place, with the same process id.
 */

const LISTS = '/var/db/timezone/icutz';
const VAR = 'ICU_TIMEZONE_FILES_DIR';
/** The process that was started again: once is enough. What it starts gets VAR too, but looks for itself. */
const DONE = 'LAZYWHALE_TIME_ZONES_FOR';
/** Now and the coming year: where a change of rules shows. */
const moments = (from = Date.now()) => Array.from({ length: 13 }, (_, i) => Math.floor(from / 1000) + i * 30 * 86_400);

/** What macOS says the local time is off UTC at these moments (seconds), in minutes. */
const systemOffsets = (at: number[]) => execFileSync('/bin/sh', ['-c', 'for t; do /bin/date -r "$t" +%z; done', 'sh', ...at.map(String)], { encoding: 'utf8', timeout: 5000 })
  .trim().split('\n').map((z) => (z.startsWith('-') ? -1 : 1) * (Number(z.slice(1, 3)) * 60 + Number(z.slice(3, 5))));
const nodeOffsets = (at: number[]) => at.map((t) => 0 - new Date(t * 1000).getTimezoneOffset());

/** The files inside one of ICU's data packages: a header, a table of names and places, then the files one after another. */
export function unpack(pack: Buffer): Map<string, Buffer> {
  if (pack.length < 32 || pack.readUInt16LE(2) !== 0x27da) throw new Error('not an ICU data package');
  const start = pack.readUInt16LE(0), n = pack.readUInt32LE(start);
  const found = Array.from({ length: n }, (_, i) => {
    const name = start + pack.readUInt32LE(start + 4 + i * 8);
    return { name: pack.toString('latin1', name, pack.indexOf(0, name)).split('/').pop()!, at: start + pack.readUInt32LE(start + 8 + i * 8) };
  });
  return new Map(found.map((f, i) => [f.name, pack.subarray(f.at, found[i + 1]?.at ?? pack.length)]));
}

/** The folder with macOS's time zones, when Node has to be started with it to tell the local time; else null. */
export function newerZones(dir: string): string | null {
  const at = moments(), system = systemOffsets(at);
  if (String(nodeOffsets(at)) === String(system)) return null;
  const pack = readdirSync(LISTS).find((f) => /^icutz\d+l\.dat$/.test(f));
  if (!pack) return null;
  mkdirSync(dir, { recursive: true });
  for (const [name, file] of unpack(readFileSync(join(LISTS, pack)))) if (/^\w+\.res$/.test(name)) writeFileSync(join(dir, name), file);
  // Only when it helps: this Node may not read them.
  const out = execFileSync(process.execPath, ['-e', 'console.log(String(process.argv[1].split(",").map((t) => 0 - new Date(t * 1000).getTimezoneOffset())))', String(at)],
    { encoding: 'utf8', timeout: 10_000, env: { ...process.env, NODE_OPTIONS: '', [VAR]: dir } });
  return out.trim() === String(system) ? dir : null;
}

/** Starts this process again with the newer time zones, when it needs them. Nothing else has run yet. */
export function useSystemZones(dir: string) {
  // Not under `npm run dev`: its watcher would lose this process.
  if (process.platform !== 'darwin' || process.env.NODE_ENV !== 'production' || process.env[DONE] === String(process.pid) || !process.execve) return;
  let zones: string | null = null;
  try { zones = newerZones(dir); } catch (e) { console.warn(`time zones: ${(e as Error).message}`); }
  if (zones) process.execve(process.execPath, [process.execPath, ...process.execArgv, ...process.argv.slice(1)], { ...process.env, [VAR]: zones, [DONE]: String(process.pid) });
}

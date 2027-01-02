import { statfs } from 'node:fs/promises';
import { freemem, totalmem } from 'node:os';
import { config } from '../config.ts';
import { kv } from '../db.ts';
import { changed } from '../bus.ts';
import { run } from '../sh.ts';

/*
 * What the session scheduler remembers between passes, kept apart from sessions.ts so
 * the gate and the MCP routes can read it without importing the sessions:
 *   - Up next: tasks the user lined up; they get the next free slots, ahead of all automatic work.
 *   - Queued messages: what LazyWhale has for a sleeping session while no slot is free (an approval, your answer to its
 *     question). Kept here and typed in when its turn comes, instead of waking a dozen sessions at once.
 *   - In use: a session whose terminal the user has open on a page he is looking at. It keeps its slot and does not
 *     sleep. Nothing to switch on or off: the page says so while it shows the terminal, and stops when it is hidden,
 *     closed or left untouched for `limits.handsOnSlotMin` (a switch left on held the only review slot for three
 *     days, M-192, 11-23).
 *   - The memory reading for the brake: automatic launches pause while memory is nearly full.
 * Each rule was added after a real incident.
 */

// ---------- memory ----------

let memAt = 0;
let memLast: { total: number; usedPct: number } | null = null;
/**
 * Memory in use the way Activity Monitor counts it: app memory (anonymous − purgeable) + wired + compressed. vm_stat
 * runs asynchronously (os.freemem() counts file cache as used on macOS and reads near 100% all day). Kept 5 s.
 */
export async function memory(): Promise<{ total: number; usedPct: number }> {
  if (memLast && Date.now() - memAt < 5000) return memLast;
  const total = totalmem();
  const r = await run('vm_stat', [], { timeoutMs: 5000 }).catch(() => ({ code: 1, stdout: '' }));
  let usedPct: number;
  if (r.code !== 0) usedPct = ((total - freemem()) / total) * 100;
  else {
    const page = Number(/page size of (\d+) bytes/.exec(r.stdout)?.[1] ?? 16384);
    const pages = (name: string) => Number(new RegExp(`${name}:\\s+(\\d+)`).exec(r.stdout)?.[1] ?? 0) * page;
    const used = pages('Anonymous pages') - pages('Pages purgeable') + pages('Pages wired down') + pages('Pages occupied by compressor');
    usedPct = Math.min(100, Math.max(0, (used / total) * 100));
  }
  memAt = Date.now();
  memLast = { total, usedPct };
  return memLast;
}
/** Tests set the reading. */
export function setMemoryForTest(usedPct: number | null) { memLast = usedPct === null ? null : { total: totalmem(), usedPct }; memAt = usedPct === null ? 0 : Date.now() + 3600_000; }

/** Automatic launches pause while memory use is at or over `limits.memoryBrakePct`. */
export const memoryFull = async () => (await memory()).usedPct >= config.limits.memoryBrakePct;

/** The data volume's use as df shows it and its free space. */
export async function disk(): Promise<{ usedPct: number; freeBytes: number } | null> {
  for (const mount of ['/System/Volumes/Data', '/']) {
    try {
      const s = await statfs(mount);
      const used = s.blocks - s.bfree;
      return { usedPct: (used / (used + s.bavail)) * 100, freeBytes: s.bavail * s.bsize };
    } catch { /* not this mount */ }
  }
  return null;
}

// ---------- up next ----------

const UP_NEXT = 'sessions.upNext';
export const upNext = (): string[] => kv.get<string[]>(UP_NEXT) ?? [];
export function editUpNext(task: string, op: 'add' | 'remove' | 'top') {
  const list = upNext();
  if (op === 'add' && list.includes(task)) return;
  if (op === 'remove' && !list.includes(task)) return;
  const rest = list.filter((k) => k !== task);
  kv.set(UP_NEXT, op === 'add' ? [...rest, task] : op === 'top' ? [task, ...rest] : rest);
  changed('status');
  changed('tasks');
}

// ---------- messages kept for a sleeping session ----------

export interface QueuedMessage {
  text: string;
  /** Show the session's reply as a card (the user's own words); off for LazyWhale's notices. */
  notify: boolean;
  /** The approved action this message tells the session to carry out: its 30 minutes start when this is typed in. */
  action?: string;
  at: string;
}
const QUEUED = 'sessions.queued';
const allQueued = () => kv.get<Record<string, QueuedMessage[]>>(QUEUED) ?? {};
export const queuedFor = (session: string): QueuedMessage[] => allQueued()[session] ?? [];
export const queuedSessions = (): string[] => Object.keys(allQueued());
export function queueMessage(session: string, m: Omit<QueuedMessage, 'at'>) {
  const all = allQueued();
  kv.set(QUEUED, { ...all, [session]: [...(all[session] ?? []), { ...m, at: new Date().toISOString() }] });
  changed('status');
}
/** Takes a session's kept messages out, oldest first. */
export function takeQueued(session: string): QueuedMessage[] {
  const all = allQueued();
  const mine = all[session] ?? [];
  if (!(session in all)) return mine;
  delete all[session];
  kv.set(QUEUED, all);
  changed('status');
  return mine;
}
/** These messages reached the session: only now are they no longer kept, so a restart in between types them in again and loses none. */
export function dropQueued(session: string, sent: QueuedMessage[]) {
  const all = allQueued(), rest = [...(all[session] ?? [])];
  for (const m of sent) { const i = rest.findIndex((x) => x.text === m.text && x.action === m.action); if (i >= 0) rest.splice(i, 1); }
  if (rest.length === (all[session] ?? []).length) return;
  const { [session]: _, ...others } = all;
  kv.set(QUEUED, rest.length ? { ...others, [session]: rest } : others);
  changed('status');
}
/** Approved actions whose "make the call now" has not reached the session yet: their approval does not run out meanwhile. */
export const queuedActions = (): Set<string> => new Set(Object.values(allQueued()).flat().map((m) => m.action).filter((x): x is string => !!x));

// ---------- hands-on ----------

/*
 * Kept in memory only: after a restart the page's terminal reconnects and says so again within seconds.
 * `at` is when the page last showed the terminal; once it stops, the session's idle time counts from there.
 */
const IN_USE_MS = 60_000;
const inUse = new Map<string, { at: number; on: boolean; lapse?: ReturnType<typeof setTimeout> }>();
const tell = () => { changed('sessions'); changed('tasks'); };
export const isHandsOn = (session: string) => { const u = inUse.get(session); return !!u?.on && Date.now() - u.at < IN_USE_MS; };
/** When the session was last in use and no longer is (its idle time counts from here), or 0. */
export const handsOffAt = (session: string) => (isHandsOn(session) ? 0 : inUse.get(session)?.at ?? 0);
/** The page shows this session's terminal right now (`on`), or stopped showing it. Called every few seconds while it does. */
export function setHandsOn(session: string, on: boolean) {
  const was = isHandsOn(session);
  const u = inUse.get(session);
  clearTimeout(u?.lapse);
  if (!on && !u) return;
  // Stopped: counted from the last time it was seen in use, or from now when it was in use until this moment.
  const next = { at: on || was ? Date.now() : u!.at, on, lapse: undefined as ReturnType<typeof setTimeout> | undefined };
  // No word from the page for a minute (it crashed, the laptop slept): the mark goes, and the page is told.
  if (on) { next.lapse = setTimeout(tell, IN_USE_MS + 1000); next.lapse.unref?.(); }
  inUse.set(session, next);
  if (was !== on) tell();
}
/** A session that is gone for good: nothing of it is kept. */
export function forgetSession(session: string) {
  clearTimeout(inUse.get(session)?.lapse);
  inUse.delete(session);
  takeQueued(session);
}

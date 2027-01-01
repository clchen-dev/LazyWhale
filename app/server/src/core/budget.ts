import { statSync } from 'node:fs';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { BudgetId, BudgetReading, BudgetStatus } from '@ws/shared';
import { config } from '../config.ts';
import { kv } from '../db.ts';
import { run } from '../sh.ts';

/*
 * LazyWhale watching itself. Every minute, with the machine status, it reads its own
 * CPU, memory, event-loop delay, child processes, the size of the page snapshot and of live updates, the database and
 * the background model calls, against a limit each. A reading over its limit for 10 minutes raises one desktop
 * notification (once a day per budget, restarts included) and shows red on /machine. Nothing here slows LazyWhale down: the event-loop
 * histogram is native and cheap, and the rest is one `pgrep` and two `stat`s a minute.
 */

const loop = monitorEventLoopDelay({ resolution: 20 });
loop.enable();
let cpuAt = { usage: process.cpuUsage(), t: performance.now() };
let snapshotBytes = 0;
const pushes: { at: number; bytes: number }[] = [];
let viewers = () => 0;
let llmRunning = () => 0;
const overSince = new Map<BudgetId, number>();
// The day each budget was last told about. Kept in the database, so a restart does not tell again the same day.
const TOLD = 'budget.told';
export const SUSTAINED_MS = 10 * 60_000;

/** The full snapshot just sent (on connect, or GET /api/snapshot). */
export const noteSnapshot = (bytes: number) => { snapshotBytes = bytes; };
/** A live update just sent, once, before it fans out to the open pages. */
export function notePush(bytes: number, at = Date.now()) {
  pushes.push({ at, bytes });
  while (pushes.length && at - pushes[0]!.at > SUSTAINED_MS) pushes.shift();
}
/** Who is looking (open, visible LazyWhale pages) and how many background model calls run: given by their owners. */
export const setViewerProbe = (f: () => number) => { viewers = f; };
export const setLlmProbe = (f: () => number) => { llmRunning = f; };

export const LIMITS: Record<BudgetId, { limit: number | ((looking: boolean) => number); unit: BudgetReading['unit'] }> = {
  cpu: { limit: (looking) => (looking ? 5 : 1), unit: '%' },
  rss: { limit: 150, unit: 'MB' },
  loop: { limit: 50, unit: 'ms' },
  snapshot: { limit: 600, unit: 'KB' },
  push: { limit: 20, unit: 'KB' },
  llm: { limit: 2, unit: '' },
  children: { limit: 8, unit: '' },
  db: { limit: 50, unit: 'MB' },
};

const size = (f: string) => { try { return statSync(f).size; } catch { return 0; } };
const round1 = (n: number) => Math.round(n * 10) / 10;

/** The readings now, and since when each has been over its limit. Resets the CPU and event-loop windows. */
// CPU and event-loop delay are judged over at least a minute's window (an early read, e.g. when a page opens, reuses
// the last one), and not in LazyWhale's first two minutes, while it starts up.
const MIN_WINDOW_MS = 50_000;
const WARMUP_S = 120;
let lastCpu = 0, lastLoop = 0;
export async function readBudget(at = Date.now()): Promise<BudgetStatus> {
  const t = performance.now();
  if (t - cpuAt.t >= MIN_WINDOW_MS) {
    const usage = process.cpuUsage(cpuAt.usage);
    lastCpu = ((usage.user + usage.system) / 1000) / Math.max(1, t - cpuAt.t) * 100;
    cpuAt = { usage: process.cpuUsage(), t };
    lastLoop = loop.count ? loop.percentile(99) / 1e6 : 0;
    loop.reset();
  }
  const warm = process.uptime() >= WARMUP_S;
  const cpuPct = lastCpu, loopMs = lastLoop;
  const kids = await run('pgrep', ['-P', String(process.pid)], { timeoutMs: 5000 });
  const recent = pushes.filter((p) => at - p.at <= SUSTAINED_MS);
  const looking = viewers();
  const values: Record<BudgetId, number> = {
    cpu: round1(cpuPct),
    rss: Math.round(process.memoryUsage.rss() / 2 ** 20),
    loop: round1(loopMs),
    snapshot: Math.round(snapshotBytes / 1024),
    push: recent.length ? round1(recent.reduce((s, p) => s + p.bytes, 0) / recent.length / 1024) : 0,
    llm: llmRunning(),
    children: kids.stdout.split('\n').filter(Boolean).length,
    db: round1((size(join(config.dataDir, 'lazywhale.db')) + size(join(config.dataDir, 'lazywhale.db-wal'))) / 2 ** 20),
  };
  const readings: BudgetReading[] = (Object.keys(LIMITS) as BudgetId[]).map((id) => {
    const l = LIMITS[id];
    const limit = typeof l.limit === 'function' ? l.limit(looking > 0) : l.limit;
    const judged = warm || (id !== 'cpu' && id !== 'loop');
    if (judged && values[id] > limit) { if (!overSince.has(id)) overSince.set(id, at); } else overSince.delete(id);
    const since = overSince.get(id);
    return { id, value: values[id], unit: l.unit, limit, overSince: since ? new Date(since).toISOString() : null };
  });
  return { readings, viewers: looking, at: new Date(at).toISOString() };
}

/** The budgets over their limit for SUSTAINED_MS that have not been told about today: each is told once a day. */
export function newlyBroken(b: BudgetStatus, at = Date.now()): BudgetReading[] {
  const day = new Date(at).toISOString().slice(0, 10);
  const told = kv.get<Partial<Record<BudgetId, string>>>(TOLD) ?? {};
  const fresh = b.readings.filter((r) => r.overSince && at - Date.parse(r.overSince) >= SUSTAINED_MS && told[r.id] !== day);
  if (fresh.length) kv.set(TOLD, { ...told, ...Object.fromEntries(fresh.map((r) => [r.id, day])) });
  return fresh;
}

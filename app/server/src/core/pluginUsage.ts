import type { PluginUsage } from '@ws/shared';
import { programsIn } from '@lazywhale/plugin-host';
import { db } from '../db.ts';
import { run } from '../sh.ts';
import { logger } from './log.ts';

/*
 * What each plugin does and uses: every call LazyWhale makes to it is counted (the host tells of each, so a plugin does
 * nothing for it), its model calls are already written down (llmLog.ts), and the programs it runs (ctx.programs) are looked
 * at when somebody asks. The plugins share one process: what that one uses is known only for all of them together.
 * Nothing is limited yet; a limit would stand on these numbers.
 */

const log = logger('plugins');
const KEEP_DAYS = 14;
export const SHOWN_DAYS = 7;
const SAVE_MS = 60_000;
db.exec(`CREATE TABLE IF NOT EXISTS plugin_calls (
  day TEXT NOT NULL, plugin TEXT NOT NULL, what TEXT NOT NULL, calls INTEGER NOT NULL, failed INTEGER NOT NULL, ms INTEGER NOT NULL, longest INTEGER NOT NULL,
  PRIMARY KEY (day, plugin, what)
)`);

interface Sum { day: string; plugin: string; what: string; calls: number; failed: number; ms: number; longest: number }
const sums = new Map<string, Sum>();
let timer: NodeJS.Timeout | undefined;
const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

/** One finished call. Written out once a minute: some plugins are called every few seconds. */
export function countCall(plugin: string, what: string, ms: number, ok: boolean, at = Date.now()) {
  const day = dayOf(at), key = `${day} ${plugin} ${what}`;
  const s = sums.get(key) ?? { day, plugin, what, calls: 0, failed: 0, ms: 0, longest: 0 };
  s.calls++; s.ms += Math.round(ms); s.longest = Math.max(s.longest, Math.round(ms));
  if (!ok) s.failed++;
  sums.set(key, s);
  timer ??= setTimeout(savePluginCalls, SAVE_MS).unref();
}
export function savePluginCalls() {
  clearTimeout(timer); timer = undefined;
  if (!sums.size) return;
  try {
    const put = db.prepare(`INSERT INTO plugin_calls (day, plugin, what, calls, failed, ms, longest) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (day, plugin, what) DO UPDATE SET calls = calls + excluded.calls, failed = failed + excluded.failed, ms = ms + excluded.ms, longest = MAX(longest, excluded.longest)`);
    for (const [k, s] of sums) { put.run(s.day, s.plugin, s.what, s.calls, s.failed, s.ms, s.longest); sums.delete(k); }
    db.prepare('DELETE FROM plugin_calls WHERE day <= ?').run(dayOf(Date.now() - KEEP_DAYS * 864e5));
  } catch (e) { log.warn('the calls of the plugins were not counted', e); }
}

/** `dir`: the plugin's data folder; `pid`: the process it runs in, with `others` more. */
export async function usageOf(id: string, dir: string, pid: number | null, others: number): Promise<PluginUsage> {
  savePluginCalls();
  const from = dayOf(Date.now() - (SHOWN_DAYS - 1) * 864e5);
  const calls = db.prepare('SELECT what, SUM(calls) AS calls, SUM(failed) AS failed, SUM(ms) AS ms, MAX(longest) AS longest FROM plugin_calls WHERE plugin = ? AND day >= ? GROUP BY what ORDER BY longest DESC').all(id, from) as Omit<Sum, 'day' | 'plugin'>[];
  const total = (k: 'calls' | 'failed' | 'ms') => calls.reduce((n, c) => n + c[k], 0);
  const model = db.prepare('SELECT COUNT(*) AS calls, COALESCE(SUM(1 - ok), 0) AS failed, COALESCE(SUM(cost_usd), 0) AS costUsd, COALESCE(SUM(COALESCE(input, 0) + COALESCE(cache_write, 0) + COALESCE(cache_read, 0) + COALESCE(output, 0)), 0) AS tokens FROM llm_calls WHERE who = ? AND at >= ?')
    .get(id.replace(/^lazywhale\./, ''), from) as PluginUsage['model'];
  const mine = programsIn(dir), ps = mine.length || pid ? await run('/bin/ps', ['-axo', 'pid=,pgid=,%cpu=,rss='], { timeoutMs: 5000 }) : null;
  const rows = (ps?.stdout ?? '').split('\n').map((l) => l.trim().split(/\s+/).map(Number));
  const sum = (which: (pid: number, group: number) => boolean) => rows.filter((r) => r.length === 4 && which(r[0]!, r[1]!)).reduce((n, r) => ({ cpu: n.cpu + r[2]!, memoryMb: n.memoryMb + r[3]! / 1024 }), { cpu: 0, memoryMb: 0 });
  const slowest = calls[0];
  return {
    days: SHOWN_DAYS, calls: total('calls'), failed: total('failed'), avgMs: total('calls') ? total('ms') / total('calls') : 0, slowest: slowest ? { what: slowest.what, ms: slowest.longest } : null, model,
    // Each program stands in a process group of its own: what it started counts with it.
    programs: mine.filter((p) => rows.some((r) => r[1] === p.pid)).map((p) => ({ name: p.name, pid: p.pid, ...sum((_, g) => g === p.pid) })),
    process: pid && rows.some((r) => r[0] === pid) ? { ...sum((x) => x === pid), others } : null,
  };
}

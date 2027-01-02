import { readFileSync } from 'node:fs';
import type { ApiSpend } from '@ws/shared';
import { db } from '../db.ts';

/*
 * What the model APIs the user added were used for: tokens and cost, one line a day per API, model and task. A cost is
 * the provider's own word, or worked out from the price list (apiPrices.json, scripts/api-prices.mjs), or unknown;
 * the three are kept apart and unknown is never counted as nothing.
 */

db.exec(`
  CREATE TABLE IF NOT EXISTS api_use (
    day TEXT NOT NULL, api TEXT NOT NULL, name TEXT NOT NULL, model TEXT NOT NULL, task TEXT NOT NULL, calls INTEGER NOT NULL, failed INTEGER NOT NULL,
    input INTEGER NOT NULL, cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, output INTEGER NOT NULL,
    said_usd REAL NOT NULL, worked_usd REAL NOT NULL, unknown INTEGER NOT NULL,
    PRIMARY KEY (day, api, model, task)
  );
`);

/** Tokens of one call: `input` without what came from the cache or went into it. */
export interface Tokens { input: number; cacheRead: number; cacheWrite: number; output: number }
type Four = [number, number, number | null, number | null];
type Price = [...Four, [number, ...Four][]?];
const PRICES = JSON.parse(readFileSync(new URL('./apiPrices.json', import.meta.url), 'utf8')) as { at: string; providers: Record<string, Record<string, Price>>; sizes: Record<string, Record<string, [number, number]>> };
export const pricesAt = PRICES.at;
/** Tokens that fit in the model's context and in one answer, where the list says. */
export const sizeOf = (prices: string | undefined, model: string): [number, number] | undefined => (prices ? PRICES.sizes[prices]?.[model] : undefined);

/** US dollars for one call by the price list; null when the list does not have the model. */
export function worked(prices: string | undefined, model: string, t: Tokens): number | null {
  const p = prices ? PRICES.providers[prices]?.[model] : undefined;
  if (!p) return null;
  const context = t.input + t.cacheRead + t.cacheWrite;
  const tier = (p[4] ?? []).filter((x) => context > x[0]).sort((a, b) => b[0] - a[0])[0];
  const [i, o, r, w] = tier ? (tier.slice(1) as unknown as Four) : (p as unknown as Four);
  return (t.input * i + t.output * o + t.cacheRead * (r ?? i) + t.cacheWrite * (w ?? i)) / 1e6;
}

const two = (n: number) => String(n).padStart(2, '0');
const dayOf = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

export function recordUse(u: { api: string; name: string; model: string; task?: string; ok: boolean; tokens: Tokens | null; said?: number | null; prices?: string; free?: boolean }, at = new Date()) {
  const t = u.tokens ?? { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  const said = u.free ? null : u.said ?? null, own = u.free || said !== null || !u.tokens ? null : worked(u.prices, u.model, t);
  // A call that was refused costs nothing; one that ran without a known price is unknown.
  const unknown = u.ok && !u.free && said === null && own === null ? 1 : 0;
  db.prepare(`INSERT INTO api_use (day, api, name, model, task, calls, failed, input, cache_read, cache_write, output, said_usd, worked_usd, unknown) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (day, api, model, task) DO UPDATE SET name = excluded.name, calls = calls + 1, failed = failed + excluded.failed, input = input + excluded.input, cache_read = cache_read + excluded.cache_read,
    cache_write = cache_write + excluded.cache_write, output = output + excluded.output, said_usd = said_usd + excluded.said_usd, worked_usd = worked_usd + excluded.worked_usd, unknown = unknown + excluded.unknown`)
    .run(dayOf(at), u.api, u.name, u.model, u.task ?? '', u.ok ? 0 : 1, t.input, t.cacheRead, t.cacheWrite, t.output, said ?? 0, own ?? 0, unknown);
}

export function spend(api: string, since: 'today' | 'month', at = new Date()): ApiSpend {
  return db.prepare(`SELECT COALESCE(SUM(calls), 0) AS calls, COALESCE(SUM(failed), 0) AS failed, COALESCE(SUM(input + cache_read + cache_write + output), 0) AS tokens,
    COALESCE(SUM(said_usd), 0) AS said, COALESCE(SUM(worked_usd), 0) AS worked, COALESCE(SUM(unknown), 0) AS unknown FROM api_use WHERE api = ? AND day >= ? AND day <= ?`)
    .get(api, since === 'today' ? dayOf(at) : `${dayOf(at).slice(0, 7)}-01`, dayOf(at)) as ApiSpend;
}

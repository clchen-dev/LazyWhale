import { join } from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { config } from '../config.ts';

/*
 * LazyWhale's own calls to GitHub, kept under GitHub's limits (every `gh` that LazyWhale runs goes through here, sh.ts run).
 *
 * The hourly quota (5,000 points) was never the problem: LazyWhale uses about a quarter of it. What happened (11-24) is
 * GitHub's other limit, on how fast requests come. The work plugin sent some twenty search queries within half a
 * minute, at every start and every few passes; GitHub then refused the account's GraphQL calls for ten to twenty
 * minutes with "API rate limit already exceeded" while the quota read 119 of 5,000 used. In that time a session's
 * `gh pr review` or `gh pr create` failed after you had approved it, and you approved the same card twice.
 *
 * So:
 *   - a search goes out at most every SEARCH_GAP_MS and at most SEARCH_PER_MIN a minute (GitHub allows 30 for search);
 *   - once any call is refused for its rate, LazyWhale stops its own GitHub calls for PAUSE_MS (they answer at once with
 *     a plain error, which every caller already takes as "GitHub did not answer"), instead of knocking every 90 s;
 *   - the pause is kept in a file, so a restart in the middle of it does not start with a full round of queries.
 * Sessions' own `gh` calls do not go through here; the gate reads `paused()` for the writes it approves (gate.ts).
 */

const SEARCH_GAP_MS = 2500;
const SEARCH_PER_MIN = 20;
export const PAUSE_MS = 10 * 60_000;
const FILE = join(config.dataDir, 'github-pause.json');

/** GitHub's own words for a refused request, primary or secondary limit. */
export const isRateLimit = (text: string) => /API rate limit (already )?exceeded|secondary rate limit|abuse detection|was submitted too quickly|RATE_LIMITED/i.test(text);

let until = 0;
let loaded = false;
const load = () => { if (loaded) return; loaded = true; try { if (existsSync(FILE)) until = Number(JSON.parse(readFileSync(FILE, 'utf8')).until) || 0; } catch { /* no pause recorded */ } };
/** When LazyWhale's own GitHub calls start again, or 0 when they are not paused. */
export function pausedUntil(nowMs = Date.now()): number { load(); return until > nowMs ? until : 0; }
export const paused = (nowMs = Date.now()) => pausedUntil(nowMs) > 0;
const listeners: ((until: number) => void)[] = [];
/** Told when a pause begins (the status strip, the gate's retries). */
export const onPause = (f: (until: number) => void) => { listeners.push(f); };
/** GitHub refused a request for its rate: LazyWhale's own calls stop for PAUSE_MS from now. */
export function pause(nowMs = Date.now(), ms = PAUSE_MS): number {
  load();
  const fresh = until <= nowMs;
  until = Math.max(until, nowMs + ms);
  try { writeFileSync(FILE, JSON.stringify({ until, at: new Date(nowMs).toISOString() })); } catch { /* kept in memory */ }
  if (fresh) for (const f of listeners) { try { f(until); } catch { /* a listener's own trouble */ } }
  return until;
}
export function clearPauseForTest() { loaded = true; until = 0; sent.length = 0; chain = Promise.resolve(); }

/** A search: `gh search …`, a REST search endpoint, or a GraphQL query that searches. */
export const isSearch = (args: string[]) => args[0] === 'search'
  || (args[0] === 'api' && args.some((a) => /^\/?search\//.test(a)))
  || (args[0] === 'api' && args[1] === 'graphql' && args.some((a) => /^query=[\s\S]*\bsearch\s*\(/.test(a)));

const sent: number[] = [];
let chain: Promise<unknown> = Promise.resolve();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** How long the next search must wait, given when the earlier ones went out. */
export function searchWait(times: number[], nowMs: number): number {
  const recent = times.filter((t) => nowMs - t < 60_000);
  const gap = recent.length ? Math.max(0, recent[recent.length - 1]! + SEARCH_GAP_MS - nowMs) : 0;
  const cap = recent.length >= SEARCH_PER_MIN ? Math.max(0, recent[recent.length - SEARCH_PER_MIN]! + 60_000 - nowMs) : 0;
  return Math.max(gap, cap);
}

export interface GhResult { code: number; stdout: string; stderr: string }
/**
 * Runs one `gh` call of LazyWhale's own. Paused: it does not run (code 75). A search waits its turn, one at a time. An
 * answer that says the rate was exceeded starts the pause.
 */
export async function ghRun(args: string[], go: () => Promise<GhResult>): Promise<GhResult> {
  const refuse = (): GhResult | null => {
    const u = pausedUntil();
    return u ? { code: 75, stdout: '', stderr: `GitHub is limiting this account: LazyWhale paused its own GitHub calls until ${new Date(u).toISOString().slice(11, 16)} UTC` } : null;
  };
  // The limit itself is always readable (it costs nothing and is how a person checks).
  const free = args[0] === 'api' && args.includes('rate_limit');
  if (!free) { const r = refuse(); if (r) return r; }
  const once = async (): Promise<GhResult> => {
    const r = await go();
    if (r.code !== 0 && isRateLimit(`${r.stderr}\n${r.stdout.slice(0, 2000)}`)) pause();
    return r;
  };
  if (!isSearch(args)) return once();
  const turn = chain.then(async () => {
    const wait = searchWait(sent, Date.now());
    if (wait) await sleep(wait);
    // The pause may have begun while this one waited.
    const r = refuse();
    if (r) return r;
    sent.push(Date.now());
    if (sent.length > 200) sent.splice(0, sent.length - 60);
    return once();
  });
  chain = turn.catch(() => undefined);
  return turn;
}

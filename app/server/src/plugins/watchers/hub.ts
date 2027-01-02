import type { WatchHealth, WatchId } from '@ws/shared';
import { type AppProblem, appProblem } from '@lazywhale/plugin-sdk';
import { logger } from '../../core/log.ts';

const log = logger('hub');

/*
 * The watch hub: one scheduler for every source LazyWhale watches (Slack, GitHub, Jira, Confluence, and whatever is added
 * later). It knows nothing about messages. A source is a small spec: how often to look now, how long a look may take,
 * and the look itself. What a look returns goes to one `accept` function (signals/index.ts stores it and publishes
 * what is new). The hub's job is that every source keeps looking, whatever goes wrong:
 *
 * - One look per source at a time. Each look gets a generation number and an AbortSignal.
 * - Watchdog: a look past its deadline is aborted (its child process is killed through the signal) and counted as a
 *   failure. Time a look spends waiting in line for a model slot (LookContext.waiting / started) does not count
 *   against its deadline; it may wait up to WAIT_MAX_MS. If it answers later anyway, the answer is dropped: its
 *   generation is no longer current. A source's cursor only moves when `accept` takes a result (PollResult.commit),
 *   so a dropped answer is read again next time, never lost.
 * - Adaptive cadence: a good look that brought something new (or `active`: you just sent a message there) sets the
 *   source's `quiet` count back to 0; one that brought nothing adds 1. `everyMs(now, quiet)` turns that into the next
 *   wait, so a busy source is looked at often and a quiet one less and less, up to its maximum. A failure does not
 *   change `quiet`; it has its own backoff:
 * - A failure retries with backoff (30 s, 1, 2, 5, then every 10 minutes) instead of the normal cadence. After
 *   DOWN_AFTER failures in a row the source is "down": `onDown` fires once (a notification). The first good look after
 *   that fires `onRecovered` once.
 * - Two failures are answers of the app, not trouble on the way (the SDK's RateLimited and SignInNeeded). When it says to
 *   wait, the next look comes after that time and nothing counts as failed. When it no longer takes the sign-in, the
 *   looks stop and `onDown` fires at once: asking again changes nothing, and some services lock an account for it. They
 *   start again with checkNow (the user tested or renewed the connection, or asked to check), and once after a restart.
 * - A failure inside the hub's own tick, a throwing spec, or an accept that throws never stops the clock.
 * - checkNow(id) looks at once (the "Check now" button) and joins a look already under way.
 *
 * Time comes from `now()` so a test can drive it; `start()` ticks every TICK_MS on the real clock.
 */

export type { LookContext } from '../../signals/types.ts';
import type { LookContext } from '../../signals/types.ts';

export interface WatchSpec<T> {
  id: WatchId;
  label: string;
  enabled: () => boolean;
  /** How long to wait after a good look, at this moment (shorter in work hours), after `quiet` good looks in a row that brought nothing new. */
  everyMs: (now: Date, quiet: number) => number;
  /** The range everyMs moves in at this moment, for the page; absent for a fixed cadence. */
  rangeMs?: (now: Date) => { min: number; max: number };
  /** A look running longer than this is stopped and counted as a failure. */
  deadlineMs: number;
  /** Wait this long after start before the first look (spreads the sources out). */
  firstMs?: number;
  look: (ctx: LookContext) => Promise<T>;
}

export interface HubOptions<T> {
  /** Takes a look's result: stores it, moves the source's cursor, publishes what is new. Returns how many are new,
   * or that and whether there was other activity (your own new message) that makes the next look come sooner. */
  accept: (id: WatchId, result: T) => Promise<number | Accepted> | number | Accepted;
  /** After every change of a source's health (to persist it and update the page). */
  onHealth?: (all: WatchHealth[]) => void;
  onDown?: (h: WatchHealth) => void;
  onRecovered?: (h: WatchHealth, downMs: number) => void;
  now?: () => number;
  backoffMs?: number[];
  downAfter?: number;
  /** Health from an earlier run of the server, so "down" and the failure count survive a restart. */
  restore?: Partial<Record<WatchId, WatchHealth>>;
}

export interface Accepted { fresh: number; active?: boolean }

export const BACKOFF_MS = [30_000, 60_000, 120_000, 300_000, 600_000];
export const DOWN_AFTER = 3;
export const TICK_MS = 5000;

interface Run { gen: number; startedAt: number; waiting: boolean; ctl: AbortController; done: Promise<void>; finish: () => void }

/** How long a look may wait in line for a model slot (LookContext.waiting) before it counts as a failure. */
export const WAIT_MAX_MS = 10 * 60_000;
interface State<T> {
  spec: WatchSpec<T>;
  gen: number;
  run: Run | null;
  nextAt: number;
  failures: number;
  lastLookAt: number | null;
  lastOkAt: number | null;
  error: string | null;
  /** What the app itself answered last, when that is why it is not looked at now. */
  problem: AppProblem['kind'] | null;
  fresh: number;
  quiet: number;
  downSince: number | null;
  everyMs: number;
}

export class WatchHub<T> {
  private states = new Map<WatchId, State<T>>();
  private timer: NodeJS.Timeout | null = null;
  private readonly now: () => number;
  private readonly backoff: number[];
  private readonly downAfter: number;

  constructor(private readonly opts: HubOptions<T>) {
    this.now = opts.now ?? Date.now;
    this.backoff = opts.backoffMs ?? BACKOFF_MS;
    this.downAfter = opts.downAfter ?? DOWN_AFTER;
  }

  add(spec: WatchSpec<T>) {
    const t = this.now();
    const was = this.opts.restore?.[spec.id];
    const failures = was?.failures ?? 0;
    this.states.set(spec.id, {
      // An app that said to wait is still waited for after a restart.
      spec, gen: 0, run: null, nextAt: Math.max(t + (spec.firstMs ?? 0), was?.problem === 'rate-limit' && was.nextAt ? Date.parse(was.nextAt) : 0), failures, problem: was?.problem ?? null,
      lastLookAt: was?.lastLookAt ? Date.parse(was.lastLookAt) : null, lastOkAt: was?.lastOkAt ? Date.parse(was.lastOkAt) : null,
      error: was?.error ?? null, fresh: 0, quiet: was?.quiet ?? 0, downSince: was?.state === 'down' ? (was.lastOkAt ? Date.parse(was.lastOkAt) : t) : null,
      everyMs: spec.everyMs(new Date(t), was?.quiet ?? 0),
    });
    return this;
  }

  has(id: WatchId) { return this.states.has(id); }
  /** There is nothing to look at any more: a look under way is stopped and its answer dropped. */
  drop(id: WatchId) {
    const s = this.states.get(id);
    if (!s) return;
    this.states.delete(id);
    s.gen++;
    if (s.run) { s.run.ctl.abort(new Error('gone')); s.run.finish(); s.run = null; }
    this.changed();
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref?.();
    this.tick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const s of this.states.values()) if (s.run) { s.run.ctl.abort(new Error('LazyWhale is stopping')); s.run.finish(); s.run = null; }
  }

  /** One pass: stop looks past their deadline, start the ones that are due. Never throws. */
  tick() {
    const t = this.now();
    for (const s of this.states.values()) {
      try {
        if (!s.spec.enabled()) {
          if (s.run) { s.run.ctl.abort(new Error('turned off')); s.run.finish(); s.run = null; }
          // Turned off and on again: one signed out gets another look.
          if (s.problem === 'sign-in') { s.problem = null; s.nextAt = t; }
          continue;
        }
        // A look waiting in line for a model slot is not judged by its deadline, only by WAIT_MAX_MS.
        const limit = s.run?.waiting ? WAIT_MAX_MS : s.spec.deadlineMs;
        if (s.run && t - s.run.startedAt > limit) {
          const r = s.run;
          s.run = null;
          s.gen++;
          const said = r.waiting ? `Waited ${Math.round(limit / 60_000)} min for a model slot` : `No answer within ${Math.round(limit / 1000)} s`;
          r.ctl.abort(new Error(said));
          this.failed(s, `${said}; stopped it and will look again`);
          r.finish();
        }
        if (!s.run && t >= s.nextAt) this.launch(s);
      } catch (e) {
        // A spec that throws (enabled(), everyMs()) must not stop the other sources.
        this.failed(s, `Watch error: ${(e as Error).message}`);
      }
    }
  }

  /** Look at one source now (or every enabled one), and wait for the look; joins a look already under way. One the app asked to wait with keeps waiting. */
  async checkNow(id?: WatchId): Promise<void> {
    const ids = id ? [id] : [...this.states.keys()];
    const waits: Promise<void>[] = [];
    for (const k of ids) {
      const s = this.states.get(k);
      if (!s || !this.isOn(s)) continue;
      if (!s.run && !(s.problem === 'rate-limit' && s.nextAt > this.now())) { s.nextAt = this.now(); this.launch(s); }
      if (s.run) waits.push(s.run.done);
    }
    await Promise.all(waits);
  }

  /** A source's cadence changed: it waits by the new one from its last good look. One that is failing, or waits because the app said so, keeps its time. */
  retime(id: WatchId) {
    const s = this.states.get(id);
    if (!s) return;
    const t = this.now();
    s.everyMs = s.spec.everyMs(new Date(t), s.quiet);
    if (!s.failures && !s.problem && s.lastOkAt != null) s.nextAt = Math.max(t, s.lastOkAt + s.everyMs);
    this.changed();
  }

  health(): WatchHealth[] {
    return [...this.states.values()].map((s) => this.view(s));
  }

  private view(s: State<T>): WatchHealth {
    const on = this.isOn(s);
    const state: WatchHealth['state'] = !on ? 'off' : s.downSince != null ? 'down' : s.failures > 0 || s.problem ? 'retrying' : s.lastOkAt == null ? 'starting' : 'ok';
    const iso = (n: number | null) => (n == null ? null : new Date(n).toISOString());
    let range: { min: number; max: number } | undefined;
    try { range = s.spec.rangeMs?.(new Date(this.now())); } catch { range = undefined; }
    return {
      source: s.spec.id, label: s.spec.label, state, running: !!s.run, lastLookAt: iso(s.lastLookAt), lastOkAt: iso(s.lastOkAt),
      nextAt: on && !s.run && Number.isFinite(s.nextAt) ? iso(s.nextAt) : null, everyMs: s.everyMs,
      ...(range ? { minMs: range.min, maxMs: range.max } : {}), quiet: s.quiet, failures: s.failures, error: s.error, problem: s.problem, fresh: s.fresh,
    };
  }

  private launch(s: State<T>) {
    const gen = ++s.gen;
    const ctl = new AbortController();
    let finish = () => undefined as void;
    const done = new Promise<void>((res) => { finish = res; });
    s.run = { gen, startedAt: this.now(), waiting: false, ctl, done, finish };
    this.changed();
    const current = () => s.gen === gen && s.run?.gen === gen;
    void (async () => {
      try {
        // A look that waits in line for a model slot says so (`waiting`), and `started` when it gets one: its deadline
        // then counts from that moment.
        const waiting = () => { if (current()) { s.run!.waiting = true; s.run!.startedAt = this.now(); } };
        const started = () => { if (current()) { s.run!.waiting = false; s.run!.startedAt = this.now(); } };
        const result = await s.spec.look({ signal: ctl.signal, attempt: s.failures, waiting, started });
        if (!current()) return;
        const got = await this.opts.accept(s.spec.id, result);
        if (!current()) return;
        this.ok(s, typeof got === 'number' ? { fresh: got } : got);
      } catch (e) {
        if (!current()) return;
        this.failed(s, (e as Error)?.message ?? String(e), appProblem(e));
      } finally {
        if (s.run?.gen === gen) { s.run = null; finish(); this.changed(); }
      }
    })();
  }

  private ok(s: State<T>, { fresh, active }: Accepted) {
    const t = this.now();
    // One that never worked and only waited for its sign-in was not reported as down either (watchers.ts).
    const wasDown = s.problem === 'sign-in' && s.lastOkAt == null ? null : s.downSince;
    s.failures = 0;
    s.error = null;
    s.problem = null;
    s.lastLookAt = t;
    s.lastOkAt = t;
    s.fresh = fresh;
    s.quiet = fresh > 0 || active ? 0 : s.quiet + 1;
    s.downSince = null;
    s.everyMs = s.spec.everyMs(new Date(t), s.quiet);
    s.nextAt = t + s.everyMs;
    if (wasDown != null) this.safely(`${s.spec.id} onRecovered`, () => this.opts.onRecovered?.(this.view(s), t - wasDown));
    this.changed();
  }

  private failed(s: State<T>, error: string, problem: AppProblem | null = null) {
    const t = this.now();
    s.error = error.slice(0, 300);
    s.problem = problem?.kind ?? null;
    s.lastLookAt = t;
    s.fresh = 0;
    if (problem?.kind === 'rate-limit') { s.nextAt = t + Math.max(problem.ms, this.backoff[0]!); this.changed(); return; }
    s.failures++;
    s.nextAt = problem ? Infinity : t + this.backoff[Math.min(s.failures - 1, this.backoff.length - 1)]!;
    if ((problem || s.failures >= this.downAfter) && s.downSince == null) {
      s.downSince = s.lastOkAt ?? t;
      this.safely(`${s.spec.id} onDown`, () => this.opts.onDown?.(this.view(s)));
    }
    this.changed();
  }

  /** Whether a source is on; a spec whose enabled() throws counts as on (tick records the error). */
  private isOn(s: State<T>): boolean {
    try { return s.spec.enabled(); } catch { return true; }
  }

  private changed() { this.safely('onHealth', () => this.opts.onHealth?.(this.health())); }

  /** Runs a listener; one that throws must not break the hub, but its error is logged with what it was for. */
  private safely(what: string, f: () => unknown) {
    const warn = (e: unknown) => log.warn(`watch hub ${what}:`, (e as Error)?.message ?? String(e));
    try { const r = f(); if (r && typeof (r as Promise<unknown>).catch === 'function') (r as Promise<unknown>).catch(warn); } catch (e) { warn(e); }
  }
}

/** Work hours on this Mac's clock: `from` to `to` (hours), on `days` (0 = Sunday). */
export function inWorkHours(at: Date, wh: { from: number; to: number; days: number[] }): boolean {
  const h = at.getHours() + at.getMinutes() / 60;
  return wh.days.includes(at.getDay()) && h >= wh.from && h < wh.to;
}

/*
 * The desktop pet's watchdog (app/desktop/watchdog.cjs): when the window loads its page again, and when a pet is on a
 * screen. Pure decisions; no Electron, no server.
 * 1. A page that answers, shown or hidden on purpose, is left alone.
 * 2. A page that never spoke, or went quiet, is reloaded after STALL_MS.
 * 3. A page stuck on "waiting" (no settings or looks) is reloaded after WAIT_MS; one that moves on is not.
 * 4. A word from before the last reload does not count for the new page.
 * 5. Unknown words are ignored; a point is on a screen only inside its bounds.
 * 6. Back from sleep (a check more than two beats late) is not a stall.
 * 7. Loads: at most one pending; a failed load is retried once; a load we cancelled (ERR_ABORTED) or a frame's
 *    failure is not retried. While LazyWhale is down for a minute the loads stay one every 5 s, not doubling.
 *
 *   npx tsx plugins/pets/test/petwatchdog.mts
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const w = require('../../../app/desktop/watchdog.cjs') as {
  BEAT_MS: number; STALL_MS: number; WAIT_MS: number;
  verdict(s: { now: number; navAt: number; beat: null | { at: number; state: string; since: number } }): null | 'stalled' | 'waiting';
  heard(beat: null | { at: number; state: string; since: number }, state: string, now: number): null | { at: number; state: string; since: number };
  onAnyDisplay(p: { x: number; y: number }, d: { bounds: { x: number; y: number; width: number; height: number } }[]): boolean;
  ERR_ABORTED: number;
  slept(lastCheck: number | null, now: number): boolean;
  retryable(code: number, isMainFrame?: boolean): boolean;
  loader(load: () => void, timers: { setTimeout(f: () => void, ms: number): unknown; clearTimeout(t: unknown): void }): { soon(ms: number): boolean; now(): void; readonly pending: boolean };
};
assert.ok(w.BEAT_MS * 3 <= w.STALL_MS, 'a few missed beats are not a stall');

// 1. Answering pages stay.
let beat = null as ReturnType<typeof w.heard>;
for (let t = 0; t <= 10 * 60_000; t += w.BEAT_MS) {
  beat = w.heard(beat, t < 5 * 60_000 ? 'shown' : 'hidden', t);
  assert.equal(w.verdict({ now: t + 1000, navAt: 0, beat }), null, `answering at ${t}`);
}

// 2. Never spoke / went quiet.
assert.equal(w.verdict({ now: w.STALL_MS, navAt: 0, beat: null }), null, 'a fresh page gets its grace');
assert.equal(w.verdict({ now: w.STALL_MS + 1, navAt: 0, beat: null }), 'stalled', 'a page that never spoke');
beat = w.heard(null, 'shown', 1000);
assert.equal(w.verdict({ now: 1000 + w.STALL_MS + 1, navAt: 0, beat }), 'stalled', 'a page that went quiet');

// 3. Waiting.
beat = null;
for (let t = 0; t <= w.WAIT_MS; t += w.BEAT_MS) beat = w.heard(beat, 'waiting', t);
assert.equal(beat!.since, 0, 'the same word keeps its start');
assert.equal(w.verdict({ now: w.WAIT_MS, navAt: 0, beat }), null);
assert.equal(w.verdict({ now: w.WAIT_MS + 1, navAt: 0, beat }), 'waiting', 'stuck waiting');
beat = w.heard(beat, 'shown', w.WAIT_MS + 1);
assert.equal(w.verdict({ now: w.WAIT_MS + 2, navAt: 0, beat }), null, 'it came: no reload');

// 4. After a reload, the old page's words do not count, and the new page gets its full grace.
beat = { at: 50_000, state: 'waiting', since: 0 };
assert.equal(w.verdict({ now: 100_000, navAt: 95_000, beat }), null, 'just reloaded');
assert.equal(w.verdict({ now: 95_000 + w.STALL_MS + 1, navAt: 95_000, beat }), 'stalled', 'the new page never spoke');

// 5. Words and screens.
assert.equal(w.heard(null, 'gone', 5), null);
const screens = [{ bounds: { x: 0, y: 0, width: 1512, height: 982 } }, { bounds: { x: 1512, y: -345, width: 2560, height: 1440 } }];
assert.ok(w.onAnyDisplay({ x: 1581, y: 342 }, screens), 'left edge of the second screen');
assert.ok(!w.onAnyDisplay({ x: 1581, y: -400 }, screens), 'above it');
assert.ok(!w.onAnyDisplay({ x: 1581, y: 342 }, screens.slice(0, 1)), 'its screen is gone');

// 6. Sleep.
assert.equal(w.slept(null, 1e9), false, 'first check');
assert.equal(w.slept(0, w.BEAT_MS), false, 'on time');
assert.equal(w.slept(0, 2 * w.BEAT_MS + 1), true, 'woke up');

// 7. Loads, with fake timers: LazyWhale is down for the first 60 s. Each load in flight is cancelled by the next one
//    (ERR_ABORTED), as Chromium does; each failure reports through did-fail-load only.
assert.equal(w.retryable(w.ERR_ABORTED, true), false, 'our own cancel');
assert.equal(w.retryable(-102, false), false, "a frame's failure");
assert.equal(w.retryable(-102, true), true, 'connection refused');
let clock = 0;
const queue: { at: number; f: () => void; id: number }[] = [];
let ids = 0;
const timers = {
  setTimeout(f: () => void, ms: number) { const id = ++ids; queue.push({ at: clock + ms, f, id }); return id; },
  clearTimeout(id: unknown) { const i = queue.findIndex((q) => q.id === id); if (i >= 0) queue.splice(i, 1); },
};
let loads = 0;
let inFlight = false;
const failed = (code: number) => { if (w.retryable(code, true)) pager.soon(5000); };
const pager = w.loader(() => {
  loads++;
  if (inFlight) failed(w.ERR_ABORTED);
  inFlight = true;
  const up = clock >= 60_000;
  timers.setTimeout(() => { inFlight = false; if (!up) failed(-102); }, 100);
}, timers);
pager.now();
while (queue.length && clock <= 120_000) {
  queue.sort((a, b) => a.at - b.at);
  const next = queue.shift()!;
  clock = next.at;
  next.f();
  if (clock === 30_000) { pager.soon(0); pager.soon(1000); } // a watchdog and a crash asking at once
}
assert.ok(loads <= 14, `one load every 5 s while down, not doubling (got ${loads})`);
assert.equal(pager.pending, false, 'nothing left pending once LazyWhale is up');
assert.equal(inFlight, false, 'the last load finished');

console.log('petwatchdog: all passed');

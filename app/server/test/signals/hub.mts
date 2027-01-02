/*
 * The watch hub (app/server/src/plugins/watchers/hub.ts) on a fake clock, with looks the test answers by hand:
 * 1. A due look starts, one at a time; a good one sets the next look by the cadence.
 * 2. Watchdog: a look past its deadline is aborted (its AbortSignal fires) and counts as a failure; its late answer is
 *    dropped (accept never sees it), so the source's cursor does not move.
 * 3. Failures back off 30 s, 1, 2, 5, 10 minutes; the third in a row marks the source down and notifies once; the next
 *    good look notifies "recovered" once and resets the count.
 * 4. A spec that throws, or an accept that throws, never stops the hub or the other sources.
 * 5. checkNow looks at once and joins a look under way; an off source does not look.
 * 6. Health saved by an earlier run (down, failure count) is restored.
 * 7. Work hours.
 * 8. A look waiting in line for a model slot is not stopped by its deadline (only after WAIT_MAX_MS); the deadline
 *    counts from when it got the slot.
 * 9. A listener (onDown, onHealth) that throws is logged with the source, and the hub goes on.
 * 10. Adaptive cadence: quiet looks lengthen the wait (up to the maximum); new messages or your own activity bring it
 *     back to the minimum; a failure leaves the quiet count alone; the count survives a restart.
 *
 *   npx tsx app/server/test/signals/hub.mts   (no data folder needed: the hub touches nothing)
 */
import assert from 'node:assert/strict';
import { WatchHub, BACKOFF_MS, WAIT_MAX_MS, inWorkHours, type LookContext } from '../../src/plugins/watchers/hub.ts';
import type { SignalSource, WatchHealth } from '@ws/shared';

let clock = Date.parse('2026-11-18T17:00:00Z');
const tick = () => new Promise((r) => setImmediate(r));
const settle = async () => { for (let i = 0; i < 5; i++) await tick(); };

interface Pending { ctx: LookContext; resolve: (v: number) => void; reject: (e: Error) => void }
function source() {
  const looks: Pending[] = [];
  return { looks, look: (ctx: LookContext) => new Promise<number>((resolve, reject) => { looks.push({ ctx, resolve, reject }); }) };
}

const accepted: [SignalSource, number][] = [];
const downs: WatchHealth[] = [];
const ups: [WatchHealth, number][] = [];
let acceptThrows = false;
let saved: WatchHealth[] = [];
const make = (restore?: Partial<Record<SignalSource, WatchHealth>>) => new WatchHub<number>({
  now: () => clock,
  accept: (id, n) => { if (acceptThrows) throw new Error('disk full'); accepted.push([id, n]); return n; },
  onHealth: (all) => { saved = all; },
  onDown: (h) => downs.push(h),
  onRecovered: (h, ms) => ups.push([h, ms]),
  restore,
});

const slack = source();
const jira = source();
let jiraOn = false;
let boom = false;
const hub = make()
  .add({ id: 'slack', label: 'Slack', enabled: () => true, everyMs: () => 60_000, deadlineMs: 180_000, look: slack.look })
  .add({ id: 'jira', label: 'Jira', enabled: () => { if (boom) throw new Error('bad config'); return jiraOn; }, everyMs: () => 120_000, deadlineMs: 300_000, firstMs: 10_000, look: jira.look });
const h = (id: SignalSource) => hub.health().find((x) => x.source === id)!;

// 1.
assert.equal(h('slack').state, 'starting');
hub.tick();
assert.equal(slack.looks.length, 1, 'slack is due at once');
assert.equal(jira.looks.length, 0, 'jira is off for now');
assert.equal(h('slack').running, true);
hub.tick();
assert.equal(slack.looks.length, 1, 'one look at a time');
slack.looks[0]!.resolve(2);
await settle();
assert.deepEqual(accepted, [['slack', 2]]);
assert.equal(h('slack').state, 'ok');
assert.equal(h('slack').fresh, 2);
assert.equal(h('slack').nextAt, new Date(clock + 60_000).toISOString(), 'next look by the cadence');
assert.equal(saved.find((x) => x.source === 'slack')?.state, 'ok', 'health is handed out for saving');
clock += 59_000; hub.tick();
assert.equal(slack.looks.length, 1, 'not before the cadence');
clock += 1000; hub.tick();
assert.equal(slack.looks.length, 2);

// 2.
const hung = slack.looks[1]!;
clock += 180_001; hub.tick();
assert.equal(hung.ctx.signal.aborted, true, 'the watchdog aborts the hung look');
assert.equal(h('slack').state, 'retrying');
assert.equal(h('slack').failures, 1);
assert.match(h('slack').error ?? '', /No answer within 180 s/);
assert.equal(h('slack').nextAt, new Date(clock + BACKOFF_MS[0]!).toISOString(), 'retried after 30 s');
hung.resolve(99);
await settle();
assert.equal(accepted.length, 1, 'a late answer is dropped, never accepted');
assert.equal(h('slack').failures, 1);

// 3.
const failNext = async (n: number) => {
  clock = Date.parse(h('slack').nextAt!); hub.tick();
  assert.equal(slack.looks.length, n, `look ${n} started`);
  slack.looks[n - 1]!.reject(new Error('connector not connected'));
  await settle();
};
await failNext(3);
assert.equal(h('slack').failures, 2);
assert.equal(h('slack').nextAt, new Date(clock + BACKOFF_MS[1]!).toISOString(), 'then 1 minute');
assert.equal(downs.length, 0);
await failNext(4);
assert.equal(h('slack').state, 'down', 'the third failure in a row');
assert.equal(downs.length, 1, 'one notification when it goes down');
assert.equal(h('slack').nextAt, new Date(clock + BACKOFF_MS[2]!).toISOString());
await failNext(5);
await failNext(6);
await failNext(7);
await failNext(8);
assert.equal(downs.length, 1, 'still one: no repeat while down');
assert.equal(h('slack').nextAt, new Date(clock + BACKOFF_MS[4]!).toISOString(), 'backoff stays at 10 minutes');
clock = Date.parse(h('slack').nextAt!); hub.tick();
slack.looks[8]!.resolve(1);
await settle();
assert.equal(h('slack').state, 'ok');
assert.equal(h('slack').failures, 0);
assert.equal(ups.length, 1, 'one "recovered" notification');
assert.ok(ups[0]![1] > 0, 'with how long it was down');
assert.deepEqual(accepted.at(-1), ['slack', 1], 'what it found after recovering is taken');

// 4.
boom = true;
clock += 60_000; hub.tick();
assert.equal(slack.looks.length, 10, 'a throwing jira spec does not stop slack');
assert.match(h('jira').error ?? '', /bad config/, 'the throwing spec is reported on its own source');
assert.equal(jira.looks.length, 0);
boom = false;
acceptThrows = true;
slack.looks[9]!.resolve(5);
await settle();
assert.equal(h('slack').state, 'retrying', 'an accept that throws is a failure, so the same messages are read again');
assert.match(h('slack').error ?? '', /disk full/);
acceptThrows = false;

// 5.
jiraOn = true;
clock += 1000;
const p = hub.checkNow('jira');
assert.equal(jira.looks.length, 1, 'check now starts jira at once');
const p2 = hub.checkNow('jira');
assert.equal(jira.looks.length, 1, 'a second check joins the look under way');
jira.looks[0]!.resolve(3);
await Promise.all([p, p2]);
assert.equal(h('jira').state, 'ok');
jiraOn = false;
await hub.checkNow('jira');
assert.equal(jira.looks.length, 1, 'an off source does not look');
assert.equal(h('jira').state, 'off');

// 6.
const before = jira.looks.length;
clock += 10 * 60_000; hub.tick();
assert.equal(jira.looks.length, before, 'still off');
const again = make({ slack: { ...h('slack'), state: 'down', failures: 4, error: 'connector not connected' } })
  .add({ id: 'slack', label: 'Slack', enabled: () => true, everyMs: () => 60_000, deadlineMs: 180_000, look: async () => 0 });
const r = again.health()[0]!;
assert.equal(r.state, 'down', 'down survives a restart');
assert.equal(r.failures, 4);
const upsBefore = ups.length;
again.tick();
await settle();
assert.equal(again.health()[0]!.state, 'ok');
assert.equal(ups.length, upsBefore + 1, 'and its recovery is told once');

// 7.
const wh = { from: 8, to: 20, days: [1, 2, 3, 4, 5] };
assert.equal(inWorkHours(new Date(2026, 10, 18, 9, 30), wh), true, 'Wednesday 9:30');
assert.equal(inWorkHours(new Date(2026, 10, 18, 20, 0), wh), false, '20:00 is after');
assert.equal(inWorkHours(new Date(2026, 10, 21, 10, 0), wh), false, 'Saturday');

// 8. A look waiting in line for a model slot: its deadline is paused (up to WAIT_MAX_MS) and counts from the slot.
const queued = source();
const q = make().add({ id: 'slack', label: 'Slack', enabled: () => true, everyMs: () => 60_000, deadlineMs: 180_000, look: queued.look });
const qh = () => q.health()[0]!;
q.tick();
const inLine = queued.looks[0]!;
inLine.ctx.waiting!();
clock += 300_000; q.tick();
assert.equal(inLine.ctx.signal.aborted, false, 'waiting for a slot 5 min is past the 180 s deadline, and not stopped');
inLine.ctx.started!();
clock += 179_000; q.tick();
assert.equal(inLine.ctx.signal.aborted, false, 'the deadline counts from when the slot was granted');
clock += 2000; q.tick();
assert.equal(inLine.ctx.signal.aborted, true, 'and still stops a look that runs too long');
assert.match(qh().error ?? '', /No answer within 180 s/);
clock = Date.parse(qh().nextAt!); q.tick();
const stuck = queued.looks[1]!;
stuck.ctx.waiting!();
clock += WAIT_MAX_MS + 1; q.tick();
assert.equal(stuck.ctx.signal.aborted, true, 'a look never granted a slot is stopped after WAIT_MAX_MS');
assert.match(qh().error ?? '', /Waited 10 min for a model slot/);
q.stop();

// 9. A listener that throws is logged with what it was for, and the hub goes on.
const warned: string[] = [];
const warn = console.warn;
console.warn = (...a: unknown[]) => { warned.push(a.join(' ')); };
const loud = new WatchHub<number>({ now: () => clock, accept: (_, n) => n, onDown: () => { throw new Error('notifier broke'); }, onHealth: () => Promise.reject(new Error('disk gone')), downAfter: 1 })
  .add({ id: 'gmail', label: 'Gmail', enabled: () => true, everyMs: () => 60_000, deadlineMs: 1000, look: async () => { throw new Error('no connector'); } });
loud.tick();
await settle();
console.warn = warn;
assert.equal(loud.health()[0]!.state, 'down', 'the hub went on');
assert.ok(warned.some((w) => /watch hub gmail onDown: notifier broke/.test(w)), `onDown error logged with the source: ${warned.join(' | ')}`);
assert.ok(warned.some((w) => /watch hub onHealth: disk gone/.test(w)), 'a rejected onHealth is logged too');
loud.stop();

// 10. Adaptive cadence, with the same rule as watchers.ts: min × 1.5^quiet, at most max.
{
  const MIN = 120_000, MAX = 600_000;
  const grow = (_: Date, quiet: number) => Math.min(MAX, Math.round(MIN * 1.5 ** quiet));
  type R = { fresh: number; active?: boolean };
  const looks: { resolve: (v: R) => void; reject: (e: Error) => void }[] = [];
  const ah = new WatchHub<R>({ now: () => clock, accept: (_, r) => r })
    .add({ id: 'slack', label: 'Slack', enabled: () => true, everyMs: grow, rangeMs: () => ({ min: MIN, max: MAX }), deadlineMs: 1_000_000,
      look: () => new Promise<R>((resolve, reject) => { looks.push({ resolve, reject }); }) });
  const ahh = () => ah.health()[0]!;
  const answer = async (r: R | Error) => {
    ah.tick();
    const l = looks.at(-1)!;
    if (r instanceof Error) l.reject(r); else l.resolve(r);
    await settle();
    clock = Date.parse(ahh().nextAt!);
  };
  await answer({ fresh: 0 });
  assert.equal(ahh().quiet, 1);
  assert.equal(ahh().everyMs, 180_000, 'one quiet look: 1.5 × the minimum');
  assert.equal(ahh().minMs, MIN, 'the range is handed to the page');
  assert.equal(ahh().maxMs, MAX);
  for (let i = 0; i < 6; i++) await answer({ fresh: 0 });
  assert.equal(ahh().quiet, 7);
  assert.equal(ahh().everyMs, MAX, 'never past the maximum');
  await answer(new Error('no answer'));
  assert.equal(ahh().quiet, 7, 'a failure does not count as quiet or as news');
  await answer({ fresh: 3 });
  assert.equal(ahh().quiet, 0, 'new messages reset it');
  assert.equal(ahh().everyMs, MIN, 'back to the minimum');
  await answer({ fresh: 0 }); await answer({ fresh: 0 });
  assert.equal(ahh().everyMs, 270_000);
  await answer({ fresh: 0, active: true });
  assert.equal(ahh().everyMs, MIN, 'your own new message brings it back to the minimum too');
  await answer({ fresh: 0 });
  const restored = new WatchHub<R>({ now: () => clock, accept: (_, r) => r, restore: { slack: ahh() } })
    .add({ id: 'slack', label: 'Slack', enabled: () => true, everyMs: grow, deadlineMs: 1000, look: async () => ({ fresh: 0 }) });
  assert.equal(restored.health()[0]!.quiet, 1, 'the quiet count survives a restart');
  assert.equal(restored.health()[0]!.minMs, undefined, 'a fixed cadence has no range');
  ah.stop(); restored.stop();
}

hub.stop();
console.log('hub: all passed');

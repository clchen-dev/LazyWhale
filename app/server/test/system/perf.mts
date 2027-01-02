/*
 * The page snapshot under load (app/server/src/core/snapshot.ts), on a throwaway database filled with a fixture bigger
 * than a busy week: 50 tasks, 2,000 events, 2,000 signals, 1,000 actions with payloads the size real ones have.
 * Prints the build time and the size of each slice, and checks them against the budgets in core/budget.ts
 *: the snapshot sent on connect stays under its limit, and building it does not
 * hold the event loop for long.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CONFIG=<file with {}> npx tsx app/server/test/system/perf.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { db } = await import('../../src/db.ts');
const { LIMITS } = await import('../../src/core/budget.ts');
await (await import('../../src/core/plugins.ts')).startPlugins((await import('../../src/plugins/index.ts')).BUILT_IN);
const { buildSnapshot } = await import('../../src/core/snapshot.ts');

// Text the size real rows have (live sample 2026-11-19: payload 1-6 KB, brief 2-3 KB).
const words = 'the review asks for a rollback plan before the release goes out to the cluster and the owner agrees'.split(' ');
const text = (n: number, seed: number) => { let s = ''; for (let i = 0; s.length < n; i++) s += words[(i * 7 + seed) % words.length] + ' '; return s.slice(0, n); };
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const TASKS = 50, EVENTS = 2000, SIGNALS = 2000, ACTIONS = 1000;
db.transaction(() => {
  const t = db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at, summary) VALUES (?, ?, ?, ?, 'generic', ?, ?, ?, ?)");
  for (let i = 1; i <= TASKS; i++) t.run(`M-${i}`, i, `Task ${i}: ${text(50, i)}`, text(600, i), ['running', 'asleep', 'waiting', 'done', 'proposed'][i % 5], ago(i * 3600_000), ago(i * 60_000), text(300, i));
  const e = db.prepare('INSERT INTO events (task, kind, title, text, at) VALUES (?, ?, ?, ?, ?)');
  for (let i = 0; i < EVENTS; i++) e.run(`M-${(i % TASKS) + 1}`, 'progress', text(80, i), text(400, i), ago(i * 60_000));
  const s = db.prepare("INSERT INTO signals (id, source, kind, title, text, url, author, at, state, created_at, priority) VALUES (?, ?, ?, ?, ?, ?, 'Someone', ?, ?, ?, ?)");
  for (let i = 0; i < SIGNALS; i++) s.run(`slack:C0${i % 40}/${1_790_000_000 + i}.000100`, ['slack', 'jira', 'github', 'confluence'][i % 4], ['mention', 'dm', 'comment', 'review_request'][i % 4], text(90, i), text(500, i), `https://example.com/${i}`, ago(i * 90_000), ['new', 'note', 'task', 'handled'][i % 4], ago(i * 90_000), 30 + (i % 60));
  // Most decided actions were decided by the user (decided_at set); one in ten ran without them.
  const a = db.prepare(`INSERT INTO actions (id, n, task, session, tool, class, target, summary, payload, fingerprint, ceiling, earned, would_auto, reason, state, brief, call_payload, claims, created_at, decided_at)
    VALUES (?, ?, ?, 's', 'Bash', ?, ?, ?, ?, ?, 'L1', 'L0', 0, 'held', ?, ?, ?, ?, ?, ?)`);
  for (let i = 1; i <= ACTIONS; i++) {
    const payload = JSON.stringify({ body: text(1500 + (i % 5) * 900, i) });
    a.run(`A-${i}`, i, `M-${(i % TASKS) + 1}`, ['slack.post', 'jira.comment', 'gh.pr.review', 'git.push'][i % 4], `C0${i % 9}`, text(60, i), payload, `fp${i}`,
      i > ACTIONS - 12 ? 'pending' : 'executed', JSON.stringify({ summary: text(900, i), points: [text(300, i + 1), text(300, i + 2), text(300, i + 3)], risk: text(200, i), reason: text(300, i) }), payload, JSON.stringify([{ claim: text(80, i), source: 'test' }]), ago((ACTIONS - i) * 200_000),
      i > ACTIONS - 12 || i % 10 === 0 ? null : ago((ACTIONS - i) * 200_000 - 60_000));
  }
})();

const runs: number[] = [];
let snap = buildSnapshot();
for (let i = 0; i < 5; i++) { const t0 = performance.now(); snap = buildSnapshot(); runs.push(performance.now() - t0); }
runs.sort((x, y) => x - y);
const median = runs[2]!;
const sizes = Object.fromEntries(Object.entries(snap).map(([k, v]) => [k, JSON.stringify(v).length]));
const total = JSON.stringify(snap).length;
const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
console.log(`snapshot: ${kb(total)} built in ${median.toFixed(1)} ms (median of 5)`);
for (const [k, v] of Object.entries(sizes).sort((x, y) => y[1] - x[1])) console.log(`  ${k.padEnd(14)} ${kb(v).padStart(10)}`);

// The budgets: the snapshot sent on connect, and how long building it holds the event loop. This fixture is the worst
// case (the listing caps at 200 messages; a real busy week has about half that), and is held to 400 KB, two thirds of the
// live budget: the live limit leaves room for a long task list, which /machine checks on the real data.
const limitKb = Math.round((LIMITS.snapshot.limit as number) * 2 / 3);
const BUILD_MS = 60;
const report = { totalKb: Math.round(total / 1024), limitKb, buildMs: Math.round(median), buildLimitMs: BUILD_MS };
console.log(JSON.stringify(report));
assert.ok(total / 1024 <= limitKb, `snapshot ${kb(total)} is over its ${limitKb} KB budget`);
assert.ok(median <= BUILD_MS, `building it took ${median.toFixed(1)} ms, over ${BUILD_MS} ms`);

// A change rebuilds only what it can touch; an unknown topic rebuilds everything.
const { buildSlices, slicesFor, SLICES } = await import('../../src/core/snapshot.ts');
assert.deepEqual(Object.keys(buildSlices(new Set(slicesFor('orphans')))), ['orphans']);
assert.deepEqual(new Set(Object.keys(buildSlices(new Set(slicesFor('actions'))))), new Set(['actions', 'queue', 'tasks']));
assert.deepEqual([...slicesFor('something-new')], [...SLICES], 'an unknown topic rebuilds every slice');
const t1 = performance.now(); buildSlices(new Set(slicesFor('status'))); const statusMs = performance.now() - t1;
console.log(`a status change rebuilds in ${statusMs.toFixed(2)} ms`);
// The snapshot keeps what the lists show: pending actions whole, decided ones only when the page lists them.
assert.ok(snap.actions.filter((x) => x.state === 'pending').every((x) => x.payload.length > 0 && !x.lean), 'pending cards are whole');
const dayAgo = new Date(Date.now() - 864e5).toISOString();
assert.ok(snap.actions.every((x) => x.state === 'pending' || x.restorable || (x.state === 'executed' && !x.decidedAt) || x.state === 'approved' || (!!x.decidedAt && x.decidedAt > dayAgo)), 'nothing the LazyWhale page does not list');
assert.ok(snap.actions.filter((x) => x.lean && x.decidedAt && x.state !== 'approved').length <= 30, 'the settled ones of the last day are capped (最近完成)');
assert.ok(snap.actions.filter((x) => x.state === 'executed' && !x.decidedAt).length <= 30, 'what ran without a decision is capped too');
assert.ok(limitKb - total / 1024 >= 30, `the fixture leaves 30 KB of room for what the 等你 page adds (${kb(total)} of ${limitKb} KB)`);
assert.ok(snap.tasks.every((x) => x.goal.length <= 301), 'goals are cut');
console.log('perf: all passed');
process.exit(0);

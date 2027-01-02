/*
 * The model slots (app/server/src/core/llmSlots.ts) through run() (sh.ts), with a stand-in `claude` that sleeps and
 * records how many copies run at once:
 * 1. Background calls run at most two at a time; the rest wait their turn, first come first served.
 * 2. A call someone waits on (llm: 'user') starts at once even when every slot is busy.
 * 3. A waiting call whose signal aborts leaves the line without starting, and answers with a failure.
 * 4. Other programs (not `claude -p`) never wait.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CONFIG=<file with {}> LAZYWHALE_CLAUDE=<set by this test> npx tsx app/server/test/sessions/llmslots.mts
 */
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const dir = mkdtempSync(join(tmpdir(), 'lazywhale-llm-'));
const log = join(dir, 'log');
const fake = join(dir, 'claude');
// Logs "start <tag>" and "end <tag>"; the tag is the last argument.
writeFileSync(fake, `#!/bin/sh\nfor a; do tag="$a"; done\necho "start $tag" >> ${log}\nsleep 0.4\necho "end $tag" >> ${log}\necho '{"result":"ok"}'\n`);
chmodSync(fake, 0o755);
writeFileSync(log, '');
process.env.LAZYWHALE_CLAUDE = fake;

const { config } = await import('../../src/config.ts');
assert.equal(config.claude, fake, 'the stand-in is the claude LazyWhale runs');
const { run } = await import('../../src/sh.ts');
const { llmState, setLlmSlots } = await import('../../src/core/llmSlots.ts');
setLlmSlots(2);

const peak = () => {
  let n = 0, max = 0;
  for (const l of readFileSync(log, 'utf8').split('\n').filter(Boolean)) { n += l.startsWith('start') ? 1 : -1; max = Math.max(max, n); }
  return max;
};
const order = () => readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('start')).map((l) => l.slice(6));

// 1.
const five = ['b1', 'b2', 'b3', 'b4', 'b5'].map((t) => run(fake, ['-p', t]));
await new Promise((r) => setTimeout(r, 100));
assert.deepEqual(llmState(), { user: 0, background: 2, waiting: 3, max: 2 });
const res = await Promise.all(five);
assert.ok(res.every((r) => r.code === 0 && r.stdout.includes('"ok"')));
assert.equal(peak(), 2, 'never more than two at once');
// First come first served: the first two start first, then the next two, then the last (two that start together may
// log in either order).
const o = order();
assert.deepEqual([o.slice(0, 2).sort(), o.slice(2, 4).sort(), o[4]], [['b1', 'b2'], ['b3', 'b4'], 'b5'], 'first come first served');

// 2.
writeFileSync(log, '');
const bg = ['c1', 'c2', 'c3'].map((t) => run(fake, ['-p', t]));
await new Promise((r) => setTimeout(r, 100));
const t0 = Date.now();
const u = await run(fake, ['-p', 'u1'], { llm: 'user' });
assert.equal(u.code, 0);
assert.ok(Date.now() - t0 < 800, 'the user call did not wait for a slot');
assert.equal(peak(), 3, 'two background calls plus the user call');
await Promise.all(bg);

// 3.
writeFileSync(log, '');
const busy = ['d1', 'd2'].map((t) => run(fake, ['-p', t]));
const ac = new AbortController();
const late = run(fake, ['-p', 'd3'], { signal: ac.signal });
await new Promise((r) => setTimeout(r, 50));
assert.equal(llmState().waiting, 1);
ac.abort();
const r3 = await late;
assert.equal(r3.code, 1);
assert.match(r3.stderr, /aborted while waiting for a model slot/);
await Promise.all(busy);
assert.deepEqual(order().sort(), ['d1', 'd2'], 'the aborted call never started');
assert.deepEqual(llmState(), { user: 0, background: 0, waiting: 0, max: 2 });

// 4.
const bgAgain = ['e1', 'e2'].map((t) => run(fake, ['-p', t]));
const t1 = Date.now();
assert.equal((await run('true', [])).code, 0);
assert.ok(Date.now() - t1 < 300, 'other programs do not wait');
await Promise.all(bgAgain);

console.log('llmslots: all passed');
process.exit(0);

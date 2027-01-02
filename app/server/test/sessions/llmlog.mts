// needs: {"claude":"fake"}
/*
 * The record of LazyWhale's one-shot model calls (app/server/src/core/llmLog.ts, through sh.ts run), with a stand-in for the
 * claude CLI on a throwaway data folder:
 * 1. A call is recorded with who made it, its model, its tokens and its cost, from --output-format json and from
 *    stream-json alike; the usage sums by caller.
 * 2. "You've hit your limit" and a login that ran out come back as a plain sentence, and while one stands a
 *    background call is not started; a call someone waits on still runs, and a good call lifts the hold.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CLAUDE=<temp>/fake-claude npx tsx app/server/test/sessions/llmlog.mts
 */
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FAKE = process.env.LAZYWHALE_CLAUDE ?? '';
if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!FAKE || FAKE.includes('.local/bin') || (existsSync(FAKE) && !FAKE.includes('fake'))) throw new Error('run with LAZYWHALE_CLAUDE set to a stand-in path (its name contains "fake")');
const reply = join(process.env.LAZYWHALE_DATA, 'reply'), exitFile = join(process.env.LAZYWHALE_DATA, 'exit'), ran = join(process.env.LAZYWHALE_DATA, 'ran');
// The stand-in: notes that it ran, prints the prepared reply, exits with the prepared code.
writeFileSync(FAKE, ['#!/bin/sh', `echo x >> '${ran}'`, `cat '${reply}'`, `read code < '${exitFile}'`, 'exit "$code"', ''].join('\n'));
chmodSync(FAKE, 0o755);
const say = (out: string, code = 0) => { writeFileSync(reply, out); writeFileSync(exitFile, `${code}\n`); };
const runs = () => (existsSync(ran) ? readFileSync(ran, 'utf8').split('\n').filter(Boolean).length : 0);

const { config } = await import('../../src/config.ts');
const { run } = await import('../../src/sh.ts');
const log = await import('../../src/core/llmLog.ts');
const step = (s: string) => console.log(`ok  ${s}`);
const call = (o: { who?: string; llm?: 'user' | 'background' } = {}) => run(config.claude, ['-p', 'hi', '--model', 'haiku'], { ...o, timeoutMs: 10_000 });

// 1. Recorded, from both output formats.
say(JSON.stringify({ type: 'result', result: 'ok', total_cost_usd: 0.012, usage: { input_tokens: 100, cache_creation_input_tokens: 9000, cache_read_input_tokens: 500, output_tokens: 40 } }));
await call({ who: 'test/summary' });
say(`{"type":"system"}\n{"type":"assistant"}\n${JSON.stringify({ type: 'result', result: 'ok', total_cost_usd: 0.2, usage: { input_tokens: 7, output_tokens: 3 } })}\n`);
await call({ who: 'test/summary' });
await call();
const u = log.llmUsage(1);
const mine = u.rows.find((r) => r.who === 'test/summary')!;
assert.deepEqual([mine.model, mine.calls, mine.failed, mine.input, mine.cacheWrite, mine.cacheRead, mine.output], ['haiku', 2, 0, 107, 9000, 500, 43]);
assert.ok(Math.abs(mine.costUsd - 0.212) < 1e-9);
assert.equal(log.callerOf('Error\n    at run (/x/server/src/sh.ts:1:1)\n    at once (/x/server/src/signals/claudeJson.ts:2:2)\n    at pollGmail (/x/server/src/signals/gmail.ts:3:3)'), 'signals/gmail', 'a call that does not say who it is gets its calling module');
assert.equal(log.callerOf('Error\n    at run (/x/server/src/sh.ts:1:1)\n    at f (/x/server/src/plugins/oncall/oncall.ts:9:9)'), 'oncall/oncall');
step('each call is recorded with its caller, model, tokens and cost');

// 2. The limit and the login.
assert.equal(log.claudeProblem('some other error'), null);
assert.equal(log.claudeProblem("You've hit your 5-hour limit · resets 3pm")?.kind, 'limit');
assert.equal(log.claudeProblem('Failed to authenticate: this login reached its time limit')?.kind, 'login');
say(JSON.stringify({ type: 'result', is_error: true, result: "You've hit your 5-hour limit · resets 3pm" }), 1);
const hit = await call({ who: 'test/reader' });
assert.notEqual(hit.code, 0); assert.match(hit.stderr, /usage limit is reached|额度用完了/); assert.match(hit.stderr, /3pm/);
const before = runs();
const skipped = await call({ who: 'test/reader' });
assert.equal(runs(), before, 'a background call is not started while the limit stands');
assert.match(skipped.stderr, /usage limit is reached|额度用完了/);
assert.equal(log.llmUsage(1).held?.kind, 'limit');
say(JSON.stringify({ type: 'result', result: 'ok' }));
const waited = await call({ who: 'test/chat', llm: 'user' });
assert.equal(waited.code, 0); assert.equal(runs(), before + 1, 'a call someone is waiting on still runs');
assert.equal(log.llmHeld(), null, 'and a good call lifts the hold');
say('Failed to authenticate: this login reached its time limit', 1);
assert.match((await call({ who: 'test/reader' })).stderr, /login ran out|登录过期/);
log.clearLlmHold();
step('the limit and a login that ran out read as plain words, and hold the background calls');

console.log('llmlog: all passed');
process.exit(0);

/*
 * LazyWhale under GitHub's rate limits (app/server/src/core/ghLimit.ts, gate.ts), on a throwaway data folder; nothing is sent:
 * 1. What counts as a search, and as GitHub's refusal for the rate.
 * 2. Searches are spaced: one every 2.5 s, at most 20 in a minute.
 * 3. A refused call starts the pause; while it lasts LazyWhale's own gh calls do not run (reading the limit still does),
 *    and the pause is still there for a process that starts in the middle of it.
 * 4. An approved GitHub write that GitHub refuses for its rate keeps its approval: the session's next try is held
 *    back without using it, and when the pause is over the session is told to make the call, which goes through.
 * 5. After three refusals it is left as failed. Any other failure is recorded as the action's outcome.
 *
 *   LAZYWHALE_DATA=$D LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-ghlimit LAZYWHALE_CONFIG=$D/c.json LAZYWHALE_CLAUDE=/usr/bin/false \
 *     npx tsx app/server/test/gate/ghlimit.mts
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!process.env.LAZYWHALE_TMUX || process.env.LAZYWHALE_TMUX === 'lazywhale') throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
process.env.LAZYWHALE_CLAUDE_PROJECTS = process.env.LAZYWHALE_DATA;
const DATA = process.env.LAZYWHALE_DATA!;
const { db, kv, now } = await import('../../src/db.ts');
const gh = await import('../../src/core/ghLimit.ts');
const slots = await import('../../src/core/slots.ts');
const gate = await import('../../src/gate.ts');
const step = (s: string) => console.log(`ok  ${s}`);
const RATE = 'Exit code 1\nGraphQL: API rate limit already exceeded for user ID 1.';

// 1. Searches and refusals.
assert.ok(gh.isSearch(['search', 'prs', 'user-review-requested:@me']));
assert.ok(gh.isSearch(['api', 'graphql', '-f', 'query=query($q: String!) {\n  search(query: $q, type: ISSUE, first: 100) { nodes { id } } }', '-f', 'q=is:pr']));
assert.ok(gh.isSearch(['api', 'search/issues?q=x']));
assert.ok(!gh.isSearch(['api', 'graphql', '-f', 'query=query { p0: repository(owner: "a", name: "b") { pullRequest(number: 1) { id } } }']));
assert.ok(!gh.isSearch(['pr', 'view', '12', '-R', 'a/b', '--json', 'state']));
assert.ok(gh.isRateLimit(RATE));
assert.ok(gh.isRateLimit('You have exceeded a secondary rate limit. Please wait a few minutes before you try again.'));
assert.ok(!gh.isRateLimit('GraphQL: Could not resolve to a PullRequest with the number of 12.'));
step('searches and rate refusals are told from other calls and errors');

// 2. Spacing.
const T = 1_000_000;
assert.equal(gh.searchWait([], T), 0);
assert.equal(gh.searchWait([T - 1000], T), 1500, 'the next search waits out the gap');
assert.equal(gh.searchWait([T - 5000], T), 0);
const twenty = Array.from({ length: 20 }, (_, i) => T - 59_000 + i * 2900);
assert.ok(gh.searchWait(twenty, T) >= 1000, 'twenty in the last minute: the next waits for the oldest to be a minute old');
assert.equal(gh.searchWait(Array.from({ length: 20 }, (_, i) => T - 200_000 + i * 3000), T), 0, 'old ones do not count');
step('a search waits 2.5 s after the last one, and for room under 20 a minute');

// 3. The pause.
gh.clearPauseForTest();
let ran = 0;
const okCall = async () => { ran++; return { code: 0, stdout: '{}', stderr: '' }; };
assert.equal((await gh.ghRun(['pr', 'view', '1'], okCall)).code, 0);
const refused = await gh.ghRun(['pr', 'view', '1'], async () => { ran++; return { code: 1, stdout: '', stderr: 'GraphQL: API rate limit already exceeded for user ID 1.' }; });
assert.equal(refused.code, 1);
assert.ok(gh.paused(), 'a refused call starts the pause');
const before = ran;
const held = await gh.ghRun(['pr', 'view', '1'], okCall);
assert.equal(held.code, 75); assert.match(held.stderr, /paused its own GitHub calls until/);
assert.equal((await gh.ghRun(['api', 'graphql', '-f', 'query=query { search(query: "x", type: ISSUE, first: 1) { nodes { id } } }'], okCall)).code, 75);
assert.equal(ran, before, 'nothing ran');
assert.equal((await gh.ghRun(['api', 'rate_limit'], okCall)).code, 0, 'the limit itself can still be read');
const file = join(DATA, 'github-pause.json');
assert.ok(existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).until > Date.now(), 'the pause is on disk for a restart');
assert.equal(gh.pausedUntil(Date.now() + gh.PAUSE_MS + 1000), 0, 'and it ends by itself');
gh.clearPauseForTest();
step('a refused call pauses LazyWhale\'s own GitHub calls; the pause is kept for a restart and ends by itself');

// 4. An approved write keeps its approval.
db.prepare(`INSERT INTO tasks (id, n, title, goal, template, state, priority, created_at, updated_at) VALUES ('M-1', 1, 't', '', 'generic', 'sleeping', 'today', ?, ?)`).run(now(), now());
const S = '10000000-0000-4000-8000-000000000001';
const tr = join(DATA, 'fake.jsonl'); writeFileSync(tr, '{"type":"user"}\n');
db.prepare(`INSERT INTO sessions (id, task, role, cwd, target, state, title, transcript, last_text, created_at, updated_at) VALUES (?, 'M-1', 'worker', ?, NULL, 'stopped', 't', ?, '', ?, ?)`).run(S, DATA, tr, now(), now());
kv.set('sessions.asleep', [S]);
slots.setMemoryForTest(99); // nothing is woken: messages for the session are kept
const cmd = { command: 'gh pr comment 12 -R acme/api --body "looks fine"' };
const first = await gate.onPreToolUse(S, 'M-1', 'Bash', cmd, DATA);
assert.equal(first.decision, 'deny');
const A = first.actionId!;
assert.deepEqual(await gate.decide(A, 'approve'), { ok: true });
const state = (id = A) => (db.prepare('SELECT state, result, executed_at FROM actions WHERE id = ?').get(id) as { state: string; result: string | null; executed_at: string | null });
assert.equal((await gate.onPreToolUse(S, 'M-1', 'Bash', cmd, DATA)).decision, 'allow');
assert.equal(state().state, 'executed');
gate.onToolFailure(S, 'Bash', RATE);
assert.equal(state().state, 'approved', 'GitHub refused it for the rate: the approval is back');
assert.equal(state().executed_at, null);
assert.ok(gh.paused(), "and LazyWhale's own GitHub calls pause");
// The session tries again at once: held back, the approval untouched, no new card.
const again = await gate.onPreToolUse(S, 'M-1', 'Bash', cmd, DATA);
assert.equal(again.decision, 'deny'); assert.match(again.reason ?? '', new RegExp(`Action ${A} stays approved: do not put it up again`));
assert.equal(state().state, 'approved');
assert.equal((db.prepare("SELECT COUNT(*) AS c FROM actions WHERE task = 'M-1'").get() as { c: number }).c, 1, 'no second card');
// 31 minutes of pause would not run its approval out.
db.prepare('UPDATE actions SET decided_at = ? WHERE id = ?').run(new Date(Date.now() - 31 * 60_000).toISOString(), A);
gate.expireApproved();
assert.equal(state().state, 'approved', 'kept while GitHub makes it wait');
assert.deepEqual(await gate.resumeGithubWrites(), [], 'still paused: nobody is told');
// The pause is over.
gh.clearPauseForTest();
const queuedBefore = slots.queuedFor(S).length;
assert.deepEqual(await gate.resumeGithubWrites(), [A]);
const msg = slots.queuedFor(S).at(-1)!;
assert.equal(slots.queuedFor(S).length, queuedBefore + 1);
assert.match(msg.text, new RegExp(`GitHub's rate limit has passed\\. Action ${A} .* is still approved: make that call now, exactly as you made it`));
assert.match(msg.text, /gh pr comment 12 -R acme\/api/);
assert.deepEqual(await gate.resumeGithubWrites(), [], 'told once');
assert.equal((await gate.onPreToolUse(S, 'M-1', 'Bash', cmd, DATA)).decision, 'allow', 'the kept approval lets the call through');
gate.onPostToolUse(S, 'Bash', { stdout: 'https://github.com/acme/api/pull/12#issuecomment-1', stderr: '' });
assert.equal(state().state, 'executed'); assert.match(state().result ?? '', /issuecomment-1/);
step('an approved write GitHub refuses keeps its approval, is held back during the pause and sent when it ends');

// 5. Three refusals, then it is left as failed; another failure is the outcome.
const cmd2 = { command: 'gh pr comment 13 -R acme/api --body "second"' };
const B = (await gate.onPreToolUse(S, 'M-1', 'Bash', cmd2, DATA)).actionId!;
await gate.decide(B, 'approve');
for (let i = 0; i < 3; i++) {
  gh.clearPauseForTest();
  assert.equal((await gate.onPreToolUse(S, 'M-1', 'Bash', cmd2, DATA)).decision, 'allow');
  gate.onToolFailure(S, 'Bash', RATE);
  assert.equal(state(B).state, 'approved', `refusal ${i + 1}: kept`);
}
gh.clearPauseForTest();
assert.equal((await gate.onPreToolUse(S, 'M-1', 'Bash', cmd2, DATA)).decision, 'allow');
gate.onToolFailure(S, 'Bash', RATE);
assert.equal(state(B).state, 'executed'); assert.match(state(B).result ?? '', /^failed: .*rate limit/s);
const cmd3 = { command: 'gh pr comment 14 -R acme/api --body "third"' };
const C = (await gate.onPreToolUse(S, 'M-1', 'Bash', cmd3, DATA)).actionId!;
await gate.decide(C, 'approve');
assert.equal((await gate.onPreToolUse(S, 'M-1', 'Bash', cmd3, DATA)).decision, 'allow');
gate.onToolFailure(S, 'Bash', 'Exit code 1\nGraphQL: Could not resolve to a PullRequest with the number of 14.');
assert.equal(state(C).state, 'executed'); assert.match(state(C).result ?? '', /^failed: .*Could not resolve/s);
step('after three refusals it is left as failed; another failure is recorded as the outcome');

console.log('ghlimit: all passed');
process.exit(0);

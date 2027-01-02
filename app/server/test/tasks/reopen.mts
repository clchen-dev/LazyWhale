/*
 * A finished task that is put back to work is open again (tasks.reopen), through the hook endpoint on a throwaway data
 * folder; no model is called and nothing is sent:
 * 1. The gate still allows a plain read and holds a push from a task that already reported done.
 * 2. Your decision on that card (here a rejection) reopens the task: it shows in progress again.
 * 3. Words typed into its terminal (UserPromptSubmit) reopen a finished task; a lone slash command and a LazyWhale message
 *    do not.
 * 4. A pinned task that reported done and is talked to again leaves Closed for In progress (the 11-18 report).
 * 5. Keeping a done task awake reopens it; a dropped one cannot be kept awake.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-reopen LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/tasks/reopen.mts
 */
import assert from 'node:assert/strict';
import Fastify from 'fastify';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!process.env.LAZYWHALE_TMUX || process.env.LAZYWHALE_TMUX === 'lazywhale') throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
const { db, now } = await import('../../src/db.ts');
const sessions = await import('../../src/sessions.ts');
const gate = await import('../../src/gate.ts');
const tasks = await import('../../src/tasks.ts');

const app = Fastify();
app.post('/api/hooks/:event', async (req, reply) => {
  if (req.headers['x-ws-secret'] !== sessions.hookSecret) return reply.code(401).send({});
  return sessions.onHook((req.params as { event: string }).event, req.body as Record<string, unknown>);
});
const url = await app.listen({ port: 0, host: '127.0.0.1' });
const post = async (event: string, body: Record<string, unknown>) => {
  const r = await fetch(`${url}/api/hooks/${event}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ws-secret': sessions.hookSecret }, body: JSON.stringify(body) });
  return r.json() as Promise<{ hookSpecificOutput?: { permissionDecision: string; permissionDecisionReason: string } }>;
};

const TASK = 'M-1', SESSION = 'test-session';
db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, pinned, created_at, updated_at) VALUES (?, 1, ?, ?, ?, ?, 1, ?, ?)').run(TASK, 'LazyWhale work', 'improve LazyWhale', 'generic', 'running', now(), now());
db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(SESSION, TASK, '/tmp', 'working', 't', now(), now());
const state = () => (db.prepare('SELECT state FROM tasks WHERE id = ?').get(TASK) as { state: string }).state;
const finish = () => { assert.notEqual(tasks.reportDone(TASK, 'done for now'), false); assert.equal(state(), 'done'); };
const until = async (what: string, f: () => boolean, ms = 5000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error(`timed out: ${what}`); await new Promise((r) => setTimeout(r, 50)); } };
const settle = () => new Promise((r) => setTimeout(r, 300));
const lane = () => tasks.listTasks().find((t) => t.id === TASK)!.state;

// 1. The gate: a read passes, a push from the finished task is held.
finish();
const read = await post('PreToolUse', { session_id: SESSION, tool_name: 'Bash', tool_input: { command: 'ls -la' } });
assert.equal(read.hookSpecificOutput, undefined, 'a plain read is allowed');
const push = await post('PreToolUse', { session_id: SESSION, tool_name: 'Bash', tool_input: { command: 'git push origin HEAD:refs/heads/feature-x' } });
assert.equal(push.hookSpecificOutput?.permissionDecision, 'deny', 'a push is held');
const id = /\bas (A-\d+)/.exec(push.hookSpecificOutput!.permissionDecisionReason)?.[1];
assert.ok(id, 'held as a card');
assert.equal(state(), 'done', 'holding a card does not reopen it');

// 2. Your decision on the card reopens it.
assert.deepEqual(await gate.decide(id!, 'reject', { reason: 'not this branch' }), { ok: true });
assert.equal(state(), 'running', 'a decision on its card puts it back in progress');

// 3. Words typed into its terminal.
finish();
await post('UserPromptSubmit', { session_id: SESSION, prompt: '/model' });
await post('UserPromptSubmit', { session_id: SESSION, prompt: 'LazyWhale: action A-9 is no longer needed' });
await settle();
assert.equal(state(), 'done', 'a lone slash command or a LazyWhale message does not reopen it');
await post('UserPromptSubmit', { session_id: SESSION, prompt: 'one more thing: keep the label on the row' });
await until('reopened by typed words', () => state() === 'running');

// 4. The board: a pinned finished task is under Closed until you talk to it, then in progress (pinned, on top).
finish();
assert.equal(lane(), 'done');
await post('UserPromptSubmit', { session_id: SESSION, prompt: 'and fix the pinned row too' });
await until('back in progress', () => lane() === 'running');
assert.equal(tasks.listTasks().find((t) => t.id === TASK)!.pinned, true);
const events = db.prepare("SELECT title FROM events WHERE task = ? AND title LIKE '%reopened%'").all(TASK) as { title: string }[];
assert.ok(events.length >= 3, 'each reopening is on the timeline');

// 5. Keeping a done task awake reopens it; a dropped one cannot be kept awake.
finish();
assert.deepEqual(tasks.setResident(TASK, true), { ok: true });
assert.equal(state(), 'running', 'keep awake on a done task reopens it');
assert.equal(tasks.listTasks().find((t) => t.id === TASK)!.resident, true);
tasks.setResident(TASK, false);
db.prepare("UPDATE tasks SET state = 'dropped' WHERE id = ?").run(TASK);
assert.equal(tasks.setResident(TASK, true).ok, false, 'a dropped task cannot be kept awake');

await app.close();
console.log('reopen: all passed');
process.exit(0);

/*
 * A session that waits long for an answer (core/longWait.ts, mcpApi.ts waitForAnswer, mcpRoutes.ts), on a throwaway data
 * folder and a small server of its own; no model, no session:
 * 1. A long wait is made of requests under 300 seconds (where Node's fetch gives up), and ends at the answer.
 * 2. A request that was given up no longer waits: the answer that comes later is not handed to it.
 * 3. The answer route says what the wait brought; a question set aside ends the wait.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/sessions/longwait.mts
 */
import assert from 'node:assert/strict';
import Fastify from 'fastify';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { db, now } = await import('../../src/db.ts');
const { STEP_S, inSteps } = await import('../../src/core/longWait.ts');
const mcp = await import('../../src/mcpApi.ts');
const { hookSecret } = await import('../../src/sessions.ts');
const { mcpRoutes } = await import('../../src/mcpRoutes.ts');
const step = (s: string) => console.log(`ok  ${s}`);

// 1.
assert.ok(STEP_S < 300);
const asked: number[] = [];
const slow = async (s: number) => { asked.push(s); await new Promise((r) => setTimeout(r, s * 1000)); return asked.length; };
assert.equal(await inSteps(2, slow, (n) => n === 2, 1), 2); assert.deepEqual(asked, [1, 1]);
asked.length = 0;
assert.equal(await inSteps(0, slow, () => false, 1), 1, 'no wait: asked once'); assert.deepEqual(asked, [0]);
asked.length = 0;
await inSteps(1.8, slow, () => false, 1); assert.equal(asked.length, 2, 'over when the time is up');
step('a long wait is made of short requests');

// 2. and 3.
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES ('M-1', 1, 't', 'g', 'generic', 'running', ?, ?)").run(now(), now());
db.prepare("INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES ('s-1', 'M-1', '/tmp', 'stopped', 't', ?, ?)").run(now(), now());
const app = Fastify();
await app.register(mcpRoutes);
const at = await app.listen({ port: 0, host: '127.0.0.1' });
const post = async (path: string, b: object, signal?: AbortSignal) => (await fetch(at + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ws-secret': hookSecret }, body: JSON.stringify({ session: 's-1', task: 'M-1', ...b }), signal })).json() as Promise<{ status: string; answer: string | null }>;
const question = () => mcp.ask({ task: 'M-1', question: 'Which line?', options: [], blocking: false, source: 't' });
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

const q1 = question(), gone = new AbortController();
const given = post('/api/mcp/answer', { id: q1, waitSeconds: 60 }, gone.signal).catch(() => 'given up');
await pause(200); assert.equal(mcp.waitingFor(q1), 1);
gone.abort(); assert.equal(await given, 'given up');
await pause(200); assert.equal(mcp.waitingFor(q1), 0, 'nobody waits for it any more, so the answer goes into the session');
const waits = post('/api/mcp/answer', { id: q1, waitSeconds: 60 });
await pause(200); mcp.answerAsk(q1, 'the blue one');
assert.match((await waits).answer!, /^the blue one/);
assert.equal((await post('/api/mcp/answer', { id: q1, waitSeconds: 60 })).status, 'answered', 'answered: no wait');
step('a request that was given up does not swallow the answer');

const q2 = question(), aside = post('/api/mcp/answer', { id: q2, waitSeconds: 60 });
await pause(200); mcp.closeAsk(q2, 'ignored', 'x');
assert.equal((await aside).status, 'ignored');
step('a question set aside ends the wait');

console.log('longwait: all passed');
process.exit(0);

/*
 * A reply goes back to the message it answers, through the hook endpoint on a throwaway data folder; no model is called
 * (LAZYWHALE_CLAUDE is false, so a relayed reply is posted with the session's own words) and nothing is typed anywhere.
 * The 11-20 report: a question relayed from the LazyWhale chat reached M-25 while it was still busy with the one before.
 * Claude Code queued it and ran it as a turn of its own, but LazyWhale took the end of the earlier turn as the answer, and
 * the real answer (the plan) never reached the chat.
 * 1. Relayed from the chat while the session is mid-turn: the end of the earlier turn is not the answer; the end of the
 *    turn that carries the message is, and it is posted to the chat where the message was typed.
 * 2. Relayed while the session is idle: the next end of turn is the answer, as before.
 * 3. Your message from a card while the session is mid-turn: the result card holds the reply to it, not the earlier
 *    turn's. A relayed reply is a result card as well, read when its chat line is read.
 * 4. A message LazyWhale types in meanwhile does not lose your reply; the turn it starts goes to the timeline, on no card.
 * 5. Typed in the terminal: no card, and the earlier reply is read.
 * 6. A long reply is cut for the page and kept whole. 7. report_done: one card with its links; it outlives teardown.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-relay LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/gate/relay.mts
 */
import assert from 'node:assert/strict';
import Fastify from 'fastify';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!process.env.LAZYWHALE_TMUX || process.env.LAZYWHALE_TMUX === 'lazywhale') throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
const { db, now } = await import('../../src/db.ts');
const sessions = await import('../../src/sessions.ts');
const chat = await import('../../src/taskChat.ts');
const tasks = await import('../../src/tasks.ts');

const app = Fastify();
app.post('/api/hooks/:event', async (req, reply) => {
  if (req.headers['x-ws-secret'] !== sessions.hookSecret) return reply.code(401).send({});
  return sessions.onHook((req.params as { event: string }).event, req.body as Record<string, unknown>);
});
const url = await app.listen({ port: 0, host: '127.0.0.1' });
const post = async (event: string, body: Record<string, unknown>) => {
  await fetch(`${url}/api/hooks/${event}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ws-secret': sessions.hookSecret }, body: JSON.stringify(body) });
};

const TASK = 'M-1', SESSION = 'test-session';
db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?)').run(TASK, 'Plan', 'plan the tickets', 'generic', 'running', now(), now());
db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(SESSION, TASK, '/tmp', 'working', 't', now(), now());
const tick = () => new Promise((r) => setTimeout(r, 15));
const until = async (what: string, f: () => boolean, ms = 5000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error(`timed out: ${what}`); await new Promise((r) => setTimeout(r, 50)); } };
const posted = () => chat.listTaskChat(TASK).filter((e) => e.role === 'lazywhale' && e.detail);
const prompt = (text: string) => post('UserPromptSubmit', { session_id: SESSION, prompt: text });
const stop = (text: string) => post('Stop', { session_id: SESSION, last_assistant_message: text });
/** What the dispatcher does for a routed message: the relay, then the message typed in (sendMessage, minus tmux). */
const relay = (text: string) => { chat.setRelay(TASK, text, TASK); sessions.noteSent(SESSION, text, false); };

// 1. Mid-turn: the earlier turn ends after the relay was set, then the relayed message runs as its own turn.
await prompt('check the landed rule'); await tick();
relay('what is left? plan it');
await tick();
await stop('Rechecked: PID-181 and BUG-2007 are landed.');
await tick();
assert.equal(posted().length, 0, 'the end of the earlier turn is not the answer');
assert.ok(chat.relayOf(TASK), 'the relay waits for its own turn');
await prompt('what is left? plan it'); await tick();
await stop('The plan: 11 tickets close today.');
await until('the reply is posted', () => posted().length === 1 && !posted()[0].pending);
assert.equal(posted()[0].detail, 'The plan: 11 tickets close today.', 'the answer is the turn that carried the message');
assert.equal(chat.relayOf(TASK), undefined);

// 2. Idle: the next end of turn is the answer.
await tick();
relay('and PID-26?');
await tick();
await prompt('and PID-26?'); await tick();
await stop('PID-26: write the root cause, then reassign.');
await until('the second reply is posted', () => posted().length === 2 && !posted()[1].pending);
assert.equal(posted()[1].detail, 'PID-26: write the root cause, then reassign.');

// Both relayed replies are also result cards on the 等你 page (only the latest of a session waits), tied to their chat line.
const answers = () => tasks.buildQueue().filter((q) => q.kind === 'answer' && q.task === TASK);
const results = await import('../../src/results.ts');
await until('the relayed reply is a result card too', () => answers().length === 1 && answers()[0].body === 'PID-26: write the root cause, then reassign.');
assert.equal((db.prepare('SELECT COUNT(*) AS n FROM results WHERE chat_id IS NOT NULL').get() as { n: number }).n, 2, 'each is tied to its chat line');
assert.equal(results.seenInChat(now()), 1, 'reading the chat reads the card');
assert.equal(answers().length, 0);

// 3. Your message from a card, mid-turn.
await prompt('LazyWhale: a card is no longer needed'); await tick();
sessions.noteSent(SESSION, 'draft them', true);
await tick();
await stop('Withdrew the card.');
await tick();
assert.equal(answers().length, 0, 'no card for the earlier turn');
await prompt('draft them'); await tick();
await stop('Drafted 7 messages; they are cards now.');
await until('the reply card', () => answers().length === 1);
assert.equal(answers()[0].body, 'Drafted 7 messages; they are cards now.');
assert.match(answers()[0].id, /^result:\d+$/, 'kept in the database, not in memory');

// 4. A message LazyWhale types in while the session works on yours (an approval, an inbound message) does not lose the reply.
sessions.noteSent(SESSION, 'and the root cause?', true);
await prompt('and the root cause?'); await tick();
sessions.noteSent(SESSION, 'LazyWhale: A-12 approved, go on', false);
await stop('The root cause is a stale cache. Report: https://claude.ai/artifact/abc123 and https://github.com/acme/api/pull/42.');
await until('the reply to your question is a card', () => answers().length === 1 && /stale cache/.test(answers()[0].body ?? ''));
assert.deepEqual((answers()[0].meta!.links as { label: string; url: string }[]).map((l) => [l.label, l.url]), [['Report page', 'https://claude.ai/artifact/abc123'], ['api #42', 'https://github.com/acme/api/pull/42']], 'its links are listed, trailing dots cut');
// The turn that LazyWhale message starts is nobody's question: its last words go to the timeline, not on a card.
await prompt('LazyWhale: A-12 approved, go on'); await tick();
await stop('Pushed the branch.');
await until('the timeline has the line', () => !!db.prepare("SELECT 1 FROM events WHERE task = ? AND kind = 'reply' AND text = 'Pushed the branch.'").get(TASK));
assert.equal(answers().length, 1, 'no card for it');
assert.match(answers()[0].body ?? '', /stale cache/);

// 5. Typed in the terminal: the answer is read there, so no card; what the session said before is read.
await new Promise((r) => setTimeout(r, 40));
sessions.noteSent(SESSION, 'x', true); // an older message from a card, long answered
(await import('../../src/db.ts')).kv.set(`awaiting.${SESSION}`, null);
await prompt('show me the diff'); await tick();
assert.equal(answers().length, 1, 'words within moments of a card message count as that message');
await new Promise((r) => setTimeout(r, 30));
await prompt('show me the diff again'); await tick();
assert.equal(answers().length, 0, 'typed in the terminal: the earlier reply is read');
await stop('Here is the diff.');
await tick();
assert.equal(answers().length, 0, 'and its answer is in the terminal, on no card');

// 6. A long reply: the page gets the first lines, the whole is fetched when opened.
sessions.noteSent(SESSION, 'write it up', true);
await prompt('write it up'); await tick();
const long = 'Summary. ' + 'detail '.repeat(300);
await stop(long);
await until('the long reply', () => answers().length === 1);
assert.ok((answers()[0].body ?? '').length <= 601 && answers()[0].meta!.long === true);
assert.equal(results.fullResult(answers()[0].id), long.trim());

// 7. report_done: the conclusion is the card, with the links the session named first; the words that end the same turn
//    repeat it and get no card; the card outlives the task's cards being cleared (teardown).
sessions.noteSent(SESSION, 'finish it', true);
await prompt('finish it'); await tick();
assert.equal(tasks.reportDone(TASK, 'Fixed the cache key. See https://github.com/acme/api/pull/42', null, { links: [{ label: 'Coverage report', url: 'https://claude.ai/artifact/zzz' }] }), 'done');
await stop('All done, reported.');
await tick();
assert.equal(answers().length, 1, 'one card: the conclusion (it replaces the task\'s replies)');
assert.equal(answers()[0].meta!.done, true);
assert.match(answers()[0].title, /M-1/);
assert.deepEqual((answers()[0].meta!.links as { label: string }[]).map((l) => l.label), ['Coverage report', 'api #42']);
sessions.clearTask(TASK);
assert.equal(answers().length, 1, 'the conclusion stays to be read after teardown');
assert.ok(await sessions.resolveSessionItem(answers()[0].id), 'Seen');
assert.equal(answers().length, 0);

console.log('relay: ok');
process.exit(0);

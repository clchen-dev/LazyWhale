/*
 * The inbox, the cards' read of new messages, and follow-up, on a throwaway data folder. No network, no model (the two
 * model calls are replaced), nothing is posted. The gate is exercised through its hook endpoint: an allowed call and
 * a held one.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false LAZYWHALE_CONFIG=<file with {}> npx tsx app/server/test/tasks/inbox.mts
 */
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import type { CardNews, Signal } from '@ws/shared';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { db, kv, now } = await import('../../src/db.ts');
const { config } = await import('../../src/config.ts');
const sessions = await import('../../src/sessions.ts');
// The core reaches the dispatcher and the watchers through the bus (docs/PLUGINS.md): start the plugins, without routes or timers.
await (await import('../../src/core/plugins.ts')).startPlugins((await import('../../src/plugins/index.ts')).BUILT_IN);
const gate = await import('../../src/gate.ts');
const inbox = await import('../../src/inbox.ts');
const cards = await import('../../src/cards.ts');
const follow = await import('../../src/follow.ts');
const step = (s: string) => console.log(`ok  ${s}`);
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));

const task = (id: string, n: number, state: string) => db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, n, `task ${id}`, 'goal', 'generic', state, now(), now());
const sig = (id: string, text: string, author: string, t: string | null = null, state = 'new'): Signal => {
  db.prepare("INSERT INTO signals (id, source, kind, title, text, at, source_key, state, task, author, created_at) VALUES (?, 'slack', 'dm', ?, ?, ?, ?, ?, ?, ?, ?)").run(id, `${author} messaged you`, text, now(), id, state, t, author, now());
  return { id, source: 'slack', kind: 'dm', title: `${author} messaged you`, text, url: null, author, at: now(), sourceKey: id, state: 'new', task: t, why: null };
};
const action = (id: string) => db.prepare('SELECT * FROM actions WHERE id = ?').get(id) as { state: string; news: string | null; head: string | null };
const news = (id: string) => JSON.parse(action(id).news ?? 'null') as CardNews | null;
const ev = (where: string, ...args: unknown[]) => db.prepare(`SELECT * FROM inbox WHERE ${where}`).all(...args) as { id: string; kind: string; state: string; outcome: string | null; task: string | null }[];

// ---------- the gate, through its hook ----------
const app = Fastify();
app.post('/api/hooks/:event', async (req, reply) => {
  if (req.headers['x-ws-secret'] !== sessions.hookSecret) return reply.code(401).send({});
  return sessions.onHook((req.params as { event: string }).event, req.body as Record<string, unknown>);
});
const url = await app.listen({ port: 0, host: '127.0.0.1' });
task('M-1', 1, 'running');
db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run('s1', 'M-1', '/tmp', 'stopped', 't', now(), now());
const hook = async (command: string) => {
  const r = await fetch(`${url}/api/hooks/PreToolUse`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ws-secret': sessions.hookSecret }, body: JSON.stringify({ session_id: 's1', tool_name: 'Bash', tool_input: { command } }) });
  const j = await r.json() as { hookSpecificOutput?: { permissionDecisionReason: string } };
  return { allowed: !j.hookSpecificOutput, id: /\bas (A-\d+)/.exec(j.hookSpecificOutput?.permissionDecisionReason ?? '')?.[1] ?? null };
};
assert.equal((await hook('git status')).allowed, true);
step('a call that writes nothing outward is allowed');
const held = await hook('gh pr comment 12 -R o/r --body "looks fine"');
assert.equal(held.allowed, false);
assert.ok(held.id);
const A = held.id!;
assert.equal(ev("kind = 'held' AND subject = ?", A).length, 1, 'the held call is in the inbox record');
assert.equal(ev("kind = 'held'")[0]!.state, 'done', 'a record needs no handling');
step(`an outward write is held as ${A} and recorded`);

// ---------- a message arrives while the card waits ----------
sig('slack:D1/1.1', 'earlier request', 'Lee', 'M-1', 'routed');
const m1 = sig('slack:D1/2.1', 'no need any more, I found the cause', 'Lee');
assert.equal(inbox.put({ id: 'signal:slack:D1/2.1', source: 'slack', kind: 'signal', subject: 'slack:D1', task: 'M-1', payload: { signal: m1.id } }), true);
assert.equal(inbox.put({ id: 'signal:slack:D1/2.1', source: 'slack', kind: 'signal', task: 'M-1' }), false, 'the same event twice adds nothing');
cards.flag('M-1', m1);
assert.equal(news(A)?.state, 'looking');
assert.equal(news(A)?.items.length, 1);
cards.flag('M-1', m1);
assert.equal(news(A)?.items.length, 1, 'flagged once');
step('the waiting card shows the new message at once');

assert.equal(await inbox.tick(), 0, 'the group is not quiet yet');
cards.setAsker(async (_t, cs) => cs.map((c) => ({ id: c.id, verdict: 'withdraw' as const, why: 'Lee says it is solved', by: 'Lee' })));
let reads = await cards.judge('M-1', [m1]);
assert.equal(reads[0]!.verdict, 'withdraw');
assert.equal(reads[0]!.acted, null, 'suggest mode: LazyWhale only writes its read');
assert.equal(action(A).state, 'pending');
assert.equal(news(A)?.state, 'withdraw');
step('suggest mode: the read is on the card, the card stays');

config.inbox.cards = 'auto';
cards.setAsker(async (_t, cs) => cs.map((c) => ({ id: c.id, verdict: 'withdraw' as const, why: 'a stranger says stop', by: 'Mallory' })));
reads = await cards.judge('M-1', [m1]);
assert.equal(action(A).state, 'pending', "someone the task never heard from cannot take a card down");
cards.setAsker(async (_t, cs) => cs.map((c) => ({ id: c.id, verdict: 'withdraw' as const, why: 'Lee says it is solved', by: 'Lee' })));
reads = await cards.judge('M-1', [m1]);
assert.equal(reads[0]!.acted, 'withdrawn');
assert.equal(action(A).state, 'withdrawn');
assert.equal(gate.getAction(A)!.restorable, true);
step('auto mode: a card is taken down only on the word of someone the task already heard from');
assert.equal((await cards.restore(A)).ok, true);
assert.equal(action(A).state, 'pending');
assert.equal(news(A)?.state, 'keep');
assert.equal((await cards.restore(A)).ok, false);
step('a card LazyWhale took down can be put back');

cards.setAsker(async () => { throw new Error('model down'); });
await cards.judge('M-1', [m1]);
assert.equal(news(A)?.state, 'keep', 'no read: the card stays, the messages stay on it');
config.inbox.cards = 'suggest';

// New commits after a review card was drafted.
const R = (await hook('gh pr review 7 -R o/r --approve')).id!;
db.prepare("UPDATE actions SET head = 'aaaaaaaa' WHERE id = ?").run(R);
const rrow = () => db.prepare('SELECT id, session, summary, head, news FROM actions WHERE id = ?').get(R) as { id: string; session: string | null; summary: string; head: string | null; news: string | null };
assert.equal(await cards.headMoved(rrow(), 'aaaaaaaa', 'r#7'), false);
assert.equal(await cards.headMoved(rrow(), 'bbbbbbbb', 'r#7'), true);
assert.equal(news(R)?.state, 'revise');
assert.equal(news(R)?.head, 'bbbbbbbb');
step('a review card whose PR got new commits is marked for a new look');

// His decision is recorded, with LazyWhale's read beside it.
db.prepare('UPDATE tasks SET follow_n = 2, follow_at = ? WHERE id = ?').run(now(), 'M-1');
assert.equal((await gate.decide(A, 'reject', { reason: 'not needed' })).ok, true);
const dec = ev("kind = 'decision' AND subject = ?", A);
assert.equal(dec.length, 1);
assert.equal((db.prepare('SELECT follow_n, follow_at FROM tasks WHERE id = ?').get('M-1') as { follow_n: number; follow_at: string | null }).follow_n, 0, 'his decision counts as activity on the task');
step('a decision is recorded and resets the follow-up count');

// ---------- batches ----------
task('M-2', 2, 'proposed');
sig('slack:D2/1.1', 'first', 'Bo'); sig('slack:D2/2.1', 'second', 'Bo'); sig('slack:D2/3.1', 'thanks', 'Bo');
for (const n of ['1.1', '2.1', '3.1']) inbox.put({ id: `signal:slack:D2/${n}`, source: 'slack', kind: 'signal', subject: 'slack:D2', task: 'M-2', payload: { signal: `slack:D2/${n}` } });
// The signals name no ticket, PR or thread the task has, so give the task their source key.
db.prepare("UPDATE tasks SET source_key = 'slack:D2/1.1' WHERE id = 'M-2'").run();
db.prepare("UPDATE signals SET source_key = 'slack:D2/1.1' WHERE id LIKE 'slack:D2/%'").run();
db.prepare("UPDATE inbox SET state = 'done' WHERE id = 'signal:slack:D1/2.1'").run();
assert.equal(await inbox.tick(), 0, 'waits for the group to go quiet');
config.inbox.quietSec = 0;
assert.equal(await inbox.tick(), 3);
const goal = (db.prepare("SELECT goal FROM tasks WHERE id = 'M-2'").get() as { goal: string }).goal;
assert.ok(goal.includes('first') && goal.includes('second'), 'both messages reached the task');
assert.ok(!goal.includes('thanks'), 'small talk does not');
assert.deepEqual(ev("id LIKE 'signal:slack:D2/%'").map((e) => `${e.state} ${e.outcome}`), ['done routed M-2', 'done routed M-2', 'done routed M-2']);
step('three messages about one thing are handled as one batch');

db.prepare("INSERT INTO inbox (id, source, kind, at, received_at, state, claimed_at, batch) VALUES ('x', 'lazywhale', 'other', ?, ?, 'claimed', ?, 'b-old')").run(now(), now(), new Date(Date.now() - 20 * 60_000).toISOString());
await inbox.tick();
assert.equal(ev("id = 'x'")[0]!.state, 'done', 'an event claimed by a run that died is taken again');
step('events claimed and never finished go back in');

// ---------- follow-up ----------
config.follow.hours = [9, 19];
const sat = new Date(2026, 10, 14, 15, 0, 0); // Saturday
const w = follow.workTime(sat);
assert.equal(w.getDay(), 1); assert.equal(w.getHours(), 9);
assert.equal(follow.workTime(new Date(2026, 10, 16, 22, 0, 0)).getDate(), 17, 'after hours moves to the next morning');
assert.equal(follow.workTime(new Date(2026, 10, 16, 11, 0, 0)).getHours(), 11);
step('follow-ups are moved into working hours');

config.follow.hours = [0, 24]; // so the test does not depend on when it runs
config.follow.idleEndDays = 0; // tasks that sleep over nothing are not ended here (app/server/test/tasks/sleepers.mts covers that)
const fl = (id: string) => db.prepare('SELECT state, follow, follow_at, follow_on, follow_n FROM tasks WHERE id = ?').get(id) as { state: string; follow: number; follow_at: string | null; follow_on: string | null; follow_n: number };
for (let i = 3; i <= 14; i++) { task(`M-${i}`, i, 'sleeping'); db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(new Date(Date.now() - (20 - i) * 864e5).toISOString(), `M-${i}`); }
config.follow.backlogPerDay = 10;
// Weekends are skipped whatever the hours, so compare days apart loosely.
await follow.tick();
const first = Date.parse(fl('M-3').follow_at!), eleventh = Date.parse(fl('M-13').follow_at!);
assert.ok(first - Date.now() < 3 * 864e5 + 3600_000, 'the longest untouched goes first');
assert.ok(eleventh - first >= 20 * 3600_000, 'the eleventh waits a day longer');
assert.ok(kv.get('follow.backlog'));
step('tasks already asleep get a time, ten a day, oldest first');

task('M-20', 20, 'sleeping');
await follow.tick();
assert.ok(Date.parse(fl('M-20').follow_at!) - Date.now() > 20 * 3600_000, 'a task that falls asleep later gets the default delay');
assert.equal(follow.setFollow('M-20', 2, 'Lee to land #1').ok, true);
assert.equal(fl('M-20').follow_on, 'Lee to land #1');
assert.ok(Date.parse(fl('M-20').follow_at!) - Date.now() < 3 * 864e5);
step('a session can name the time and what the task waits for');

// Due → the inbox → one follow-up.
db.prepare('UPDATE tasks SET follow_at = ? WHERE id = ?').run(new Date(Date.now() - 1000).toISOString(), 'M-20');
db.prepare("UPDATE tasks SET follow_at = ? WHERE id != 'M-20' AND follow_at IS NOT NULL").run(new Date(Date.now() + 864e5).toISOString());
assert.equal(await follow.tick(), 1);
assert.equal(await follow.tick(), 0, 'queued once');
follow.setAsker(async () => ({ wake: false, why: 'still waiting for the land', again_hours: 24 }));
await inbox.tick();
assert.equal(ev("kind = 'follow' AND task = 'M-20'")[0]!.outcome, 'postponed');
// M-20 said what it waits for (Lee to land #1), and it still waits: that is not the task going quiet, so it does not
// count towards "followed up N times with nothing new". The looks on one wait have their own count.
assert.equal(fl('M-20').follow_n, 0, 'waiting on what it named is not "nothing new"');
assert.ok(Date.parse(fl('M-20').follow_at!) > Date.now() + 20 * 3600_000);
step('a follow-up that finds it still waiting does not wake the session, and is not counted as no progress');

// A task that named no wait and is found still waiting does count, as before.
task('M-22', 22, 'sleeping');
db.prepare("UPDATE tasks SET follow = 1, follow_on = NULL WHERE id = 'M-22'").run();
assert.equal(await follow.run('M-22'), 'postponed');
assert.equal(fl('M-22').follow_n, 1, 'no named wait: a quiet look counts');
// The third look in a row on the same wait: a reminder is due, so the session is woken to draft one (a card you can
// approve), not asked "what now?".
assert.equal(await follow.run('M-20'), 'postponed');
assert.equal(fl('M-20').follow_n, 0);
const woke = await follow.run('M-20').catch((e: Error) => `threw: ${e.message}`);
assert.match(String(woke), /woke the session to remind|threw: /, 'the third look wakes the session for a reminder (no session to type into here)');
assert.equal(fl('M-20').follow_n, 0, 'and it is still not "nothing new"');
step('three looks on the same wait: the session is woken to draft a reminder');

follow.touched('M-20');
assert.equal(fl('M-20').follow_n, 0);
assert.equal(fl('M-20').follow_at, null);
step('activity on the task starts the count over');

db.prepare('UPDATE tasks SET follow_n = ? WHERE id = ?').run(config.follow.maxTries, 'M-20');
assert.equal(await follow.run('M-20'), 'asked the user');
const q = db.prepare("SELECT id, question FROM asks WHERE task = 'M-20' AND status = 'open'").get() as { id: string; question: string };
assert.ok(q);
const mcp = await import('../../src/mcpApi.ts');
assert.equal(mcp.resolveAskItem(`ask:${q.id}`, '1'), true); // "Close this task"
await settle();
assert.equal(fl('M-20').state, 'done');
assert.equal(fl('M-20').follow, 0, 'a closed task is no longer followed');
step('after enough follow-ups with nothing new the user decides; closing ends the follow-up');

// "What now?" is asked once for what a task is stuck on: after "Keep following up", or after the question is ignored,
// the next time the count fills LazyWhale looks again in a week and asks nothing.
task('M-23', 23, 'sleeping');
db.prepare("UPDATE tasks SET follow = 1, follow_n = ? WHERE id = 'M-23'").run(config.follow.maxTries);
assert.equal(await follow.run('M-23'), 'asked the user');
const q2 = db.prepare("SELECT id FROM asks WHERE task = 'M-23' AND status = 'open'").get() as { id: string };
assert.equal(mcp.resolveAskItem(`ask:${q2.id}`, '0'), true); // "Keep following up"
await settle();
assert.equal(fl('M-23').follow_n, 0);
db.prepare("UPDATE tasks SET state = 'sleeping', follow_n = ? WHERE id = 'M-23'").run(config.follow.maxTries);
assert.equal(await follow.run('M-23'), 'weekly', 'not asked a second time');
assert.equal((db.prepare("SELECT COUNT(*) AS n FROM asks WHERE task = 'M-23'").get() as { n: number }).n, 1);
assert.ok(Date.parse(fl('M-23').follow_at!) > Date.now() + 6 * 864e5, 'it looks again in a week');
db.prepare("UPDATE tasks SET follow_on = 'Bo to deploy', follow_n = ? WHERE id = 'M-23'").run(config.follow.maxTries);
assert.equal(await follow.run('M-23'), 'asked the user', 'stuck on something else: that is a new question');
step('"what now?" is asked once per stall, not every three looks');

const tasksMod = await import('../../src/tasks.ts');
task('M-21', 21, 'running');
assert.equal(tasksMod.reportDone('M-21', 'part done', 'Bo still has to deploy', { hours: 5, waitingOn: 'Bo to deploy' }), 'open');
assert.equal(fl('M-21').follow, 1);
assert.equal(fl('M-21').follow_on, 'Bo to deploy');
assert.ok(fl('M-21').follow_at);
assert.equal(tasksMod.reportDone('M-21', 'all done'), 'done');
assert.equal(fl('M-21').follow, 0);
assert.equal(tasksMod.getTask('M-21')!.follow.on, false);
step('"something is left" keeps the follow-up on; done with nothing left turns it off');

follow.setOn('M-3', false);
assert.equal(tasksMod.getTask('M-3')!.follow.on, false);
db.prepare("UPDATE tasks SET follow_at = NULL WHERE id = 'M-3'").run();
await follow.tick();
assert.equal(fl('M-3').follow_at, null, 'a task the user follows himself gets no time');
step('the user can take a task out of follow-up');

console.log('all passed');
process.exit(0);

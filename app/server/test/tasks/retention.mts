/*
 * Retention (app/server/src/core/retention.ts) on a throwaway database:
 * 1. Old rows go by their limits: a closed task's old events, old messages, old harness runs (chat only when a limit is set); recent ones,
 *    a live task's events and messages tied to a live task stay.
 * 2. A decided action keeps its one line, class, target and decision but loses its text after 30 days; a pending one
 *    and one you edited keep everything; the earned action levels are the same before and after.
 * 3. Session launch files go when the session is gone or its task was archived (a day old; a done task keeps them), and a kickoff prompt a day
 *    after the start; a live session's files stay.
 * 4. A resident task is not renewed while its transcript is under the limit or its session is busy.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CONFIG=<file with {}> npx tsx app/server/test/tasks/retention.mts
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { db } = await import('../../src/db.ts');
const { config } = await import('../../src/config.ts');
const ret = await import('../../src/core/retention.ts');
const gate = await import('../../src/gate.ts');

const DAY = 86400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const count = (sql: string, ...a: unknown[]) => (db.prepare(sql).get(...a) as { n: number }).n;

db.transaction(() => {
  const t = db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at, resident) VALUES (?, ?, 't', 'g', 'generic', ?, ?, ?, ?)");
  t.run('M-1', 1, 'archived', ago(200), ago(120), 0);
  t.run('M-2', 2, 'running', ago(200), ago(1), 0);
  t.run('M-3', 3, 'running', ago(10), ago(1), 1);
  const e = db.prepare("INSERT INTO events (task, kind, title, at) VALUES (?, 'progress', 'x', ?)");
  e.run('M-1', ago(100)); e.run('M-1', ago(10)); e.run('M-2', ago(100));
  const s = db.prepare("INSERT INTO signals (id, source, kind, title, text, at, state, created_at, task) VALUES (?, 'slack', 'mention', 't', 'x', ?, 'handled', ?, ?)");
  s.run('s-old', ago(40), ago(40), null); s.run('s-new', ago(5), ago(5), null); s.run('s-live', ago(40), ago(40), 'M-2'); s.run('s-closed', ago(40), ago(40), 'M-1');
  db.prepare("INSERT INTO conversations (key, source, title, count, recent, first_at, last_at, updated_at) VALUES (?, 'slack', 't', 1, '[]', ?, ?, ?)").run('c-old', ago(40), ago(40), ago(40));
  db.prepare("INSERT INTO conversations (key, source, title, count, recent, first_at, last_at, updated_at) VALUES (?, 'slack', 't', 1, '[]', ?, ?, ?)").run('c-new', ago(2), ago(2), ago(2));
  const a = db.prepare(`INSERT INTO actions (id, n, task, tool, class, target, summary, payload, fingerprint, ceiling, earned, would_auto, reason, state, brief, call_payload, claims, edited_payload, created_at, decided_at)
    VALUES (?, ?, 'M-1', 'Bash', 'jira.comment', 'APP-1', 'Comment on APP-1', ?, ?, 'L2', 'L1', 0, 'held', ?, ?, ?, ?, ?, ?, ?)`);
  // Four approved in a row (one of them edited, which breaks the streak), one old pending.
  a.run('A-1', 1, 'old text', 'f1', 'executed', '{"summary":"s","points":[],"risk":"","reason":""}', 'old text', '[]', null, ago(60), ago(60));
  a.run('A-2', 2, 'edited text', 'f2', 'executed', null, 'edited text', '[]', 'my fix', ago(50), ago(50));
  a.run('A-3', 3, 'newer text', 'f3', 'executed', null, 'newer text', '[]', null, ago(40), ago(40));
  a.run('A-4', 4, 'fresh text', 'f4', 'executed', null, 'fresh text', '[]', null, ago(2), ago(2));
  a.run('A-5', 5, 'waiting text', 'f5', 'pending', null, 'waiting text', '[]', null, ago(45), null);
  const c = db.prepare("INSERT INTO dispatch (role, text, at) VALUES ('you', 'hi', ?)");
  c.run(ago(100)); c.run(ago(3));
  const h = db.prepare("INSERT INTO harness_runs (task, session, harness, at) VALUES ('M-1', 's', 'h', ?)");
  h.run(ago(200)); h.run(ago(3));
})();

// 1. and 2.
const r = ret.pruneRows();
assert.deepEqual({ events: r.events, signals: r.signals, conversations: r.conversations, chat: r.chat, harness: r.harness }, { events: 1, signals: 2, conversations: 1, chat: 0, harness: 1 });
assert.equal(count('SELECT count(*) AS n FROM dispatch'), 2, 'what was said in the main conversation is kept for good');
assert.equal(ret.pruneRows(Date.now(), { ...config.limits.retention, chatDays: 90 }).chat, 1, 'unless a limit is set');
assert.equal(count("SELECT count(*) AS n FROM events WHERE task = 'M-2'"), 1, "a live task's old events stay");
assert.deepEqual((db.prepare('SELECT id FROM signals ORDER BY id').all() as { id: string }[]).map((x) => x.id), ['s-live', 's-new'], "a live task's messages and recent ones stay");
assert.equal(r.actions, 2, 'A-1 and A-3 lose their text');
const row = (id: string) => db.prepare('SELECT * FROM actions WHERE id = ?').get(id) as Record<string, unknown>;
assert.deepEqual([row('A-1').payload, row('A-1').brief, row('A-1').summary, row('A-1').state, row('A-1').class], ['', null, 'Comment on APP-1', 'executed', 'jira.comment']);
assert.equal(row('A-2').payload, 'edited text', 'an edited one keeps everything');
assert.equal(row('A-2').edited_payload, 'my fix');
assert.equal(row('A-4').payload, 'fresh text', 'a recent one keeps its text');
assert.equal(row('A-5').payload, 'waiting text', 'a pending one keeps its text');
assert.equal(ret.pruneRows().actions, 0, 'a second pass changes nothing');

// 3.
const dir = join(config.dataDir, 'sessions');
mkdirSync(dir, { recursive: true });
const sid = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;
const ins = db.prepare("INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, '/tmp', 'idle', 't', ?, ?)");
ins.run(sid(1), 'M-1', ago(5), ago(5)); // closed task
ins.run(sid(2), 'M-2', ago(5), ago(5)); // live task
// A done task can be reopened and its session resumed with its role and agent files: they stay until it is archived.
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at, resident) VALUES ('M-4', 4, 't', 'g', 'generic', 'done', ?, ?, 0)").run(ago(200), ago(120));
ins.run(sid(6), 'M-4', ago(5), ago(5));
const old = new Date(Date.now() - 2 * DAY);
const make = (f: string, aged = true) => { const p = join(dir, f); writeFileSync(p, 'x'); if (aged) utimesSync(p, old, old); return p; };
const closedZsh = make(`${sid(1)}.zsh`), liveZsh = make(`${sid(2)}.zsh`), liveRole = make(`${sid(2)}.role`), livePrompt = make(`${sid(2)}.prompt`);
const goneRole = make(`${sid(3)}.role`), goneFresh = make(`${sid(4)}.zsh`, false), other = make('notes.txt');
const doneRole = make(`${sid(6)}.role`), doneAgent = make(`${sid(6)}.agent`), closedState = make(`${sid(1)}.state`), liveState = make(`${sid(2)}.state`);
assert.equal(ret.pruneSessionFiles(), 4);
assert.deepEqual([closedZsh, liveZsh, liveRole, livePrompt, goneRole, goneFresh, other].map(existsSync), [false, true, true, false, false, true, true]);
assert.deepEqual([doneRole, doneAgent, liveState, closedState].map(existsSync), [true, true, true, false], 'a done task keeps its launch files');

// 4.
const tasks = await import('../../src/tasks.ts');
assert.equal(await tasks.renewResidentSession('M-3', 50), false, 'no session: nothing to renew');
assert.equal(await tasks.renewResidentSession('M-2', 50), false, 'not a resident task');
const tf = join(config.dataDir, 'm3.jsonl');
writeFileSync(tf, 'x'.repeat(2048));
db.prepare("INSERT INTO sessions (id, task, cwd, state, title, transcript, created_at, updated_at) VALUES (?, 'M-3', '/tmp', 'working', 't', ?, ?, ?)").run(sid(5), tf, ago(1), ago(1));
assert.equal(await tasks.renewResidentSession('M-3', 0.001), false, 'a busy session is not renewed');
db.prepare("UPDATE sessions SET state = 'idle' WHERE id = ?").run(sid(5));
assert.equal(await tasks.renewResidentSession('M-3', 50), false, 'under the limit: not renewed');

// 5. When it runs: once a night after 03:00, and at start when a night was missed (then back at night).
const at = (d: string, h: number, m = 0) => { const x = new Date(`2026-11-${d}T00:00:00`); x.setHours(h, m); return x; };
assert.equal(ret.retentionDue(null, at('19', 14)), true, 'never ran: due');
assert.equal(ret.retentionDue(at('19', 3, 10).toISOString(), at('19', 14)), false, 'ran last night: not due in the afternoon');
assert.equal(ret.retentionDue(at('19', 3, 10).toISOString(), at('20', 2, 50)), false, 'not before 03:00');
assert.equal(ret.retentionDue(at('19', 3, 10).toISOString(), at('20', 3, 5)), true, 'due after 03:00 the next night');
assert.equal(ret.retentionDue(at('18', 3, 10).toISOString(), at('19', 14)), true, 'missed a night: due at start, any hour');
assert.equal(ret.retentionDue(at('19', 14, 5).toISOString(), at('20', 3, 5)), true, 'and the night after, back at 03:00');

console.log('retention: all passed');
process.exit(0);

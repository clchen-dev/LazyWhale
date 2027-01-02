/*
 * Settings → Conversations (app/server/src/core/history.ts), on a throwaway data folder and transcripts folder:
 * 1. The list: a task once with all its conversations, one without a task, and the main chat by day; the latest first.
 * 2. One is read from its end, piece by piece, across a /clear, with nothing missing, twice or out of order.
 * 3. A line longer than what is read at once does not stop it, and other agents' conversations read the same way.
 * 4. A day of the main chat; an id that is not there; the task's page gone. Nothing kept is changed by reading.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx app/server/test/tasks/history.mts   (sets its own LAZYWHALE_CLAUDE_PROJECTS)
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'lazywhale-history-')));
process.env.LAZYWHALE_CLAUDE_PROJECTS = join(tmp, 'projects');
const dir = join(tmp, 'projects', '-t'); mkdirSync(dir, { recursive: true });
const { db } = await import('../../src/db.ts');
const { config } = await import('../../src/config.ts');
const k = await import('../../src/core/conversations.ts');
const { pastTalk, pastTalks } = await import('../../src/core/history.ts');
const step = (t: string) => console.log(`ok  ${t}`);

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const line = (role: string, text: string, at: string) => `${JSON.stringify({ type: role, timestamp: at, message: { role, content: text } })}\n`;
const task = (n: number, at: string) => db.prepare("INSERT INTO tasks (id, n, title, goal, summary, template, state, created_at, updated_at) VALUES (?, ?, ?, 'g', NULL, 'generic', 'running', ?, ?)").run(`M-${n}`, n, `Task ${n}`, at, at);
const session = (n: number, t: string, transcript: string | null, at: string, executor = 'claude') => db.prepare("INSERT INTO sessions (id, task, cwd, state, title, transcript, executor, created_at, updated_at) VALUES (?, ?, '/t', 'idle', 's', ?, ?, ?, ?)").run(uuid(n), t, transcript, executor, at, at);
const said = (ms: { role: string; text: string }[]) => ms.filter((m) => m.role === 'user' || m.role === 'assistant').map((m) => m.text);
/** All of one, from its end to its start, and how many pieces it took. */
async function whole(id: string, count: number, room?: number) {
  let cursor: string | null = null, pieces = 0, all: { role: string; text: string; sessionId: string }[] = [];
  do {
    const p = (await pastTalk(id, cursor, count, room))!;
    assert.notEqual(p.earlier, cursor === null ? undefined : cursor, 'each piece gets further');
    all = [...p.messages, ...all]; cursor = p.earlier;
    assert.ok(++pieces < 500, 'it ends');
  } while (cursor);
  return { all, pieces };
}

try {
  const day = (n: number, h = 12) => `2027-01-0${n}T${h}:00:00.000Z`;
  const first = Array.from({ length: 150 }, (_, i) => `一 first ${i}`), second = Array.from({ length: 40 }, (_, i) => `second ${i}`);
  const a = join(dir, `${uuid(1)}.jsonl`), b = join(dir, `${uuid(2)}.jsonl`), c = join(dir, `${uuid(3)}.jsonl`);
  const talk = (texts: string[], at: string) => texts.map((t, i) => line(i % 2 ? 'assistant' : 'user', t, at)).join('');
  writeFileSync(a, talk(first, day(1))); writeFileSync(b, talk(second, day(2)));
  // Two lines far longer than the first look (2 MB), between short ones.
  writeFileSync(c, line('user', 'before', day(3)) + line('assistant', 'x'.repeat(5 * 2 ** 20), day(3)) + line('user', 'between', day(3)) + line('assistant', 'y'.repeat(3 * 2 ** 20), day(3)) + line('user', 'after', day(3)));
  task(1, day(1)); task(3, day(3)); task(4, day(4));
  session(1, 'M-1', a, day(1)); session(2, 'M-1', b, day(2)); session(3, 'M-3', c, day(3)); session(4, 'M-4', null, day(4), 'other');
  const others = Array.from({ length: 25 }, (_, i) => `other ${i}`);
  others.forEach((t, i) => db.prepare('INSERT INTO session_messages (session, seq, role, text, at) VALUES (?, ?, ?, ?, ?)').run(uuid(4), i, i % 2 ? 'assistant' : 'user', t, day(4)));
  k.keepAll();
  // Its order is by when each was held, whatever the clock said when it was copied.
  db.prepare('UPDATE kept_conversations SET first_at = ?, last_at = ? WHERE source = ?').run(day(1), day(1), a);
  db.prepare('UPDATE kept_conversations SET first_at = ?, last_at = ? WHERE source = ?').run(day(2), day(2), b);
  db.prepare('UPDATE kept_conversations SET first_at = ?, last_at = ? WHERE source = ?').run(day(3), day(3), c);
  db.prepare("UPDATE kept_conversations SET first_at = ?, last_at = ? WHERE task = 'M-4'").run(day(4), day(4));
  const say = (role: string, text: string, at: string, pending = 0) => db.prepare('INSERT INTO dispatch (role, text, at, pending) VALUES (?, ?, ?, ?)').run(role, text, at, pending);
  say('you', 'main one', day(5)); say('lazywhale', 'main two', day(5)); say('lazywhale', 'half an ans', day(5), 1); say('you', 'main later', day(7));
  const files = () => (db.prepare('SELECT n FROM kept_conversations ORDER BY n').all() as { n: number }[]).map((r) => createHash('sha1').update(readFileSync(join(config.dataDir, 'conversations', String(r.n).padStart(6, '0'), 'conversation.jsonl'))).digest('hex'));
  const table = () => JSON.stringify(db.prepare('SELECT * FROM kept_conversations ORDER BY n').all());
  const was = [files(), table()];

  // 1.
  const list = pastTalks();
  assert.deepEqual(list.map((t) => [t.id, t.kind, t.parts]), [['2027-01-07', 'main', 1], ['2027-01-05', 'main', 1], ['M-4', 'task', 1], ['M-3', 'task', 1], ['M-1', 'task', 2]]);
  const one = list.at(-1)!;
  assert.deepEqual([one.title, one.known, one.firstAt, one.lastAt], ['Task 1', true, day(1), day(2)]);
  assert.equal(one.bytes, readFileSync(a).length + readFileSync(b).length);
  assert.equal(list[1]!.messages, 2, 'without the answer still being written');
  step('1. every conversation once, the latest first');

  // 2.
  const end = (await pastTalk('M-1', null, 10))!;
  assert.deepEqual(said(end.messages), second.slice(-10));
  const across = (await pastTalk('M-1', null, 60))!;
  assert.deepEqual(said(across.messages), [...first.slice(-20), ...second]);
  assert.equal(new Set(across.messages.map((m) => m.sessionId)).size, 2, 'which of its conversations each is in');
  for (const count of [7, 40, 60, 1000]) assert.deepEqual(said((await whole('M-1', count)).all), [...first, ...second], `${count} at a time`);
  step('2. from its end to its start, across a /clear');

  // 3.
  const wide = ['before', 'x'.repeat(5 * 2 ** 20), 'between', 'y'.repeat(3 * 2 ** 20), 'after'];
  const got = said((await whole('M-3', 60)).all);
  assert.deepEqual(got.map((t) => t.slice(0, 10)), wide.map((t) => t.slice(0, 10)));
  assert.deepEqual(said((await whole('M-3', 1)).all).length, 5);
  assert.deepEqual(said((await whole('M-3', 60, 1)).all).length, 5, 'also a piece at a time, with little room');
  for (const count of [4, 60]) assert.deepEqual(said((await whole('M-4', count)).all), others);
  step('3. very long lines, and other agents');

  // 4.
  const main = (await pastTalk('2027-01-05'))!;
  assert.deepEqual(main.entries!.map((e) => [e.role, e.text]), [['you', 'main one'], ['lazywhale', 'main two']]);
  assert.equal(main.earlier, null);
  for (const none of ['M-99', '2020-01-01', 'k99', '../M-1', '']) assert.equal(await pastTalk(none), null);
  assert.deepEqual(said((await pastTalk('M-1', 'nonsense', 3))!.messages), second.slice(-3), 'a cursor that makes no sense starts at the end');
  assert.deepEqual((await pastTalk('M-1', '999:5', 3))!.messages, []);
  db.prepare('UPDATE kept_conversations SET task = NULL WHERE source = ?').run(c);
  db.prepare("DELETE FROM tasks WHERE id = 'M-4'").run();
  const n = (db.prepare('SELECT n FROM kept_conversations WHERE source = ?').get(c) as { n: number }).n;
  assert.deepEqual(pastTalks().filter((t) => !t.known && t.kind === 'task').map((t) => t.id), ['M-4', `k${n}`]);
  assert.equal(said((await pastTalk(`k${n}`))!.messages).length, 5);
  db.prepare("UPDATE kept_conversations SET task = 'M-3' WHERE source = ?").run(c);
  assert.deepEqual([files(), table()], was, 'reading changes nothing');
  step('4. the main chat by day, what is not there, and nothing changed');
  console.log('history: all passed');
} finally { rmSync(tmp, { recursive: true, force: true }); }
process.exit(0);

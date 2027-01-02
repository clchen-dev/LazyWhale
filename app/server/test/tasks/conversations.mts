/*
 * Every conversation is kept for good (app/server/src/core/conversations.ts), on a throwaway data folder and transcripts folder:
 * 1. Each gets its own number that counts up and is never used twice, a private folder, the task's title, goal and result.
 * 2. It follows the transcript as it grows, with sub-agents and tool results; one that became shorter is kept beside the earlier copy.
 * 3. After a /clear the earlier conversation and the new one are both kept.
 * 4. The original is deleted only when all of it is in the kept copy; nothing is when the copy cannot be made.
 * 5. With the original gone the page still shows it, and it is put back for the session to go on with.
 * 6. The nightly clean-up, years later, deletes neither a conversation nor a line of the main one.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx app/server/test/tasks/conversations.mts   (sets its own LAZYWHALE_CLAUDE_PROJECTS)
 */
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'lazywhale-keep-')));
process.env.LAZYWHALE_CLAUDE_PROJECTS = join(tmp, 'projects');
const dir = join(tmp, 'projects', '-t'); mkdirSync(dir, { recursive: true });
const { db, now } = await import('../../src/db.ts');
const { config } = await import('../../src/config.ts');
const k = await import('../../src/core/conversations.ts');
const ledger = await import('../../src/ledger.ts');
const sessions = await import('../../src/sessions.ts');
const { runRetention } = await import('../../src/core/retention.ts');
const step = (t: string) => console.log(`ok  ${t}`);

const root = join(config.dataDir, 'conversations');
const file = (n: number, f = 'conversation.jsonl') => join(root, String(n).padStart(6, '0'), f);
const said = (role: string, text: string) => `${JSON.stringify({ type: role, timestamp: '2027-01-01T00:00:00Z', message: { role, content: text } })}\n`;
const task = (n: number) => db.prepare("INSERT INTO tasks (id, n, title, goal, summary, template, state, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, 'generic', 'running', ?, ?)").run(`M-${n}`, n, `Task ${n}`, `Goal ${n}`, now(), now());
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const session = (n: number, t: string, transcript: string | null, executor = 'claude') => db.prepare("INSERT INTO sessions (id, task, cwd, state, title, transcript, executor, created_at, updated_at) VALUES (?, ?, '/t', 'idle', 's', ?, ?, ?, ?)").run(uuid(n), t, transcript, executor, now(), now());
const rows = () => db.prepare('SELECT n, task, title, intro, summary, bytes, source FROM kept_conversations ORDER BY n').all() as { n: number; task: string; title: string; intro: string; summary: string; bytes: number; source: string }[];

try {
  // 1.
  const a = join(dir, `${uuid(1)}.jsonl`), b = join(dir, `${uuid(2)}.jsonl`);
  task(1); task(2); task(3);
  session(1, 'M-1', a); session(2, 'M-2', b);
  assert.equal(k.keepAll(), 0);
  assert.equal(rows().length, 0, 'nothing said yet: no number is used');
  writeFileSync(a, said('user', 'hello')); writeFileSync(b, said('user', 'second'));
  k.keepAll();
  assert.deepEqual(rows().map((r) => [r.n, r.task, r.title, r.intro]), [[1, 'M-1', 'Task 1', 'Goal 1'], [2, 'M-2', 'Task 2', 'Goal 2']]);
  assert.equal(statSync(root).mode & 0o777, 0o700);
  assert.equal(statSync(file(1)).mode & 0o777, 0o600);
  db.prepare("UPDATE tasks SET summary = 'All good' WHERE id = 'M-1'").run();
  k.keepAll();
  const about = JSON.parse(readFileSync(file(1, 'about.json'), 'utf8'));
  assert.deepEqual([about.number, about.title, about.about, about.result], [1, 'Task 1', 'Goal 1', 'All good']);
  assert.equal(statSync(file(1, 'about.json')).mode & 0o777, 0o600);
  db.prepare('DELETE FROM kept_conversations WHERE n = 2').run();
  k.keepAll();
  assert.deepEqual(rows().map((r) => r.n), [1, 3], 'a number is never used again');
  step('1. numbered, private, with what it was about');

  // 2.
  mkdirSync(join(dir, uuid(1), 'subagents'), { recursive: true });
  writeFileSync(join(dir, uuid(1), 'subagents', 'agent-1.jsonl'), 'sub\n');
  appendFileSync(a, said('assistant', 'hi there'));
  k.keepSession(uuid(1));
  assert.deepEqual(readFileSync(file(1)), readFileSync(a));
  assert.equal(readFileSync(file(1, 'files/subagents/agent-1.jsonl'), 'utf8'), 'sub\n');
  assert.equal(rows()[0]!.bytes, statSync(a).size);
  const long = readFileSync(b, 'utf8') + said('assistant', 'long answer');
  writeFileSync(b, long); k.keepAll();
  writeFileSync(b, said('user', 'rewritten')); k.keepAll();
  assert.equal(readFileSync(file(3, 'conversation.1.jsonl'), 'utf8'), long, 'the longer earlier copy stays');
  assert.deepEqual(readFileSync(file(3)), readFileSync(b));
  assert.ok(!readdirSync(join(root, '000001')).some((f) => f.endsWith('.part')));
  step('2. follows as it grows, never overwrites with less');

  // 3.
  const c = join(dir, `${uuid(9)}.jsonl`);
  appendFileSync(a, said('user', 'last words before clear'));
  writeFileSync(c, said('user', 'after clear'));
  await sessions.onHook('UserPromptSubmit', { session_id: uuid(1), transcript_path: c, cwd: '/t', prompt: '/clear' });
  k.keepAll();
  assert.match(readFileSync(file(1), 'utf8'), /last words before clear/);
  assert.deepEqual(rows().filter((r) => r.task === 'M-1').map((r) => r.source), [a, c]);
  assert.equal(k.keptFor('M-1')!.count, 2);
  step('3. both sides of a /clear');

  // 4.
  const due = (t: string, f: string) => { ledger.hold(t, 'transcript', f, null, new Date(Date.now() - 1000).toISOString()); };
  appendFileSync(c, said('assistant', 'not copied yet'));
  due('M-1', c);
  const blocked = join(root, '000004', 'conversation.jsonl.part'); // the copy's way is blocked: a folder is there
  mkdirSync(blocked); writeFileSync(join(blocked, 'x'), '');
  await ledger.releaseDue();
  assert.ok(existsSync(c), 'not copied, so not deleted');
  assert.equal(ledger.resourcesFor('M-1').at(-1)!.state, 'held', 'and tried again later');
  rmSync(blocked, { recursive: true });
  await ledger.releaseDue();
  assert.ok(!existsSync(c));
  assert.match(readFileSync(file(4), 'utf8'), /not copied yet/);
  // One no session names any more is kept as well.
  const d = join(dir, `${uuid(20)}.jsonl`); writeFileSync(d, said('user', 'nobody knows me')); due('M-3', d);
  await ledger.releaseDue();
  assert.ok(!existsSync(d));
  assert.match(readFileSync(file(rows().at(-1)!.n), 'utf8'), /nobody knows me/);
  step('4. the original goes only after the copy is whole');

  // 5.
  assert.deepEqual(sessions.readMessages(uuid(1)).map((m) => m.text), ['after clear', 'not copied yet']);
  assert.equal(k.restoreTranscript(c), true);
  assert.deepEqual(readFileSync(c), readFileSync(file(4)));
  appendFileSync(c, said('user', 'and on')); k.keepAll();
  assert.match(readFileSync(file(4), 'utf8'), /and on/);
  assert.equal(k.restoreTranscript(join(dir, 'never.jsonl')), false);
  rmSync(a); rmSync(join(dir, uuid(1)), { recursive: true });
  assert.ok(k.restoreTranscript(a) && existsSync(join(dir, uuid(1), 'subagents', 'agent-1.jsonl')), 'with its sub-agents');
  step('5. read and put back from the kept copy');

  // 6.
  session(3, 'M-3', null, 'other');
  db.prepare("INSERT INTO session_messages (session, seq, role, text, at) VALUES (?, 0, 'user', 'to another agent', ?)").run(uuid(3), now());
  db.prepare("INSERT INTO dispatch (role, text, at) VALUES ('you', 'an old line', ?)").run(now());
  k.keepAll();
  const other = rows().at(-1)!;
  assert.match(readFileSync(file(other.n), 'utf8'), /to another agent/);
  db.prepare("UPDATE tasks SET state = 'archived'").run();
  const before = rows();
  await runRetention(Date.now() + 4000 * 86400_000);
  assert.deepEqual(rows(), before);
  for (const r of before) assert.ok(existsSync(file(r.n)));
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM session_messages').get() as { n: number }).n, 1);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM dispatch').get() as { n: number }).n, 1);
  step('6. years later all of it is there');
  console.log('conversations: all passed');
} finally { rmSync(tmp, { recursive: true, force: true }); }
process.exit(0);

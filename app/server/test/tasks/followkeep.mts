/*
 * Which tasks stay open after their session's part is done (follow.ts keepOf), on a throwaway data folder:
 * 1. A review task that reports done with something left ends there; a generic one stays open.
 * 2. The "Follow up" box (setKeep) keeps a review task open, and lets a generic one end.
 * 3. follow_up from a task that is not kept ends it (endsHere), unless a card of it still waits.
 * 4. Build output: the target/ next to a pom.xml of a task idle long enough is deleted; one without a pom.xml, one in
 *    a task whose session was active lately, and the source stay.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-followkeep LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/tasks/followkeep.mts
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!process.env.LAZYWHALE_TMUX || process.env.LAZYWHALE_TMUX === 'lazywhale') throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
const { db, now } = await import('../../src/db.ts');
const tasks = await import('../../src/tasks.ts');
const follow = await import('../../src/follow.ts');
const { sweepBuilds } = await import('../../src/buildSweep.ts');

let n = 0;
const make = (template: string, workdir: string | null = null) => {
  const id = `M-${++n}`;
  db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, workdir, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, n, 't', 'g', template, 'running', workdir, now(), now());
  return id;
};
const state = (id: string) => (db.prepare('SELECT state FROM tasks WHERE id = ?').get(id) as { state: string }).state;
const keep = (id: string) => tasks.getTask(id)!.follow.keep;

// 1. Defaults by kind.
const review = make('pr-review'), generic = make('generic'), reply = make('reply');
assert.equal(keep(review), false); assert.equal(keep(reply), false); assert.equal(keep(generic), true);
assert.equal(tasks.reportDone(review, 'review posted', 'the author addresses two comments'), 'done');
assert.equal(state(review), 'done', 'a review ends when only the author is left');
const last = db.prepare("SELECT title, text FROM events WHERE task = ? ORDER BY id DESC LIMIT 1").get(review) as { title: string; text: string };
assert.match(last.text, /the author addresses two comments/, 'what was left stays on record');
assert.equal(tasks.reportDone(generic, 'PR open', 'reviewer approves'), 'open');
assert.equal(state(generic), 'running');

// 2. The user's choice wins over the default.
const kept = make('pr-review');
assert.equal(follow.setKeep(kept, true), true);
assert.equal(keep(kept), true);
assert.equal(tasks.reportDone(kept, 'review posted', 'the author addresses two comments'), 'open', 'a ticked review stays open');
assert.equal(follow.setKeep(generic, false), true);
assert.equal(tasks.reportDone(generic, 'PR open', 'reviewer approves'), 'done', 'an unticked task ends');
assert.equal(follow.setKeep(generic, true), false, 'a closed task has no box');
assert.equal(tasks.reportDone(make('pr-review'), 'approved, nothing left'), 'done');

// 3. follow_up from a task that is not kept.
const r2 = make('pr-review');
assert.equal(await follow.endsHere(r2), true);
db.prepare("INSERT INTO actions (id, n, task, tool, class, target, summary, payload, fingerprint, ceiling, earned, would_auto, reason, state, created_at) VALUES ('A-1', 1, ?, 'Bash', 'code.review', 'x', 's', 'p', 'f', 'L1', 'L1', 0, 'r', 'pending', ?)").run(r2, now());
assert.equal(await follow.endsHere(r2), false, 'a card of it still waits on the user');
assert.equal(await follow.endsHere(kept), false);

// 4. Build output.
const old = new Date(Date.now() - 30 * 3600_000).toISOString();
const dir = (idle: boolean) => {
  const w = mkdtempSync(join(tmpdir(), 'lazywhale-build-'));
  mkdirSync(join(w, 'repo/mod/target/classes'), { recursive: true });
  writeFileSync(join(w, 'repo/mod/pom.xml'), '<project/>');
  writeFileSync(join(w, 'repo/mod/target/classes/A.class'), 'x');
  mkdirSync(join(w, 'repo/mod/src'), { recursive: true });
  writeFileSync(join(w, 'repo/mod/src/A.java'), 'class A {}');
  mkdirSync(join(w, 'notes/target'), { recursive: true });
  writeFileSync(join(w, 'notes/target/keep.txt'), 'x');
  const id = make('own-fix', w);
  db.prepare("UPDATE tasks SET state = 'sleeping' WHERE id = ?").run(id);
  db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(`s-${id}`, id, w, 'idle', 't', old, idle ? old : now());
  return { id, w };
};
const idle = dir(true), fresh = dir(false);
const freed = await sweepBuilds();
assert.deepEqual(freed.map((f) => f.task), [idle.id]);
assert.equal(existsSync(join(idle.w, 'repo/mod/target')), false, 'the Maven target of an idle task goes');
assert.equal(existsSync(join(idle.w, 'repo/mod/src/A.java')), true, 'the source stays');
assert.equal(existsSync(join(idle.w, 'notes/target/keep.txt')), true, 'a target with no pom.xml beside it stays');
assert.equal(existsSync(join(fresh.w, 'repo/mod/target/classes/A.class')), true, 'a task whose session was active lately keeps its build');
assert.deepEqual(await sweepBuilds(), [], 'a second pass finds nothing');

console.log('followkeep: ok');
process.exit(0);

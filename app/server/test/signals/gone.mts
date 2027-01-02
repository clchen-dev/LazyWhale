/*
 * A Slack message its sender deleted: seen missing twice inside the span the search covers, its signal leaves the
 * page and a suggested task made only from it is dropped. A thread reply is never judged: it is in neither search.
 * Throwaway data folder, no network.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CONFIG=<file with {}> npx tsx app/server/test/signals/gone.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { db, now } = await import('../../src/db.ts');
const { markGone } = await import('../../src/plugins/watchers/watchers.ts');

const sec = Date.now() / 1000;
const ts = (hoursAgo: number) => `${Math.floor(sec - hoursAgo * 3600)}.000100`;
const task = (id: string, n: number, state: string) => db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, n, id, 'g', 'generic', state, now(), now());
const signal = (key: string, state: string, t: string | null) => db.prepare("INSERT INTO signals (id, source, kind, title, text, at, source_key, state, task, created_at) VALUES (?, 'slack', 'dm', 'x', 'y', ?, ?, ?, ?, ?)").run(`slack:${key}`, now(), `slack:${key}`, state, t, now());
const stateOf = (key: string) => (db.prepare('SELECT state FROM signals WHERE id = ?').get(`slack:${key}`) as { state: string }).state;
const taskState = (id: string) => (db.prepare('SELECT state FROM tasks WHERE id = ?').get(id) as { state: string }).state;

task('M-1', 1, 'proposed'); task('M-2', 2, 'proposed'); task('M-3', 3, 'running');
const deleted = `D0AAAAAAA/${ts(3)}`, kept = `D0AAAAAAA/${ts(2)}`, old = `D0BBBBBBB/${ts(20)}`, running = `D0CCCCCCC/${ts(1)}`;
signal(deleted, 'task', 'M-1'); signal(kept, 'note', null); signal(old, 'task', 'M-2'); signal(running, 'routed', 'M-3');
// A reply in a followed channel thread, no @mention: the mention and DM searches never list it.
const reply = `C0TEAM0000/${ts(1)}`;
db.prepare("INSERT INTO signals (id, source, kind, title, text, at, source_key, state, created_at) VALUES (?, 'slack', 'reply', 'x', 'y', ?, ?, 'note', ?)").run(`slack:${reply}`, now(), `slack:C0TEAM0000/${ts(5)}`, now());
const present = { keys: new Set([kept]), dmFrom: sec - 10 * 3600, mentionFrom: sec - 10 * 3600 };

markGone(present);
assert.equal(stateOf(deleted), 'task', 'one miss is not enough');
assert.equal(taskState('M-1'), 'proposed');

// It shows up again: the count starts over.
markGone({ ...present, keys: new Set([kept, deleted, running]) });
markGone(present);
assert.equal(stateOf(deleted), 'task');

markGone(present);
assert.equal(stateOf(deleted), 'handled', 'missing twice in a row: gone');
assert.equal(taskState('M-1'), 'dropped', 'its suggested task is dropped');
assert.equal(stateOf(kept), 'note', 'a message still in Slack stays');
assert.equal(stateOf(old), 'task', 'older than the span the search covers: not judged');
assert.equal(taskState('M-2'), 'proposed');
assert.equal(stateOf(running), 'handled');
assert.equal(stateOf(reply), 'note', 'a thread reply missing from the searches is not taken for deleted');
assert.equal(taskState('M-3'), 'running', 'a task under way is not dropped');
assert.equal((db.prepare("SELECT COUNT(*) AS c FROM events WHERE task = 'M-3' AND kind = 'note'").get() as { c: number }).c, 1, 'it gets a line on its timeline');
console.log('all passed');
process.exit(0);

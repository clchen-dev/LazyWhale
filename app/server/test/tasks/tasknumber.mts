/*
 * A task by its number (docs/TASK-NUMBER.md), on a throwaway data folder:
 * 1. Every way of writing it (5, 任务 5, 任务5, Task-5, task 5, task/5, M-5) names the task; other text with a digit does not.
 * 2. The search puts that task first, a cleaned-up one too, before the tasks that only have the number in their text.
 * 3. A word that is in very many rows hides no task.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false LAZYWHALE_CONFIG=<file with {"signals":{"notify":false}}> \
 *     npx tsx app/server/test/tasks/tasknumber.mts
 */
import assert from 'node:assert/strict';
import { taskOfWords } from '../../../shared/src/index.ts';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const WAYS = (n: number) => [`${n}`, `任务 ${n}`, `任务${n}`, `task ${n}`, `Task ${n}`, `Task-${n}`, `task-${n}`, `task/${n}`, `Task${n}`, `M-${n}`, `m${n}`, ` ${n} `];
for (const w of WAYS(5)) assert.equal(taskOfWords(w), 'M-5', w);
for (const w of ['', '任务', 'PR 5', '5 个', '#5', 'A-5', 'DEV-5', '5.1', 'Task-', 'subtask-5', '任务 5 继续']) assert.equal(taskOfWords(w), null, w);

const { db } = await import('../../src/db.ts');
const { search } = await import('../../src/search.ts');
const add = (n: number, title: string, state: string, at: string) => db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
  .run(`M-${n}`, n, title, 'g', 'generic', state, at, at);
add(5, 'Old one', 'archived', '2026-01-01T00:00:00.000Z');
add(12, 'Cleaned up', 'archived', '2026-01-01T00:00:00.000Z');
add(40, 'Look at PR 12', 'running', '2026-02-01T00:00:00.000Z');
add(51, 'Another', 'running', '2026-02-02T00:00:00.000Z');
for (const w of WAYS(5)) assert.equal(search(w)[0]?.id, 'M-5', w);
for (const w of WAYS(12)) assert.deepEqual(search(w).map((h) => h.id), ['M-12', 'M-40'], w);
assert.deepEqual(search('99'), [], 'a number no task has');
assert.deepEqual(search('Another').map((h) => h.id), ['M-51'], 'words search as before');
db.exec('BEGIN');
for (let n = 2000; n < 2700; n++) add(n, `common word ${n}`, 'done', '2026-11-01T00:00:00Z');
add(2700, 'common word and zebra', 'done', '2026-11-02T00:00:00Z');
db.exec('COMMIT');
assert.deepEqual(search('common zebra').map((h) => h.id), ['M-2700']);
assert.deepEqual(search('zebra common').map((h) => h.id), ['M-2700']);
assert.equal(search('common word').length, 30);

console.log('ok  tasks by their number');

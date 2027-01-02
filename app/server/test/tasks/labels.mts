/*
 * `system:` (once `lazywhale:`) is reserved for LazyWhale's labels (computed on the page from the task's fields, never stored): a task's own
 * tags never keep one, whether they come from the tag editor or from a template's tags.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/tasks/labels.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { db, now } = await import('../../src/db.ts');
const tasks = await import('../../src/tasks.ts');

// 1. Normalizing: system:<anything> (and the older lazywhale:<anything>) is dropped, in any case and spacing; the rest is kept as before.
assert.deepEqual(tasks.normTags(['review', 'system:keep-awake', ' System:Keep-Awake ', 'moss:keep-awake', 'systems', 'Code Review', 'mossy']), ['review', 'systems', 'code-review', 'mossy']);

// 2. Through the tag editor (POST /api/tasks/:id/tags calls setTags): the stored tags have no system: label.
db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?)').run('M-1', 't', 'g', 'generic', 'proposed', now(), now());
assert.equal(tasks.setTags('M-1', ['review', 'system:keep-awake', 'moss:keep-awake']), true);
const stored = JSON.parse((db.prepare('SELECT tags FROM tasks WHERE id = ?').get('M-1') as { tags: string }).tags) as string[];
assert.deepEqual(stored, ['review'], 'a typed system: tag is not stored');

console.log('labels: all passed');
process.exit(0);

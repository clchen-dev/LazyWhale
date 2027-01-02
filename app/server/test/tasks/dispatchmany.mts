/*
 * One message to LazyWhale that asks for several tasks (dispatcher.newTasks): what the decision's first task and its
 * `more` list turn into. No model, no session: only the plan.
 * 1. One task: as before, the whole message is searched for a PR link, a Jira key comes only from the link.
 * 2. Several: one task per item, each with its own source key; an item repeated in the list is opened once; an
 *    empty item is left out; a missing kind or priority is taken from the first; at most eight.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) npx tsx app/server/test/tasks/dispatchmany.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!process.env.LAZYWHALE_MEMORY) throw new Error('run with LAZYWHALE_MEMORY set to a temp folder');

const { newTasks } = await import('../../src/plugins/dispatcher/dispatcher.ts');
const J = (k: string) => `https://example.atlassian.net/browse/${k}`;

// 1. one task
const text = `review https://github.com/acme/app/pull/12 please`;
assert.deepEqual(newTasks({ title: ' Review the cache PR ', goal: '', template: 'pr-review' }, text),
  [{ title: 'Review the cache PR', goal: text, template: 'pr-review', priority: undefined, sourceUrl: null, sourceKey: 'gh:app#12' }]);
assert.equal(newTasks({ title: 'T', goal: 'G', sourceUrl: J('OPS-1'), more: [] }, 'x')[0]!.sourceKey, 'jira:OPS-1');

// 2. several
const four = newTasks({
  title: 'First', goal: 'Look at OPS-1', template: 'generic', priority: 'now', sourceUrl: J('OPS-1'),
  more: [
    { title: 'Second', goal: 'Look at OPS-2', sourceUrl: J('OPS-2') },
    { title: 'Again', goal: 'Look at OPS-1 again', sourceUrl: J('OPS-1') },
    { title: '', goal: '  ' },
    { title: 'Third', goal: 'A thing with no link', template: 'pr-review', priority: 'week' },
    { title: 'Fourth', goal: '', sourceUrl: J('OPS-4') },
  ],
}, `${J('OPS-1')} ${J('OPS-2')} https://github.com/acme/app/pull/12 a task for each`);
assert.deepEqual(four.map((t) => [t.title, t.sourceKey, t.template, t.priority]), [
  ['First', 'jira:OPS-1', 'generic', 'now'],
  ['Second', 'jira:OPS-2', 'generic', 'now'],
  ['Third', null, 'pr-review', 'week'],
  ['Fourth', 'jira:OPS-4', 'generic', 'now'],
]);
assert.equal(four[3]!.goal, 'Fourth', 'an item with only a title has it as its goal');
assert.equal(four[0]!.goal, 'Look at OPS-1', 'the first task keeps its own goal, not the whole message');

const many = newTasks({ title: 'T0', goal: 'G0', more: Array.from({ length: 20 }, (_, i) => ({ title: `T${i + 1}`, goal: `G${i + 1}` })) }, 'x');
assert.equal(many.length, 8);

console.log('dispatchmany: ok');
process.exit(0);

// A task's address: /task/5 for M-5, and old addresses still open the task.
import assert from 'node:assert/strict';
import { taskOfPath, taskOfSeg, taskSeg, todaysPath } from '../../web/src/lib/taskPath.ts';

assert.equal(taskSeg('M-5'), '5');
assert.equal(taskOfSeg('5'), 'M-5');
assert.equal(taskOfSeg('M-5'), 'M-5');
assert.equal(taskSeg('INC-146700'), 'INC-146700', 'only its own ids are shortened');
for (const p of ['/task/5', '/task/M-5', '/lazywhale/task/5', '/task/5?x=1', '/t/5', '/t/M-5', '/lazywhale/t/5', '/t/5?x=1', '/t/5#a']) assert.equal(taskOfPath(p), 'M-5', p);
for (const p of ['/', '/machine', '/settings/terminal', '/t/', '/t/%', '/task/', '/tasks/5']) assert.equal(taskOfPath(p), null, p);
for (const [old, now] of [['/t/5', '/task/5'], ['/t/M-5', '/task/5'], ['/lazywhale/t/M-5', '/lazywhale/task/5'], ['/task/M-5', '/task/5'], ['/t/A-3', '/task/A-3'], ['/task/5', '/task/5'], ['/machine', '/settings/machine'], ['/settings/machine', '/settings/machine'], ['/', '/'], ['/settings/tasks', '/settings/tasks']] as const) assert.equal(todaysPath(old), now, old);
console.log('ok  task addresses');

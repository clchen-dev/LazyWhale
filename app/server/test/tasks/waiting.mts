/*
 * The one rule for "what waits on you" (app/shared/src/waiting.ts): pure, no database, no network.
 * 1. Each card kind has one type (the page's section) and one level (block / read / none).
 * 2. A question parked when its session went to sleep is a question that blocks, though it is stored as a reply.
 * 3. The two numbers: put-aside cards and cards whose move is someone else's are not waiting now; a task's numbers
 *    are the same rule on its own cards, so the whole is the sum of the tasks plus what belongs to no task.
 *
 *   npx tsx app/server/test/tasks/waiting.mts
 */
import assert from 'node:assert/strict';
import { inChinese, isDeferred, isParked, waitCounts, waitLevelOf, waitTypeOf, type QueueItem, type QueueKind } from '@ws/shared';

const NOW = Date.parse('2026-12-10T12:00:00Z');
let n = 0;
const card = (kind: QueueKind, o: Partial<QueueItem> = {}): QueueItem => ({ id: `${kind}:${++n}`, kind, urgency: 2, task: 'M-1', title: 't', source: 's', createdAt: new Date(NOW - 1000).toISOString(), ...o });

// ---------- 1. types and levels ----------
const table: [QueueItem, string, string][] = [
  [card('action'), 'decide', 'block'], [card('teardown'), 'decide', 'block'], [card('cron'), 'decide', 'block'],
  [card('permission'), 'decide', 'block'], [card('permission', { meta: { questions: [{ question: 'which?' }] } }), 'answer', 'block'],
  [card('question'), 'answer', 'block'], [card('screen'), 'answer', 'block'],
  [card('login', { meta: { urgent: false } }), 'result', 'read'], [card('login', { meta: { urgent: true } }), 'decide', 'block'],
  [card('answer'), 'result', 'read'], [card('task'), 'suggestion', 'none'],
];
for (const [q, type, level] of table) assert.deepEqual([waitTypeOf(q), waitLevelOf(q)], [type, level], `${q.kind}${q.meta ? ' with meta' : ''}`);
assert.equal(waitLevelOf(card('question', { waitingOn: 'bob' })), 'none', "a card whose next move is someone else's does not wait on you");

// ---------- 2. a parked question ----------
const parked = card('answer', { meta: { sessionId: 's', parked: 'Allow Bash: git push?' } });
assert.ok(isParked(parked) && !isParked(card('answer', { meta: { sessionId: 's' } })));
assert.deepEqual([waitTypeOf(parked), waitLevelOf(parked)], ['answer', 'block']);

// ---------- 3. the numbers ----------
const later = new Date(NOW + 3600_000).toISOString(), due = new Date(NOW - 3600_000).toISOString();
assert.ok(isDeferred({ deferredUntil: later }, NOW) && isDeferred({ deferredUntil: '' }, NOW) && !isDeferred({ deferredUntil: due }, NOW) && !isDeferred({}, NOW));
const queue = [
  card('action'), card('question', { followUp: true }), parked, card('answer'),             // M-1: 3 block, 1 read
  card('action', { task: 'M-2', deferredUntil: later }), card('answer', { task: 'M-2', deferredUntil: '' }), // M-2: 1 later; a put-aside result is just gone
  card('action', { task: 'M-3', deferredUntil: due }),                                       // due again: waits
  card('question', { task: 'M-4', waitingOn: 'bob' }), card('task', { task: 'M-5' }),            // nothing
  card('cron', { task: null }),                                                              // no task: 1 block
];
assert.deepEqual(waitCounts(queue, NOW), { block: 5, read: 1, later: 1 });
assert.deepEqual(waitCounts(queue, NOW, { task: 'M-1' }), { block: 3, read: 1, later: 0 }, 'a follow-up card counts like any other');
assert.deepEqual(waitCounts(queue, NOW, { task: 'M-2' }), { block: 0, read: 0, later: 1 });
assert.deepEqual(waitCounts(queue, NOW, { task: null }), { block: 1, read: 0, later: 0 });
const sum = ['M-1', 'M-2', 'M-3', 'M-4', 'M-5', null].map((t) => waitCounts(queue, NOW, { task: t })).reduce((a, b) => ({ block: a.block + b.block, read: a.read + b.read, later: a.later + b.later }));
assert.deepEqual(sum, waitCounts(queue, NOW), 'the whole is the sum of the tasks');
assert.deepEqual(waitCounts(queue, NOW, { notes: 3, stuck: 2 }), { block: 7, read: 4, later: 1 }, 'messages to read and approvals left unrun are added');
assert.deepEqual(waitCounts(queue, NOW, { hidden: new Set([queue[0]!.id, queue[3]!.id]) }), { block: 4, read: 0, later: 1 }, 'what was just decided is gone at the click');
assert.equal(inChinese('跟 LazyWhale 说，LazyWhale 刚说：A LazyWhale B'), '跟懒鲸说，懒鲸刚说：A 懒鲸 B', 'its name in Chinese text has no spaces next to Chinese');
console.log('waiting: ok');

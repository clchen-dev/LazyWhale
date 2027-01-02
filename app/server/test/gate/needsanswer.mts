/*
 * A waiting card that rests on a question to you. Throwaway data folder, no
 * model, no network, nothing typed anywhere:
 * 1. The session names the question (`needs_answer`): the card carries it, open, and "which cards rest on this
 *    question" finds the card.
 * 2. LazyWhale finds it without being told: its own read of a card (the brief) names an open question of the same task.
 * 3. Once the question is answered the card no longer waits on it; a question of another task is never taken.
 * 4. While it is open the server approves the card on no path, unless you said "approve anyway" for it; a card that
 *    asks something itself is approved by its option only; an emptied text approves nothing.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-na LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/gate/needsanswer.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { db, now } = await import('../../src/db.ts');
const gate = await import('../../src/gate.ts');
const mcp = await import('../../src/mcpApi.ts');

for (const [id, n] of [['M-1', 1], ['M-2', 2]] as const) db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, ?, 't', 'g', 'generic', 'running', ?, ?)").run(id, n, now(), now());
const action = (id: string, n: number, task: string, o: { asks?: string[]; brief?: string } = {}) =>
  db.prepare(`INSERT INTO actions (id, n, task, session, tool, class, target, summary, payload, fingerprint, ceiling, earned, would_auto, reason, state, brief, call_payload, claims, created_at, asks)
    VALUES (?, ?, ?, 's', 'Bash', 'jira.edit', 'BUG-1', 'Edit Jira BUG-1', '{}', ?, 'L1', 'L0', 0, 'held', 'pending', ?, '{}', '[]', ?, ?)`)
    .run(id, n, task, `fp${n}`, o.brief ?? null, now(), o.asks ? JSON.stringify(o.asks) : null);

// 1. Named by the session.
const q = mcp.ask({ task: 'M-1', question: 'Besides 10C, which release lines get a port PR?', options: [{ label: 'AM3 + 11D' }, { label: '10C only' }] });
action('A-1', 1, 'M-1', { asks: [q] });
assert.deepEqual(gate.getAction('A-1')!.needsAnswer, [{ id: q, question: 'Besides 10C, which release lines get a port PR?', open: true }]);
assert.deepEqual(gate.restingOn('M-1', q).map((c) => c.id), ['A-1']);

// 2. Found in LazyWhale's own read of the card.
action('A-2', 2, 'M-1', { brief: JSON.stringify({ summary: 's', recommend: 'approve', reason: '', hint: `The fix field says "plus ports", but question ${q} still has to settle which lines get ports.` }) });
assert.deepEqual(gate.getAction('A-2')!.needsAnswer?.map((x) => [x.id, x.open]), [[q, true]]);
action('A-3', 3, 'M-1');
assert.equal(gate.getAction('A-3')!.needsAnswer, undefined, 'a card that names no question rests on none');
assert.deepEqual(gate.restingOn('M-1', q).map((c) => c.id).sort(), ['A-1', 'A-2']);

// 3. Answered; and another task's question.
const other = mcp.ask({ task: 'M-2', question: 'Who reviews?' });
action('A-4', 4, 'M-1', { asks: [other] });
assert.equal(gate.getAction('A-4')!.needsAnswer, undefined, "another task's question is not this card's");
assert.ok(mcp.answerAsk(q, '10C only'));
assert.deepEqual(gate.getAction('A-1')!.needsAnswer?.map((x) => x.open), [false], 'answered: the card no longer waits on it');
assert.deepEqual(gate.restingOn('M-1', q).map((c) => c.id).sort(), ['A-1', 'A-2'], 'the session is still told which cards to check against the answer');

// 4. What the server refuses, whichever button or route it came from.
const state = (id: string) => gate.getAction(id)!.state;
const q2 = mcp.ask({ task: 'M-1', question: 'Which branch?', options: [{ label: 'main' }] });
action('A-5', 5, 'M-1', { asks: [q2] });
const no = await gate.decide('A-5', 'approve');
assert.ok(!no.ok && /Which branch\?/.test(no.error ?? ''), 'it names the question');
assert.equal((await gate.decide('A-5', 'approve', { editedPayload: '{"a":1}' })).ok, false, 'not as edited either');
assert.deepEqual(gate.approveAll(['A-5']).approved, [], 'and not with the others');
assert.equal((await gate.decide('A-5', 'approve', { follows: { id: 'A-1', pr: 'o/r#1' } })).ok, false, 'nor by a rule');
assert.equal(state('A-5'), 'pending');
assert.equal((await gate.decide('A-5', 'approve', { anyway: true })).ok, true, 'you said so for this card');
action('A-6', 6, 'M-1', { asks: [q2] });
assert.equal((await gate.decide('A-6', 'reject')).ok, true, 'rejecting is always open');
// A question of the card's own.
const choice = JSON.stringify({ question: 'Where?', options: [{ label: 'Here', sends: true }, { label: 'Nowhere', sends: false }] });
for (const [id, n] of [['A-7', 7], ['A-8', 8], ['A-9', 9]] as const) { action(id, n, 'M-1', id === 'A-9' ? { asks: [q2] } : {}); db.prepare('UPDATE actions SET choice = ? WHERE id = ?').run(choice, id); }
assert.equal((await gate.decide('A-7', 'approve')).ok, false);
assert.equal((await gate.decide('A-7', 'approve', { editedPayload: '{"a":1}' })).ok, false);
assert.equal((await gate.choose('A-7', 0, { editedPayload: '  ' })).ok, false, 'an emptied text');
assert.ok(state('A-7') === 'pending' && !gate.getAction('A-7')!.chosen, 'nothing was chosen by a refused try');
assert.equal((await gate.choose('A-7', 0, { editedPayload: '{"b":2}' })).ok, true);
assert.deepEqual([state('A-7'), gate.getAction('A-7')!.editedPayload, gate.getAction('A-7')!.chosen], ['approved', '{"b":2}', 'Here'], 'the option sends the text as edited');
assert.equal((await gate.choose('A-9', 0)).ok, false, 'an option that sends waits for the open question as well');
assert.equal((await gate.choose('A-9', 1)).ok, true, 'one that sends nothing does not');
// An emptied text is not "no edit".
action('A-10', 10, 'M-1');
for (const blank of ['', '  \n ']) assert.equal((await gate.decide('A-10', 'approve', { editedPayload: blank })).ok, false);
assert.equal(state('A-10'), 'pending');
assert.equal((await gate.decide('A-10', 'approve')).ok, true);

console.log('needsanswer: ok');
process.exit(0);

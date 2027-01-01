/*
 * A waiting card that rests on a question to you (order). Throwaway data folder, no
 * model, no network, nothing typed anywhere:
 * 1. The session names the question (`needs_answer`): the card carries it, open, and "which cards rest on this
 *    question" finds the card.
 * 2. LazyWhale finds it without being told: its own read of a card (the brief) names an open question of the same task.
 * 3. Once the question is answered the card no longer waits on it; a question of another task is never taken.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-na LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/needsanswer.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { db, now } = await import('../src/db.ts');
const gate = await import('../src/gate.ts');
const mcp = await import('../src/mcpApi.ts');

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

console.log('needsanswer: ok');
process.exit(0);

/*
 * Cards that go out after other cards (app/server/src/order.ts, gate.ts), on a throwaway data folder; nothing leaves the
 * machine:
 * 1. A card whose proposal names the cards it goes after cannot be approved while one of them waits (it can be
 *    rejected); every one of them counts. Once approved, its call is held back until those before it went out and
 *    worked: not while one is on its way or failed. The card stays approved meanwhile, past its 30 minutes, and goes
 *    after the session's next try of a failed call.
 * 2. What a session may give as `after`: action ids of its own task.
 * 3. With nothing said: a message put up while two or more reviews of the task wait goes after them; after one, not.
 * 4. One before it rejected, or approved with an edit: nothing holds the card, and it says its premise changed.
 * 5. A choice anywhere: on a card that goes after another, the option that sends is refused while that one waits and
 *    any other option is open; another option on a card that others go after frees them.
 * 6. A card replaced by a new version: what went after the old one goes after the new one.
 * 7. Cards that waited before this existed get the relation of 3.
 * 8. "Approve all" (gate.approveAll): the cards are approved at once, in the order given; the sessions are told after.
 *
 *   LAZYWHALE_DATA=$D LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-order LAZYWHALE_CONFIG=$D/c.json LAZYWHALE_CLAUDE=/usr/bin/false \
 *     npx tsx app/server/test/gate/order.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!process.env.LAZYWHALE_TMUX || process.env.LAZYWHALE_TMUX === 'lazywhale') throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
process.env.LAZYWHALE_CLAUDE_PROJECTS = process.env.LAZYWHALE_DATA;
const DATA = process.env.LAZYWHALE_DATA!;
const { config } = await import('../../src/config.ts');
config.gate.explicitWrites = false;
const { db, now } = await import('../../src/db.ts');
const gate = await import('../../src/gate.ts');
const order = await import('../../src/order.ts');
const step = (s: string) => console.log(`ok  ${s}`);

let k = 0;
/** A task with its session; returns the two ways a session writes outward here. */
const task = (id: string) => {
  const S = `10000000-0000-4000-8000-${String(++k).padStart(12, '0')}`;
  db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, priority, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, Number(id.slice(2)), 't', '', 'generic', 'running', 'today', now(), now());
  db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(S, id, '/tmp', 'stopped', 't', now(), now());
  const call = (tool: string, input: Record<string, unknown>) => gate.onPreToolUse(S, id, tool, input, DATA);
  return {
    S,
    review: (pr: number, body = 'looks right') => call('Bash', { command: `gh pr review ${pr} -R acme/api --approve --body "${body}"` }),
    slack: (message = 'the reviews are in') => call('mcp__claude_ai_Slack__slack_send_message', { channel_id: 'D0123ABCD', message }),
    propose: (after: string[], choice?: import('@ws/shared').ActionChoice) => gate.addProposal({ session: S, task: id, actionClass: 'chat.dm', target: 'D0123ABCD', content: 'the reviews are in', after, choice }),
  };
};
const held = async (r: Promise<{ decision: string; actionId?: string }>) => { const x = await r; assert.equal(x.decision, 'deny'); assert.ok(x.actionId); return x.actionId!; };
const card = (id: string) => gate.getAction(id)!;

// 1. Said by the session.
const t1 = task('M-1');
const a = await held(t1.review(11)), b = await held(t1.review(12));
t1.propose([a, b]);
const c = await held(t1.slack());
assert.deepEqual(card(c).after?.map((x) => x.id), [a, b]);
assert.deepEqual(card(c).blockedBy, [a, b]);
assert.equal(card(c).premiseChanged, false);
const no = await gate.decide(c, 'approve');
assert.equal(no.ok, false);
assert.match(no.error ?? '', new RegExp(`${a}.*${b}`));
assert.equal(card(c).state, 'pending', 'refused: it still waits');
assert.equal((await gate.decide(c, 'approve', { editedPayload: 'another text' })).ok, false, 'not with an edit either');
assert.equal((await gate.decide(a, 'approve')).ok, true);
assert.deepEqual(card(c).blockedBy, [b], 'every one of them counts');
assert.equal((await gate.decide(c, 'approve')).ok, false);
assert.equal((await gate.decide(b, 'approve')).ok, true);
assert.deepEqual(card(c).blockedBy, []);
assert.equal((await gate.decide(c, 'approve')).ok, true);
// Approved, and the two before it not sent yet: its call is held back, and the approval stays.
const early = await t1.slack();
assert.equal(early.decision, 'deny');
assert.match(early.reason ?? '', new RegExp(`goes out after ${a}, ${b}`));
assert.equal(card(c).state, 'approved');
assert.equal((await t1.review(11)).decision, 'allow');
// Let through is not out: the call's answer has not come back.
assert.match((await t1.slack()).reason ?? '', new RegExp(`${a}'s call has not come back yet`));
gate.onPostToolUse(t1.S, 'Bash', 'reviewed');
assert.match((await t1.slack()).reason ?? '', new RegExp(`goes out after ${b},`), 'one of the two is out');
// The second one fails: the card stays approved, past its 30 minutes too.
assert.equal((await t1.review(12)).decision, 'allow');
gate.onToolFailure(t1.S, 'Bash', 'Exit code 1\nGraphQL: Something went wrong');
const stuck = await t1.slack();
assert.match(stuck.reason ?? '', new RegExp(`${b}'s call failed \\(failed: Exit code 1 GraphQL`));
db.prepare('UPDATE actions SET decided_at = ? WHERE id = ?').run(new Date(Date.now() - 45 * 60_000).toISOString(), c);
gate.expireApproved();
assert.equal(card(c).state, 'approved', 'held behind a failed call, it does not run out');
assert.deepEqual(card(c).waitsFor, [b]);
assert.equal(card(c).after?.find((x) => x.id === b)?.failed, true);
// The session makes the failed call again: a new card, and what went after the failed one goes after it.
const b2 = await held(t1.review(12));
assert.notEqual(b2, b);
assert.deepEqual(card(c).waitsFor, [b2]);
assert.match((await t1.slack()).reason ?? '', new RegExp(`${b2} still waits`));
assert.equal((await gate.decide(b2, 'approve')).ok, true);
assert.equal((await t1.review(12)).decision, 'allow');
gate.onPostToolUse(t1.S, 'Bash', 'reviewed');
// Out now: the 30 minutes of the card behind it start here, not at its own approval 45 minutes ago.
gate.expireApproved();
assert.equal(card(c).state, 'approved');
assert.deepEqual(card(c).waitsFor, []);
assert.equal((await t1.slack()).decision, 'allow');
assert.equal(card(c).state, 'executed');
// An answer that never came is not held against a call for ever.
db.prepare('UPDATE actions SET result = NULL, executed_at = ? WHERE id = ?').run(new Date(Date.now() - 60_000).toISOString(), b2);
assert.equal(order.before(JSON.stringify([b2]))[0]!.sent, false);
db.prepare('UPDATE actions SET executed_at = ? WHERE id = ?').run(new Date(Date.now() - 11 * 60_000).toISOString(), b2);
assert.equal(order.before(JSON.stringify([b2]))[0]!.sent, true);
step('a card is approved after the cards it goes after, and sent after them');

// 2. What `after` may name.
const other = task('M-2');
const o1 = await held(other.review(21));
assert.deepEqual(order.clean('M-1', [a, ' ' + b, a]), { ids: [a, b], bad: [] });
const bad = order.clean('M-1', [o1, 'A-99999', 'the review']);
assert.deepEqual(bad.ids, []);
assert.equal(bad.bad.length, 3);
assert.match(bad.bad[0]!, /not an action of this task/);
step('after takes action ids of the same task only');

// 3. Nothing said.
const o2 = await held(other.review(22));
const m = await held(other.slack());
assert.deepEqual(card(m).after?.map((x) => x.id), [o1, o2], 'a message after two waiting reviews goes after them');
const t3 = task('M-3');
await held(t3.review(31));
const lone = await held(t3.slack());
assert.equal(card(lone).after, undefined, 'one review: nothing is taken to follow it');
assert.equal((await gate.decide(lone, 'approve')).ok, true);
step('with nothing said, a message follows two or more waiting reviews');

// 4. The premise changed.
assert.deepEqual(order.waitingAfter(o1).map((x) => x.id), [m]);
assert.equal((await gate.decide(o1, 'reject', { reason: 'not yet' })).ok, true);
assert.deepEqual(card(m).blockedBy, [o2]);
assert.equal((await gate.decide(o2, 'approve')).ok, true);
assert.deepEqual(card(m).blockedBy, []);
assert.equal(card(m).premiseChanged, true, 'one before it was rejected');
assert.equal((await gate.decide(m, 'approve')).ok, true, 'yours to approve once you read it');
const t4 = task('M-4');
const e1 = await held(t4.review(41)), e2 = await held(t4.review(42));
const em = await held(t4.slack());
await gate.decide(e1, 'approve');
assert.equal(card(em).premiseChanged, false);
await gate.decide(e2, 'approve', { editedPayload: 'gh pr review 42 -R acme/api --request-changes --body "no"' });
assert.equal(card(em).premiseChanged, true, 'one before it was approved with an edit');
step('a card whose premise changed is not held, and says so');

// 5. A choice, behind and in front.
const choice = { question: 'Reply in the group?', options: [{ label: 'In the group', sends: true, recommended: true }, { label: 'A DM instead', sends: false }] };
const t5 = task('M-5');
const r5 = await held(t5.review(51));
t5.propose([r5], choice);
const ask = await held(t5.slack());
assert.ok(card(ask).choice);
assert.equal((await gate.choose(ask, 0)).ok, false, 'the option that sends is an approval');
assert.equal(card(ask).state, 'pending');
assert.equal((await gate.choose(ask, 1)).ok, true, 'any other option is open');
assert.equal(card(ask).state, 'redirected');
const t6 = task('M-6');
t6.propose([], choice);
const front = await held(t6.slack());
gate.addProposal({ session: t6.S, task: 'M-6', actionClass: 'code.approve', target: 'acme/api#61', content: 'x', after: [front] });
const behind = await held(t6.review(61));
assert.deepEqual(card(behind).blockedBy, [front]);
assert.equal((await gate.decide(behind, 'approve')).ok, false);
await gate.choose(front, 1);
assert.deepEqual(card(behind).blockedBy, []);
assert.equal(card(behind).premiseChanged, true);
step('a choice holds what goes after it, wherever it stands');

// 6. A new version of a card.
const t7 = task('M-7');
const v1 = await held(t7.review(71, 'first text'));
t7.propose([v1]);
const dm = await held(t7.slack());
const v2 = await held(t7.review(71, 'second text'));
assert.notEqual(v2, v1);
assert.equal(card(v1).state, 'superseded');
assert.deepEqual(card(dm).after?.map((x) => x.id), [v2]);
assert.deepEqual(card(dm).blockedBy, [v2]);
// And a new version of the card that goes after: it goes after the same cards.
const dm2 = await held(t7.slack('the reviews are in, second wording'));
assert.equal(card(dm).state, 'superseded');
assert.deepEqual(card(dm2).blockedBy, [v2]);
step('a new version takes the old one\'s place in the order');

// 7. Cards from before.
const t8 = task('M-8');
const p1 = await held(t8.review(81)), p2 = await held(t8.review(82));
const pm = await held(t8.slack());
db.prepare('UPDATE actions SET needs = NULL WHERE id IN (?, ?, ?)').run(p1, p2, pm);
assert.equal(card(pm).after, undefined);
assert.equal(order.backfill(), 3);
assert.deepEqual(card(pm).blockedBy, [p1, p2]);
assert.equal(order.backfill(), 0, 'once');
step('cards that waited before get the relation LazyWhale already showed');

// 8. Approve all: every card is approved at the answer, in the order given; one out of order is left and named.
const t9 = task('M-9');
const q1 = await held(t9.review(91)), q2 = await held(t9.review(92));
const qm = await held(t9.slack());
const all = gate.approveAll([q1, q2, qm]);
assert.deepEqual(all, { approved: [q1, q2, qm], failed: [] });
assert.deepEqual([q1, q2, qm].map((id) => card(id).state), ['approved', 'approved', 'approved'], 'at once, nothing awaited');
assert.deepEqual(card(qm).waitsFor, [q1, q2]);
const t10 = task('M-10');
const w1 = await held(t10.review(101)), w2 = await held(t10.review(102));
const wm = await held(t10.slack());
const out = gate.approveAll([wm, w1, 'A-99999']);
assert.deepEqual(out.approved, [w1]);
assert.deepEqual(out.failed.map((f) => f.id), [wm, 'A-99999']);
assert.equal(card(wm).state, 'pending');
assert.equal(card(w2).state, 'pending');
step('approve all approves every card at once, in order');

console.log('order: all passed');
process.exit(0);

/*
 * Sending a card back for a recheck (app/server/src/recheck.ts), on a throwaway data folder with a stand-in for the
 * message to the session:
 * 1. Asked with `withdraw`, the card leaves the waiting list at once, and the session is told it was taken back.
 * 2. The session puts the action up again: its line goes on the new card, and the old one stays withdrawn.
 * 3. The session says the action is dropped: nothing comes back, the task's timeline says so.
 * 4. The session answers but neither puts it up again nor says it is dropped: the old card comes back, with a line.
 * 5. No answer at all within the time limit: the old card comes back.
 * 6. The session could not be told: nothing is withdrawn.
 * 7. Without `withdraw` (the page's check of every card) cards stay where they are, as before.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx app/server/test/gate/recheck.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { db, now } = await import('../../src/db.ts');
const gate = await import('../../src/gate.ts');
const rc = await import('../../src/recheck.ts');
const { freshOf } = await import('../../src/freshness.ts');
const step = (s: string) => console.log(`ok  ${s}`);
const settle = () => new Promise((r) => setTimeout(r, 80));

db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run('M-1', 1, 't', 't', 'generic', 'running', now(), now());
let n = 0;
/** A waiting card of M-1 for one Slack thread, as the gate records it. */
function card(target: string, text = 'draft'): string {
  const id = `A-${++n}`;
  db.prepare(`INSERT INTO actions (id, n, task, session, tool, class, adapter, target, summary, payload, fingerprint, ceiling, earned, would_auto, reason, state, created_at)
    VALUES (?, ?, 'M-1', 's1', 'mcp__claude_ai_Slack__slack_send_message', 'chat.post', 'slack', ?, ?, ?, ?, 'L1', 'L1', 0, 'needs approval', 'pending', ?)`)
    .run(id, n, target, `Post in ${target}`, text, gate.fingerprint('M-1', 'chat.post', target), now());
  return id;
}
const state = (id: string) => (db.prepare('SELECT state FROM actions WHERE id = ?').get(id) as { state: string }).state;
const waiting = () => gate.pendingQueue().map((q) => String(q.meta?.actionId));
const sent: string[] = [];
const send = async (_task: string, msg: string) => { sent.push(msg); };

// 1. Taken back at once.
const a = card('C1/1.1');
assert.deepEqual(await rc.recheck([a], { withdraw: true, send }), ['M-1']);
assert.equal(state(a), 'withdrawn');
assert.ok(!waiting().includes(a), 'it is off the waiting list');
assert.match(sent[0]!, /TAKEN THESE CARDS BACK/); assert.match(sent[0]!, new RegExp(`- ${a} `));
assert.match(sent[0]!, /resubmitted — /);
step('a card sent back for a recheck is withdrawn at once, and the session is told');

// 2. Put up again: the session's line goes on the new card.
const a2 = card('C1/1.1', 'new draft');
assert.equal(rc.recheckReply('M-1', `${a}: resubmitted — the thread has a new question, answered it too`), true);
await settle();
assert.equal(state(a), 'withdrawn'); assert.equal(state(a2), 'pending');
assert.match(freshOf(`action:${a2}`)?.note ?? '', new RegExp(`${a}.*new question`));
step('the action put up again carries the recheck line; the old card stays withdrawn');

// 3. Dropped.
const b = card('C2/2.2');
await rc.recheck([b], { withdraw: true, send });
rc.recheckReply('M-1', `${b}: dropped — Bob already answered in the thread`);
await settle();
assert.equal(state(b), 'withdrawn');
assert.ok((db.prepare("SELECT COUNT(*) AS c FROM events WHERE task = 'M-1' AND title LIKE ?").get(`${b}%`) as { c: number }).c >= 2, 'the timeline has the withdrawal and the outcome');
step('a dropped action stays gone and is noted on the task');

// 4. An answer that says nothing about it: the card comes back.
const c = card('C3/3.3');
await rc.recheck([c], { withdraw: true, send });
rc.recheckReply('M-1', 'I looked at everything and it all seems fine.');
await settle();
assert.equal(state(c), 'pending', 'neither put up again nor dropped: back it comes');
assert.match(freshOf(`action:${c}`)?.note ?? '', /card is back|卡片放回来了/);
step('a card the answer does not account for is put back');

// 5. No answer in time.
const d = card('C4/4.4');
await rc.recheck([d], { withdraw: true, send });
rc.sweepRechecks(Date.now() + 5 * 60_000);
await settle();
assert.equal(state(d), 'withdrawn', 'not yet: the session may still be reading');
rc.sweepRechecks(Date.now() + 21 * 60_000);
await settle();
assert.equal(state(d), 'pending', 'no answer in 20 minutes: back it comes');
assert.match(freshOf(`action:${d}`)?.note ?? '', /never answered|一直没回/);
step('a recheck nobody answers gives the card back');

// 6. The session could not be told.
const e = card('C5/5.5');
assert.deepEqual(await rc.recheck([e], { withdraw: true, send: async () => { throw new Error('no session'); } }), []);
assert.equal(state(e), 'pending', 'nothing is withdrawn for a recheck nobody was asked to do');
step('when the session cannot be told, the card stays');

// 7. The check of every card leaves cards where they are.
const f = card('C6/6.6');
await rc.recheck([f], { send });
assert.equal(state(f), 'pending');
assert.match(sent.at(-1)!, /call withdraw_action/);
rc.recheckReply('M-1', `${f}: current — nothing new in the thread`);
assert.equal(freshOf(`action:${f}`)?.status, 'ok');
step('without the withdrawal a recheck works as before');

console.log('recheck: all passed');
process.exit(0);

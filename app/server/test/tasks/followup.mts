/*
 * Follow-up cards (app/server/src/follow.ts, gate.ts, mcpApi.ts), on a throwaway data folder:
 * 1. A card made after a LazyWhale follow-up woke the task's session is a follow-up card; one made 45 minutes later, or
 *    after you spoke to the task, is not.
 * 2. A question the session asks in that turn is marked the same way.
 * 3. The queue item and the action carry the mark, so the page can list them apart.
 * 4. A waiting card shows what the task last sent to the same place.
 * 5. Cards made before the mark existed are sorted once from the task's timeline, and so is a waiting card that
 *    replaced one of them.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx app/server/test/tasks/followup.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { db, kv, now } = await import('../../src/db.ts');
const gate = await import('../../src/gate.ts');
const follow = await import('../../src/follow.ts');
const mcp = await import('../../src/mcpApi.ts');
const step = (s: string) => console.log(`ok  ${s}`);

for (const [i, id] of ['M-1', 'M-2', 'M-3'].entries()) {
  db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, i + 1, 't', 't', 'generic', 'running', now(), now());
}
let n = 0;
function card(task: string, target: string, o: { state?: string; origin?: string | null; at?: string; text?: string; result?: string } = {}): string {
  const id = `A-${++n}`;
  db.prepare(`INSERT INTO actions (id, n, task, session, tool, class, adapter, target, summary, payload, fingerprint, ceiling, earned, would_auto, reason, state, created_at, executed_at, result, origin)
    VALUES (?, ?, ?, 's1', 'mcp__claude_ai_Slack__slack_send_message', 'chat.post', 'slack', ?, ?, ?, ?, 'L1', 'L1', 0, 'needs approval', ?, ?, ?, ?, ?)`)
    .run(id, n, task, target, `Post in ${target}`, o.text ?? 'draft', gate.fingerprint(task, 'chat.post', target), o.state ?? 'pending', o.at ?? now(), o.state === 'executed' ? (o.at ?? now()) : null, o.result ?? null, o.origin ?? null);
  return id;
}
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

// 1. Who a card is for.
assert.equal(follow.originFor('M-1'), null, 'nothing woke it');
kv.set('follow.woke.M-1', ago(5));
assert.equal(follow.originFor('M-1'), 'follow');
assert.equal(follow.originFor('M-2'), null, 'another task is not touched');
assert.equal(follow.originFor(null), null);
kv.set('follow.woke.M-1', ago(50));
assert.equal(follow.originFor('M-1'), null, 'long after the wake-up the session works on something else');
kv.set('follow.woke.M-1', ago(5));
follow.clearWoke('M-1');
assert.equal(follow.originFor('M-1'), null, 'you spoke to the task: what comes next is for you');
step('a card counts as a follow-up only in the turn the follow-up woke the session for');

// 2. A question asked in that turn.
kv.set('follow.woke.M-1', ago(2));
const q1 = mcp.ask({ task: 'M-1', question: 'Remind Bob again?' });
const q2 = mcp.ask({ task: 'M-2', question: 'Which branch?' });
const asks = mcp.askQueue();
assert.equal(asks.find((q) => q.meta?.askId === q1)?.followUp, true);
assert.equal(asks.find((q) => q.meta?.askId === q2)?.followUp, undefined);
step('a question from a follow-up turn is marked; another task\'s question is not');

// 3. The queue item and the action carry the mark.
const sent = card('M-1', 'C1/1.1', { state: 'executed', at: ago(3 * 24 * 60), text: 'Hi Bob, could you check the quota?', result: '[{"type":"text","text":"{\\"message_link\\":\\"https:\\\\/\\\\/x.slack.com\\\\/archives\\\\/C1\\\\/p11\\"}"}]' });
const nudge = card('M-1', 'C1/1.1', { origin: 'follow', text: 'Hi Bob, any update?' });
const plain = card('M-2', 'C2/2.2');
const queue = gate.pendingQueue();
assert.equal(queue.find((q) => q.meta?.actionId === nudge)?.followUp, true);
assert.equal(queue.find((q) => q.meta?.actionId === plain)?.followUp, undefined);
assert.equal(gate.getAction(nudge)?.followUp, true);
assert.equal(gate.getAction(plain)?.followUp, undefined);
step('the waiting list tells follow-up cards from the rest');

// 4. What went to the same place before.
const e = gate.getAction(nudge)?.earlier;
assert.equal(e?.id, sent); assert.match(e?.text ?? '', /check the quota/); assert.equal(e?.url, 'https://x.slack.com/archives/C1/p11');
assert.equal(gate.getAction(plain)?.earlier, null, 'nothing was sent there before');
assert.equal(gate.getAction(sent)?.earlier, null, 'only a waiting card shows it');
step('a waiting card shows what the task last sent to the same place');

// 5. Cards from before the mark existed.
const ev = db.prepare("INSERT INTO events (task, kind, title, at) VALUES (?, 'state', ?, ?)");
ev.run('M-3', 'LazyWhale follow-up 2: woke the session to check where things stand', ago(30));
const old = card('M-3', 'C3/3.3', { at: ago(25) });
const before = card('M-3', 'C4/4.4', { at: ago(40) });
const decided = card('M-3', 'C5/5.5', { at: ago(25), state: 'rejected' });
assert.ok(follow.markEarlierFollowUps() >= 1);
const origin = (id: string) => (db.prepare('SELECT origin FROM actions WHERE id = ?').get(id) as { origin: string | null }).origin;
assert.equal(origin(old), 'follow');
assert.equal(origin(before), null, 'made before the wake-up');
assert.equal(origin(decided), 'follow', 'a decided one is marked too: its replacement inherits from it');
const older = card('M-3', 'C6/6.6', { at: ago(20), state: 'superseded' });
const newer = card('M-3', 'C6/6.6', { at: ago(1) });
db.prepare('UPDATE actions SET reject_reason = ? WHERE id = ?').run(`Replaced by ${newer}: rechecked`, older);
assert.equal(follow.markEarlierFollowUps(), 2);
assert.equal(origin(newer), 'follow', 'the card that replaced a follow-up card is one too');
assert.equal(origin(plain), null);
assert.equal(follow.markEarlierFollowUps(), 0, 'a second pass changes nothing');
step('cards made before the mark existed are sorted once from the timeline');

console.log('followup: all passed');
process.exit(0);

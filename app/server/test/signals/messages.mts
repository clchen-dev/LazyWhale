/*
 * An inbound message is shown one way everywhere, and can always be found again (, "What the
 * page says about a message"). Throwaway data folder, a stand-in for the classifier, no model, no network:
 * 1. A DM LazyWhale judged a note (nobody waits on an answer) is "to know about", not "someone waits on you"; one LazyWhale has
 *    not judged is still placed by its kind.
 * 2. Seen: it is under Done, marked as seen by you (it used to vanish). Handed to LazyWhale: the same, marked handed.
 * 3. A message LazyWhale judged needs nothing is under Done, marked so, and can be brought back as a note. What was there
 *    before LazyWhale watched, and GitHub activity that became no task, are not listed.
 * 4. A notification waits for LazyWhale's read: none for a message it files as needing nothing, one for a note.
 * 5. A message passed to a running task leaves a line on that task's timeline.
 *
 *   LAZYWHALE_DATA=$D LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_CONFIG=$D/c.json LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/signals/messages.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
config.signals.context = false; // no Slack, Jira or gh reads
const { db, now } = await import('../../src/db.ts');
const sig = await import('../../src/plugins/watchers/watchers.ts');
const { bucketOf } = await import('../../src/plugins/watchers/rank.ts');
type Decision = Awaited<ReturnType<typeof import('../../src/plugins/dispatcher/dispatcher.ts').classifySignals>>[number];
const step = (s: string) => console.log(`ok  ${s}`);

let n = 0;
const add = (text: string, o: { source?: string; kind?: string; state?: string } = {}) => {
  // Each in a conversation of its own, so each gets its own decision.
  const id = `${o.source ?? 'slack'}:D0AAAAAA${String(++n).padStart(3, '0')}/1795000000.000100`;
  db.prepare("INSERT INTO signals (id, source, kind, title, text, url, author, at, source_key, state, created_at) VALUES (?, ?, ?, 'Someone messaged you directly', ?, 'https://example.com/m', 'Someone', ?, ?, ?, ?)")
    .run(id, o.source ?? 'slack', o.kind ?? 'dm', text, now(), id, o.state ?? 'new', now());
  return id;
};
const listed = (id: string) => sig.listSignals().find((s) => s.id === id);
const classify = (intent: (text: string) => Decision['intent']) => async (groups: { id: string; signals: { id: string; text: string }[] }[]): Promise<Decision[]> =>
  groups.map((g): Decision => ({ id: g.id, intent: intent(g.signals[0]!.text), why: 'because' }));
const byText = classify((t) => (/thanks/.test(t) ? 'ignore' : 'note'));

// ---------- 1. the verdict decides the group ----------
assert.equal(bucketOf({ kind: 'dm', state: 'note', verdict: 'note' }), 'fyi', 'a DM judged a note: to know about');
assert.equal(bucketOf({ kind: 'dm', state: 'note' }), 'you', 'not judged (the dispatch failed): by its kind');
assert.equal(bucketOf({ kind: 'dm', state: 'new' }), 'you');
const fyi = add('FYI the scan was right, no impact, we will add the config.');
const thanks = add('thanks!');
sig.noticeLog.hold({ id: fyi, source: 'slack', kind: 'dm', title: 'Someone messaged you directly', text: 'FYI', url: null, author: 'Someone', at: now(), sourceKey: fyi } as never);
sig.noticeLog.hold({ id: thanks, source: 'slack', kind: 'dm', title: 'Someone messaged you directly', text: 'thanks!', url: null, author: 'Someone', at: now(), sourceKey: thanks } as never);
assert.deepEqual(sig.noticeLog.held().sort(), [fyi, thanks].sort(), 'both notifications wait for the read');
await sig.routeSignals([fyi, thanks], byText as never);
assert.deepEqual([listed(fyi)!.state, listed(fyi)!.bucket], ['note', 'fyi']);
step('a DM judged a note is "to know about" on every page');

// ---------- 4. (while the facts are fresh) the notifications ----------
assert.deepEqual(sig.noticeLog.sent, [fyi], 'one for the note, none for what was filed as needing nothing');
assert.deepEqual(sig.noticeLog.held(), []);
step('a notification waits for the read, and is not sent for a message that needs nothing');

// ---------- 2. seen and handed ----------
sig.dismissSignal(fyi);
assert.deepEqual([listed(fyi)!.state, listed(fyi)!.bucket, listed(fyi)!.closed], ['seen', 'done', 'seen'], 'under Done, as seen by you');
const hand = add('can someone own the migration doc?');
await sig.routeSignals([hand], byText as never);
sig.dismissSignal(hand, true);
assert.equal(listed(hand)!.closed, 'handed');
step('Seen and Hand to LazyWhale leave the message under Done');

// ---------- 3. what LazyWhale filed, and bringing it back ----------
assert.deepEqual([listed(thanks)!.state, listed(thanks)!.bucket, listed(thanks)!.closed], ['seen', 'done', 'ignored']);
const baseline = add('an old message from before LazyWhale watched', { state: 'seen' });
const gh = add('Someone pushed to your PR', { source: 'github', kind: 'pr_activity' });
await sig.routeSignals([gh], byText as never);
assert.equal(listed(baseline), undefined, 'the backlog of the first look is not listed');
assert.equal(listed(gh), undefined, 'nor GitHub activity that became no task');
assert.ok(sig.restoreSignal(thanks));
assert.deepEqual([listed(thanks)!.state, listed(thanks)!.bucket, listed(thanks)!.closed], ['note', 'fyi', undefined], 'brought back: a note again');
assert.equal(sig.restoreSignal(thanks), false, 'only what is put away can be brought back');
assert.match(sig.history().join('\n'), /thanks!.*he brought it back/, 'the dispatcher learns from it');
step('a message LazyWhale filed as needing nothing is under Done and can be brought back');

// ---------- 5. passed to a running task ----------
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, source_key, created_at, updated_at) VALUES ('M-1', 1, 'Migration doc', 'g', 'generic', 'done', ?, ?, ?)").run('slack:D0BBBBBBBBB/1795000000.000100', now(), now());
const follow = 'slack:D0BBBBBBBBB/1795000900.000100';
db.prepare("INSERT INTO signals (id, source, kind, title, text, url, author, at, source_key, state, created_at) VALUES (?, 'slack', 'dm', 'Someone messaged you directly', 'one more section please, on rollback', 'https://example.com/f', 'Someone', ?, 'slack:D0BBBBBBBBB/1795000000.000100', 'new', ?)").run(follow, now(), now());
await sig.routeSignals([follow], classify(() => 'route') as never).catch(() => undefined);
const ev = db.prepare("SELECT title, text FROM events WHERE task = 'M-1' AND kind = 'note' AND title LIKE 'Received:%'").get() as { title: string; text: string } | undefined;
const st = (db.prepare('SELECT state, task FROM signals WHERE id = ?').get(follow) as { state: string; task: string | null });
// With no session to type into, the hand-over fails and the message comes back to you as a note that says so; with
// one, it is on the timeline. Either way it is not lost without a trace.
assert.ok(ev ? /rollback/.test(ev.text) && st.state === 'routed' : st.state === 'note', `a trace either way (state ${st.state})`);
step('a message for a task leaves a trace: on its timeline, or back with you when the hand-over failed');

console.log('messages: ok');
process.exit(0);

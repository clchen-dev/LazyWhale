// needs: {"config":{"me":{"slackUserId":"U0ME","name":"Me Person","jiraAccountId":"me-1"},"signals":{"notify":false,"threadSummary":false,"inbox":false}}}
/*
 * Messages from the watchers into LazyWhale (app/server/src/plugins/watchers/watchers.ts ingest, conversations.ts, rank.ts, slack.ts thread
 * replies, confluence.ts), on a throwaway data folder; nothing reaches Slack, Jira or Confluence:
 * 1. Nothing missed, nothing twice: a message is stored once by its id; when storing fails part way (the cursor's
 *    commit throws) nothing is kept and the same look done again stores it; the cursor moves only with the messages.
 * 2. Conversations: messages of one Slack thread are one conversation; it keeps the last three as written and folds
 *    the rest into a summary; a new reply in an old thread counts as new and is published, with the conversation.
 * 3. Notifications: one per conversation, its newest open urgent message, with the message count; nothing for a
 *    message the user already answered in the same look.
 * 4. Priority and buckets: Slack DMs and mentions above GitHub, Jira and Confluence; urgent words add; a handled message is done;
 *    a Slack @mention or DM skips the inbox's quiet wait; the Slack context read before routing stops within a minute.
 * 5. Slack thread replies: replies in a followed thread count without an @mention; a reply without a permalink counts
 *    only in a thread that was asked for; the user's own reply marks the thread handled; threads come from what he
 *    wrote and where he was mentioned. A mention counts when its text names him (his user ID, or his full name when
 *    Haiku copied the tag as plain text), and not when it does not name him at all.
 * 6. Confluence: mentions and comments on his own pages; others' pages and his own comments are left out; a comment
 *    that mentions him is one signal.
 * 7. Hub and ingest together: a look that hangs past its deadline is dropped and its messages come with the next look.
 * 8. Routing: a 'route' decision to a task that is gone, dropped or resident is shown to the user
 *    as a note, never filed as seen and never handed to that task.
 * 9. Paging: Confluence searches read every page, newest first; GitHub notifications read every page.
 * 10. Warnings a working watcher has (Slack replies the token cannot read) show in its health's error line.
 * A written conversation summary tells the page at once (changed('signals')).
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CONFIG=<config with me.slackUserId U0ME, me.name Me Person, me.jiraAccountId me-1, signals.notify false, threadSummary false, inbox off> npx tsx app/server/test/signals/watch.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
const { cadenceOf } = await import('../../src/core/connectorList.ts');
assert.equal(config.me.slackUserId, 'U0ME', 'LAZYWHALE_CONFIG must set me.slackUserId to U0ME');
assert.equal(config.me.name, 'Me Person', 'LAZYWHALE_CONFIG must set me.name to Me Person');
assert.equal(config.signals.notify, false, 'LAZYWHALE_CONFIG must turn notifications off');
const { db, kv } = await import('../../src/db.ts');
const sig = await import('../../src/plugins/watchers/watchers.ts');
const conv = await import('../../src/plugins/watchers/conversations.ts');
const { priorityOf, bucketOf } = await import('../../src/plugins/watchers/rank.ts');
const { threadsToRead } = await import('../../../../plugins/slack/src/slack.ts');
const { pollSlack, setSlackState, slackState } = await import('../lib/slacklook.ts');
const confluence = await import('../../../../plugins/confluence/src/index.ts');
const { pluginCtx } = await import('../lib/pluginctx.ts');
const { lookAt, setAppConnectors } = await import('../../src/core/appConnectors.ts');
const { WatchHub } = await import('../../src/plugins/watchers/hub.ts');
const { onChanged } = await import('../../src/bus.ts');
const changes: string[] = [];
onChanged((what) => changes.push(what));
type NewSignal = import('../../src/plugins/watchers/watchers.ts').NewSignal;

const arrivals: { source: string; ids: string[] }[] = [];
sig.onArrival('test', (a) => { arrivals.push({ source: a.source, ids: a.fresh.map((s) => s.id) }); });
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
const count = (where = '1=1') => (db.prepare(`SELECT COUNT(*) AS c FROM signals WHERE ${where}`).get() as { c: number }).c;

// The fixtures' times move with the clock: the summary pass and the followed threads keep only the last 3 days, so
// fixed dates made this test fail 3 days after they were written. Every date and every Slack ts moves by the same
// amount, so they keep their order and spacing, and stay as old as they were when the test was written.
const SHIFT = Date.now() - Date.parse('2026-11-20T01:30:00Z');
const when = (iso: string, plusMs = 0) => new Date(Date.parse(iso) + SHIFT + plusMs).toISOString();
/** The first seven digits of the fixtures' Slack ts, moved by SHIFT: `${P}300.000500` was 1795000300.000500. */
const P = String(Math.round((1795000000e3 + SHIFT) / 1e6));

const C = 'C0TEAM';
const ROOT = `${P}000.000100`;
const msg = (n: number, author = 'Ana', text = `message ${n}`): NewSignal => ({
  id: `slack:${C}/${ROOT.slice(0, -1)}${n}`, source: 'slack', kind: n === 0 ? 'mention' : 'reply', title: `${author} wrote`, text, url: null, author,
  at: when('2026-11-18T17:00:00Z', n * 60_000), sourceKey: `slack:${C}/${ROOT}`,
});

// 1.
sig.ingest('slack', { signals: [], baseline: true, commit: () => kv.set('t.cursor', 0) });
assert.equal(kv.get('t.cursor'), 0);
let n = sig.ingest('slack', { signals: [msg(0)], baseline: false, commit: () => kv.set('t.cursor', 1) });
assert.equal(n, 1);
assert.equal(kv.get('t.cursor'), 1, 'the cursor moves with the messages');
n = sig.ingest('slack', { signals: [msg(0)], baseline: false, commit: () => kv.set('t.cursor', 2) });
assert.equal(n, 0, 'the same message again is not new');
assert.equal(count(), 1);
assert.throws(() => sig.ingest('slack', { signals: [msg(1)], baseline: false, commit: () => { kv.set('t.cursor', 3); throw new Error('crash'); } }));
assert.equal(count(), 1, 'a failed store keeps nothing');
assert.equal(kv.get('t.cursor'), 2, 'and the cursor stays');
assert.equal(conv.get(`slack:${C}/${ROOT}`)!.count, 1, 'nor the conversation');
n = sig.ingest('slack', { signals: [msg(1)], baseline: false, commit: () => kv.set('t.cursor', 3) });
assert.equal(n, 1, 'the look done again stores it: nothing is missed');
await settle();
assert.deepEqual(arrivals.at(-1), { source: 'slack', ids: [msg(1).id] });

// 2.
for (const i of [2, 3, 4]) sig.ingest('slack', { signals: [msg(i, i === 3 ? 'Bo' : 'Ana')], baseline: false });
const c = conv.get(`slack:${C}/${ROOT}`)!;
assert.equal(c.count, 5);
assert.deepEqual(c.recent.map((m) => m.text), ['message 2', 'message 3', 'message 4'], 'the last three as written');
assert.equal(c.earlier, 2);
assert.match(c.summary ?? '', /^2 earlier messages from Ana; it began: "message 0"/);
const dm1: NewSignal = { id: `slack:D0BO/${P}100.000001`, source: 'slack', kind: 'dm', title: 'Bo messaged you', text: 'ping', url: null, author: 'Bo', at: when('2026-11-18T18:00:00.000Z'), sourceKey: `slack:D0BO/${P}100.000001` };
const dm2: NewSignal = { ...dm1, id: `slack:D0BO/${P}200.000001`, text: 'are you there?', at: when('2026-11-18T18:02:00.000Z'), sourceKey: `slack:D0BO/${P}200.000001` };
sig.ingest('slack', { signals: [dm1, dm2], baseline: false });
assert.equal(conv.get('slack:D0BO')!.count, 2, 'a one-to-one DM channel is one conversation');
// The summary writer runs after the messages are stored; a stand-in writes it here.
config.signals.threadSummary = true;
changes.length = 0;
await conv.summarizeDue(3, async (title, earlier) => `Ana and Bo on ${title}: ${earlier.length} lines`);
assert.ok(changes.includes('signals'), 'a written summary reaches the page at once');
assert.equal(conv.get(`slack:${C}/${ROOT}`)!.summary, 'Ana and Bo on Ana wrote: 2 lines');
config.signals.threadSummary = false;
const listed = sig.listSignals();
const convs = sig.conversationsFor(listed);
assert.ok(convs[`slack:${C}/${ROOT}`] && convs['slack:D0BO'], 'the page gets the conversations of its signals');
assert.equal(listed.find((s) => s.id === msg(4).id)!.conversation, `slack:${C}/${ROOT}`);
// While a message is being routed, the page also gets when LazyWhale got it: the card's time is when it was written.
const routing = listed.find((s) => s.id === msg(4).id)!;
assert.equal(routing.state, 'new');
assert.ok(routing.receivedAt && Date.parse(routing.receivedAt) > Date.parse(routing.at), 'when LazyWhale got it, after it was written');
// A message LazyWhale got right after it was written carries nothing more: the card's own time is right.
const gotNow = new Date().toISOString();
db.prepare("INSERT INTO signals (id, source, kind, title, text, url, author, at, source_key, state, created_at) VALUES ('slack:C0NOW/1.000001', 'slack', 'mention', 't', 'x', NULL, 'Ana', ?, NULL, 'new', ?)").run(gotNow, gotNow);
assert.equal(sig.listSignals().find((s) => s.id === 'slack:C0NOW/1.000001')!.receivedAt, undefined, 'got at once: no second time');
db.prepare("DELETE FROM signals WHERE id = 'slack:C0NOW/1.000001'").run();

// 3.
const note = sig.noteFor(msg(4), conv.get(`slack:${C}/${ROOT}`));
assert.equal(note.subtitle, 'Slack (5 messages)');
assert.equal(note.body, 'Ana wrote: message 4', 'the newest message as written');
assert.equal(note.tag, `signal:slack:${C}/${ROOT}`, 'one notification per conversation: a newer reply replaces it');
assert.equal(sig.noteFor(dm1, null).subtitle, 'Slack');

// 4.
const p = (source: string, kind: string, title = 't', text = '') => priorityOf({ source, kind, title, text } as never);
assert.ok(p('slack', 'dm') > p('slack', 'mention') && p('slack', 'mention') > p('slack', 'reply') && p('slack', 'reply') > p('github', 'review_request'));
assert.ok(p('github', 'review_request') > p('jira', 'mention') && p('jira', 'mention') > p('confluence', 'mention') && p('confluence', 'mention') > p('confluence', 'comment'));
assert.equal(p('jira', 'comment', 'INC-1', 'this is a P0 hotfix'), 65, 'urgent words add 15');
assert.equal(p('slack', 'dm', 'x', 'urgent'), 100, 'capped at 100');
assert.equal(bucketOf({ kind: 'dm', state: 'note' }), 'you');
assert.equal(bucketOf({ kind: 'reply', state: 'note' }), 'check');
assert.equal(bucketOf({ kind: 'pr_activity', state: 'note' }), 'fyi');
assert.equal(bucketOf({ kind: 'dm', state: 'handled' }), 'done');
assert.equal(bucketOf({ kind: 'mention', state: 'routed', verdict: 'task' }), 'you');
// A message a task has: with LazyWhale while the task is open, done once it is over, yours while the task is only suggested.
assert.equal(bucketOf({ kind: 'dm', state: 'routed', task: 'M-1' }, 'sleeping'), 'lazywhale');
assert.equal(bucketOf({ kind: 'dm', state: 'routed', task: 'M-1' }, 'waiting'), 'lazywhale');
assert.equal(bucketOf({ kind: 'review_request', state: 'task', task: 'M-1' }, 'archived'), 'done');
assert.equal(bucketOf({ kind: 'mention', state: 'task', task: 'M-1' }, 'proposed'), 'you');
assert.equal(bucketOf({ kind: 'dm', state: 'handled', task: 'M-1' }, 'running'), 'done');
assert.deepEqual(listed.slice(0, 2).map((s) => s.kind), ['dm', 'dm'], 'the page lists the most urgent first');
// Someone waiting on the user now skips the inbox's quiet wait: a Slack @mention or DM, and a hotfix review request.
const urgent = (source: string, kind: string, title = 't') => sig.inboxUrgent({ source, kind, title } as never);
assert.equal(urgent('slack', 'mention'), true, 'a Slack @mention goes at the next inbox tick');
assert.equal(urgent('slack', 'dm'), true, 'a Slack DM goes at the next inbox tick');
assert.equal(urgent('slack', 'reply'), false, 'a thread reply without a mention still waits to be batched');
assert.equal(urgent('github', 'mention'), false, 'only Slack mentions skip the wait');
assert.equal(urgent('github', 'review_request', 'hotfix: prod down'), true);
assert.equal(urgent('github', 'review_request', 'tidy a test'), false);
// The Slack read before routing is capped, so a mention is not held for the five-minute default.
const { SLACK_AROUND_RUN } = await import('../../src/plugins/watchers/context.ts');
assert.ok(SLACK_AROUND_RUN.timeoutMs <= 60_000, 'the Slack context read stops within a minute');
assert.equal(SLACK_AROUND_RUN.effort, 'low');

// 5.
const T2 = `${P}300.000100`;
const link = (ch: string, ts: string, thread?: string) => `https://x.slack.com/archives/${ch}/p${ts.replace('.', '')}${thread ? `?thread_ts=${thread}&cid=${ch}` : ''}`;
// As it stood before the plugin: the look goes on from there.
kv.set('signals.slack.seen', []);
kv.set('signals.slack.threads', { [`${C}/${T2}`]: { last: `${P}300.000200`, active: Date.now() / 1000 } });
kv.set('signals.slack.threadsAt', 0);
assert.deepEqual(threadsToRead(kv.get('signals.slack.threads')!, config.signals.slackThreadsMax), [{ channel: C, threadTs: T2, after: `${P}300.000200` }]);
const raw = (o: Record<string, unknown>) => ({ channel: '#team', channelId: C, author: 'Cy', authorId: 'U0CY', text: 'x', at: '', threadTs: null, url: null, bot: false, ...o });
const r5 = await pollSlack([
  // A reply in the followed thread, no @mention, no permalink: counts (asked for, ts after "after").
  raw({ kind: 'reply', ts: `${P}300.000300`, threadTs: T2, text: 'deployed, can you check?' }),
  // Not after the "after": already seen.
  raw({ kind: 'reply', ts: `${P}300.000150`, threadTs: T2 }),
  // A thread nobody asked for, without a permalink: not trusted.
  raw({ kind: 'reply', ts: `${P}999.000300`, threadTs: `${P}999.000100` }),
  // A bot reply.
  raw({ kind: 'reply', ts: `${P}300.000400`, threadTs: T2, bot: true }),
  // A reply that also @mentions the user: one signal, the mention.
  raw({ kind: 'reply', ts: `${P}300.000500`, threadTs: T2, text: '<@U0ME> ping', url: link(C, `${P}300.000500`, T2) }),
  raw({ kind: 'mention', ts: `${P}300.000500`, threadTs: T2, text: '<@U0ME> ping', url: link(C, `${P}300.000500`, T2) }),
  // The user's own reply, later: marks the thread handled.
  raw({ kind: 'mine', ts: `${P}300.000600`, threadTs: T2, authorId: 'U0ME', author: 'Me', url: link(C, `${P}300.000600`, T2) }),
  // He wrote in another channel: that thread is followed from now on.
  raw({ kind: 'mine', channelId: 'C0OPS', ts: `${P}400.000100`, authorId: 'U0ME', author: 'Me', url: link('C0OPS', `${P}400.000100`) }),
]);
assert.deepEqual(r5.signals.map((s) => [s.kind, s.id]), [['mention', `slack:${C}/${P}300.000500`], ['reply', `slack:${C}/${P}300.000300`]]);
assert.equal(r5.signals[1]!.url, `https://${config.signals.slackDomain}/archives/${C}/p${P}300000300?thread_ts=${T2}&cid=${C}`, 'a permalink is made for a reply without one');
assert.equal(r5.signals[1]!.sourceKey, `slack:${C}/${T2}`, 'the reply belongs to its thread');
assert.deepEqual(r5.handled?.map((h) => h.kind === 'slack' && h.threadTs), [T2, null]);
assert.equal(kv.get('connector.slack'), undefined, 'nothing is kept before the look is stored');
const fresh5 = sig.ingest('slack', r5);
assert.equal(fresh5, 2);
const threads = slackState().threads;
assert.ok(threads[`C0OPS/${P}400.000100`], 'his own message starts a followed thread');
assert.equal(threads[`${C}/${T2}`]!.last, `${P}300.000500`, 'the thread is read from the newest message read from it (his own later message came from a search)');
const state = (id: string) => (db.prepare('SELECT state FROM signals WHERE id = ?').get(id) as { state: string }).state;
assert.equal(state(`slack:${C}/${P}300.000300`), 'handled', 'he replied after it in the thread');
// His own reply drops a suggested task made from the message, but not a review: that is done by reviewing.
{
  const tasks = await import('../../src/tasks.ts');
  const mk = async (template: string, n: number) => {
    const { task } = await tasks.createTask({ title: `asked in a DM ${n}`, goal: 'g', template, start: false });
    db.prepare("INSERT INTO signals (id, source, kind, title, text, url, author, at, source_key, state, task, why, created_at, priority, category, bot) VALUES (?, 'slack', 'dm', 'DM from Jun', 'please look', NULL, 'Jun', ?, ?, 'task', ?, NULL, ?, 50, NULL, 0)")
      .run(`slack:D0JUN${n}/${P}500.000100`, new Date().toISOString(), `slack:D0JUN${n}/${P}500.000100`, task.id, new Date().toISOString());
    return task.id;
  };
  const review = await mk('pr-review', 1), other = await mk('reply', 2);
  sig.ingest('slack', { signals: [], handled: [{ kind: 'slack', channel: 'D0JUN1', threadTs: null, ts: `${P}500.000200` }, { kind: 'slack', channel: 'D0JUN2', threadTs: null, ts: `${P}500.000200` }] } as never);
  await settle();
  const st = (id: string) => (db.prepare('SELECT state FROM tasks WHERE id = ?').get(id) as { state: string }).state;
  assert.equal(st(review), 'proposed', 'answering "ok" in Slack is not the review: the task stays');
  assert.notEqual(st(other), 'proposed', 'a reply task he answered himself is dropped');
  assert.equal(state(`slack:D0JUN1/${P}500.000100`), 'handled', 'the message itself leaves his page either way');
}
await settle();
const arrivedBefore = arrivals.length;
assert.equal(sig.ingest('slack', r5), 0, 'the same look again adds nothing');
await settle();
assert.equal(arrivals.length, arrivedBefore + 1);
assert.deepEqual(arrivals.at(-1)!.ids, [], 'published with nothing new');

// 5b. A mention found by search in a followed thread does not move where the thread is read from: replies before it
// are not read yet. A thread new this look starts at its earliest row.
const base = Math.floor(Date.now() / 1000) - 3600;
const at5 = (n: number) => `${base + n}.000100`;
const T3 = at5(0), T4 = at5(50);
setSlackState({ threads: { [`${C}/${T3}`]: { last: T3, active: base } }, threadsAt: Date.now() });
const r5b = await pollSlack([
  raw({ kind: 'mention', ts: at5(20), threadTs: T3, text: '<@U0ME> see above', url: link(C, at5(20), T3) }),
  raw({ kind: 'mine', ts: at5(30), threadTs: T3, authorId: 'U0ME', author: 'Me', url: link(C, at5(30), T3) }),
  raw({ kind: 'mention', channelId: 'C0NEW', ts: at5(70), text: '<@U0ME> one', url: link('C0NEW', at5(70), T4) }),
  raw({ kind: 'mention', channelId: 'C0NEW', ts: at5(60), text: '<@U0ME> two', url: link('C0NEW', at5(60), T4) }),
]);
r5b.commit!();
const t5b = slackState().threads;
assert.equal(t5b[`${C}/${T3}`]!.last, T3, 'the unread reply before the mention is still read next time');
assert.equal(t5b[`${C}/${T3}`]!.active, Number(at5(30)), 'the thread is marked active');
assert.equal(t5b[`C0NEW/${T4}`]!.last, at5(60), 'a new thread starts at its earliest row');

// 5c. A mention counts when its text names him. Haiku sometimes copies the tag <@U0ME|Me Person> as plain text; his
// full name still counts (any case). A row that does not name him at all is not a mention.
const r5c = await pollSlack([
  raw({ kind: 'mention', channelId: 'C0REV', ts: at5(90), text: 'Hi Kai, and me person, could one of you review this?', url: link('C0REV', at5(90)) }),
  raw({ kind: 'mention', channelId: 'C0REV', ts: at5(85), text: 'Hi Kai and @Me Person, see the doc', url: link('C0REV', at5(85)) }),
  raw({ kind: 'mention', channelId: 'C0REV', ts: at5(80), text: 'Hi Kai, could you review this for Some Personnel?', url: link('C0REV', at5(80)) }),
]);
assert.deepEqual(r5c.signals.map((s) => s.id), [`slack:C0REV/${at5(90)}`, `slack:C0REV/${at5(85)}`], 'his name without the tag is a mention; a message that does not name him (only a longer word) is not');

// 6.
const hits = [
  { what: 'mention', id: '11', pageId: '11', pageTitle: 'Design', url: 'https://w/11', author: 'Di', authorId: 'di', at: when('2026-11-18T18:00:00Z'), text: '@me please review' },
  { what: 'comment', id: '21', pageId: '20', pageTitle: 'My page', url: 'https://w/20#21', author: 'Ed', authorId: 'ed', at: when('2026-11-18T18:01:00Z'), text: 'looks good', pageMine: true },
  { what: 'comment', id: '31', pageId: '30', pageTitle: 'Their page', url: 'https://w/30', author: 'Ed', authorId: 'ed', at: when('2026-11-18T18:02:00Z'), text: 'n/a', pageMine: false },
  { what: 'comment', id: '22', pageId: '20', pageTitle: 'My page', url: 'https://w/20#22', author: 'Me', authorId: 'me-1', at: when('2026-11-18T18:03:00Z'), text: 'thanks', pageMine: true },
  { what: 'comment', id: '23', pageId: '20', pageTitle: 'My page', url: 'https://w/20#23', author: 'Fay', authorId: 'fay', at: when('2026-11-18T18:04:00Z'), text: '@me one question', pageMine: true },
  { what: 'mention', id: '23', pageId: '20', pageTitle: 'My page', url: 'https://w/20#23', author: 'Fay', authorId: 'fay', at: when('2026-11-18T18:04:00Z'), text: '@me one question' },
] as const;
const cs = confluence.toMessages((_zh, en) => en, hits as never, 'me-1');
assert.deepEqual(cs.map((s) => [s.id, s.kind, s.sourceKey]), [
  ['confluence:mention:11', 'mention', 'confluence:11'], ['confluence:mention:23', 'mention', 'confluence:20'], ['confluence:comment:21', 'comment', 'confluence:20'],
]);
// The plugin's own code in this process; `given`: what it finds, instead of reading Confluence.
const pollConfluence = (given: unknown) => {
  setAppConnectors({ plugin: () => ({ id: 'lazywhale.confluence', on: true }), call: (_p, _id, a) => confluence.look(pluginCtx('confluence'), (a as { state: never }).state, undefined, given as never) });
  return lookAt('confluence');
};
const first = await pollConfluence(hits);
assert.equal(first.baseline, true, 'the first look is the baseline');
sig.ingest('confluence', first);
assert.equal(count("source = 'confluence' AND state = 'seen'"), 3);
const second = await pollConfluence([...hits, { what: 'comment', id: '24', pageId: '20', pageTitle: 'My page', url: 'https://w/20#24', author: 'Gus', authorId: 'gus', at: when('2026-11-18T18:05:00Z'), text: 'merged', pageMine: true }]);
assert.equal(second.baseline, false);
assert.equal(sig.ingest('confluence', second), 1, 'only the new comment');
assert.equal(conv.get('confluence:20')!.count, 3, 'comments on one page are one conversation');

// 7.
let looks = 0;
let release: (() => void) | null = null;
const late: NewSignal = { id: `slack:D0ZED/${P}500.000001`, source: 'slack', kind: 'dm', title: 'Zed messaged you', text: 'hello?', url: null, author: 'Zed', at: when('2026-11-18T19:00:00.000Z'), sourceKey: `slack:D0ZED/${P}500.000001` };
let clock = Date.now();
const hub = sig.makeHub([{
  id: 'slack', label: 'Slack', on: () => true, firstMs: 0,
  poll: async () => {
    looks++;
    if (looks === 1) await new Promise<void>((r) => { release = r; });
    return { signals: [late], baseline: false, commit: () => kv.set('t.zed', looks) };
  },
}], { now: () => clock, onDown: () => undefined, onRecovered: () => undefined, restore: {} });
hub.tick();
assert.equal(looks, 1);
clock += cadenceOf('slack').deadlineSec * 1000 + 1;
hub.tick();
assert.equal(hub.health()[0]!.state, 'retrying', 'the hung look was stopped');
release!();
await settle();
assert.equal(count(`id = '${late.id}'`), 0, "the stopped look's answer is dropped");
assert.equal(kv.get('t.zed'), undefined, 'and its cursor is not kept');
clock += 30_001;
hub.tick();
await settle();
assert.equal(looks, 2);
assert.equal(count(`id = '${late.id}'`), 1, 'the next look brings the message');
assert.equal(hub.health()[0]!.state, 'ok');
hub.stop();

// 8.
// Let the routing that section 7's message queued finish first: run late, it would take this section's rows with the
// real classifier (no model here) and mark them "Dispatch failed". An empty id list routes nothing.
await sig.routeSignals([], async () => []);
const { now: nowIso } = await import('../../src/db.ts');
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, resident, created_at, updated_at) VALUES ('M-50', 50, 'old', 'g', 'generic', 'dropped', 0, ?, ?), ('M-51', 51, 'On-call watch', 'g', 'generic', 'running', 1, ?, ?)").run(nowIso(), nowIso(), nowIso(), nowIso());
const gh = (n: number) => {
  const id = `gh:mention:9${n}:2026-11-18T19:0${n}:00Z`;
  db.prepare("INSERT INTO signals (id, source, kind, title, text, url, author, at, source_key, state, created_at) VALUES (?, 'github', 'mention', ?, 'please look', ?, 'Hal', ?, ?, 'new', ?)")
    .run(id, `Hal mentioned you: repo#${n} thing ${n}`, `https://github.com/o/repo${n}/pull/${n}`, nowIso(), `gh:o/repo${n}#${n}`, nowIso());
  return id;
};
const toGone = gh(1), toDropped = gh(2), toResident = gh(3);
const targets: Record<string, string> = { [toGone]: 'M-99', [toDropped]: 'M-50', [toResident]: 'M-51' };
await sig.routeSignals([toGone, toDropped, toResident], async (groups) => groups.map((g) => ({ id: g.id, intent: 'route' as const, task: targets[g.signals[0]!.id], why: 'same PR' })));
const routed = (id: string) => db.prepare('SELECT state, task, why FROM signals WHERE id = ?').get(id) as { state: string; task: string | null; why: string | null };
for (const id of [toGone, toDropped, toResident]) {
  assert.equal(routed(id).state, 'note', `${targets[id]}: shown to the user, not filed as seen`);
  assert.equal(routed(id).task, null);
  assert.match(routed(id).why ?? '', /gone or cannot take messages/);
}
assert.equal((db.prepare("SELECT state FROM tasks WHERE id = 'M-50'").get() as { state: string }).state, 'dropped', 'a dropped task is not reopened');

// 9.
const asked: string[] = [];
const pages = await confluence.findAll('type = comment', async (path) => {
  asked.push(path);
  const n = asked.length;
  return { results: [{ id: `c${n}`, type: 'comment', title: '' }], _links: n < 3 ? { next: `/rest/api/content/search?cursor=p${n + 1}` } : {} };
});
assert.deepEqual(pages.map((c) => c.id), ['c1', 'c2', 'c3'], 'every page of results is read');
assert.match(decodeURIComponent(asked[0]!), /type = comment ORDER BY lastmodified DESC/, 'newest first');
assert.equal(asked[1], '/wiki/rest/api/content/search?cursor=p2', 'the next page under the wiki base');
const { allPages } = await import('../../../../plugins/github/src/index.ts');
const got = await allPages(async (page) => (page < 3 ? Array.from({ length: 2 }, (_, i) => `${page}.${i}`) : ['3.0']), 2);
assert.deepEqual(got, ['1.0', '1.1', '2.0', '2.1', '3.0'], 'GitHub pages are read until one comes back short');

// 10.
kv.set('connector.slack.note', 'Slack thread replies were not read: missing_scope');
assert.equal(sig.watchHealth().find((w) => w.source === 'slack')?.error, 'Slack thread replies were not read: missing_scope', 'shown on the Slack chip');
kv.set('connector.slack.note', null);
assert.equal(sig.watchHealth().find((w) => w.source === 'slack')?.error, null);

console.log('watch: all passed');
process.exit(0);

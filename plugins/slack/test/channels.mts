/*
 * Watched Slack channels (plugins/slack/src/channels.ts, and how watchers.ts stores what they bring), on a
 * throwaway data folder with a stand-in for the Slack Web API; nothing reaches Slack:
 * 1. The first look at a channel brings nothing in and remembers where the channel and its threads stand.
 * 2. A new top-level message comes in once, as kind `channel` with the channel's category, with what its attachments
 *    say; a bot's post counts (an alert is one).
 * 3. New replies in a thread come in, each once, also in a thread that began before the first look; a thread is read
 *    from where the last read ended.
 * 4. What is addressed to the user is left to the Slack watcher: a person's message that @mentions him, a person's
 *    reply in a thread that watcher follows, and his own messages.
 * 5. A look that fails part way moves no cursor: the same messages come with the next look.
 * 7. A busy channel: new messages are read from the cursor forward through every page, so none is left behind.
 * 6. Stored: a channel message is a note with its category, is not in the Messages list or its count, goes to no
 *    listener (no routing, no notification) and is on the bus; a mention in a watched channel gets the category too.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CONFIG=<config with me.slackUserId U0ME, signals.notify false> npx tsx plugins/slack/test/channels.mts
 */
import assert from 'node:assert/strict';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../../app/server/src/config.ts');
assert.equal(config.me.slackUserId, 'U0ME', 'LAZYWHALE_CONFIG must set me.slackUserId to U0ME');
const { db, kv } = await import('../../../app/server/src/db.ts');
const { messageText } = await import('../src/channels.ts');
const { pollChannels, setSlackState } = await import('../../../app/server/test/lib/slacklook.ts');
const watchers = await import('../../../app/server/src/plugins/watchers/watchers.ts');
const bus = await import('../../../app/server/src/core/bus.ts');
const { TOPIC } = await import('../../../app/server/src/core/contracts.ts');
type Msg = import('../src/channels.ts').ChannelMsg;
const step = (s: string) => console.log(`ok  ${s}`);

(config.signals as { slackChannels: unknown }).slackChannels = [{ id: 'C0ALERT', name: 'alerts', category: 'oncall' }];
// An hour ago: the page lists the last day of channel messages.
const T0 = Math.floor(Date.now() / 1000) - 3600;
const ts = (s: number) => `${T0 + s}.000100`;
/** The channel as Slack has it: top-level messages, and replies by thread. */
const chan: { top: Msg[]; replies: Record<string, Msg[]> } = { top: [], replies: {} };
let failReplies = false;
const calls: string[] = [];
const call = (async (method: string, params: Record<string, string | number>) => {
  calls.push(method);
  if (method === 'users.info') return { ok: true, user: { real_name: params.user === 'U0BOB' ? 'Bob' : 'Someone', is_bot: false } };
  if (method === 'conversations.history') {
    return { ok: true, has_more: false, messages: chan.top.filter((m) => Number(m.ts) > Number(params.oldest)).map((m) => {
      const r = chan.replies[m.ts] ?? [];
      return r.length ? { ...m, thread_ts: m.ts, reply_count: r.length, latest_reply: r.at(-1)!.ts } : m;
    }) };
  }
  if (method === 'conversations.replies') {
    if (failReplies) throw new Error('Slack conversations.replies: ratelimited');
    const parent = chan.top.find((m) => m.ts === params.ts)!;
    return { ok: true, messages: [parent, ...(chan.replies[String(params.ts)] ?? []).filter((m) => Number(m.ts) > Number(params.oldest))] };
  }
  throw new Error(`unexpected ${method}`);
}) as import('../src/search.ts').SlackCall;
/** One look, stored the way the hub stores it. */
const look = async (at: number) => { const r = await pollChannels(call, T0 + at); return { r, fresh: watchers.ingest('channels', r) }; };
const stored = () => db.prepare("SELECT id, kind, state, category, text, source_key AS sourceKey FROM signals ORDER BY at").all() as { id: string; kind: string; state: string; category: string | null; text: string; sourceKey: string }[];

// 1. The first look brings nothing in.
chan.top.push({ ts: ts(10), bot_id: 'B1', username: 'Opsgenie', text: '', attachments: [{ title: '#101: latency high', text: 'Priority: P1', fields: [{ title: 'Tags', value: 'PAGER' }] }] });
chan.replies[ts(10)] = [{ ts: ts(20), user: 'U0BOB', text: 'looking', thread_ts: ts(10) }];
assert.equal((await look(60)).fresh, 0);
assert.equal(stored().length, 0, 'what was there before the first look is not brought in');
step('the first look only records where the channel stands');

// 2. A new top-level message, a bot's, with its attachment text.
assert.equal(messageText(chan.top[0]!), '#101: latency high\nPriority: P1\nTags: PAGER');
chan.top.push({ ts: ts(100), bot_id: 'B1', username: 'Opsgenie', text: '', attachments: [{ title: '#102: kafka lag', text: 'Priority: P2' }] });
assert.equal((await look(120)).fresh, 1);
assert.equal((await look(180)).fresh, 0, 'the same message does not come twice');
const a = stored()[0]!;
assert.deepEqual([a.id, a.kind, a.state, a.category, a.sourceKey], ['slack:C0ALERT/' + ts(100), 'channel', 'note', 'oncall', 'slack:C0ALERT/' + ts(100)]);
assert.match(a.text, /#102: kafka lag\nPriority: P2/);
step('a new post comes in once, as a channel message with its category and attachment text');

// 3. Replies: in the new thread, and in the thread that began before the first look.
chan.replies[ts(100)] = [{ ts: ts(130), user: 'U0BOB', text: 'acked, checking the consumer', thread_ts: ts(100) }];
chan.replies[ts(10)]!.push({ ts: ts(140), user: 'U0BOB', text: 'root cause: a bad deploy', thread_ts: ts(10) });
// Old threads are listed again every five minutes.
assert.equal((await look(400)).fresh, 2);
const replies = stored().filter((s) => s.id !== a.id);
assert.deepEqual(replies.map((s) => s.sourceKey).sort(), ['slack:C0ALERT/' + ts(10), 'slack:C0ALERT/' + ts(100)].sort(), 'a reply belongs to its thread');
assert.ok(!stored().some((s) => s.text === 'looking'), 'a reply from before the first look stays out');
calls.length = 0;
assert.equal((await look(460)).fresh, 0);
assert.ok(!calls.includes('conversations.replies'), 'a thread with nothing new is not read again');
step('thread replies come in once each, from where the last read ended');

// 4. What is addressed to the user is the Slack watcher's.
chan.top.push({ ts: ts(300), user: 'U0BOB', text: 'hey <@U0ME> can you look at #102?' });
chan.top.push({ ts: ts(310), user: 'U0ME', text: 'on it' });
chan.top.push({ ts: ts(320), bot_id: 'B1', username: 'Opsgenie', text: 'paging <@U0ME>' });
setSlackState({ threads: { [`C0ALERT/${ts(100)}`]: { last: ts(130), active: T0 + 130 } } });
chan.replies[ts(100)]!.push({ ts: ts(330), user: 'U0BOB', text: 'fixed now', thread_ts: ts(100) });
assert.equal((await look(800)).fresh, 1, 'only the bot post is taken here');
assert.ok(stored().some((s) => s.id === 'slack:C0ALERT/' + ts(320)), 'a bot that names him is still a channel message (the Slack watcher drops bots)');
setSlackState({ threads: {} });
step('his own messages, mentions of him and replies in his threads are left to the Slack watcher');

// 5. A look that fails part way is done again.
chan.top.push({ ts: ts(400), bot_id: 'B1', username: 'Opsgenie', text: '#103: disk full' });
chan.replies[ts(10)]!.push({ ts: ts(410), user: 'U0BOB', text: 'reverted', thread_ts: ts(10) });
failReplies = true;
await assert.rejects(look(1200), /ratelimited/);
assert.ok(!stored().some((s) => s.text === '#103: disk full'), 'nothing of a failed look is kept');
failReplies = false;
assert.equal((await look(1560)).fresh, 2, 'the next look brings both');
step('a look that fails part way moves no cursor');

// 6. How they are stored and shown.
assert.equal(watchers.listSignals().length, 0, 'channel messages are not in the Messages list');
assert.equal(watchers.listChannelSignals('oncall').length, stored().length);
assert.equal(watchers.listChannelSignals('other').length, 0);
let heard = 0; const onBus: string[] = [];
watchers.onArrival('test', ({ fresh }) => { heard += fresh.length; });
bus.on(TOPIC.messagesArrived, (m: { ids: string[] }) => { onBus.push(...m.ids); });
chan.top.push({ ts: ts(500), bot_id: 'B1', username: 'Opsgenie', text: '#104: oom' });
await look(1900);
await new Promise((r) => setTimeout(r, 50));
assert.equal(heard, 0, 'no listener (routing, notification, summary) gets a channel message');
assert.deepEqual(onBus, ['slack:C0ALERT/' + ts(500)], 'it is on the bus for whoever wants it');
// A mention in the watched channel, as the Slack watcher brings it.
watchers.ingest('slack', { baseline: false, signals: [{ id: 'slack:C0ALERT/' + ts(300), source: 'slack', kind: 'mention', title: 'Bob mentioned you in #alerts', text: 'hey can you look', url: null, author: 'Bob', at: new Date((T0 + 300) * 1000).toISOString(), sourceKey: 'slack:C0ALERT/' + ts(300) }] });
const mention = stored().find((s) => s.kind === 'mention')!;
assert.deepEqual([mention.state, mention.category], ['new', 'oncall'], 'a mention there keeps its kind and gets the category');
assert.equal(watchers.listSignals().length, 1, 'and it is in the Messages list');
// The Slack watcher's check for deleted messages (what its searches no longer find) leaves channel messages alone.
const before = stored().filter((x) => x.kind === 'channel').map((x) => x.state);
for (let i = 0; i < 2; i++) watchers.markGone({ keys: new Set(), dmFrom: 0, mentionFrom: 0 });
assert.deepEqual(stored().filter((x) => x.kind === 'channel').map((x) => x.state), before, 'a channel message no search finds is not taken for deleted');
step('stored as notes with a category, outside the Messages list, on the bus only');

// 7. A busy channel: 450 new posts since the last look, handed out 200 a page, oldest page first.
(config.signals as { slackChannels: unknown }).slackChannels = [{ id: 'C0BUSY', name: 'busy', category: 'oncall' }];
const busy: Msg[] = [];
const paged = (async (method: string, params: Record<string, string | number>) => {
  if (method === 'users.info') return { ok: true, user: { real_name: 'x' } };
  if (method !== 'conversations.history') return { ok: true, messages: [] };
  if (params.oldest === undefined) return { ok: true, messages: busy.slice(-1) };
  const after = busy.filter((m) => Number(m.ts) > Number(params.oldest));
  const from = Number(params.cursor ?? 0);
  // Within a page newest first, the pages oldest first: how Slack answers when `oldest` is given.
  return { ok: true, messages: after.slice(from, from + 200).reverse(), has_more: from + 200 < after.length, response_metadata: { next_cursor: from + 200 < after.length ? String(from + 200) : '' } };
}) as import('../src/search.ts').SlackCall;
busy.push({ ts: ts(2000), bot_id: 'B1', text: 'first' });
watchers.ingest('channels', await pollChannels(paged, T0 + 2100));
for (let i = 1; i <= 450; i++) busy.push({ ts: `${T0 + 2100 + i}.000100`, bot_id: 'B1', text: `post ${i}` });
const got = await pollChannels(paged, T0 + 2700);
assert.equal(got.signals.length, 450, 'every new post is read, across three pages');
assert.equal(got.signals.at(-1)!.text, 'post 450', 'up to the newest');
step('a busy channel is read through every page, up to its newest post');

// 8. The plugin in its own process, reading Slack with the user's key: LazyWhale makes the calls, and only reads.
{
  const { writeFileSync } = await import('node:fs');
  const { join, resolve } = await import('node:path');
  const { getApp, viaOf } = await import('../../../app/server/src/core/appReads.ts');
  const { lookAt, MINE, setAppConnectors } = await import('../../../app/server/src/core/appConnectors.ts');
  const { names } = await import('../../../app/server/src/slackNames.ts');
  const x = await import('../../../app/server/src/core/extensions.ts');
  const file = join(process.env.LAZYWHALE_DATA!, 'key');
  writeFileSync(file, 'made-up', { mode: 0o600 });
  Object.assign(config.signals as object, { slackVia: 'api', slackTokenFile: file, slackChannels: [{ id: 'C0PLUG', name: 'plug', category: 'oncall' }] });
  const asked: string[] = [];
  const now = Math.floor(Date.now() / 1000), at = (n: number) => `${now + n}.000100`;
  const link = (ch: string, t: string, thread?: string) => `https://x.slack.com/archives/${ch}/p${t.replace('.', '')}${thread ? `?thread_ts=${thread}&cid=${ch}` : ''}`;
  let noScope = false;
  const dm = { ts: at(-500), user: 'U0BOBSMITH', text: 'are you there?', permalink: link('D0BOB', at(-500)), channel: { id: 'D0BOB', name: 'U0BOBSMITH', is_im: true, user: 'U0BOBSMITH' } };
  let dms: unknown[] = [];
  const answer = (method: string, q: URLSearchParams): object => {
    if (method === 'users.info') return { user: { real_name: { U0BOBSMITH: 'Bob', U0ME: 'Me Person' }[q.get('user')!] } };
    if (method === 'auth.test') return { user: 'me', team: 'Example' };
    if (method === 'search.messages') {
      const s = q.get('query')!;
      const matches = s.startsWith('is:dm') ? dms : s.startsWith('from:') ? [{ ts: at(-400), user: 'U0ME', text: 'on it', permalink: link('C0OPSROOM', at(-400), at(-900)), channel: { id: 'C0OPSROOM', name: 'ops' } }] : [];
      return { messages: { matches: matches.map((m) => ({ ...m as object, blocks: ['x'.repeat(1000)] })), paging: { pages: 1 } } };
    }
    if (method === 'conversations.replies' && q.get('channel') === 'C0OPSROOM') return noScope ? { ok: false, error: 'missing_scope' } : { messages: [{ ts: at(-300), user: 'U0BOBSMITH', text: 'thanks, works now', thread_ts: at(-900) }] };
    if (method === 'conversations.history') return { messages: [{ ts: at(-50), user: 'U0BOBSMITH', text: 'hello' }, ...(q.get('oldest') ? [{ ts: at(-40), bot_id: 'B1', username: 'Opsgenie', text: '#200' }] : [])] };
    return { messages: [] };
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (u: string | URL) => {
    const url = new URL(String(u));
    assert.equal(url.host, 'slack.com', 'only Slack is asked');
    const method = url.pathname.replace('/api/', '');
    asked.push(method);
    return Response.json({ ok: true, ...answer(method, url.searchParams) });
  }) as typeof fetch;

  assert.equal(await viaOf('slack'), 'token');
  const none = new AbortController().signal;
  for (const path of ['/api/chat.postMessage?channel=C0OPSROOM&text=x', '/api/users.info/../chat.postMessage?text=x', '/api/search.messages%2f..%2fchat.postMessage', '//evil.example/api/users.info', 'https://evil.example/api/users.info', '/api/files.list']) {
    await assert.rejects(getApp('slack', path, undefined, none), /is not a read that a plugin may make/, path);
  }
  await assert.rejects(getApp('slack', '/api/users.info?user=U0BOBSMITH', {}, none), /is not a read/, 'nothing is posted');
  assert.deepEqual(asked, [], 'none of those reached Slack');
  assert.ok(!JSON.stringify(await getApp('slack', '/api/search.messages?query=is:dm', undefined, none)).includes('xxxx'), 'the bulk no plugin reads is left out');

  // Where the old reader stood: what it had seen does not come again.
  kv.set('connector.slack', null); kv.set('connector.channels', null);
  kv.set('signals.slack.seen', [`D0BOB/${at(-600)}`]);
  kv.set('signals.slack.threads', { [`C0OPSROOM/${at(-900)}`]: { last: at(-900), active: now - 900 } });
  kv.set('signals.slack.threadsAt', 0);
  kv.set('signals.slackChannels.pos', { C0PLUG: { top: at(-50), threads: {}, scanAt: now } });
  dms = [{ ...dm, ts: at(-600), text: 'an old one', permalink: link('D0BOB', at(-600)) }, dm];
  x.loadExtensions({ log: () => undefined, roots: [{ dir: resolve(import.meta.dirname, '../..'), builtIn: true }] });
  x.startExtensions();
  setAppConnectors({ plugin: () => ({ id: 'lazywhale.slack', on: true, connectors: ['slack', 'channels'] }), call: (p, id, a, signal) => x.callPlugin(p, 'connector', id, a, undefined, signal) });
  const r = await lookAt('slack', { signal: AbortSignal.timeout(60_000), attempt: 1 });
  assert.equal(r.baseline, false, 'it goes on from where the old reader stood');
  assert.deepEqual(r.signals.map((m) => [m.kind, m.id, m.author]).sort(), [['dm', `slack:D0BOB/${at(-500)}`, 'Bob'], ['reply', `slack:C0OPSROOM/${at(-300)}`, 'Bob']]);
  assert.ok(r.present?.keys.has(`D0BOB/${at(-600)}`), 'what is still there is known, to spot a deleted message');
  assert.equal(names('<#C0OPSROOM>'), '#C0OPSROOM', 'nothing is kept before the look is stored');
  watchers.ingest('slack', r);
  assert.deepEqual([names('<#C0OPSROOM>'), names('<@U0BOBSMITH>')], ['#ops', '@Bob'], 'the names it met are kept for the page');
  assert.ok(kv.get<{ ts: string }[]>(MINE)!.some((m) => m.ts === at(-400)), 'what he sent himself is kept, for the check of a waiting card');
  const c = await lookAt('channels', { signal: AbortSignal.timeout(60_000), attempt: 1 });
  assert.deepEqual(c.signals.map((m) => [m.id, m.category, m.bot]), [[`slack:C0PLUG/${at(-40)}`, 'oncall', true]], 'the channel too goes on from its old place');

  // A key that may not read threads: the look works, and the row says what is missing until it is there.
  const st = kv.get<{ threadsAt: number }>('connector.slack')!;
  noScope = true; kv.set('connector.slack', { ...st, threadsAt: 0 });
  watchers.ingest('slack', await lookAt('slack'));
  const note = () => watchers.watchHealth().find((w) => w.source === 'slack')?.error ?? kv.get<string | null>('connector.slack.note');
  assert.match(note() ?? '', /channels:history/);
  noScope = false; kv.set('connector.slack', { ...kv.get<object>('connector.slack'), threadsAt: 0 });
  watchers.ingest('slack', await lookAt('slack'));
  assert.equal(note() ?? null, null);
  globalThis.fetch = realFetch;
  await x.stopExtensions();
  step('the plugin in its own process: reads only, goes on from the old place, says what it could not read');
}

// 8. One channel that cannot be read does not stop the others, keeps its place, and is named.
{
  const { config: cfg } = await import('../../../app/server/src/config.ts');
  (cfg.signals as { slackChannels: unknown }).slackChannels = [{ id: 'C0GONE', name: 'gone', category: 'oncall' }, { id: 'C0ALERT', name: 'alerts', category: 'oncall' }];
  const some = (async (method: string, params: Record<string, string | number>) => { if (params.channel === 'C0GONE') throw new Error('Slack conversations.history: channel_not_found'); return call(method, params); }) as typeof call;
  watchers.ingest('channels', await pollChannels(some, T0 + 2990)); // where the channel stands
  chan.top.push({ ts: ts(3000), bot_id: 'B1', username: 'Opsgenie', text: 'after the broken one' });
  const r = await pollChannels(some, T0 + 3060);
  watchers.ingest('channels', r);
  assert.ok(JSON.stringify(r).includes('after the broken one'), 'the other channel is read');
  assert.match(kv.get<string>('connector.channels.note') ?? '', /#gone/);
  (cfg.signals as { slackChannels: unknown }).slackChannels = [{ id: 'C0GONE', name: 'gone', category: 'oncall' }];
  await assert.rejects(pollChannels(some, T0 + 3120), /channel_not_found/, 'none could be read: the look fails');
  step('one channel that cannot be read does not stop the others');
}

console.log('channels: all passed');
process.exit(0);

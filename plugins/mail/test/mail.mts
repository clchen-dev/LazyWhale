/*
 * QQ Mail and personal Gmail, read over IMAP (core/mailbox.ts, plugins/mail), against a small mail server of its own on
 * 127.0.0.1 (lib/fakeimap.ts), on a throwaway data folder and a stand-in Keychain; no mail service is reached.
 * 1. Connecting: which addresses and codes are taken; a refused code keeps nothing; the code is in the Keychain only.
 * 2. QQ Mail through the watchers: the first look is the baseline; later mail to the user is "mail", a copy "cc", an
 *    answer in a conversation he wrote in "reply"; newsletters and automatic mail are left out; his answer marks it
 *    handled; the text comes without the quoted mail, whatever its character set.
 * 3. Personal Gmail: its own conversations, and the promotions tab left out.
 * 4. Nothing but reading is ever asked of the mail server.
 * 5. A code that stops working: LazyWhale stops signing in after three refusals; a new code starts it again.
 * 6. Disconnecting, or another address, starts anew; a look that was still under way brings nothing back.
 * 7. The Connections page's rows, before and after.
 * 8. Plain text out of HTML and quotes, in time that goes with the length.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-mail npx tsx plugins/mail/test/mail.mts
 */
import assert from 'node:assert/strict';
import { fakeImap, type FakeBox, type FakeMail, type Who } from '../../../app/server/test/lib/fakeimap.ts';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
process.env.LAZYWHALE_LANG ??= 'en';
const { db, kv } = await import('../../../app/server/src/db.ts');
const { setSettings } = await import('../../../app/server/src/settings.ts');
const box = await import('../../../app/server/src/core/mailbox.ts');
const { keychain } = await import('../../../app/server/src/core/addedTools.ts');
const { forget, lookAt, setAppConnectors } = await import('../../../app/server/src/core/appConnectors.ts');
const sig = await import('../../../app/server/src/plugins/watchers/watchers.ts');
const { listConnections, testConnection } = await import('../../../app/server/src/plugins/watchers/connections.ts');
const plugin = await import('../src/index.ts');
const { newPart, plainOf } = await import('../src/text.ts');
const { pluginCtx } = await import('../../../app/server/test/lib/pluginctx.ts');
const step = (s: string) => console.log(`ok  ${s}`);
setSettings({ lang: 'en' });

const chain = new Map<string, string>();
keychain.get = async (a) => chain.get(a) ?? null;
keychain.set = async (a, v) => { chain.set(a, v); };
keychain.remove = async (a) => { chain.delete(a); };

const CODE = 'abcd'.repeat(4), OTHER = 'wxyz'.repeat(4);
const ME: Who = ['Me', '10001@qq.com'], ANN: Who = ['Ann', 'ann@example.com'], BOB: Who = ['', 'bob@example.com'], TEAM: Who = ['Team', 'team@example.com'];
const ago = (min: number) => Date.now() - min * 60_000;
let uid = 100;
const mail = (o: Partial<FakeMail> & { id: string }): FakeMail => ({ uid: ++uid, at: ago(1), from: ANN, to: [ME], subject: 'Question', text: 'Can you check?', ...o, id: `<${o.id}>` });
const qq: FakeBox = { address: ME[1], code: CODE, folders: { INBOX: { flags: '', mails: [] }, 'Sent Messages': { flags: '', mails: [] } } };
const inbox = qq.folders.INBOX!.mails, sent = qq.folders['Sent Messages']!.mails;
const server = await fakeImap([qq]);
Object.assign(box.BOXES.qqmail, { host: '127.0.0.1', port: server.port, secure: false });

// 1. Connecting.
const conns = server.conns;
await assert.rejects(box.connectBox('qqmail', '', CODE), /address first/);
await assert.rejects(box.connectBox('qqmail', 'me@example.com', CODE), /not a QQ Mail address/);
await assert.rejects(box.connectBox('mygmail', 'me@company.example', CODE), /goes through Claude/);
await assert.rejects(box.connectBox('qqmail', '10001', 'short'), /does not look right/);
assert.equal(server.conns, conns, 'none of these reached the mail server');
await assert.rejects(box.connectBox('qqmail', '10001', OTHER), /did not accept this authorization code/);
assert.deepEqual([box.boxAddress('qqmail'), chain.size], [null, 0], 'a refused code keeps nothing');
assert.deepEqual(await box.connectBox('qqmail', ' 10001 ', CODE.replace(/.{4}/g, '$& ')), { address: '10001@qq.com', changed: true });
assert.deepEqual([...chain], [['mail:qqmail', CODE]]);
assert.ok(!JSON.stringify(db.prepare('SELECT * FROM kv').all()).includes(CODE), 'the code is in the Keychain only');
await assert.rejects(box.connectBox('qqmail', '10001', OTHER), /did not accept/);
assert.equal(chain.get('mail:qqmail'), CODE, 'a wrong new code leaves the working one');
step('connecting: wrong addresses never reach a server, a refused code keeps nothing, a good one is in the Keychain only');

// 2. QQ Mail through the watchers.
const ctx = pluginCtx('mail');
setAppConnectors({ plugin: (id) => (box.isBox(id) ? { id: 'lazywhale.mail', on: true } : null), call: async (_p, id, a, signal) => ('state' in (a as object) ? plugin.look(ctx, id as 'qqmail', (a as { state: never }).state, signal) : { account: (await ctx.apps.get<{ address: string }>(id, '/me')).address }) as never });
const poll = async (id: 'qqmail' | 'mygmail' = 'qqmail') => sig.ingest(id, await lookAt(id));
const state = (id: string) => (db.prepare('SELECT state FROM signals WHERE id = ?').get(id) as { state: string } | undefined)?.state;
const rows = () => Object.fromEntries(sig.listSignals().map((s) => [s.id, s]));

inbox.push(mail({ id: 'old@x', at: ago(120) }));
sent.push(mail({ id: 'mine1@x', from: ME, to: [TEAM], subject: 'My plan', at: ago(180) }));
assert.equal(await poll(), 0, 'the first look is the baseline');
assert.equal(state('qqmail:old@x'), 'seen');

const gb = Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0xa3, 0xac, 0xc7, 0xeb, 0xbf, 0xb4, 0xd2, 0xbb, 0xcf, 0xc2]); // 你好，请看一下 in GB18030
inbox.push(
  mail({ id: 'a1@x', subject: '合同', bytes: gb, charset: 'gb18030' }),
  mail({ id: 'a2@x', from: BOB, to: [TEAM], cc: [ME], subject: 'FYI', text: 'Only so you know' }),
  mail({ id: 'a3@x', from: BOB, to: [TEAM], subject: 'Re: My plan', refs: ['<mine1@x>'], text: 'Looks good.\r\n\r\nOn Mon, 28 Dec 2026, Me <10001@qq.com> wrote:\r\n> the plan' }),
  mail({ id: 'a4@x', from: ['Shop', 'news@shop.example'], subject: 'Sale', headers: ['List-Unsubscribe: <mailto:x@shop.example>'] }),
  mail({ id: 'a5@x', from: ['Robot', 'robot@bank.example'], subject: 'Statement', headers: ['Auto-Submitted: auto-generated'] }),
  mail({ id: 'a6@x', from: ['', 'no-reply@bank.example'], subject: 'Code' }),
  mail({ id: 'a7@x', from: ANN, to: [ME], subject: '', text: undefined, html: '<style>p{}</style><p>Hello&nbsp;there</p><p>Second &amp; last</p>' }),
);
assert.equal(await poll(), 4);
let r = rows();
assert.deepEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'].map((x) => r[`qqmail:${x}@x`]?.kind ?? null), ['mail', 'cc', 'reply', null, null, null, 'mail']);
assert.deepEqual([r['qqmail:a1@x']!.source, r['qqmail:a1@x']!.bucket, r['qqmail:a1@x']!.title, r['qqmail:a1@x']!.text], ['qqmail', 'you', 'Ann emailed you: 合同', '你好，请看一下']);
assert.equal(r['qqmail:a2@x']!.title, 'bob@example.com copied you on: FYI');
assert.deepEqual([r['qqmail:a3@x']!.text, r['qqmail:a3@x']!.conversation], ['Looks good.', 'qqmail:mine1@x'], 'the quoted mail is cut off; the conversation is his');
assert.match(r['qqmail:a7@x']!.title, /\(no subject\)$/);
assert.equal(r['qqmail:a7@x']!.text, 'Hello there\nSecond & last');
assert.equal(await poll(), 0, 'and not again');
// An answer that names only the mail right before it still finds its conversation; his own answer handles it.
inbox.push(mail({ id: 'b1@x', from: ANN, to: [TEAM], subject: 'Re: My plan', inReplyTo: '<a3@x>', at: Date.now() }));
assert.equal(await poll(), 1);
assert.equal(rows()['qqmail:b1@x']!.conversation, 'qqmail:mine1@x');
sent.push(mail({ id: 'mine2@x', from: ME, to: [ANN], subject: 'Re: 合同', refs: ['<a1@x>'], at: Date.now() + 1000 }));
await poll();
assert.deepEqual([state('qqmail:a1@x'), state('qqmail:a2@x') === 'handled'], ['handled', false], 'his answer handles that conversation only');
step('QQ Mail: baseline, then mail, copies and answers; no newsletters or robots; his answer handles it; GB18030 and HTML read as text');

// 3. Personal Gmail.
const G: Who = ['Me', 'some.one@gmail.com'];
const gbox: FakeBox = { address: G[1], code: OTHER, gmail: true, folders: { INBOX: { flags: '\\HasNoChildren', mails: [] }, '[Gmail]/Sent Mail': { flags: '\\HasNoChildren \\Sent', mails: [] } } };
const gserver = await fakeImap([gbox]);
Object.assign(box.BOXES.mygmail, { host: '127.0.0.1', port: gserver.port, secure: false });
await box.connectBox('mygmail', 'Some.One@gmail.com', OTHER);
await poll('mygmail');
const T1 = '1880000000000000001', hex = BigInt(T1).toString(16);
gbox.folders.INBOX!.mails.push(
  mail({ id: 'g1@x', to: [['', 'someone+shop@gmail.com']], thread: T1 }),
  mail({ id: 'g2@x', to: [G], thread: '1880000000000000002', tab: 'promotions' }),
  mail({ id: 'g3@x', to: [G], thread: '1880000000000000003', tab: 'updates' }),
);
assert.equal(await poll('mygmail'), 1);
r = rows();
assert.deepEqual([r['mygmail:g1@x']!.kind, r['mygmail:g1@x']!.conversation, r['mygmail:g1@x']!.url], ['mail', `mygmail:${hex}`, `https://mail.google.com/mail/?authuser=some.one%40gmail.com#all/${hex}`]);
gbox.folders['[Gmail]/Sent Mail']!.mails.push(mail({ id: 'gs@x', from: G, to: [ANN], thread: T1, at: Date.now() + 1000 }));
await poll('mygmail');
assert.equal(state('mygmail:g1@x'), 'handled');
step('personal Gmail: its own conversations and links, promotions and automatic mail left out, his answer handles it');

// 4. Only reading.
const asked = new Set([...server.log, ...gserver.log].map((l) => l.replace(/^UID /, '').split(' ')[0]!));
assert.deepEqual([...asked].filter((c) => !['CAPABILITY', 'ID', 'AUTHENTICATE', 'NAMESPACE', 'LIST', 'LSUB', 'EXAMINE', 'SEARCH', 'FETCH', 'CLOSE', 'UNSELECT', 'NOOP', 'LOGOUT'].includes(c)), []);
assert.ok(asked.has('EXAMINE') && ![...server.log, ...gserver.log].some((l) => /BODY\[/.test(l)), 'folders are opened read only and no fetch marks a mail as read');
step('nothing but reading is asked of a mail server');

// 5. A code that stops working.
qq.code = OTHER;
for (let i = 0; i < 3; i++) await assert.rejects(lookAt('qqmail'), /did not accept/);
const before = server.signIns;
await assert.rejects(lookAt('qqmail'), /did not accept/);
assert.equal(server.signIns, before, 'after three refusals it no longer signs in by itself');
assert.deepEqual(await box.connectBox('qqmail', '10001@qq.com', OTHER), { address: '10001@qq.com', changed: false });
assert.equal(await poll(), 0, 'the new code goes on where it was');
step('a refused code: three tries, then no more until a new code is given');

// 6. Anew.
const place = () => kv.get<{ me: string } | null>('connector.qqmail');
assert.ok(place());
const under = lookAt('qqmail');
forget('qqmail');
await under;
assert.equal(place() ?? null, null, 'a look under way does not bring the old place back');
await box.disconnectBox('qqmail');
assert.deepEqual([box.boxAddress('qqmail'), chain.has('mail:qqmail')], [null, false]);
await assert.rejects(box.readBox('qqmail', '/me', AbortSignal.timeout(5000)), /not connected yet/);
step('disconnecting forgets address, code and place, whatever is under way');

// 7. The page's rows.
const rowOf = async (id: string) => (await listConnections([])).find((c) => c.id === id)!;
let c = await rowOf('qqmail');
assert.deepEqual([c.state, c.account, c.via.kind, c.lastOkAt, c.connect!.steps.length], ['none', null, 'code', null, 3]);
c = await rowOf('mygmail');
assert.deepEqual([c.state !== 'none', c.account], [true, 'some.one@gmail.com']);
assert.equal((await rowOf('github')).connect, null);
const t = await testConnection('mygmail', AbortSignal.timeout(10_000));
assert.deepEqual([t.ok, t.account], [true, 'some.one@gmail.com']);
step('the Connectors page: not connected with its steps, then connected with its address');

// 8. Text.
assert.equal(newPart('好的\n\n------------------ 原始邮件 ------------------\n发件人: "Ann"\n内容'), '好的');
assert.equal(newPart('Fine\n\nFrom: Ann\nSent: Monday\nTo: Me\nold'), 'Fine');
assert.equal(newPart('> all of it\n> quoted'), '> all of it\n> quoted', 'nothing but a quote stays');
assert.equal(plainOf('a<!-- x --><script>bad()</script>&#20320;&#x597d;&#xd800;<br>b'), 'a你好\nb');
const t0 = Date.now();
for (const evil of ['<'.repeat(200_000), '<script'.repeat(30_000), '<!--'.repeat(50_000), '&#'.repeat(100_000), '-'.repeat(200_000), 'on '.repeat(60_000)]) newPart(plainOf(evil));
assert.ok(Date.now() - t0 < 3000, `hostile mail took ${Date.now() - t0} ms`);
step('text: quotes cut off, HTML to text, hostile input in time');

server.close(); gserver.close();
process.exit(0);

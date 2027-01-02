/*
 * Notifications on the user's phone (app/server/src/push.ts), with a stand-in push service; nothing leaves this Mac:
 * 1. Only a push service's address is taken as a phone; joining twice is one phone.
 * 2. Nothing is sent while Remote access or its https address is off.
 * 3. What is sent can be read by that phone only, and carries a valid signature of this Mac; a tap's address is right.
 * 4. A desktop notification goes to the phone as well, also with the desktop's own off, and once.
 * 5. A card that waits on the user rings once, a little later; one decided before that, one only to read, one put aside
 *    and those there at the start do not. Several at once are one notification.
 * 6. A phone whose browser ended it is forgotten; another failure keeps it and is said.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx app/server/test/signals/push.mts
 */
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from 'node:crypto';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { QueueItem } from '@ws/shared';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
const { setSettings } = await import('../../src/settings.ts');
const { setRemote } = await import('../../src/core/remote.ts');
const { cardsNow, desktopNotify } = await import('../../src/notify.ts');
const p = await import('../../src/push.ts');
const step = (s: string) => console.log(`ok  ${s}`);
const soon = (ms = 60) => new Promise((r) => setTimeout(r, ms));

const ua = createECDH('prime256v1'); ua.generateKeys();
const auth = randomBytes(16);
const sub = (endpoint: string) => ({ endpoint, keys: { p256dh: ua.getPublicKey().toString('base64url'), auth: auth.toString('base64url') } });
/** What the phone's browser does with it. */
function open(body: Buffer) {
  const salt = body.subarray(0, 16), n = body[20]!, from = body.subarray(21, 21 + n), data = body.subarray(21 + n);
  const hk = (k: Buffer, s: Buffer, i: Buffer | string, l: number) => Buffer.from(hkdfSync('sha256', k, s, i, l));
  const ikm = hk(ua.computeSecret(from), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), from]), 32);
  const d = createDecipheriv('aes-128-gcm', hk(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), hk(ikm, salt, 'Content-Encoding: nonce\0', 12));
  d.setAuthTag(data.subarray(-16));
  const t = Buffer.concat([d.update(data.subarray(0, -16)), d.final()]);
  assert.equal(t.at(-1), 2, 'the last record');
  return JSON.parse(t.subarray(0, -1).toString()) as { title: string; body: string; tag: string; url: string };
}
let status = 201;
const sent: { url: string; headers: Record<string, string>; m: ReturnType<typeof open> }[] = [];
p.sendThrough(async (url, init) => { sent.push({ url, headers: init.headers, m: open(init.body) }); return { status, text: async () => 'BadJwtToken' }; });
const take = () => sent.splice(0);

// 1.
const A = 'https://web.push.apple.com/abc', IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)';
for (const bad of ['http://web.push.apple.com/a', 'https://192.168.1.1/a', 'https://push.apple.com.evil.test/a', 'https://web.push.apple.com:8443/a', 'nonsense']) assert.throws(() => p.addPhone(sub(bad), IPHONE), /Not a push/, bad);
assert.throws(() => p.addPhone({ endpoint: A, keys: { p256dh: 'AAAA', auth: 'AAAA' } }, IPHONE));
assert.throws(() => p.addPhone(null, IPHONE));
p.addPhone(sub(A), IPHONE); p.addPhone(sub(A), IPHONE);
assert.deepEqual(p.pushState().phones.map((x) => x.name), ['iPhone']);
assert.ok(!JSON.stringify(p.pushState()).includes('apple.com'), 'the page does not get the address itself');
assert.equal(statSync(join(config.dataDir, 'push-key.json')).mode & 0o777, 0o600);
step('1. only a push service is taken, once');

// 2.
assert.equal((await p.pushTest()).sent, 0);
setRemote('t', { names: ['my-mac'], login: 'me@example.com' });
assert.equal((await p.pushTest()).sent, 0, 'http only');
assert.equal(take().length, 0);
setRemote('t', { names: ['my-mac'], login: 'me@example.com', secure: true });
step('2. nothing goes out without https access');

// 3.
assert.deepEqual(await p.pushTest(), { sent: 1 });
const [one] = take();
assert.equal(one!.url, A);
const [, jwt, k] = /^vapid t=([^,]+), k=(.+)$/.exec(one!.headers.authorization!)!;
const [h, c, sig] = jwt!.split('.'), point = Buffer.from(k!, 'base64url');
assert.equal(k, p.pushState().key);
const key = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') } });
assert.ok(verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig!, 'base64url')));
const claims = JSON.parse(Buffer.from(c!, 'base64url').toString()) as { aud: string; exp: number };
assert.equal(claims.aud, 'https://web.push.apple.com');
assert.ok(claims.exp * 1000 - Date.now() < 24 * 3600_000, 'services refuse more than a day');
const urlOf = async (link: Parameters<typeof p.pushNote>[0]['link']) => { await p.pushNote({ title: 't', subtitle: 's', body: 'x'.repeat(5000), tag: 'a', link }); const m = take()[0]!.m; assert.ok(m.body.length <= 300); return m.url; };
assert.deepEqual([await urlOf({ page: 'task', id: 'M-7' }), await urlOf({ page: 'inbox', tab: 'signals' }), await urlOf({ page: 'inbox', tab: 'now' }), await urlOf({ page: 'machine' })], ['/task/7', '/inbox', '/waiting', '/settings/machine']);
step('3. sealed for the phone, signed by this Mac, and a tap opens the right page');

// 4.
const note = { title: 'LazyWhale', subtitle: 'Urgent', body: 'M-7', tag: 'u', link: { page: 'task', id: 'M-7' } as const };
setSettings({ notify: false });
await desktopNotify(note, async () => undefined); await soon();
assert.equal(take()[0]!.m.title, 'LazyWhale · Urgent');
await desktopNotify(note, async () => undefined, true); await soon();
assert.equal(take().length, 0, 'handed back by a page: the phone has it already');
step('4. the phone gets what the desktop gets, once');

// 5.
const card = (id: string, o: Partial<QueueItem> = {}): QueueItem => ({ id, kind: 'action', urgency: 2, task: 'M-7', title: `card ${id}`, source: 's', createdAt: new Date().toISOString(), ...o });
const old = card('old');
cardsNow([old], 20); await soon();
assert.equal(take().length, 0, 'there at the start');
cardsNow([old, card('a'), card('gone'), card('read', { kind: 'answer' }), card('later', { deferredUntil: '' })], 20);
cardsNow([old, card('a'), card('read', { kind: 'answer' }), card('later', { deferredUntil: '' })], 20);
await soon();
let got = take();
assert.deepEqual(got.map((x) => [x.m.body, x.m.url]), [['card a', '/waiting?task=M-7']]);
cardsNow([old, card('a')], 20); await soon();
assert.equal(take().length, 0, 'once');
cardsNow([old, card('a'), card('b'), card('c')], 20); await soon();
got = take();
assert.deepEqual(got.map((x) => [x.m.body, x.m.url]), [['card b · card c', '/waiting']]);
cardsNow([old, card('a'), card('b'), card('c'), card('d')]);
await new Promise((r) => setTimeout(r, 1_500));
assert.deepEqual(take().map((x) => x.m.body), ['card d'], 'without a given wait: about a second after it came');
step('5. a card that waits rings once, at once');

// The Mac shows the same card at the same time, and nothing when its notifications are off.
const mac: unknown[] = [], show = async (n: { body: string; link: unknown }) => { mac.push([n.body, n.link]); };
const all = [old, card('a'), card('b'), card('c'), card('d')];
cardsNow([...all, card('x')], 20, show); await soon();
assert.deepEqual([mac.length, take().length], [0, 1], 'off on the Mac: only the phone');
setSettings({ notify: true });
cardsNow([...all, card('x'), card('y')], 20, show); await soon();
setSettings({ notify: false });
assert.deepEqual(mac, [['card y', { page: 'inbox', tab: 'now', task: 'M-7' }]]);
assert.deepEqual(take().map((x) => x.m.body), ['card y']);
step('5b. the Mac tells of it too');

// 6.
status = 403;
assert.match((await p.pushTest()).error!, /403 BadJwtToken/);
assert.equal(p.pushState().phones.length, 1);
status = 410;
assert.equal((await p.pushTest()).sent, 0);
assert.equal(p.pushState().phones.length, 0);
p.addPhone(sub(A), IPHONE);
assert.equal(p.dropPhone(p.pushState().phones[0]!.id).phones.length, 0);
step('6. an ended phone is forgotten, a failure is said');

// 6b. With the autopilot on, a held step gets a moment first: one that is gone by then is not told, a question is told at once.
status = 201; take();
p.addPhone(sub(A), IPHONE);
{
  const q = card('q', { kind: 'ask' as never }), s1 = card('s1'), s2 = card('s2');
  cardsNow([old], 20); await soon(); take();
  cardsNow([old, q, s1, s2], 20, undefined, 400); await soon();
  assert.deepEqual(take().map((x) => x.m.body), ['card q'], 'the question at once, the held steps not yet');
  cardsNow([old, q, s2], 20, undefined, 400);
  await new Promise((r) => setTimeout(r, 600));
  assert.deepEqual(take().map((x) => x.m.body), ['card s2'], 'the one taken back is never told');
  p.dropPhone(p.pushState().phones[0]!.id);
}
step('6b. a held step that is gone within moments is not told');

// 7.
status = 201; take();
assert.deepEqual(await p.pushTest(), { sent: 0 }, 'no phone is not an error');
cardsNow([old, card('e')], 20); await soon();
assert.equal(take().length, 0, 'no phone joined: no push service is asked');
p.addPhone(sub(A), IPHONE);
setRemote('t', { names: ['my-mac'], login: 'me@example.com', secure: false });
cardsNow([old, card('e'), card('f')], 20); await soon();
assert.equal(take().length, 0, 'https turned off later: nothing goes out');
step('7. nothing is tried for a phone that is not set up');
process.exit(0);

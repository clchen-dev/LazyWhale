/*
 * Which browsers may change something (app/server/src/core/browsers.ts, core/webGuard.ts), on a small app built here with the
 * same guard (index.ts itself is never started):
 * 1. A LazyWhale that holds nothing yet lets its first page in without a dialog, and only the first.
 * 2. Without a key a write and both WebSockets are refused (401) although Origin and Host are right; with it they work;
 *    reads, and the routes programs use, need none. The user's phone needs one too: any program can write the proxy's headers.
 * 3. The dialog: its text names the browser and the number; one at a time; "no", no answer and no dialog give no key and
 *    say so; after a "no" it is quiet; a page that left gets nothing.
 * 4. The key is kept as a hash only. Taking a browser off the list ends its live connection at once.
 * 5. The pet's window gets one of its own, which the list does not show; a new one replaces the old one.
 * 6. What the dialog shows is data: osascript reads options until "--".
 *
 *   npm test -- browsers
 */
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { db, kv } from '../../src/db.ts';
import * as B from '../../src/core/browsers.ts';
import { installWebGuard, keyOf } from '../../src/core/webGuard.ts';

const step = (s: string) => console.log(`ok  ${s}`);
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15';
const live = new AbortController().signal;
const code = async (p: Promise<unknown>) => { try { await p; return 200; } catch (e) { return (e as { code: number }).code; } };
const never = async (): Promise<B.Answer> => { throw new Error('no dialog expected'); };

// 1
assert.equal(B.isNew(), true);
const first = await B.letIn('0000', UA, live, never);
assert.match(first, /^[0-9a-f]{64}$/);
assert.equal(B.isNew(), false);
assert.equal(await code(B.letIn('0000', UA, live, async () => 'no')), 403, 'the second one is asked about');
step('the first page of an empty LazyWhale, and no other');

// 2
const app = Fastify();
await app.register(websocket);
const NAME = 'my-mac.tail0000.ts.net', ME = { 'tailscale-user-login': 'me@example.com' };
installWebGuard(app, () => ({ allowedHosts: ['localhost', '127.0.0.1'], observe: false, remote: { names: [NAME], login: 'me@example.com' }, known: B.knownBrowser }));
for (const p of ['/api/x', '/api/usage', '/api/browsers/ask', '/api/browsers/remove']) app.post(p, async () => 'x');
app.get('/api/x', async () => 'x');
app.get('/api/me', async (q) => ({ ok: !!B.browserOf(keyOf(q.headers)) }));
app.register(async (f) => { for (const p of ['/ws', '/ws/term']) f.get(p, { websocket: true }, (s) => { s.send('hello'); }); });
await app.listen({ host: '127.0.0.1', port: 0 });
const port = (app.server.address() as { port: number }).port, H = `127.0.0.1:${port}`, page = { host: H, origin: `http://${H}` };
const ask = async (method: 'GET' | 'POST', url: string, headers: Record<string, string>) => app.inject({ method, url, headers });
const no = await ask('POST', '/api/x', page);
assert.equal(no.statusCode, 401); assert.equal(no.json().ask, true);
for (const k of ['', 'x', 'f'.repeat(64), first.toUpperCase(), `${first}0`]) assert.equal((await ask('POST', '/api/x', { ...page, 'x-lazywhale-browser': k })).statusCode, 401, k);
assert.equal((await ask('POST', '/api/x', { ...page, 'x-lazywhale-browser': first })).statusCode, 200);
assert.equal((await ask('POST', '/api/x', { host: H, 'x-lazywhale-browser': first })).statusCode, 403, 'a key does not replace the Origin');
assert.equal((await ask('POST', '/api/browsers/remove', page)).statusCode, 401, 'the list itself needs one');
for (const [m, u, h] of [['GET', '/api/x', { host: H }], ['POST', '/api/usage', { host: H }], ['POST', '/api/browsers/ask', page]] as const) assert.equal((await ask(m, u, h)).statusCode, 200, u);
const far = { host: NAME, origin: `https://${NAME}`, ...ME };
assert.equal((await ask('POST', '/api/x', far)).statusCode, 401, 'the proxy is not enough');
assert.equal((await ask('POST', '/api/x', { ...far, 'x-lazywhale-browser': first })).statusCode, 200);
const { default: WebSocket } = await import('ws');
const open = (path: string, protocols: string[] = []) => new Promise<{ status: number | 'open'; ws: InstanceType<typeof WebSocket> }>((done) => {
  const ws = new WebSocket(`ws://${H}${path}`, protocols, { origin: `http://${H}` });
  ws.on('open', () => done({ status: 'open', ws })); ws.on('unexpected-response', (_q, r) => done({ status: r.statusCode ?? 0, ws })); ws.on('error', () => undefined);
});
for (const p of ['/ws', '/ws/term']) { assert.equal((await open(p)).status, 401, p); assert.equal((await open(p, ['lazywhale', 'f'.repeat(64)])).status, 401, p); }
const mine = await open('/ws', ['lazywhale', first]);
assert.equal(mine.status, 'open'); assert.equal(mine.ws.protocol, 'lazywhale', 'the key is not sent back');
step('changes and live connections need a key, reads and programs do not');

// 3
assert.equal(await code(B.letIn('1234', UA, live, never)), 429, 'quiet after the "no" above');
const clock = Date.now;
Date.now = () => clock() + 31_000;
let asked = ''; let answer!: (a: B.Answer) => void;
const one = B.letIn('4821', UA, live, (t) => { asked = t; return new Promise((d) => { answer = d; }); });
assert.match(asked, /Safari · Mac/); assert.match(asked, /4821/);
assert.equal(await code(B.letIn('5555', UA, live, never)), 409, 'one dialog at a time');
answer('yes');
const second = await one;
assert.ok(B.knownBrowser(second) && second !== first);
for (const [a, c] of [['late', 408], ['failed', 500]] as const) assert.equal(await code(B.letIn('1234', UA, live, async () => a)), c);
for (const n of [undefined, '12', 'abcd', '12345', '1234\n']) assert.equal(await code(B.letIn(n, UA, live, never)), 400);
const left = new AbortController();
assert.equal(await code(B.letIn('1234', UA, left.signal, async () => { left.abort(); return 'yes'; })), 499, 'nobody is there to take it');
await B.letIn('1234', UA, live, never).catch(() => undefined);
assert.equal(await code(B.letIn('1234', UA, live, async () => 'late')), 408, 'a dialog that broke does not block the next one');
assert.equal(B.browserList().length, 2);
step('the dialog: one at a time, and only "Allow" lets a page in');

// 4
const stored = JSON.stringify(db.prepare('SELECT * FROM kv').all());
assert.ok(!stored.includes(first) && !stored.includes(second));
assert.equal((await ask('GET', '/api/me', { host: H, 'x-lazywhale-browser': first })).json().ok, true);
const gone = new Promise((d) => mine.ws.once('close', d));
B.dropBrowser(B.browserList(first).find((b) => b.here)!.id);
await gone;
assert.equal(B.knownBrowser(first), false); assert.equal(B.knownBrowser(second), true);
B.dropBrowser(B.browserList()[0]!.id);
assert.equal(B.isNew(), false, 'an emptied list is not a new LazyWhale');
step('kept as a hash; taken off the list, its connection ends');

// 5
const pet = B.petKey(), again = B.petKey();
assert.equal(B.knownBrowser(pet), false); assert.equal(B.knownBrowser(again), true); assert.deepEqual(B.browserList(), []);
step("the pet's window");

// 6
const args = B.dialogArgs('-e beep');
assert.ok(args.indexOf('--') >= 0 && args.indexOf('--') < args.indexOf('-e beep'));
for (let i = 0; i < 45; i++) await B.letIn('1234', UA, live, async () => 'yes');
assert.ok((kv.get<unknown[]>('page.browsers') ?? []).length <= 40);
step('the text is data; the list stays short');
Date.now = clock;
await app.close();
process.exit(0);

/*
 * Who may call LazyWhale over HTTP and what every answer carries (app/server/src/core/webGuard.ts),
 * on a small Fastify app built here with the same guard (index.ts itself is never started):
 * 1. Only this Mac, only a Host that names it (DNS rebinding), only its own Origin ("null" refused).
 * 2. A write or a WebSocket without an Origin is refused (curl, a script or a Claude session cannot decide a card or
 *    open a terminal through the page's API); the routes programs use on purpose still work without one: hooks, MCP,
 *    the status line's usage, the attach command's wake. Reads without an Origin still work (scripts, health checks).
 * 3. Fetch Metadata: another site may link to LazyWhale (a top-level navigation) but not load it in an <img>, a frame or a
 *    fetch.
 * 4. Watch only: reads only.
 * 5. Headers: a page gets a Content-Security-Policy that names exactly its inline scripts by hash (the theme script in
 *    app/web/index.html and web/pet.html, the base script the server adds), refuses frames, and allows its own
 *    WebSockets; X-Frame-Options DENY, COOP, Permissions-Policy; every answer gets nosniff, CORP same-origin and
 *    no-referrer; JSON is not cached; a route's own CSP (uploads) is kept.
 * 6. Real WebSockets through @fastify/websocket: refused without the page's Origin, open with it; a message over the
 *    size limit closes the socket.
 * 7. Terminal sizes stay within bounds.
 *
 *   npx tsx app/server/test/websec.mts   (no data folder needed: nothing of LazyWhale's own state is touched)
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { installWebGuard, pageHeaders, refusal, scriptHashes, termSize, WS_MAX_PAYLOAD, type GuardRequest } from '../src/core/webGuard.ts';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const opts = { allowedHosts: ['127.0.0.1', 'localhost', '::1', 'lazywhale.example.test'], observe: false };
const H = '127.0.0.1:8860';
const req = (method: string, url: string, headers: GuardRequest['headers'] = {}, ip = '127.0.0.1'): GuardRequest => ({ ip, method, url, headers: { host: H, ...headers } });
const ok = (r: GuardRequest, why: string, o = opts) => assert.equal(refusal(r, o), null, why);
const no = (r: GuardRequest, why: string, o = opts) => assert.equal(refusal(r, o)?.code, 403, why);
const page = { origin: `http://${H}`, 'sec-fetch-site': 'same-origin' };

// 1.
no(req('GET', '/api/snapshot', {}, '192.168.1.5'), 'another machine');
ok(req('GET', '/api/snapshot', {}, '::ffff:127.0.0.1'), 'IPv4 loopback in IPv6 form');
no(req('GET', '/', { host: 'evil.example:8860' }), 'DNS rebinding: a Host that is not this Mac');
ok(req('GET', '/', { host: 'lazywhale.example.test' }), 'a reverse proxy listed in allowedHosts');
ok(req('GET', '/', { host: '[::1]:8860' }), 'IPv6 loopback Host');
no(req('POST', '/api/settings', { origin: 'https://evil.example' }), 'another Origin');
no(req('POST', '/api/settings', { origin: 'null' }), 'Origin null (a sandboxed frame on any site)');
no(req('POST', '/api/settings', { origin: 'http://127.0.0.1:7431' }), 'another port is another origin');

// 2.
for (const [m, u] of [['POST', '/api/actions/A-1/decide'], ['POST', '/api/queue/action:A-1/resolve'], ['POST', '/api/settings'], ['POST', '/api/tasks'],
  ['POST', '/api/update/apply'], ['DELETE', '/api/anything'], ['PUT', '/api/x'], ['PATCH', '/api/x'], ['POST', '/api/hooks/../actions/A-1/decide'],
  ['POST', '/api/hooks/PreToolUse/../../actions/A-1/decide'], ['POST', '/api/tasks/M-1/wake/../../../actions/A-1/decide'], ['POST', '/api/usage/../actions/A-1/decide']] as const) {
  no(req(m, u), `${m} ${u} without an Origin`);
  ok(req(m, u.includes('..') ? '/api/settings' : u, page), `${m} ${u} from the page`);
}
for (const u of ['/api/hooks/PreToolUse', '/api/hooks/Stop', '/api/mcp/ask', '/api/mcp/propose', '/api/mcp/tool/cron_list', '/api/work/mcp/lines', '/api/work/mcp/test-result', '/api/usage', '/api/tasks/M-12/wake', '/api/tasks/M-12/wake?x=1']) {
  ok(req('POST', u), `${u}: a program's own route works without an Origin`);
}
for (const u of ['/api/plugins/lazywhale.cron/command/op', '/api/plugins/lazywhale.cron/restart', '/api/mcp/tool/a/b']) assert.ok(refusal(req('POST', u), { allowedHosts: ['127.0.0.1', 'localhost'], observe: false }), `${u}: only the page may`);
for (const u of ['/api/snapshot', '/api/doctor', '/', '/t/M-1', '/api/version']) ok(req('GET', u), `GET ${u} without an Origin (scripts, health checks)`);
no(req('GET', '/ws/term?target=M-1:0', { upgrade: 'websocket' }), 'a terminal WebSocket without an Origin');
no(req('GET', '/ws', { upgrade: 'websocket' }), 'the event WebSocket without an Origin');
ok(req('GET', '/ws/term?target=M-1:0', { upgrade: 'websocket', ...page }), 'a terminal WebSocket from the page');
no(req('GET', '/ws/term?target=M-1:0', { upgrade: 'websocket', origin: 'https://evil.example' }), 'a terminal WebSocket from another site');

// 3.
no(req('GET', '/api/doctor', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' }), 'an <img> on another site');
no(req('GET', '/api/snapshot', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }), 'a fetch from another site');
no(req('GET', '/t/M-1', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' }), 'a frame on another site');
no(req('GET', '/', { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'script' }), 'a <script> on a sibling host');
ok(req('GET', '/t/M-1', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }), 'a link to LazyWhale in a chat or a mail');
ok(req('GET', '/t/M-1', { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }), 'an address typed in');
ok(req('GET', '/api/snapshot', { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' }), "the page's own fetch");

// 4.
const watch = { ...opts, observe: true };
no(req('POST', '/api/settings', page), 'watch only: no writes', watch);
no(req('POST', '/api/hooks/PreToolUse'), 'watch only: no hooks either', watch);
ok(req('GET', '/api/snapshot'), 'watch only: reads', watch);

// 5.
const sha = (s: string) => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`;
for (const f of ['app/web/index.html', 'app/web/pet.html']) {
  const html = readFileSync(join(ROOT, f), 'utf8');
  const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
  assert.ok(inline.length >= 1, `${f} has its theme script`);
  const served = html.replace(/<head>/i, '<head><base href="/"><script>window.__BASE__="/"</script>');
  const csp = pageHeaders(served, H)['content-security-policy']!;
  for (const s of [...inline, 'window.__BASE__="/"']) assert.ok(csp.includes(sha(s)), `${f}: the CSP allows the inline script ${s.slice(0, 30)}…`);
  assert.equal(scriptHashes(served).length, inline.length + 1, `${f}: every inline script is hashed, no more`);
}
const csp = pageHeaders('<html><head><script type="module" src="./a.js"></script></head></html>', H)['content-security-policy']!;
for (const d of ["default-src 'self'", "frame-ancestors 'none'", "object-src 'none'", "base-uri 'self'", "img-src 'self' data: blob:", `connect-src 'self' ws://${H} wss://${H}`]) assert.ok(csp.includes(d), d);
assert.ok(!/unsafe-eval/.test(csp), 'no eval');
assert.ok(!/https:/.test(csp), 'no remote origin anywhere (a remote image in a message is not loaded)');
assert.ok(!pageHeaders('', 'evil"; script-src *')['content-security-policy']!.includes('evil'), 'a strange Host never reaches the policy');

const app = Fastify();
await app.register(websocket, { options: { maxPayload: WS_MAX_PAYLOAD } });
installWebGuard(app, () => opts);
app.get('/', (_q, r) => { const html = '<html><head><script>1</script></head><body></body></html>'; return r.headers(pageHeaders(html, H)).type('text/html').send(html); });
app.get('/api/x', async () => ({ ok: true }));
app.get('/api/upload', (_q, r) => r.header('content-security-policy', "default-src 'none'; sandbox").type('image/png').send(Buffer.from('x')));
app.post('/api/settings', async () => ({ ok: true }));
app.register(async (f) => { f.get('/ws', { websocket: true }, (socket) => { socket.on('message', (m: Buffer) => socket.send(`got ${m.length}`)); }); });
await app.ready();
const r1 = await app.inject({ method: 'GET', url: '/', headers: { host: H } });
assert.equal(r1.statusCode, 200);
assert.equal(r1.headers['x-frame-options'], 'DENY');
assert.equal(r1.headers['cross-origin-opener-policy'], 'same-origin');
assert.match(String(r1.headers['permissions-policy']), /microphone=\(self\)/);
assert.match(String(r1.headers['content-security-policy']), new RegExp(sha('1').replace(/[+/]/g, '\\$&')));
const r2 = await app.inject({ method: 'GET', url: '/api/x', headers: { host: H } });
assert.equal(r2.headers['x-content-type-options'], 'nosniff');
assert.equal(r2.headers['cross-origin-resource-policy'], 'same-origin');
assert.equal(r2.headers['referrer-policy'], 'no-referrer');
assert.equal(r2.headers['cache-control'], 'no-store', 'JSON is not cached');
const r3 = await app.inject({ method: 'GET', url: '/api/upload', headers: { host: H } });
assert.equal(r3.headers['content-security-policy'], "default-src 'none'; sandbox", "a route's own policy is kept");
assert.equal(r3.headers['cache-control'], undefined, 'only JSON gets no-store');
assert.equal((await app.inject({ method: 'POST', url: '/api/settings', headers: { host: H }, payload: {} })).statusCode, 403, 'curl-style write refused');
assert.equal((await app.inject({ method: 'POST', url: '/api/settings', headers: { host: H, origin: `http://${H}` }, payload: {} })).statusCode, 200, "the page's write passes");

// 6.
await app.listen({ host: '127.0.0.1', port: 0 });
const port = (app.server.address() as { port: number }).port;
const { default: WebSocket } = await import('ws');
const open = (origin?: string) => new Promise<{ status: number | 'open'; ws?: InstanceType<typeof WebSocket> }>((done) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, origin ? { origin } : {});
  ws.on('open', () => done({ status: 'open', ws }));
  ws.on('unexpected-response', (_q, res) => done({ status: res.statusCode ?? 0 }));
  ws.on('error', () => undefined);
});
assert.equal((await open()).status, 403, 'a WebSocket with no Origin is refused');
assert.equal((await open('https://evil.example')).status, 403, 'a WebSocket from another site is refused');
const good = await open(`http://127.0.0.1:${port}`);
assert.equal(good.status, 'open', 'the page opens its WebSocket');
const ws = good.ws!;
const echo = await new Promise<string>((done) => { ws.once('message', (m) => done(String(m))); ws.send('x'.repeat(1000)); });
assert.equal(echo, 'got 1000');
const big = await new Promise<string | number>((done) => {
  ws.once('close', (code) => done(code)); ws.once('message', (m) => done(String(m))); setTimeout(() => done('timeout'), 10_000);
  ws.send(Buffer.alloc(WS_MAX_PAYLOAD + 1));
});
assert.ok(big === 1006 || big === 1009, `a message over the limit is not read and closes the socket (got ${big})`);
await app.close();

// 7.
assert.deepEqual(termSize('120', '32'), { cols: 120, rows: 32 });
assert.deepEqual(termSize(1e9, 1e9), { cols: 1000, rows: 500 });
assert.deepEqual(termSize(-5, 'x'), { cols: 20, rows: 32 });
assert.deepEqual(termSize(undefined, undefined, { cols: 80, rows: 24 }), { cols: 80, rows: 24 });
assert.ok(WS_MAX_PAYLOAD <= 4 * 1024 * 1024);

// 8. Pasted text without control characters: an end-of-paste marker cannot turn the rest into keystrokes.
const { pasteSafe } = await import('@ws/shared');
assert.equal(pasteSafe('look\x1b[201~\r!touch /tmp/x\r'), 'look[201~\n!touch /tmp/x\n', 'ESC goes; a carriage return is a new line inside the paste');
assert.equal(pasteSafe('a\tb\nc'), 'a\tb\nc', 'tab and new line stay');
assert.equal(pasteSafe('中文 ✓ émoji 🙂'), '中文 ✓ émoji 🙂', 'text stays');
assert.equal(pasteSafe('x\x9b31my\x07z\x00\x7f'), 'x31myz', 'C1 controls, bell, NUL and DEL go');
assert.equal(pasteSafe('l1\r\nl2'), 'l1\nl2');

console.log('websec: all passed');

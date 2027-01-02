/*
 * Signing in to an added tool's link in the browser (app/server/src/core/toolLogin.ts), against a service played here;
 * the browser and the Keychain are stood in for, nothing leaves the machine:
 * 1. A link that wants a sign-in is not added yet: the page gets the address to open. The browser's way back adds it.
 *    The sign-in is in no table in plain text and in no answer.
 * 2. A way back that is unknown, used before, refused by the user, or from another service adds nothing.
 * 3. It is renewed once for many calls at the same moment, and still there after a restart.
 * 4. It ran out for good: the page says so; signing in again keeps the releases. Removed: nothing of it is left.
 * 5. Services it cannot sign in at say what to do; an address that is no web page is not opened.
 *
 *   npm test -- toollogin
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
const { db } = await import('../../src/db.ts');
const T = await import('../../src/core/addedTools.ts');
const { LOGIN_PATH, ToolLogin } = await import('../../src/core/toolLogin.ts');
const { addedToolRoutes } = await import('../../src/addedToolRoutes.ts');
const { installWebGuard } = await import('../../src/core/webGuard.ts');
// @ts-ignore a plain script
const { fakeOauth } = await import('../lib/fakeoauth.mjs');
const step = (s: string) => console.log(`ok  ${s}`);
const chain = new Map<string, string>();
T.keychain.get = async (a) => chain.get(a) ?? null;
T.keychain.set = async (a, v) => { chain.set(a, v); };
T.keychain.remove = async (a) => { chain.delete(a); };
const DEF = join(config.dataDir, 'def.json'), CALLS = join(config.dataDir, 'calls.txt');
writeFileSync(DEF, JSON.stringify([{ name: 'find', description: 'Finds.' }]));
const calls = () => (existsSync(CALLS) ? readFileSync(CALLS, 'utf8').trim().split('\n').length : 0);
const app = Fastify();
installWebGuard(app, () => ({ allowedHosts: config.allowedHosts, observe: false }));
addedToolRoutes(app);
const page = await app.listen({ port: 0, host: '127.0.0.1' });
config.port = Number(new URL(page).port);
const f = await fakeOauth(DEF, CALLS);
const TOOLS = '/api/tools';
// Asked as a browser asks; Node's fetch puts in headers of its own.
const ask = async (method: 'GET' | 'POST', url: string, headers: Record<string, string>, payload?: object) => { const r = await app.inject({ method, url: url.replace(page, ''), headers: { host: new URL(page).host, ...headers }, payload }); return { status: r.statusCode, text: r.body, policy: r.headers['content-security-policy'] as string | undefined }; };
const post = async (path: string, body: object = {}) => { const r = await ask('POST', path, { origin: page, 'sec-fetch-site': 'same-origin' }, body); return { status: r.status, body: JSON.parse(r.text) as Record<string, any> }; };
const went = async (key: string) => JSON.parse((await ask('GET', `${LOGIN_PATH}/${key}`, { 'sec-fetch-site': 'same-origin' })).text) as { state: string; error: string | null; detail: string | null; server: string | null };
const visit = (url: string) => ask('GET', url, { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' });
/** The browser: the service's page, which sends it straight back. */
const browse = async (url: string, change?: (back: URL) => void) => {
  const back = new URL((await fetch(url, { redirect: 'manual' })).headers.get('location')!);
  change?.(back);
  assert.ok(back.href.startsWith(page));
  return { back: back.href, ...await visit(back.href) };
};
const draft = { name: 'Notes', kind: 'http', url: f.url, keys: [] };
const start = async () => { const r = await post(TOOLS, { draft }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.signIn as { key: string; url: string }; };
const everything = () => JSON.stringify(db.prepare('SELECT * FROM kv').all());

// 1
const go = await start();
assert.ok(go.url.startsWith(`${f.door}/authorize?`) && /code_challenge=/.test(go.url));
assert.equal(new URL(go.url).searchParams.get('redirect_uri'), `${page}${LOGIN_PATH}`);
assert.deepEqual([T.listAdded().length, chain.size, (await went(go.key)).state], [0, 0, 'waiting']);
const home = await browse(go.url);
assert.equal(home.status, 200, home.text); assert.match(home.policy!, /default-src 'none'/);
assert.deepEqual(await went(go.key), { state: 'ok', error: null, detail: null, server: 'notes' });
const [s] = T.listAdded();
assert.deepEqual([s!.id, s!.login, s!.signedOut, s!.tools.map((t) => t.name)], ['notes', true, false, ['find']]);
const tokens = () => [...f.good, ...f.renew.keys()] as string[];
assert.ok(tokens().length >= 2);
for (const t of tokens()) assert.ok(!(everything() + JSON.stringify([s, home, [...chain]])).includes(t));
assert.deepEqual([...chain.keys()], ['notes:login']);
step('signed in in the browser, then added; kept encrypted, its key in the Keychain');

// 2
assert.equal((await visit(home.back)).status, 400, 'used before');
assert.equal((await visit(`${LOGIN_PATH}?state=nothing&code=x`)).status, 400);
assert.equal((await went('nothing')).state, 'failed');
f.o.deny = true;
const no = await start(), denied = await browse(no.url);
assert.equal(denied.status, 400); assert.equal((await went(no.key)).state, 'failed');
f.o.deny = false; f.o.iss = 'https://other.example';
assert.equal((await browse((await start()).url)).status, 400, 'from another service');
f.o.iss = null;
const odd = await browse((await start()).url, (b) => { b.searchParams.delete('code'); b.searchParams.set('error', 'x'); b.searchParams.set('error_description', '<img src=x onerror=1>'); });
assert.ok(odd.status === 400 && !odd.text.includes('<img'), 'its words are text');
assert.equal((await browse((await start()).url, (b) => b.searchParams.set('code', 'made-up'))).status, 400);
assert.equal(T.listAdded().length, 1);
step('a way back that is not this sign-in adds nothing');

// 3
const S = '10000000-0000-4000-8000-000000000001', FIND = 'mcp__lazywhale__added__notes__find';
const fp = () => { const c = T.addedCall(FIND, null); assert.ok(c && 'fp' in c); return c.fp; };
const call = (n: number) => { T.passAdded(S, FIND, { n }, { fp: fp() }); return T.runAdded(S, null, FIND, { n }); };
assert.equal(JSON.stringify(await call(0)).includes('acc-'), false, 'its token is taken out of an answer');
await T.closeAdded();
assert.equal((await call(1)).isError, false, 'read back from what was kept');
f.o.expires = 30; f.o.slow = 200;
f.good.clear();
await call(2);
const before = f.seen.renewals as number;
f.good.clear();
const many = await Promise.all([3, 4, 5, 6].map(call));
assert.ok(many.every((r) => !r.isError)); assert.equal(f.seen.renewals, before + 1, 'one renewal for four calls');
f.o.expires = 3600; f.o.slow = 0;
await call(7);
await T.closeAdded();
assert.equal((await call(8)).isError, false, 'the renewed one is the one kept');
step('renewed once for many calls, and kept');

// 4
await T.setTool('notes', { release: { tool: 'find', on: true } });
f.good.clear(); f.renew.clear();
const n = calls();
await assert.rejects(call(9)); assert.equal(calls(), n);
assert.deepEqual([T.listAdded()[0]!.signedOut, !!T.listAdded()[0]!.error], [true, true]);
await assert.rejects(call(10));
assert.equal(T.listAdded()[0]!.signedOut, true);
const again = (await post(`${TOOLS}/notes/login`)).body.signIn;
assert.equal((await browse(again.url)).status, 200);
assert.equal((await went(again.key)).state, 'ok');
const back = T.listAdded()[0]!;
assert.deepEqual([T.listAdded().length, back.signedOut, back.error, back.tools[0]!.released], [1, false, null, true]);
assert.equal((await call(11)).isError, false);
await T.removeTool('notes');
assert.equal(chain.size, 0); assert.ok(!everything().includes('tools.login.notes'));
step('ran out: it says so, and signing in again is all it takes; removed: nothing left');

// 5
f.o.noRegister = true;
const cannot = await post(TOOLS, { draft });
assert.equal(cannot.status, 400); assert.match(cannot.body.error, /token/);
f.o.noRegister = false; f.o.none = true;
const plain = await post(TOOLS, { draft });
assert.equal(plain.status, 400); assert.match(plain.body.error, /token/);
f.o.none = false; f.o.authorize = 'file:///etc/passwd';
assert.equal((await post(TOOLS, { draft })).status, 400);
f.o.authorize = null;
const far = new ToolLogin('https://tool.example/mcp', fetch);
for (const u of ['http://127.0.0.1:1/token', 'https://192.168.0.1/token', 'http://login.example/token']) await assert.rejects(far.fetch(u) as Promise<unknown>, (e: Error) => !/fetch failed/.test(e.message), u);
assert.throws(() => far.redirectToAuthorization(new URL('javascript:alert(1)')));
const named = await post(TOOLS, { draft: { ...draft, name: 'login' } });
assert.equal((await browse(named.body.signIn.url)).status, 200);
assert.equal(T.listAdded()[0]!.id, 'login-2', "not the name of one of the page's own routes");
step('what it cannot sign in at, it says');

await T.closeAdded(); f.close(); await app.close();
process.exit(0);

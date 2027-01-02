/*
 * Remote access (plugins/tailscale) with a stand-in `tailscale` that keeps its state in a file, on a throwaway data folder:
 * 1. What each state of Tailscale is called; whose phones are listed.
 * 2. Off when LazyWhale is new, and then nothing of Tailscale is touched.
 * 3. Turned on: the page is shared on the network, with this Mac's names and account let in, and no port opened.
 * 4. Another program's address is never taken; with every port in use the page says so.
 * 5. Closed by hand it stays closed until the user opens it again.
 * 6. HTTPS only when the network has it and the user asks; off again takes only that away.
 * 7. Each phone with when it last opened LazyWhale; devices of other people are never named.
 * 8. Turned off: what it added is gone, the rest is as it was, and nobody is let in.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx plugins/tailscale/test/tailscale.mts   (it writes its own LAZYWHALE_CONFIG and stand-in)
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PhoneAccessState } from '@ws/shared';
import { addressOf, oursIn, readStatus, takenIn } from '../src/net.ts';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-ts-'));
const step = (s: string) => console.log(`ok  ${s}`);
const NAME = 'my-mac.tail0000.ts.net', ME = 'me@example.com';
const phone = { HostName: 'iPhone', DNSName: 'my-phone.tail0000.ts.net.', OS: 'iOS', UserID: 1, Online: true, TailscaleIPs: ['100.64.0.7'] };
const theirs = { HostName: 'Secret phone', DNSName: 'their-phone.tail0000.ts.net.', OS: 'android', UserID: 2, Online: true, TailscaleIPs: ['100.64.0.8'] };
const base = {
  BackendState: 'Running', AuthURL: '', CurrentTailnet: { MagicDNSEnabled: true }, CertDomains: null as string[] | null,
  Self: { HostName: 'my-mac', DNSName: `${NAME}.`, OS: 'macOS', UserID: 1, Online: true, TailscaleIPs: ['127.0.0.9'] as string[], Tags: undefined as string[] | undefined },
  Peer: { a: phone, b: theirs, c: { ...phone, HostName: 'laptop', DNSName: 'laptop.tail0000.ts.net.', OS: 'macOS' } } as Record<string, object> | null,
  User: { 1: { LoginName: ME }, 2: { LoginName: 'colleague@example.com' } },
};

// 1.
const mac = (p: object) => readStatus({ ...base, ...p }).mac;
assert.equal(mac({}), 'ready');
assert.equal(mac({ BackendState: 'NeedsLogin' }), 'signed-out');
assert.equal(mac({ BackendState: 'Stopped' }), 'off');
assert.equal(mac({ BackendState: 'Starting' }), 'starting');
assert.equal(mac({ BackendState: 'NeedsMachineAuth' }), 'approval');
assert.equal(mac({ Self: { ...base.Self, Tags: ['tag:server'] } }), 'tagged');
assert.equal(mac({ User: { 1: { LoginName: 'tagged-devices' } } }), 'tagged');
assert.equal(mac({ CurrentTailnet: { MagicDNSEnabled: false } }), 'no-names');
assert.deepEqual(readStatus(base).phones.map((p) => p.name), ['my-phone'], 'only phones, only of this account');
assert.equal(readStatus(base).strangers, false);
assert.equal(readStatus({ ...base, Peer: { b: theirs } }).strangers, true);
assert.equal(readStatus({ ...base, Peer: null }).strangers, false);
assert.equal(readStatus({ ...base, BackendState: 'NeedsLogin', AuthURL: 'javascript:alert(1)' }).signIn, null);
const T = 'http://127.0.0.1:1234', web = (port: number, proxy: string, path = '/') => ({ TCP: { [port]: { HTTP: true } }, Web: { [`${NAME}:${port}`]: { Handlers: { [path]: { Proxy: proxy } } } } });
assert.deepEqual(oursIn(web(80, T), T), [{ host: NAME, port: 80, https: false }]);
assert.deepEqual(oursIn(web(80, 'http://127.0.0.1:12345'), T), [], 'another port of this Mac');
assert.deepEqual(oursIn(web(80, T, '/whale'), T), [], 'a path somebody made by hand');
assert.deepEqual([...takenIn({ TCP: { 22: {} }, Foreground: { x: web(8080, T) } })], [22, 8080]);
assert.equal(addressOf(NAME, { port: 443, https: true }), `https://${NAME}`);
assert.equal(addressOf('my-mac', { port: 8080, https: false }), 'http://my-mac:8080');
step('1. every state has its name; only the phones of this account are listed');

// The stand-in: `status` and `serve` on a file; every call is written down.
const WORLD = join(tmp, 'world.json'), CALLS = join(tmp, 'calls');
interface World { status: typeof base; serve: { TCP?: Record<string, object>; Web?: Record<string, object> }; refuse?: string }
const world = () => JSON.parse(readFileSync(WORLD, 'utf8')) as World;
const change = (f: (w: World) => void) => { const w = world(); f(w); writeFileSync(WORLD, JSON.stringify(w)); };
writeFileSync(WORLD, JSON.stringify({ status: base, serve: {} }));
const cli = join(tmp, 'tailscale');
writeFileSync(cli, `#!${process.execPath}
const fs = require('fs'), a = process.argv.slice(2), w = JSON.parse(fs.readFileSync(${JSON.stringify(WORLD)}, 'utf8'));
fs.appendFileSync(${JSON.stringify(CALLS)}, a.join(' ') + '\\n');
const save = () => fs.writeFileSync(${JSON.stringify(WORLD)}, JSON.stringify(w));
if (a[0] === 'status') console.log(JSON.stringify(w.status));
else if (a[0] === 'up') { w.status.BackendState = 'Running'; save(); }
else if (a[0] === 'serve' && a[1] === 'status') console.log(JSON.stringify(w.serve));
else if (a[0] === 'serve') {
  if (w.refuse) { console.error(w.refuse); process.exit(1); }
  const m = a.join(' ').match(/--(https?)=(\\d+)/), at = ${JSON.stringify(NAME)} + ':' + m[2];
  w.serve.TCP ??= {}; w.serve.Web ??= {};
  if (a.at(-1) === 'off') { delete w.serve.TCP[m[2]]; delete w.serve.Web[at]; }
  else { w.serve.TCP[m[2]] = m[1] === 'https' ? { HTTPS: true } : { HTTP: true }; w.serve.Web[at] = { Handlers: { '/': { Proxy: a.at(-1) } } }; }
  save();
} else process.exit(2);
`, { mode: 0o755 });
process.env.LAZYWHALE_TAILSCALE = cli;
writeFileSync(join(tmp, 'config.json'), JSON.stringify({ signals: { notify: false }, voice: { enabled: false } }));
process.env.LAZYWHALE_CONFIG = join(tmp, 'config.json');

const { config } = await import('../../../app/server/src/config.ts');
const x = await import('../../../app/server/src/core/extensions.ts');
const { noteRemote, remote } = await import('../../../app/server/src/core/remote.ts');
const US = `http://127.0.0.1:${config.port}`, ID = 'lazywhale.tailscale';
const cmd = (name: string, args: object = {}) => x.runCommand(ID, name, args) as Promise<PhoneAccessState>;
const calls = () => (existsSync(CALLS) ? readFileSync(CALLS, 'utf8').trim().split('\n') : []);
const changes = () => calls().filter((c) => /--http|off$|^up/.test(c));
async function until<V>(what: string, f: () => V | Promise<V>, ms = 10_000): Promise<V> {
  for (const end = Date.now() + ms; ;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${what}\n${logs.join('\n')}`); await new Promise((r) => setTimeout(r, 50)); }
}
const running = (on: boolean) => until(on ? 'it runs' : 'it stopped', () => (x.extensionStatus().find((s) => s.id === ID)?.state === 'running') === on);
const logs: string[] = [];
x.loadExtensions({ log: (l, t) => { logs.push(`${l} ${t}`); } });
x.startExtensions();
try {
  // 2.
  await until('the others run', () => x.extensionStatus().some((s) => s.state === 'running'));
  assert.notEqual(x.extensionStatus().find((s) => s.id === ID)?.state, 'running');
  assert.deepEqual(calls(), []);
  assert.equal(remote(), null);
  step('2. off at first, and Tailscale is not touched');

  // 3.
  await x.setPluginOn(ID, true);
  await running(true);
  let s = await cmd('state');
  assert.equal(s.address, 'http://my-mac', 'the one-word name: browsers warn about the full one over http');
  assert.equal(s.full, `http://${NAME}`);
  assert.equal(s.login, ME);
  assert.deepEqual(changes(), [`serve --bg --http=80 ${US}`], 'one change, and no Funnel');
  assert.deepEqual([remote()?.names, remote()?.login], [['my-mac', NAME], ME]);
  await cmd('state');
  assert.equal(changes().length, 1, 'looking again changes nothing');
  step('3. turned on, it opens by itself, for this account only');

  // 4. and 5.
  const other = { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } };
  change((w) => { w.serve = { TCP: { 80: { HTTP: true } }, Web: { [`${NAME}:80`]: other } }; });
  s = await cmd('state');
  assert.deepEqual([s.problem, s.address], ['gone', null], 'somebody else took its place: said, not undone');
  s = await cmd('retry');
  assert.equal(s.address, 'http://my-mac:8080');
  assert.deepEqual(world().serve.Web![`${NAME}:80`], other, "the other program's address stays");
  step('4. another program keeps its address');
  change((w) => { delete w.serve.Web![`${NAME}:8080`]; delete w.serve.TCP![8080]; });
  const before = changes().length;
  assert.equal((await cmd('state')).problem, 'gone');
  assert.equal(changes().length, before, 'closed by hand: not opened behind the user');
  change((w) => { for (const p of [8080, 8860]) w.serve.TCP![p] = { HTTP: true }; });
  assert.equal((await cmd('retry')).problem, 'busy');
  change((w) => { delete w.serve.TCP![8080]; delete w.serve.TCP![8860]; w.refuse = 'Access denied: serve config denied'; });
  s = await cmd('retry');
  assert.deepEqual([s.problem, s.error], ['failed', 'Access denied: serve config denied']);
  change((w) => { delete w.refuse; });
  assert.equal((await cmd('retry')).address, 'http://my-mac:8080');
  step('5. closed by hand it stays closed until asked; no free port and a refusal are said');

  // 6.
  await assert.rejects(cmd('https', { on: true }), /HTTPS/);
  change((w) => { w.status.CertDomains = [NAME]; });
  s = await cmd('state');
  assert.deepEqual(s.https, { able: true, on: false }, 'never by itself: the name becomes public');
  s = await cmd('https', { on: true });
  assert.deepEqual([s.address, s.full, s.https.on], [`https://${NAME}`, null, true]);
  assert.equal(remote()?.secure, true, 'LazyWhale knows, and may send notifications to the phone');
  s = await cmd('https', { on: false });
  assert.deepEqual([s.address, s.https.on], ['http://my-mac:8080', false]);
  assert.equal(world().serve.TCP![443], undefined);
  assert.equal(remote()?.secure, false);
  step('6. HTTPS only when asked, and off again');

  // 7.
  assert.deepEqual(s.phones, [{ name: 'my-phone', online: true, openedAt: null }]);
  noteRemote('100.64.0.7', null);
  s = await cmd('state');
  assert.ok(Date.now() - Date.parse(s.phones[0]!.openedAt!) < 10_000);
  assert.ok(!/Secret|their-phone|colleague/.test(JSON.stringify(s)), "other people's devices are not named");
  change((w) => { w.status.BackendState = 'Stopped'; });
  assert.deepEqual([(await cmd('state')).mac, (await cmd('state')).address], ['off', null]);
  assert.equal((await cmd('connect')).mac, 'ready');
  step('7. the phones, and when they last opened it');

  // A new name or account opens it again by itself.
  await x.restartExtensions(ID);
  await running(true);
  s = await cmd('state');
  assert.ok(s.address, 'a restart keeps it open');
  assert.ok(s.phones[0]!.openedAt, 'and remembers the phone');

  // 8.
  await x.setPluginOn(ID, false);
  await running(false);
  assert.equal(remote(), null);
  await until('its address is gone', () => !world().serve.Web![`${NAME}:8080`]);
  assert.deepEqual(world().serve.Web, { [`${NAME}:80`]: other }, 'only its own is gone');
  assert.ok(!calls().some((c) => /funnel|reset/.test(c)));
  step('8. turned off: closed at once, the rest as it was');

  process.env.LAZYWHALE_TAILSCALE = join(tmp, 'not-there');
} finally { await x.stopExtensions(); rmSync(tmp, { recursive: true, force: true }); }
console.log('tailscale: all passed');
process.exit(0);

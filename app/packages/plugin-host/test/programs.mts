/*
 * The programs plugins run (`ctx.programs`, app/packages/plugin-host/src/programs.ts), with real processes:
 * 1. What a program writes goes to the plugin's log, or to the plugin when it reads it; how it ended, and one that does not
 *    exist, are known.
 * 2. Stopping one ends what it started too, and one that does not listen. A time limit ends it.
 * 3. The plugins' process crashes or LazyWhale stops: the programs end; only one marked `keep` goes on and is found again.
 * 4. Turning the plugin off ends that one too.
 * 5. What a LazyWhale that was cut off left running ends at the next start; a process that only has the same id does not.
 *
 *   npx tsx app/packages/plugin-host/test/programs.mts
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discover, ExtensionHost } from '@lazywhale/plugin-host';

const root = mkdtempSync(join(tmpdir(), 'lw-prog-'));
const step = (s: string) => console.log(`ok  ${s}`);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async <T>(what: string, f: () => T | Promise<T>, ms = 8000): Promise<NonNullable<T>> => { for (const t = Date.now(); ;) { const v = await f(); if (v) return v as NonNullable<T>; if (Date.now() - t > ms) throw new Error(`timed out: ${what}`); await new Promise((r) => setTimeout(r, 30)); } };
const startedAt = (pid: number) => execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { PATH: '/bin:/usr/bin', LC_ALL: 'C', TZ: 'UTC' } }).trim();

const dir = join(root, 'p', 'runs');
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'runs', version: '1.0.0', type: 'module', main: 'index.ts', engines: { lazywhale: '^0.1.0' }, lazywhale: { id: 'test.runs', displayName: { en: 'runs', zh: 'runs' }, description: { en: 'x', zh: 'x' }, activationEvents: ['onStartup'], contributes: { commands: ['start', 'end', 'stop', 'read', 'running'] } } }));
writeFileSync(join(dir, 'index.ts'), `import { definePlugin } from '@lazywhale/plugin-sdk';
const all = new Map();
export default definePlugin({ activate(ctx) {
  ctx.commands.handle('start', (a) => { const p = ctx.programs.start(a.name, a.command ?? '/bin/sh', a.command ? [] : ['-c', a.sh], a.o); all.set(a.name, p); return p.pid; });
  ctx.commands.handle('end', (a) => all.get(a.name).ended);
  ctx.commands.handle('stop', (a) => all.get(a.name).stop(a.ms));
  ctx.commands.handle('running', (a) => ctx.programs.running(a.name));
  ctx.commands.handle('read', async () => { const p = ctx.programs.start('echoes', '/bin/cat', [], { stdout: 'read' }); let s = ''; p.stdout.on('data', (d) => { s += d; }); p.stdin.end('there and back'); await p.ended; return s; });
} });
`);
const found = discover([{ dir: join(root, 'p'), builtIn: false }]);
assert.equal(found[0]!.problem, null);
const dataDir = join(root, 'data'), folder = join(dataDir, 'programs');
mkdirSync(folder, { recursive: true });
const logs: { level: string; text: string; data?: { [k: string]: unknown } }[] = [];
const make = () => new ExtensionHost(found, { api: () => null, env: () => ({ lang: 'en', me: 'me', role: '' }), dataDir: () => dataDir, log: (level, text, about) => { logs.push({ level, text, data: about.data }); }, restartMs: [50] });
let h = make();
const run = <T = unknown>(name: string, a: unknown = {}) => h.call<T>('test.runs', 'command', name, a);
const start = async (name: string, sh: string, o = {}) => (await run<number>('start', { name, sh, o }));
type End = { code: number | null; signal: string | null; error: string | null; said: string; stopped: boolean };
const PARENT = (f: string) => `sleep 300 & echo $! > ${f}; wait`;
const child = (f: string) => until('what it started', () => existsSync(f) && Number(readFileSync(f, 'utf8')));
h.enable('test.runs'); h.start();

// 1.
await start('talks', 'echo hello; echo oops >&2; exit 3');
const { said, ...end } = await run<End>('end', { name: 'talks' });
assert.deepEqual(end, { code: 3, signal: null, error: null, stopped: false });
assert.ok(said.includes('hello') && said.includes('oops'), said);
await until('its log', () => logs.some((l) => l.level === 'warn' && /talks ended \(exit code 3\)/.test(l.text)));
for (const t of ['hello', 'oops']) assert.ok(logs.some((l) => l.text === t && l.data?.program === 'talks'), t);
assert.equal(await run('read'), 'there and back');
assert.equal(logs.some((l) => l.text.includes('there and back')), false, 'what the plugin reads is not logged');
assert.equal(await run('start', { name: 'nowhere', command: '/no/such/program' }), null);
assert.match((await run<End>('end', { name: 'nowhere' })).error!, /ENOENT/);
const VARS = { name: 'vars', sh: 'echo "home=$HOME mine=$MINE"' };
await run('start', { ...VARS, o: { env: { MINE: 'yes' } } });
assert.match((await run<End>('end', VARS)).said, /home=\/.* mine=yes/);
await run('start', { ...VARS, o: { env: { MINE: 'yes' }, onlyEnv: true } });
assert.equal((await run<End>('end', VARS)).said, 'home= mine=yes');
await assert.rejects(start('../x', 'true'), /name has letters/);
assert.deepEqual(readdirSync(folder), [], 'nothing runs, nothing is written down');
step('1. output and ends');

// 2.
const a = await start('parent', PARENT(join(root, 'a'))), ac = await child(join(root, 'a'));
assert.equal((await run<End>('stop', { name: 'parent' })).stopped, true);
await until('both end', () => !alive(a) && !alive(ac));
const deaf = await start('deaf', "trap '' TERM; echo up; while :; do sleep 0.1; done", { stopMs: 300 });
await until('it is up', () => logs.some((l) => l.text === 'up'));
assert.equal((await run<End>('stop', { name: 'deaf' })).signal, 'SIGKILL');
assert.equal(alive(deaf), false);
await start('long', 'sleep 300', { timeoutMs: 300 });
const long = await run<End>('end', { name: 'long' });
assert.equal(long.stopped, false);
assert.match(long.said, /took over/);
step('2. stopping');

// 3.
const b = await start('work', PARENT(join(root, 'b'))), bc = await child(join(root, 'b'));
const kept = await start('window', 'exec sleep 300', { keep: true, tag: 'v1' });
const host = h.status()[0]!.pid!;
process.kill(host, 'SIGKILL');
await until('the programs of a crashed process end', () => !alive(b) && !alive(bc));
await until('the plugin is back', () => h.status()[0]!.state === 'running' && h.status()[0]!.pid !== host);
assert.deepEqual(await run('running', { name: 'window' }), { pid: kept, tag: 'v1' });
assert.ok(logs.some((l) => /left running: work/.test(l.text)));
const c = await start('work', "trap '' TERM; echo ready; while :; do sleep 0.1; done");
await until('it is up', () => logs.some((l) => l.text === 'ready'));
const t = Date.now();
await h.close();
assert.equal(alive(c), false, 'LazyWhale stopped: so did it, though it does not listen');
assert.ok(Date.now() - t < 3500, `${Date.now() - t} ms`);
assert.ok(alive(kept));
step('3. a crash and a stop');

// 4.
h = make(); h.enable('test.runs'); h.start();
await until('it is found again', async () => (await run<{ pid: number } | null>('running', { name: 'window' }))?.pid === kept);
await h.disable('test.runs', 'restart');
assert.ok(alive(kept), 'starting the plugin again leaves it');
h.enable('test.runs');
await run('running', { name: 'window' });
await h.disable('test.runs');
await until('off ends it', () => !alive(kept));
assert.deepEqual(readdirSync(folder), []);
await h.close();
step('4. turned off');

// 5.
const orphan = () => spawn('/bin/sleep', ['300'], { detached: true, stdio: 'ignore' }).pid!;
const left = orphan(), stranger = orphan(), keptOff = orphan();
const file = (pid: number, started: string, keep = false) => writeFileSync(join(folder, `x-${pid}.json`), JSON.stringify({ pid, name: 'x', started, keep, tag: null }));
file(left, startedAt(left)); file(stranger, 'Mon Jan  1 00:00:00 2001'); file(keptOff, startedAt(keptOff), true);
writeFileSync(join(folder, 'broken.json'), '{');
h = make(); h.start(); // the plugin is off: what it kept goes as well
await until('what was left ends', () => !alive(left) && !alive(keptOff));
await until('the files go', () => !readdirSync(folder).length);
assert.ok(alive(stranger), 'a process that only has the same id');
process.kill(stranger, 'SIGKILL');
await h.close();
step('5. left by one that was cut off');

rmSync(root, { recursive: true, force: true });
console.log('all passed');
process.exit(0);

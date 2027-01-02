/*
 * The extension host (app/packages/plugin-host, docs/PLUGIN-SPEC.md) with plugins written here on the spot, each in a real
 * process beside this one. A plugin that throws, rejects, calls process.exit, hangs, runs out of memory or never
 * answers must not reach this process or stay in the way of the other plugins:
 * 1. Manifests: read without running code; a wrong one is "failed" with why; ids, tools and card kinds have one owner.
 * 2. Calls, permissions, tools, schedules and events; what is not declared is refused.
 * 3. Errors: thrown in a handler, uncaught, rejected, process.exit: the host goes on, the plugin is named.
 * 4. A hang and a memory leak take the host process only; it comes back, and the third time that plugin is stopped and
 *    the others go on. The user can start it again.
 * 5. A plugin in its own group is not touched by a crash of the others. Closing leaves no process.
 * 6. What a plugin reads: only the settings and configuration it named, new ones as they change, also by a plugin that
 *    starts later. A question to the model needs its permission. A call given up on, by the caller or for its time,
 *    is told so, and so is the server when it works for a process that is gone. An error's data reaches the caller.
 *
 *   npx tsx app/packages/plugin-host/test/extensions.mts
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discover, ExtensionHost, versionOk } from '@lazywhale/plugin-host';

const root = mkdtempSync(join(tmpdir(), 'lw-ext-'));
const step = (s: string) => console.log(`ok  ${s}`);
const write = (name: string, code: string, m: Record<string, unknown> = {}, engine = '^0.1.0') => {
  const d = join(root, 'p', name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'package.json'), JSON.stringify({ name, version: '1.0.0', type: 'module', main: 'index.ts', engines: { lazywhale: engine }, lazywhale: { id: `test.${name}`, displayName: { en: name, zh: name }, description: { en: 'x', zh: 'x' }, activationEvents: ['onStartup'], ...m } }));
  writeFileSync(join(d, 'index.ts'), `import { definePlugin, PluginError } from '@lazywhale/plugin-sdk';\nimport fs from 'node:fs';\nexport default definePlugin({ async activate(ctx) {\n${code}\n} });\n`);
};
const tool = (name: string) => ({ name, title: name, description: name, inputSchema: { type: 'object', properties: {} } });

write('good', `
  let events = 0, ticks = 0;
  ctx.on('tasks', () => { events++; });
  ctx.commands.handle('echo', (a) => ({ got: a, lang: ctx.env.lang, events, ticks }));
  ctx.commands.handle('refuse', () => { throw new PluginError('not today', 409); });
  ctx.commands.handle('read', () => ctx.tasks.get(['M-1']));
  ctx.commands.handle('make', () => ctx.tasks.create({ title: 'x', goal: 'y', key: 'k' }));
  ctx.tools.handle('good_tool', (a, c) => 'for ' + c.task);
  ctx.schedules.handle('beat', () => { ticks++; });`, { permissions: ['tasks.read'], contributes: { commands: ['echo', 'refuse', 'read', 'make', 'silent'], tools: [tool('good_tool')], schedules: [{ id: 'beat', everyMs: 1000, firstMs: 50 }], cards: ['good'] } });
write('bad', `
  ctx.commands.handle('uncaught', () => { setTimeout(() => { throw new Error('late boom'); }, 5); return 'ok'; });
  ctx.commands.handle('reject', () => { void Promise.reject(new Error('nobody waits')); return 'ok'; });
  ctx.commands.handle('exit', () => { process.exit(1); });
  ctx.commands.handle('hang', () => { for (;;); });
  // It answers in between, so only its memory ends it.
  ctx.commands.handle('oom', async () => { const a = []; for (;;) { a.push(new Array(1e6).fill(Math.random())); await new Promise((r) => setImmediate(r)); } });
  ctx.commands.handle('never', () => new Promise(() => {}));
  ctx.commands.handle('ping', () => 'pong');`, { contributes: { commands: ['uncaught', 'reject', 'exit', 'hang', 'oom', 'never', 'ping'] } });
write('lazy', `fs.writeFileSync(ctx.dataDir + '/started', '1'); ctx.commands.handle('hi', () => 'hi');`, { activationEvents: [], contributes: { commands: ['hi'] } });
write('nostart', `throw new Error('no key');`);
write('undeclared', `ctx.commands.handle('secret', () => 1);`);
write('old', '', {}, '^9.0.0');
write('perm', '', { permissions: ['everything'] });
write('zthief', '', { contributes: { tools: [tool('good_tool')] } });
write('fake', '', { id: 'lazywhale.fake' });

// 1.
assert.ok(versionOk('^0.1.0', '0.1.4') && !versionOk('^0.1.0', '0.2.0') && versionOk('^1.2.0', '1.9.0') && !versionOk('^1.2.0', '2.0.0') && versionOk('>=0.1.0', '3.0.0') && !versionOk('*', '1.0.0') && !versionOk(undefined));
const found = discover([{ dir: join(root, 'p'), builtIn: false }]);
const why = (n: string) => found.find((f) => f.id === n || f.id === `test.${n}`)?.problem ?? null;
assert.equal(why('good'), null);
assert.match(why('old')!, /made for LazyWhale plugin API/);
assert.match(why('perm')!, /unknown permission everything/);
assert.match(why('zthief')!, /tool good_tool already belongs to test\.good/);
assert.match(why('fake')!, /only built-in/);
step('1. manifests');

const logs: string[] = [];
const calls: string[] = [];
/** How long a process may stand still, in ms. */
let patience = 1000;
const make = (o = {}) => {
  const h = new ExtensionHost(found, {
    api: (p, m, a) => { calls.push(`${p} ${m}`); return m === 'tasks.get' ? { 'M-1': { id: 'M-1', args: a } } : null; },
    env: () => ({ lang: 'zh', me: 'Sam', role: 'engineer' }), dataDir: (id) => join(root, 'd', id), log: (l, t) => { logs.push(`${l} ${t}`); },
    pingMs: 100, get hangMs() { return patience; }, restartMs: [50, 50, 50], callMs: { command: 8000, activate: 5000 }, memoryMb: 64, ...o,
  });
  for (const f of found) h.enable(f.id);
  return h;
};
const wait = async (f: () => unknown, what: string, ms = 8000) => { const end = Date.now() + ms; while (!(await f())) { if (Date.now() > end) throw new Error(`waited too long for ${what}\n${logs.slice(-5).join('\n')}`); await new Promise((r) => setTimeout(r, 20)); } };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const h = make();
const st = (n: string) => h.status().find((s) => s.id === `test.${n}`)!;
const call = (n: string, c: string, a: unknown = null) => h.call<any>(`test.${n}`, 'command', c, a);
h.start();
await wait(() => st('good').state === 'running' && st('bad').state === 'running' && st('nostart').state === 'failed' && st('undeclared').state === 'failed', 'the start');
assert.equal(st('nostart').error, 'no key');
assert.match(st('undeclared').error!, /command secret is not in the manifest/);
assert.equal(st('lazy').state, 'idle', 'a plugin without onStartup waits for its first call');
assert.equal(await call('lazy', 'hi'), 'hi');
assert.equal(st('lazy').state, 'running');

// 2.
h.event('tasks');
await wait(async () => { const r = await call('good', 'echo', { a: 1 }); return r.got.a === 1 && r.lang === 'zh' && r.events === 1 && r.ticks >= 1; }, 'the event and the schedule');
assert.equal(await h.call('test.good', 'tool', 'good_tool', {}, { task: 'M-7' }), 'for M-7');
await assert.rejects(call('good', 'refuse'), (e: Error & { code?: number }) => e.message === 'not today' && e.code === 409);
await assert.rejects(call('good', 'nothing'), (e: Error & { code?: number }) => e.code === 404);
await assert.rejects(call('good', 'silent'), /has no handler/);
assert.deepEqual((await call('good', 'read'))['M-1'].args, [['M-1']]);
await assert.rejects(call('good', 'make'), /did not declare the permission tasks\.create/);
assert.ok(!calls.includes('test.good tasks.create'), 'the server was not asked');
step('2. calls, permissions, tools, schedules, events');

// 3.
const pid = st('good').pid!;
await call('bad', 'uncaught');
await wait(() => /late boom/.test(st('bad').lastError ?? ''), 'the uncaught error');
await call('bad', 'reject');
await wait(() => /nobody waits/.test(st('bad').lastError ?? ''), 'the rejection');
await assert.rejects(call('bad', 'exit'), /may not call process\.exit/);
assert.equal(await call('bad', 'ping'), 'pong');
assert.equal(st('good').pid, pid, 'the same process');
assert.equal(st('good').lastError, null, 'only the plugin at fault is named');
step('3. errors stay with the plugin');

// 4. While the host hangs, this process answers at once.
const crash = async (cmd: string) => {
  const before = st('good').pid;
  const p = call('bad', cmd).then(() => 'answered', (e: Error & { code?: number }) => `${e.code}`);
  let slowest = 0;
  for (let i = 0; i < 20; i++) { const t = performance.now(); await new Promise((r) => setTimeout(r, 5)); slowest = Math.max(slowest, performance.now() - t); }
  assert.ok(slowest < 400, `this process went on (${Math.round(slowest)} ms at most)`);
  assert.equal(await p, '503');
  await wait(() => st('good').state === 'running' && st('good').pid !== before, `the restart after ${cmd}`);
};
// A process gets its patience when it starts. The next one runs out of memory, and on a slow machine it first stands still for more than a second.
patience = 15_000;
await crash('hang');
patience = 1000;
assert.equal((await call('good', 'echo', 2)).got, 2, 'the others work again');
await wait(() => st('bad').state === 'running', 'bad to be back');
await crash('oom');
await wait(() => st('bad').state === 'running', 'bad to be back');
assert.ok(logs.some((l) => /ran out of memory/.test(l)), `the log says why:\n${logs.join('\n').slice(-3000)}`);
await crash('hang');
assert.equal(st('bad').state, 'failed');
assert.match(st('bad').error!, /3 times in 5 minutes/);
await assert.rejects(call('bad', 'ping'), (e: Error & { code?: number }) => e.code === 503);
assert.equal(h.offered('test.bad'), false);
assert.equal((await call('good', 'echo', 3)).got, 3);
await h.disable('test.bad'); h.enable('test.bad');
assert.equal(await call('bad', 'ping'), 'pong', 'the user starts it again');
await h.disable('test.good');
await assert.rejects(call('good', 'echo'), /is off/);
const last = st('bad').pid!;
await h.close();
assert.equal(alive(last), false);
step('4. a hang and a memory leak take only the host; the plugin at fault is stopped at the third');

// 5.
const g = make({ group: (id: string) => (id === 'test.bad' ? 'alone' : 'main'), callMs: { command: 300, activate: 5000 } });
g.start();
const s2 = (n: string) => g.status().find((s) => s.id === `test.${n}`)!;
await wait(() => s2('good').state === 'running' && s2('bad').state === 'running', 'both groups');
const mine = s2('good').pid!;
assert.notEqual(mine, s2('bad').pid);
await assert.rejects(g.call('test.bad', 'command', 'never'), (e: Error & { code?: number }) => e.code === 504, 'no answer: given up on');
process.kill(s2('bad').pid!, 'SIGKILL');
await wait(() => s2('bad').state === 'idle', 'the crash to be seen');
assert.equal(s2('good').pid, mine);
await wait(() => s2('bad').state === 'running', 'its restart');
const pids = [mine, s2('bad').pid!];
await g.close();
assert.ok(pids.every((p) => !alive(p)), 'no process is left');
step('5. groups');

// 6.
write('reader', `
  let seen = 0, stopped = [];
  ctx.on('settings', () => { seen++; });
  ctx.commands.handle('values', () => ({ pet: ctx.settings.get('pet'), port: ctx.config.get('port'), role: ctx.env.role, seen, stopped }));
  ctx.commands.handle('peek', () => ctx.settings.get('accounts'));
  const wait = (name, s) => new Promise((_ok, no) => s.addEventListener('abort', () => { stopped.push(name); no(new Error('stopped')); }));
  ctx.commands.handle('slow', (a, { signal }) => wait('slow', signal));
  ctx.commands.handle('short', (a, { signal }) => wait('short', signal));
  ctx.commands.handle('ask', (a, { signal }) => ctx.models.json({ prompt: 'x', schema: {} }, signal));
  ctx.commands.handle('about', () => ctx.tasks.about('M-1'));
  ctx.commands.handle('fails', () => { throw new PluginError('kept', 422, { id: 'r1' }); });
  ctx.commands.handle('exitHard', () => { process.kill(process.pid, 'SIGKILL'); });`,
{ permissions: ['models.use'], settings: ['pet'], config: ['port'], contributes: { commands: ['values', 'peek', { name: 'slow', timeoutMs: 60_000 }, { name: 'short', timeoutMs: 1000 }, 'ask', 'about', 'fails', 'exitHard'] } });
write('late', `ctx.commands.handle('pet', () => ctx.settings.get('pet'));`, { settings: ['pet'], activationEvents: [], contributes: { commands: ['pet'] } });
write('badfile', '', { contributes: { commands: [{ name: 'x', file: 'sideways' }] } });
write('badtime', '', { contributes: { commands: [{ name: 'x', timeoutMs: 3_600_000 }] } });
const again = discover([{ dir: join(root, 'p'), builtIn: false }]);
assert.ok(again.find((f) => f.id === 'test.badfile')?.problem && again.find((f) => f.id === 'test.badtime')?.problem, 'a wrong command is a problem of the manifest');
let pet = 'clawd';
const asked: AbortSignal[] = [];
const r = new ExtensionHost(again.filter((f) => ['test.reader', 'test.late'].includes(f.id)), {
  api: (_p, m, _a, signal) => { if (m === 'models.json') { asked.push(signal); return new Promise(() => {}); } return null; },
  env: () => ({ lang: 'en', me: 'Sam', role: 'engineer' }), dataDir: (id) => join(root, 'd', id), log: (l, t) => { logs.push(`${l} ${t}`); },
  values: (f) => ({ settings: Object.fromEntries((f.manifest.settings ?? []).map((k) => [k, k === 'pet' ? pet : null])), config: Object.fromEntries((f.manifest.config ?? []).map((k) => [k, 7])) }), restartMs: [50],
});
r.enable('test.reader'); r.enable('test.late'); r.start();
const rc = (c: string, signal?: AbortSignal) => r.call<any>('test.reader', 'command', c, null, undefined, signal);
assert.deepEqual(await rc('values'), { pet: 'clawd', port: 7, role: 'engineer', seen: 0, stopped: [] });
await assert.rejects(rc('peek'), /settings accounts is not in the manifest/);
pet = 'otter';
r.event('settings');
await wait(async () => { const v = await rc('values'); return v.pet === 'otter' && v.seen === 1; }, 'the new settings');
assert.equal(await r.call('test.late', 'command', 'pet'), 'otter', 'a plugin that starts later has the new ones');
const gone = new AbortController();
const slow = rc('slow', gone.signal);
await rc('values');
gone.abort();
await assert.rejects(slow);
await wait(async () => (await rc('values')).stopped.includes('slow'), 'the plugin to be told');
await assert.rejects(rc('short'), (e: Error & { code?: number }) => e.code === 504, "a command's own time limit");
await wait(async () => (await rc('values')).stopped.includes('short'), 'the plugin to be told of the time');
await assert.rejects(rc('about'), /did not declare the permission tasks\.read/);
await assert.rejects(rc('fails'), (e: Error & { code?: number; data?: unknown }) => e.code === 422 && (e.data as { id: string }).id === 'r1');
const q = new AbortController();
const question = rc('ask', q.signal);
await wait(() => asked.length === 1, 'the question');
q.abort();
await assert.rejects(question);
await wait(() => asked[0]!.aborted, 'the question to be given up on');
const lost = rc('ask').catch((e: Error & { code?: number }) => e.code);
await wait(() => asked.length === 2, 'the second question');
await rc('exitHard').catch(() => undefined);
assert.equal(await lost, 503);
await wait(() => asked[1]!.aborted, 'the question of a process that is gone to be given up on');
await r.close();
step('6. settings, limits, giving up');

rmSync(root, { recursive: true, force: true });
console.log('all passed');
process.exit(0);

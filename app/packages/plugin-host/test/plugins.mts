/*
 * The plugin host (app/server/src/core/bus.ts, core/plugins.ts, docs/PLUGINS.md), on a throwaway data folder:
 * 1. The bus: topics reach every listener, a listener that throws does not stop the others, `off` stops one; a request
 *    name has one owner, a second throws; a request nobody handles rejects with NoHandler; `ask` gives undefined, also
 *    when the owner throws.
 * 2. The host: plugins start in order; one that throws is "failed" and what it had offered is taken back; one turned
 *    off in the config is "off" and its routes' paths answer 503 with why; a failed watchers plugin is a bad row on the
 *    status strip; a core plugin cannot be turned off; timers wait for runPlugins; stopPlugins clears all.
 * 3. The built-in plugins all start, and every request in core/contracts.ts has an owner among them.
 * 4. The boundary: no core file imports a plugin (only index.ts reads plugins/index.ts), and no plugin imports another.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CONFIG=<file with {}> npx tsx app/packages/plugin-host/test/plugins.mts
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');

const bus = await import('../../../server/src/core/bus.ts');
const host = await import('../../../server/src/core/plugins.ts');
const { config } = await import('../../../server/src/config.ts');
const { REQ } = await import('../../../server/src/core/contracts.ts');
const quiet: string[] = [];
bus.setBusLog((m) => { quiet.push(m); });

// 1.
const got: string[] = [];
const off1 = bus.on<string>('t.x', (p) => { got.push(`a:${p}`); });
bus.on('t.x', () => { throw new Error('boom'); });
bus.on<string>('t.x', (p) => { got.push(`c:${p}`); });
bus.publish('t.x', 'one');
assert.deepEqual(got, ['a:one', 'c:one'], 'a throwing listener does not stop the others');
assert.equal(quiet.length, 1, 'and it is logged');
off1();
bus.publish('t.x', 'two');
assert.deepEqual(got, ['a:one', 'c:one', 'c:two'], 'off stops one listener');
const give = bus.handle('t.add', (a: number, b: number) => a + b, 'p1');
assert.throws(() => bus.handle('t.add', () => 0, 'p2'), /already handled by p1/);
assert.equal(await bus.request<number>('t.add', 2, 3), 5);
assert.equal(bus.ask<number>('t.add', 1, 1), 2);
give();
await assert.rejects(bus.request('t.add', 1, 2), (e: unknown) => e instanceof bus.NoHandler && /Nothing handles t\.add/.test((e as Error).message));
assert.equal(bus.ask('t.add'), undefined, 'ask: undefined when nobody handles it');
const broke = bus.handle('t.broken', () => { throw new Error('bad read'); }, 'p3');
assert.equal(bus.ask('t.broken'), undefined, 'ask: an owner that throws gives undefined (the default applies), not an exception');
broke();

// 2.
const order: string[] = [];
let ticks = 0;
config.plugins.sleepy = false;
config.plugins.needed = false;
const fake = (id: string, extra: Partial<import('../../../server/src/core/plugins.ts').Plugin> = {}): import('../../../server/src/core/plugins.ts').Plugin => ({
  id, name: { en: id, zh: id }, description: { en: id, zh: id }, start: () => { order.push(id); }, ...extra,
});
await host.startPlugins([
  fake('first', { start: (ctx) => { order.push('first'); ctx.handle('first.hello', () => 'hi'); ctx.every(20, () => { ticks++; }, 0); ctx.get('/api/first', () => 'x'); } }),
  fake('broken', { start: (ctx) => { order.push('broken'); ctx.handle('broken.thing', () => 1); ctx.on('t.y', () => {}); throw new Error('no config'); } }),
  fake('sleepy', { paths: ['/api/sleepy'] }),
  fake('needed', { core: true }),
  fake('asks', { start: async (ctx) => { order.push('asks'); assert.equal(await ctx.request('first.hello'), 'hi', 'a later plugin can ask an earlier one at start'); } }),
]);
assert.deepEqual(order, ['first', 'broken', 'needed', 'asks'], 'in order; the one turned off does not start');
const list = Object.fromEntries(host.pluginList().map((p) => [p.id, p]));
assert.equal(list.first.state, 'running');
assert.deepEqual(list.first.offers, ['first.hello']);
assert.deepEqual(list.first.routes, ['GET /api/first']);
assert.equal(list.broken.state, 'failed');
assert.equal(list.broken.error, 'no config');
assert.equal(bus.handles('broken.thing'), false, 'what a failed plugin offered is taken back');
assert.deepEqual(list.broken.offers, []);
assert.equal(list.sleepy.state, 'off');
assert.match(host.pluginNotRunning('/api/sleepy/x?y=1') ?? '', /The sleepy plugin is off/, 'a route of a plugin that is off answers 503 with why');
assert.equal(host.pluginNotRunning('/api/sleepyhead'), null, 'only its own prefix');
assert.equal(host.pluginNotRunning('/api/first'), null, 'a running plugin is never named');
assert.equal(list.needed.state, 'running', 'a core plugin cannot be turned off');
await new Promise((r) => setTimeout(r, 60));
assert.equal(ticks, 0, 'timers wait until LazyWhale listens');
host.runPlugins();
await new Promise((r) => setTimeout(r, 70));
assert.ok(ticks >= 2, `timers run after runPlugins (${ticks})`);
await host.stopPlugins();
const after = ticks;
await new Promise((r) => setTimeout(r, 60));
assert.equal(ticks, after, 'stopped: no more ticks');
assert.equal(bus.handles('first.hello'), false, 'stopped: its requests are gone');
assert.deepEqual(host.pluginList(), []);
delete config.plugins.sleepy;
delete config.plugins.needed;

// A watchers plugin that fails to start shows as a bad row on the status strip, not as no sources at all.
await host.startPlugins([fake('watchers', { start: () => { throw new Error('bad signals config'); } })]);
const { watcherRows } = await import('../../../server/src/collectors/status.ts');
const rows = watcherRows();
assert.equal(rows.length, 1);
assert.equal(rows[0]!.health.state, 'bad');
assert.match(rows[0]!.health.text, /bad signals config/);
await host.stopPlugins();
// An app never signed in here is not set up, not in trouble; one that worked before is.
const look = (more: object) => ({ source: 'github', label: 'GitHub', state: 'down', running: false, lastLookAt: null, lastOkAt: null, nextAt: null, everyMs: 1, failures: 3, error: 'gh api: To get started with GitHub CLI, please run:  gh auth login', fresh: 0, ...more }) as never;
const before = { lastOkAt: '2027-01-01T00:00:00.000Z' }, conn = { id: 'slack', label: 'Slack', state: 'missing', text: 'missing', checkedAt: before.lastOkAt };
assert.deepEqual(watcherRows([look({}), look({ problem: 'sign-in', error: 'x' }), look({ source: 'slack', connector: conn })]), [], 'nothing signed in yet: no trouble');
assert.deepEqual(watcherRows([look(before), look({ ...before, source: 'slack', connector: conn })]).map((r) => r.health.state), ['bad', 'bad'], 'it worked before: trouble');
assert.deepEqual(watcherRows([look({ source: 'slack', error: 'me.slackUserId is not set' })]), [], 'nor one that still needs a setting');

// 3.
const { BUILT_IN } = await import('../../../server/src/plugins/index.ts');
await host.startPlugins(BUILT_IN);
// Every built-in plugin starts, except one that says it is not set up yet.
for (const p of host.pluginList()) if (!/^not set up/.test(p.error ?? '')) assert.equal(p.state, 'running', `${p.id}: ${p.error ?? ''}`);
for (const name of Object.values(REQ)) assert.ok(bus.ownerOf(name), `${name} has an owner`);
assert.equal(bus.ownerOf(REQ.dispatchClassify), 'dispatcher');
assert.ok(host.pluginList().find((p) => p.id === 'dispatcher')!.core, 'the dispatcher is a core plugin');
await host.stopPlugins();

// 4.
const SRC = resolve(import.meta.dirname, '../../../server/src');
const files = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : []; });
const IMPORT = /(?:from\s+|import\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g;
const pluginOf = (f: string) => { const r = relative(join(SRC, 'plugins'), f); return r.startsWith('..') ? null : r.includes('/') ? r.split('/')[0] : 'index'; };
const bad: string[] = [];
for (const f of files(SRC)) {
  const mine = pluginOf(f);
  for (const m of readFileSync(f, 'utf8').matchAll(IMPORT)) {
    const target = resolve(dirname(f), m[1]);
    const theirs = pluginOf(target);
    if (!theirs || theirs === mine) continue;
    if (relative(SRC, f) === 'index.ts' && relative(SRC, target) === 'plugins/index.ts') continue;
    if (mine === 'index') continue; // the list of built-ins names every plugin
    bad.push(`${relative(SRC, f)} imports ${relative(SRC, target)}`);
  }
}
assert.deepEqual(bad, [], 'the core never imports a plugin, and no plugin imports another');

console.log('plugins: all passed');
process.exit(0);

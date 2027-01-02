/*
 * What a plugin does and uses (app/server/src/core/pluginUsage.ts), with real plugins in their process: calls, failures and time
 * counted for the one that was called; saying no or being given up on is no failure; its model calls; what its program and
 * what that started use; the week shown and the older days that go. And what a plugin says it still needs (ctx.health).
 */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { config } = await import('../../src/config.ts');
const { db } = await import('../../src/db.ts');
const { recordAsk } = await import('../../src/core/llmLog.ts');
const u = await import('../../src/core/pluginUsage.ts');
const x = await import('../../src/core/extensions.ts');
const { pluginList } = await import('../../src/core/plugins.ts');
const until = async <T>(what: string, f: () => T | Promise<T>): Promise<NonNullable<T>> => { for (const t = Date.now(); ;) { const v = await f(); if (v) return v as NonNullable<T>; if (Date.now() - t > 8000) throw new Error(`timed out: ${what}`); await new Promise((r) => setTimeout(r, 40)); } };

const root = join(config.dataDir, 'p');
for (const name of ['one', 'two']) {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, 'package.json'), JSON.stringify({ name, version: '1.0.0', type: 'module', main: 'index.ts', engines: { lazywhale: '^0.1.0' }, lazywhale: { id: `test.${name}`, displayName: { en: name, zh: name }, description: { en: 'x', zh: 'x' }, activationEvents: ['onStartup'], contributes: { commands: ['work', 'fail', 'no', 'run', 'health'] } } }));
  writeFileSync(join(root, name, 'index.ts'), `import { definePlugin, PluginError } from '@lazywhale/plugin-sdk';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export default definePlugin({ activate(ctx) {
  ctx.commands.handle('work', async (ms) => { await wait(ms); return 1; });
  ctx.commands.handle('fail', () => { throw new Error('broken'); });
  ctx.commands.handle('no', () => { throw new PluginError('not that one', 409); });
  ctx.commands.handle('run', () => ctx.programs.start('busy', '/bin/sh', ['-c', 'while :; do :; done & sleep 300']).pid);
  ctx.commands.handle('health', (p) => { ctx.health.set(p); });
} });
`);
}
x.loadExtensions({ roots: [{ dir: root, builtIn: false }] });
x.startExtensions();
const run = (name: string, a: unknown = null, signal?: AbortSignal) => x.runCommand('test.one', name, a, signal);
await until('both run', () => x.extensionStatus().every((s) => s.state === 'running'));

// 1. Calls.
await run('work', 1); await run('work', 300);
await assert.rejects(run('fail'), /broken/);
await assert.rejects(run('no'), /not that one/);
await assert.rejects(run('work', 5000, AbortSignal.timeout(50)));
let a = await x.pluginUsage('test.one');
assert.deepEqual([a.calls, a.failed, a.days], [5, 1, u.SHOWN_DAYS], 'only what broke is a failure');
assert.equal(a.slowest!.what, 'command work');
assert.ok(a.slowest!.ms >= 290 && a.slowest!.ms < 3000 && a.avgMs < a.slowest!.ms, JSON.stringify(a));
const b = await x.pluginUsage('test.two');
assert.deepEqual([b.calls, b.slowest, b.model.calls, b.programs.length], [0, null, 0, 0], 'the other one did nothing');

// 2. The model; the days.
recordAsk({ who: 'test.one', model: 'm', ms: 5, tokens: { input: 100, cached: 20, output: 3 }, error: null });
recordAsk({ who: 'test.one', model: 'm', ms: 5, tokens: null, error: 'refused' });
for (const days of [1, 10, 30]) u.countCall('test.one', 'command work', 10, true, Date.now() - days * 864e5);
a = await x.pluginUsage('test.one');
assert.deepEqual(a.model, { calls: 2, failed: 1, costUsd: 0, tokens: 123 });
assert.equal(a.calls, 6, 'yesterday counts, ten days ago is not shown');
assert.equal((db.prepare('SELECT COUNT(DISTINCT day) AS n FROM plugin_calls').get() as { n: number }).n, 3, 'a month ago is gone');

// 3. What runs.
assert.ok(a.process!.memoryMb > 10 && a.process!.others === 1, JSON.stringify(a.process));
const pid = await run('run');
const p = await until('its program uses the processor', async () => (await x.pluginUsage('test.one')).programs.find((q) => q.cpu > 5));
assert.deepEqual([p.name, p.pid], ['busy', pid]);
assert.ok(p.memoryMb > 0.2);

// 4. What it needs.
const needs = () => pluginList().find((q) => q.id === 'test.one')!.needs;
assert.equal(needs(), null);
await run('health', ' Sign in first ');
await until('the page knows', () => needs() === 'Sign in first');
await run('health', null);
await until('all is well', () => needs() === null);
await run('health', 'again');
await until('said again', needs);
await x.restartExtensions('test.one');
assert.equal(needs(), null, 'a new start begins without it');

// 5. Kept over a restart; off, nothing runs.
await x.setPluginOn('test.one', false);
a = await x.pluginUsage('test.one');
assert.deepEqual([a.programs, a.process, a.calls], [[], null, 10]);
await assert.rejects(async () => x.pluginUsage('test.none'), (e: Error & { code?: number }) => e.code === 404);
await x.stopExtensions();
console.log('pluginusage: all passed');
process.exit(0);

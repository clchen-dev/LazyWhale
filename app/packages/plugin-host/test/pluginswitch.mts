/*
 * Turning plugins on and off while LazyWhale runs (core/extensions.ts), with the built-in ones and one written here,
 * on a throwaway data folder:
 * 1. Defaults: pets off, the others on; the config file changes that; the switch on the page wins over both.
 * 2. On: it runs at once. Off: its commands answer 503, its tools and cards are gone, its code is no longer loaded;
 *    the plugins beside it go on in the same process. The choice is kept. Off and on quickly ends where it was asked to,
 *    also while it still starts.
 * 3. The last plugin that is on goes off: its process ends. On again: a new one.
 * 4. A plugin that fails when turned on says why; the others and the server go on.
 * 5. Pets turned off ends the desktop window; a restart of the plugin leaves it.
 * 6. A plugin's own settings: defaults, a change it hears of, a value it does not take refused, kept over off and on.
 * 7. What an older LazyWhale stored: `pets` is dropped (off by default now), `voicePolish` becomes voice's own setting;
 *    a config file with the message plugin off means no channel is read until its switch says so.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx app/packages/plugin-host/test/pluginswitch.mts   (writes its own LAZYWHALE_CONFIG)
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-switch-'));
writeFileSync(join(tmp, 'electron'), '#!/bin/sh\nexec sleep 300\n', { mode: 0o755 });
process.env.LAZYWHALE_ELECTRON = join(tmp, 'electron');
writeFileSync(join(tmp, 'config.json'), JSON.stringify({ voice: { enabled: false }, signals: { notify: false }, plugins: { watchers: false, voice: false } }));
process.env.LAZYWHALE_CONFIG = join(tmp, 'config.json');

const make = (name: string, code: string, m: Record<string, unknown>) => {
  const d = join(tmp, 'p', name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'package.json'), JSON.stringify({ name, version: '1.0.0', type: 'module', main: 'index.ts', engines: { lazywhale: '^0.1.2' }, lazywhale: { id: `test.${name}`, displayName: { en: name, zh: name }, description: { en: 'x', zh: 'x' }, activationEvents: ['onStartup'], ...m } }));
  writeFileSync(join(d, 'index.ts'), `import { definePlugin } from '@lazywhale/plugin-sdk';\nexport default definePlugin({ async activate(ctx) {\n${code}\n} });\n`);
};
const T = (s: string) => ({ en: s, zh: s });
make('own', `
  let heard = 0;
  ctx.on('settings', () => { heard++; });
  ctx.commands.handle('look', () => ({ loud: ctx.settings.get('loud'), size: ctx.settings.get('size'), heard }));
  ctx.tools.handle('own_tool', () => 'x');
  await ctx.cards.set([{ id: '1', kind: 'own', title: 'A card', createdAt: '2027-01-01T00:00:00Z' }]);`,
{ enabledByDefault: false, contributes: { commands: ['look'], cards: ['own'], tools: [{ name: 'own_tool', title: 'x', description: 'x', inputSchema: { type: 'object', properties: {} } }],
  settings: [{ key: 'loud', type: 'boolean', title: T('Loud'), default: false }, { key: 'size', type: 'number', title: T('Size'), default: 3, min: 1, max: 9 }, { key: 'mood', type: 'choice', title: T('Mood'), default: 'calm', options: [{ value: 'calm', label: T('Calm') }, { value: 'wild', label: T('Wild') }] }] } });
make('slow', "ctx.commands.handle('look', () => 'here'); (await import('node:fs')).writeFileSync(new URL('./begun', import.meta.url), ''); const first = !globalThis.slowBegan; globalThis.slowBegan = true; await new Promise((r) => setTimeout(r, 300)); if (first) throw new Error('too late');", { enabledByDefault: false, contributes: { commands: ['look'] } });
make('breaks', "throw new Error('no key');", { enabledByDefault: false });
make('badset', '', { contributes: { settings: [{ key: 'n', type: 'number', title: T('N'), default: 20, max: 9 }] } });

const { kv } = await import('../../../server/src/db.ts');
kv.set('settings', { uiTheme: 'lazywhale', heavyLimit: 1, pets: true, voicePolish: true });
const { config } = await import('../../../server/src/config.ts');
const { getSettings, setSettings } = await import('../../../server/src/settings.ts');
const { watchIds } = await import('../../../server/src/core/connectorList.ts');
const { settingsChanged } = await import('../../../server/src/core/contracts.ts');
const { pluginCards, pluginList } = await import('../../../server/src/core/plugins.ts');
const x = await import('../../../server/src/core/extensions.ts');
const step = (s: string) => console.log(`ok  ${s}`);
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until<T>(what: string, f: () => T | Promise<T>, ms = 10_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${what}\n${JSON.stringify(x.extensionStatus())}`); await new Promise((r) => setTimeout(r, 30)); }
}
const info = (id: string) => pluginList().find((p) => p.id === id)!;
const pid = (id: string) => x.extensionStatus().find((s) => s.id === id)!.pid;
const up = (id: string) => until(`${id} runs`, () => x.extensionStatus().find((s) => s.id === id)!.state === 'running');
const code = (n: number) => (e: Error & { code?: number }) => e.code === n;
const look = () => x.callPlugin<{ loud: boolean; size: number; heard: number }>('test.own', 'command', 'look');

// 7. Before anything is written.
assert.ok(!('pets' in getSettings()) && !('voicePolish' in getSettings()));
assert.deepEqual(getSettings().pluginSettings, { 'lazywhale.voice': { polish: true } });
assert.deepEqual(getSettings().channels, Object.fromEntries(watchIds().map((c) => [c, false])));
assert.ok(watchIds().length >= 7);
setSettings({ channels: { gmail: true } });
assert.deepEqual([getSettings().channels.gmail, getSettings().channels.slack], [true, false]);
step('7. what was stored before');

x.loadExtensions({ log: () => undefined, roots: [{ dir: resolve(import.meta.dirname, '../../../../plugins'), builtIn: true }, { dir: join(tmp, 'p'), builtIn: false }] });
x.startExtensions();
try {
  // 1.
  assert.deepEqual(['lazywhale.pets', 'lazywhale.voice', 'lazywhale.cron', 'lazywhale.codex', 'test.own'].map((id) => info(id).on), [false, false, true, true, false]);
// A plugin that brings an agent says so: the page lists it under Models instead of among the plugins.
assert.deepEqual(info('lazywhale.codex').agents, [{ id: 'codex', title: 'Codex' }]);
assert.deepEqual(info('lazywhale.cron').agents, []);
  await up('lazywhale.cron');
  assert.equal(info('lazywhale.pets').state, 'off');
  assert.match(info('test.badset').error!, /its default is not a value it takes/);
  await assert.rejects(x.setPluginOn('test.badset', true), code(409));
  await assert.rejects(x.setPluginOn('test.nobody', true), code(404));
  const main = pid('lazywhale.cron')!;
  await x.setPluginOn('lazywhale.voice', true);
  await up('lazywhale.voice');
  assert.ok(info('lazywhale.voice').on, 'the switch wins over the config file');
  step('1. defaults');

  // 2.
  await assert.rejects(look(), code(503));
  await x.setPluginOn('test.own', true);
  await up('test.own');
  assert.equal((await look()).size, 3);
  assert.equal(pid('test.own'), main, 'no restart: the same process');
  await until('its card', () => pluginCards().some((c) => c.id === 'test.own:1'));
  assert.ok(x.pluginTools().some((t) => t.name === 'own_tool'));
  await x.setPluginOn('test.own', false);
  assert.equal(info('test.own').state, 'off');
  await assert.rejects(look(), code(503));
  assert.ok(!pluginCards().some((c) => c.id === 'test.own:1') && !x.pluginTools().some((t) => t.name === 'own_tool'));
  assert.equal(kv.get<{ plugins: Record<string, boolean> }>('settings')!.plugins['test.own'], false, 'kept');
  await Promise.all([x.setPluginOn('test.own', true), x.setPluginOn('test.own', false), x.setPluginOn('test.own', true)]);
  await up('test.own');
  assert.equal(pid('lazywhale.cron'), main, 'the others went on');
  // Off while it still starts, and on again: the first start, which fails late, takes nothing from the second.
  await x.setPluginOn('test.slow', true);
  await until('its start has begun', () => existsSync(join(tmp, 'p', 'slow', 'begun')));
  await x.setPluginOn('test.slow', false);
  await x.setPluginOn('test.slow', true);
  await up('test.slow');
  assert.equal(await x.callPlugin('test.slow', 'command', 'look'), 'here');
  await x.setPluginOn('test.slow', false);
  step('2. on and off');

  // 6.
  assert.throws(() => x.setPluginSettings('test.own', { size: 10 }), code(400));
  assert.throws(() => x.setPluginSettings('test.own', { nope: 1 }), code(400));
  assert.throws(() => x.setPluginSettings('test.own', { mood: 'sad' }), code(400));
  const before = (await look()).heard;
  x.setPluginSettings('test.own', { loud: true });
  const now = await until('the change', async () => { const v = await look(); return v.loud && v; });
  assert.equal(now.heard, before + 1);
  assert.equal(now.size, 3, 'the others stay');
  assert.deepEqual(info('test.own').settings!.map((s) => s.value), [true, 3, 'calm']);
  await x.setPluginOn('test.own', false); await x.setPluginOn('test.own', true);
  assert.equal((await look()).loud, true);
  step('6. its own settings');

  // 4.
  await x.setPluginOn('test.breaks', true);
  await until('the failure', () => info('test.breaks').state === 'failed');
  assert.equal(info('test.breaks').error, 'no key');
  assert.equal((await look()).size, 3);
  await x.setPluginOn('test.breaks', false);
  assert.deepEqual([info('test.breaks').state, info('test.breaks').error], ['off', null]);
  step('4. one that fails');

  // 5.
  const set = (p: Parameters<typeof setSettings>[0]) => { const b = getSettings(); settingsChanged(b, setSettings(p)); };
  set({ petWhere: 'desktop' });
  await x.setPluginOn('lazywhale.pets', true);
  const window = await until('the window', async () => (await x.callPlugin<{ desktop: { pid: number | null } }>('lazywhale.pets', 'command', 'view')).desktop.pid);
  await x.restartExtensions('lazywhale.pets');
  await up('lazywhale.pets');
  assert.ok(alive(window));
  await until('adopted', async () => (await x.callPlugin<{ desktop: { pid: number } }>('lazywhale.pets', 'command', 'view')).desktop.pid === window);
  await x.setPluginOn('lazywhale.pets', false);
  await until('the window ends', () => !alive(window));
  step('5. the desktop window');

  // 3.
  for (const p of pluginList().filter((p) => p.hosted && p.on && p.id !== 'test.badset')) await x.setPluginOn(p.id, false);
  assert.equal(pid('lazywhale.cron'), null);
  await until('the process ends', () => !alive(main));
  await x.setPluginOn('test.own', true);
  assert.equal((await look()).loud, true);
  assert.notEqual(pid('test.own'), main);
  step('3. no plugin, no process');
} finally {
  await x.stopExtensions();
  rmSync(tmp, { recursive: true, force: true });
}
console.log('pluginswitch: all passed');
process.exit(0);

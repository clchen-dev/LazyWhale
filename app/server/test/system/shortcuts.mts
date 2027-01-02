/*
 * The keyboard shortcuts (app/shared/src/shortcuts.ts, app/server/src/settings.ts), on a throwaway data folder:
 * 1. A press is the shortcut only with exactly its modifiers; a letter alone, as in typing, never is one.
 * 2. ⌘ / Ctrl / ⌥ is asked for, keys needed elsewhere (copy, paste, a new tab) and another shortcut's keys are refused.
 * 3. The talk key held alone: only the right-hand ones, and not together with another key.
 * 4. Settings: the defaults, a change kept, a bad one left out, off, and an older LazyWhale's settings without them.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx app/server/test/system/shortcuts.mts   (writes its own LAZYWHALE_CONFIG)
 */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SHORTCUTS, letGo, plain, pressed, refusal, written, type KeyPress } from '../../../shared/src/shortcuts.ts';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const press = (code: string, mods = '', key = code.replace(/^(Key|Digit)/, '').toLowerCase()): KeyPress => ({ code, key, ctrlKey: /c/.test(mods), altKey: /a/.test(mods), shiftKey: /s/.test(mods), metaKey: /m/.test(mods) });

// 1.
const search = SHORTCUTS.search, talk = SHORTCUTS.talk;
assert.ok(pressed(press('KeyK', 'm'), search, true), '⌘K on a Mac');
assert.ok(pressed(press('KeyK', 'c'), search, false), 'Ctrl+K elsewhere');
for (const mods of ['', 'c', 's', 'a', 'ms', 'ma', 'mc']) assert.ok(!pressed(press('KeyK', mods), search, true), `not with "${mods}" on a Mac`);
for (const code of ['KeyF', 'KeyK', 'KeyJ', 'Slash', 'Space', 'Digit1', 'F5', 'Enter', 'Escape']) for (const s of [search, talk]) assert.ok(!pressed(press(code), s, true), `${code} alone does nothing`);
assert.ok(pressed(press('KeyV', 'm', 'k'), search, true), 'another keyboard layout: the letter printed on the key counts');
assert.ok(pressed(press('KeyK', 'm', 'Process'), search, true), 'while a Chinese input method is on');
assert.equal(written(press('KeyK', 'am', '˚')), 'Alt+Meta+K', 'with ⌥ the press names a special character');
assert.equal(written(press('MetaLeft', 'm', 'Meta')), null);
assert.equal(plain('Shift+Ctrl+K', true), 'Ctrl+Shift+K');
for (const bad of ['K+Meta', 'Meta+', 'Meta+Enter', 'Hyper+K', 'AltLeft', 'meta+k', '+', 'F20']) assert.equal(plain(bad, true), null, `"${bad}" is no shortcut`);

// 2.
const all = { ...SHORTCUTS } as { search: string; talk: string };
const no = (id: 'search' | 'talk', keys: string) => refusal(id, keys, all, true);
for (const keys of ['F', 'Slash', 'Shift+F', 'F5', 'AltRight']) assert.equal(no('search', keys), 'modifier', keys);
for (const keys of ['Meta+C', 'Meta+V', 'Meta+T', 'Ctrl+C', 'Ctrl+V', 'Shift+Meta+4', 'Ctrl+Meta+F']) assert.equal(no('search', keys), 'taken', keys);
for (const keys of ['Meta+J', 'Alt+Space', 'Ctrl+Shift+F', 'Mod+K', 'Meta+Slash', '']) assert.equal(no('search', keys), null, keys);
assert.equal(no('talk', 'Meta+K'), 'used', 'the search has it, written another way');
assert.equal(no('talk', 'nonsense'), 'unknown');

// 3.
assert.ok(pressed(press('AltRight', 'a', 'Alt'), talk, true) && letGo(press('AltRight', '', 'Alt'), talk, true));
assert.ok(!pressed(press('AltLeft', 'a', 'Alt'), talk, true) && !pressed(press('AltRight', 'am', 'Alt'), talk, true) && !letGo(press('AltLeft', '', 'Alt'), talk, true));
assert.equal(no('talk', 'MetaRight'), null);
assert.equal(no('talk', 'AltLeft'), 'unknown');
// A Mac says nothing of a letter let go while ⌘ is down: letting go of ⌘ ends it.
assert.ok(letGo(press('MetaLeft', '', 'Meta'), 'Meta+J', true) && letGo(press('KeyJ'), 'Meta+J', true) && !letGo(press('ShiftLeft', '', 'Shift'), 'Meta+J', true));

// 4.
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-shortcuts-'));
writeFileSync(join(tmp, 'config.json'), JSON.stringify({ signals: { notify: false } }));
process.env.LAZYWHALE_CONFIG = join(tmp, 'config.json');
const { kv } = await import('../../src/db.ts');
kv.set('settings', { petScale: 120 });
const { getSettings, setSettings } = await import('../../src/settings.ts');
assert.deepEqual(getSettings().shortcuts, SHORTCUTS, 'older settings get the defaults');
assert.equal(getSettings().petScale, 120);
const set = (shortcuts: unknown) => setSettings({ shortcuts } as never).shortcuts;
assert.deepEqual(set({ search: 'Meta+J' }), { search: 'Meta+J', talk: 'AltRight' });
assert.deepEqual(set({ talk: 'Meta+J' }), { search: 'Meta+J', talk: 'AltRight' }, 'the same keys twice: left out');
assert.deepEqual(set({ search: 'F', talk: 7, other: 'Meta+U' }), { search: 'Meta+J', talk: 'AltRight' });
assert.deepEqual(set({ search: '', talk: 'Alt+Space' }), { search: '', talk: 'Alt+Space' });
assert.deepEqual(kv.get<{ shortcuts: unknown }>('settings')!.shortcuts, { search: '', talk: 'Alt+Space' });
assert.deepEqual(set({ ...SHORTCUTS }), SHORTCUTS);

console.log('shortcuts: all passed');

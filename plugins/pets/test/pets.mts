/*
 * Pets (plugins/pets/src/pets.ts), on a throwaway data folder with a pets folder of its own:
 * 1. The built-in look (the logo's whale) loads with every state, its name in both languages, gestures and lines to say,
 *    and is in use by default; a stored look that is gone (Claude, Tide, Big Chubby Fish) falls back to it.
 * 2. A pet of yours is offered; one with the id of a built-in replaces it.
 * 3. A pet that cannot be used (no idle state, a missing frame, a frame of the wrong type, a bad schema) is listed
 *    with its problem, not offered, and the choice falls back to the default.
 * 4. Frames: only files the pet lists are served, with their type; names that leave the folder are refused.
 * 5. Settings: the pet id is checked.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx plugins/pets/test/pets.mts   (writes its own LAZYWHALE_CONFIG)
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-pets-'));
const mine = join(tmp, 'pets');
writeFileSync(join(tmp, 'config.json'), JSON.stringify({ ui: { petsDir: mine }, signals: { notify: false } }));
process.env.LAZYWHALE_CONFIG = join(tmp, 'config.json');

const { use } = await import('../src/host.ts');
use((await import('../../../app/server/test/lib/pluginctx.ts')).pluginCtx('pets'));
const pets = await import('../src/pets.ts');
const { getSettings, setSettings } = await import('../../../app/server/src/settings.ts');
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>';
const make = (folder: string, manifest: Record<string, unknown>, files: string[] = ['a.svg']) => {
  mkdirSync(join(mine, folder), { recursive: true });
  for (const f of files) writeFileSync(join(mine, folder, f), svg);
  writeFileSync(join(mine, folder, 'pet.json'), JSON.stringify(manifest));
};
const base = (id: string, extra: Record<string, unknown> = {}) => ({ schema: 'lazywhale.pet', version: 1, id, name: id, states: { idle: { frames: ['a.svg'], fps: 2 } }, ...extra });

// 1.
let v = pets.list();
assert.deepEqual(v.pets.map((p) => p.id), ['lazywhale']);
assert.deepEqual(v.pets.map((p) => p.names.en), ['LazyWhale']);
assert.deepEqual(v.pets.map((p) => p.names.zh), ['懒鲸']);
for (const p of v.pets) {
  assert.equal(p.problem, null, `${p.id} loads`);
  assert.deepEqual(Object.keys(p.states).sort(), ['happy', 'idle', 'listening', 'needs-you', 'sleeping', 'talking', 'thinking']);
  assert.equal(p.states.idle!.motion, 'breathe');
  assert.equal(p.states['needs-you']!.motion, 'hop');
  assert.ok(Object.keys(p.gestures).includes('blink'), `${p.id} blinks`);
  assert.ok(p.names.en && p.names.zh, `${p.id} has an English and a Chinese name`);
  for (const lang of ['en', 'zh'] as const) for (const k of ['greet-morning', 'idle', 'needs-you', 'poke'] as const) assert.ok(p.say[lang]?.[k]?.length, `${p.id} says ${k} in ${lang}`);
  assert.ok(p.states.idle!.frames[0]!.startsWith(`api/plugins/lazywhale.pets/file/frame?pet=${p.id}&file=`), 'frame urls are ready to load');
  assert.equal(p.pixelated, false, 'the whale of the logo is smooth');
}
assert.equal(v.current, 'lazywhale', 'the whale is the default look');
assert.equal(getSettings().pet, 'lazywhale');
assert.equal(getSettings().petWhere, 'page', 'in the page by default');
assert.equal(getSettings().petScale, 100);
assert.equal(getSettings().petSpeech, 'normal');
assert.equal(getSettings().petHiddenUntil, null);
for (const gone of ['clawd', 'small-monkey', 'chubby-fish', 'tide']) {
  setSettings({ pet: gone });
  assert.equal(pets.current(), 'lazywhale', `${gone} is gone: the whale instead`);
}

// 2.
make('otter', base('otter', { name: 'Otter', description: 'mine' }));
make('lazywhale', base('lazywhale', { name: 'My Whale' }));
make('clawd', base('clawd'));
v = pets.list();
assert.equal(v.pets.find((p) => p.id === 'otter')?.source, 'yours');
assert.deepEqual(v.pets.map((p) => p.id).sort(), ['clawd', 'lazywhale', 'otter']);
assert.equal(v.pets.find((p) => p.id === 'lazywhale')?.name, 'My Whale', 'yours replaces the built-in of the same id');
setSettings({ pet: 'clawd' });
assert.equal(pets.current(), 'clawd', 'a look of yours may have the id of one that is gone');
setSettings({ pet: 'otter' });
assert.equal(pets.current(), 'otter');

// 3.
make('noidle', { schema: 'lazywhale.pet', version: 1, id: 'noidle', states: { talking: { frames: ['a.svg'] } } });
make('missing', base('missing', { states: { idle: { frames: ['gone.svg'] } } }));
make('exe', base('exe', { states: { idle: { frames: ['run.sh'] } } }), ['run.sh']);
make('climb', base('climb', { states: { idle: { frames: ['../../x.svg'] } } }));
make('old', { schema: 'lazywhale.pet', version: 2, states: {} });
make('badstate', base('badstate', { states: { idle: { frames: ['a.svg'] }, dancing: { frames: ['a.svg'] } } }));
v = pets.list();
const problem = (id: string) => v.pets.find((p) => p.id === id)?.problem ?? '';
assert.match(problem('noidle'), /at least the "idle" state/);
assert.match(problem('missing'), /"gone.svg" is missing/);
assert.match(problem('exe'), /SVG, PNG, WebP or GIF/);
assert.match(problem('climb'), /SVG, PNG, WebP or GIF/, 'a path out of the folder is refused');
assert.match(problem('old'), /"version": 1/);
assert.match(problem('badstate'), /state "dancing"/);
setSettings({ pet: 'missing' });
assert.equal(pets.current(), 'lazywhale', 'a pet that cannot be used falls back to the default');
setSettings({ pet: 'Bad Id!' });
assert.equal(getSettings().pet, 'missing', 'an id that is not one is not saved');

// 4.
rmSync(join(mine, 'lazywhale'), { recursive: true });
const f = pets.frame('lazywhale', 'idle-1.svg');
assert.equal(f?.type, 'image/svg+xml');
assert.ok(readFileSync(f!.file, 'utf8').startsWith('<svg'));
assert.equal(pets.frame('lazywhale', 'pet.json'), null, 'only listed frames are served');
assert.equal(pets.frame('lazywhale', 'blink-1.svg')?.type, 'image/svg+xml', 'gesture frames are served too');
assert.equal(pets.frame('lazywhale', '../otter/a.svg'), null);
assert.equal(pets.frame('..', 'idle-1.svg'), null);
assert.equal(pets.frame('missing', 'a.svg'), null, 'nothing from a pet that cannot be used');
assert.equal(pets.frame('otter', 'a.svg')?.type, 'image/svg+xml');

// 5.
setSettings({ petWhere: 'page', petScale: 999, petSpeech: 'quiet', petMotion: false, petHiddenUntil: '2099-01-01T07:00:00Z' });
assert.deepEqual([getSettings().petWhere, getSettings().petScale, getSettings().petSpeech, getSettings().petMotion, getSettings().petHiddenUntil], ['page', 160, 'quiet', false, '2099-01-01T07:00:00.000Z']);
setSettings({ petWhere: 'mars' as never, petSpeech: 'loud' as never, petHiddenUntil: 'soon' });
assert.deepEqual([getSettings().petWhere, getSettings().petSpeech, getSettings().petHiddenUntil], ['page', 'quiet', '2099-01-01T07:00:00.000Z'], 'values that are not one are refused');
setSettings({ petHiddenUntil: null });
assert.equal(getSettings().petHiddenUntil, null, 'Show it now');

console.log('pets: all passed');
process.exit(0);

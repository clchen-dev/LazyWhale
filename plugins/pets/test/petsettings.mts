/*
 * The chosen pet look across upgrades and switches (app/server/src/settings.ts, plugins/pets/src/pets.ts), on a
 * throwaway data folder:
 * 1. A look stored by an older LazyWhale that is gone now (Claude, Tide, Big Chubby Fish and their first ids) shows as the
 *    logo's whale, with the other settings kept.
 * 2. Switching: after each pick, the stored setting and the look in use are that look at once, for every look, in
 *    both directions.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx plugins/pets/test/petsettings.mts   (writes its own LAZYWHALE_CONFIG)
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const tmp = mkdtempSync(join(tmpdir(), 'lazywhale-petsettings-'));
writeFileSync(join(tmp, 'config.json'), JSON.stringify({ ui: { petsDir: join(tmp, 'pets') }, signals: { notify: false } }));
process.env.LAZYWHALE_CONFIG = join(tmp, 'config.json');

const { kv } = await import('../../../app/server/src/db.ts');
const { use } = await import('../src/host.ts');
use((await import('../../../app/server/test/lib/pluginctx.ts')).pluginCtx('pets'));
const pets = await import('../src/pets.ts');

// 1. Each stored value is read by a fresh LazyWhale (settings are cached per process), so each runs in its own child.
if (process.argv[2] === 'stored') {
  kv.set('settings', { pet: process.argv[3], petWhere: 'page', petScale: 120 });
  const { getSettings } = await import('../../../app/server/src/settings.ts');
  const s = getSettings();
  const v = pets.list();
  console.log(JSON.stringify({ pet: s.pet, current: v.current, name: v.pets.find((p) => p.id === v.current)?.names.en, petWhere: s.petWhere, petScale: s.petScale }));
  process.exit(0);
}
const { execFileSync } = await import('node:child_process');
const stored = (id: string) => JSON.parse(execFileSync(process.execPath, [...process.execArgv, process.argv[1]!, 'stored', id], {
  env: { ...process.env, LAZYWHALE_DATA: mkdtempSync(join(tmpdir(), 'lazywhale-petsettings-data-')) }, encoding: 'utf8',
}).trim().split('\n').at(-1)!) as { pet: string; current: string; name: string; petWhere: string; petScale: number };
for (const old of ['ember', 'clawd', 'momo', 'small-monkey', 'tide', 'chubby-fish', 'lazywhale']) {
  const { pet: _, ...got } = stored(old);
  assert.deepEqual(got, { current: 'lazywhale', name: 'LazyWhale', petWhere: 'page', petScale: 120 }, `a stored "${old}" is the whale after the upgrade`);
}

// 2.
const { getSettings, setSettings } = await import('../../../app/server/src/settings.ts');
for (const id of ['otter', 'heron']) {
  mkdirSync(join(tmp, 'pets', id), { recursive: true });
  writeFileSync(join(tmp, 'pets', id, 'a.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>');
  writeFileSync(join(tmp, 'pets', id, 'pet.json'), JSON.stringify({ schema: 'lazywhale.pet', version: 1, id, name: id, states: { idle: { frames: ['a.svg'] } } }));
}
const ids = pets.list().pets.map((p) => p.id);
assert.deepEqual(ids, ['lazywhale', 'heron', 'otter'], 'the built-in look, then yours by name');
for (const id of [...ids, ...[...ids].reverse()]) {
  setSettings({ pet: id });
  assert.equal(getSettings().pet, id);
  assert.equal(pets.current(), id, `the look in use is ${id} right after picking it`);
  assert.equal(pets.list().current, id);
}

console.log('petsettings: all passed');
process.exit(0);

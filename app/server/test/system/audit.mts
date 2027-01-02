// What scripts/audit.mjs reads out of the three lock files, and what it stops on. It asks nobody: the database is not called.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { crates, NPM, npmPackages, pythons, severity, stops } from '../../../../scripts/audit.mjs';

const ROOT = new URL('../../../../', import.meta.url);
const read = (f: string) => readFileSync(new URL(f, ROOT), 'utf8');

const lock = JSON.stringify({ packages: {
  '': { name: 'x' }, server: { version: '1.0.0' }, 'node_modules/@ws/server': { link: true },
  'node_modules/ws': { version: '8.0.0' }, 'node_modules/a/node_modules/@b/c': { version: '2.0.0' }, 'node_modules/other': { name: 'real', version: '3.0.0' },
  'node_modules/vite': { version: '4.0.0', dev: true }, 'node_modules/both': { version: '5.0.0', devOptional: true },
} });
assert.deepEqual(npmPackages(lock, false).map((p) => `${p.name}@${p.version}`), ['ws@8.0.0', '@b/c@2.0.0', 'real@3.0.0']);
assert.equal(npmPackages(lock, true).length, 5);

// The real files: an empty list would pass every check without a word.
const npm = npmPackages(read('app/package-lock.json'), false);
assert.ok(npm.length > 100 && npm.some((p) => p.name === 'ws') && !npm.some((p) => p.name === 'typescript'), 'the npm packages that run');
for (const f of NPM) assert.ok(npmPackages(read(f), false).length, f);
const locks = execFileSync('git', ['ls-files', '*package-lock.json'], { cwd: ROOT, encoding: 'utf8' }).trim().split('\n');
assert.deepEqual(locks.sort(), [...NPM].sort(), 'every npm lock file in the repo is read');
const rust = crates(read('app/mac/Cargo.lock'));
assert.ok(rust.length > 200 && rust.some((p) => p.name === 'tauri') && !rust.some((p) => p.name === 'lazywhale-mac'), 'the crates of the Mac app');
const text = read('plugins/voice/src/qwen-requirements.txt');
assert.equal(pythons(text).length, [...text.matchAll(/==/g)].length, 'every Python package');

assert.equal(severity({ database_specific: { severity: 'HIGH' } }), 'high');
assert.equal(severity({ affected: [{ database_specific: { informational: 'unmaintained' } }] }), 'notice');
assert.equal(severity({}), 'unknown');
const f = (id: string, s: string) => ({ id, severity: s });
const ids = (left: Parameters<typeof stops>[1]) => stops([f('A', 'high'), f('B', 'moderate'), f('C', 'unknown'), f('D', 'critical'), f('E', 'notice')], left, '2027-01-02').map((x) => x.id);
assert.deepEqual(ids({}), ['A', 'C', 'D']);
assert.deepEqual(ids({ A: { until: '2027-01-02', why: '' }, D: { until: '2027-01-01', why: '' } }), ['C', 'D'], 'an exception ends on its day');
console.log('audit: ok');

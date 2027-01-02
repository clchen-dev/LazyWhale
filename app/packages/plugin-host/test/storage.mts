/*
 * ctx.storage and ctx.timers: a value is there after a restart, whole; a broken file is put aside, not written over; no name
 * leads out of the folder; a timer ends with the plugin, never runs twice at once, and its error is a line in the log.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storageOf, timersOf } from '../src/index.ts';

const dir = mkdtempSync(join(tmpdir(), 'lw-storage-')), said: string[] = [];
const say = (level: string, text: string) => { said.push(`${level} ${text}`); };
const nap = (ms: number) => new Promise((r) => setTimeout(r, ms));
const s = storageOf(dir, say);

// 1. Written, read by the next start, replaced, deleted.
assert.equal(s.get('kept'), null);
s.set('kept', { https: true });
s.set('sessions/M-7', { thread: 'x' });
assert.deepEqual(storageOf(dir, say).get('kept'), { https: true });
assert.deepEqual(JSON.parse(readFileSync(join(dir, 'sessions/M-7.json'), 'utf8')), { thread: 'x' });
assert.equal(statSync(join(dir, 'kept.json')).mode & 0o777, 0o600);
writeFileSync(join(dir, 'kept.json.new'), '{"ht', { mode: 0o644 }); // a crash in the middle of a write
assert.deepEqual(s.get('kept'), { https: true }, 'the old one is whole');
s.set('kept', { https: false });
assert.deepEqual(s.get('kept'), { https: false });
assert.equal(statSync(join(dir, 'kept.json')).mode & 0o777, 0o600, 'the rights of what the crash left are not taken over');
s.delete('kept'); s.delete('kept');
assert.equal(s.get('kept'), null);
assert.throws(() => s.set('kept', undefined), /delete/);
assert.deepEqual(readdirSync(dir), ['sessions']);

// 2. Broken: put aside, said, and not lost with the next write.
writeFileSync(join(dir, 'dict.json'), '{"terms": [');
assert.equal(s.get('dict'), null);
assert.match(said.join(), /warn the stored value dict cannot be read/);
s.set('dict', []);
assert.equal(readFileSync(join(dir, 'dict.json.broken'), 'utf8'), '{"terms": [');
// What is there but cannot be opened is no "not there": a plugin would start over and write on top.
mkdirSync(join(dir, 'folder.json'));
assert.throws(() => s.get('folder'));

// 3. Names.
for (const bad of ['', '../x', 'a/../../x', '/etc/x', '.hidden', 'a//b', 'a/', 'a\0b']) assert.throws(() => s.set(bad, 1), /not a name/, JSON.stringify(bad));
assert.equal(existsSync(join(dir, '../x.json')), false);

// 4. Timers.
said.length = 0;
const t = timersOf(say);
let ran = 0, now = 0, most = 0, late = 0;
t.after(5, () => { ran++; });
t.after(5, () => { ran += 100; }).dispose();
t.after(5, async () => { throw new Error('broken'); });
const e = t.every(5, async () => { most = Math.max(most, ++now); await nap(20); now--; ran += 1000; });
await nap(150);
assert.equal(ran % 1000, 1, 'once; the one taken back never');
assert.ok(ran > 2000, `it goes on: ${ran}`);
assert.equal(most, 1, 'never two at once');
assert.deepEqual(said, ['error a timer failed']);
e.dispose();
await nap(30);
const was = ran;
t.every(5, () => { late++; }); t.after(20, () => { late++; });
t.endAll();
t.after(1, () => { late++; }); t.every(1, () => { late++; });
await nap(50);
assert.deepEqual([ran, late], [was, 0], 'nothing runs after the end');
console.log('storage: all passed');

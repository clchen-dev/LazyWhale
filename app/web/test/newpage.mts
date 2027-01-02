// After an update an open page loads itself again, also where LazyWhale is not a git checkout; and a task's number inside a command is left as it is.
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { pageStampOf } = await import('../../server/src/core/pageStamp.ts');
const dir = mkdtempSync(join(tmpdir(), 'lw-page-'));
assert.equal(pageStampOf(dir), '', 'no page built');
writeFileSync(join(dir, 'index.html'), '<script src="assets/index-aaa.js">');
const one = pageStampOf(dir);
assert.match(one, /^[0-9a-f]{12}$/);
assert.equal(pageStampOf(dir), one, 'a restart without an update changes nothing');
writeFileSync(join(dir, 'index.html'), '<script src="assets/index-bbb.js">');
const two = pageStampOf(dir);
assert.notEqual(two, one);
writeFileSync(join(dir, 'pet.html'), '<script src="assets/pet-aaa.js">');
assert.notEqual(pageStampOf(dir), two, 'the pet window has its own page');

(globalThis as { window?: unknown }).window ??= { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) };
const { typingUnkept } = await import('../src/lib/newer.ts');
const kept = (t: string) => t === 'a draft';
assert.equal(typingUnkept(null, kept), false);
assert.equal(typingUnkept({ tagName: 'TEXTAREA', value: 'a draft' }, kept), false, 'a draft survives a reload');
assert.equal(typingUnkept({ tagName: 'INPUT', type: 'text', value: 'half a name' }, kept), true, 'a form does not: wait');
assert.equal(typingUnkept({ tagName: 'INPUT', type: 'text', value: '' }, kept), false);
assert.equal(typingUnkept({ tagName: 'INPUT', type: 'checkbox', value: 'on' }, kept), false);
assert.equal(typingUnkept({ tagName: 'TEXTAREA', className: 'xterm-helper-textarea', value: 'x' }, kept), false, 'the terminal');
const { taskWords } = await import('../src/lib/taskWords.ts');
for (const s of ['lazywhale-heavy --task M-5 -- npm run build', 'x --task=M-5', 'cd /tasks/M-5/x', 'lazywhale/M-5']) assert.equal(taskWords(s), s);
assert.match(taskWords('see M-5'), /^see (任务 |Task-)5$/);
assert.equal(taskWords('任务 M-5'), '任务 5');
console.log('ok  a new page after an update, task numbers in commands');

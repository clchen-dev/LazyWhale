/*
 * A question before something is done waits for its answer (app/web/src/lib/confirmed.ts):
 * 1. The browser's confirm(), alert() and prompt() are used nowhere on the page or in a plugin's page: in the Mac app
 *    they do not wait, and every step they guard went ahead at once.
 * 2. Every question is awaited.
 * 3. The question becomes the heading, whether it stands first or last, in English and in Chinese.
 *
 *   npx tsx app/web/test/confirms.mts
 */
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parts } from '../src/lib/confirmed.ts';

const ROOT = join(import.meta.dirname, '../../..');
const step = (s: string) => console.log(`ok  ${s}`);
const files = globSync(['app/web/src/**/*.{ts,tsx}', 'plugins/*/page/**/*.{ts,tsx}', 'plugins/*/web/**/*.{ts,tsx}'], { cwd: ROOT }).filter((f) => !f.includes('node_modules'));
assert.ok(files.length > 50, 'the page is here');
const code = (f: string) => readFileSync(join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
const bad: string[] = [], loose: string[] = [];
let asked = 0;
for (const f of files) for (const [i, line] of code(f).split('\n').entries()) {
  if (/(?<![\w.])(?:window\.|globalThis\.)?(?:confirm|alert|prompt)\(/.test(line)) bad.push(`${f}:${i + 1}`);
  if (f.endsWith('lib/confirmed.ts')) continue;
  for (const m of line.matchAll(/(.{0,8})\b(?:confirmed|askedFor|okToApprove)\(/g)) { asked++; if (!/await $/.test(m[1]!)) loose.push(`${f}:${i + 1} ${line.trim().slice(0, 100)}`); }
}
assert.deepEqual(bad, [], "the browser's own question");
step(`no confirm(), alert() or prompt() in ${files.length} files`);
assert.ok(asked >= 20);
assert.deepEqual(loose, [], 'not awaited');
step(`${asked} questions are awaited`);

for (const [text, title, more] of [
  ['Remove "x"? Its key is deleted too.', 'Remove "x"?', 'Its key is deleted too.'],
  ['移除「x」？它的密钥也会删除。', '移除「x」？', '它的密钥也会删除。'],
  ['You have not seen a trial run yet. Turn it on anyway?', 'Turn it on anyway?', 'You have not seen a trial run yet.'],
  ['还没有试做过，不知道结果好不好。直接开启吗？', '直接开启吗？', '还没有试做过，不知道结果好不好。'],
  ['Approve A-1 → A-2 in order?', 'Approve A-1 → A-2 in order?', ''],
  ['Turn on Autopilot?\n\nGoes out: a.\n\nStill yours: b.', 'Turn on Autopilot?', 'Goes out: a.\n\nStill yours: b.'],
  ['Disconnect', 'Disconnect', ''],
] as const) assert.deepEqual(parts(text), { title, more }, text);
step('the question is the heading');

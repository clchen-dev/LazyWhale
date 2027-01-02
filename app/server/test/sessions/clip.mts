/*
 * Message text shortened with its links kept (app/server/src/core/clip.ts). No data folder is touched.
 *
 *   npx tsx app/server/test/sessions/clip.mts
 */
import assert from 'node:assert/strict';
import { clip, plainLinks } from '../../src/core/clip.ts';

const pr = (repo: string, n: number) => `https://github.com/acme/${repo}/pull/${n}`;
const slack = (u: string) => `<${u}|${u.replace('https://', '')}>`;
const six = [pr('charts', 1358), pr('charts', 1357), pr('charts', 1356), pr('api', 3270), pr('api', 3269), pr('api', 3268)];
const text = `Someone DMs you: ${six.map(slack).join('\n')}`;

// Slack's doubled form is the URL once; a label that says something else stays.
assert.equal(plainLinks(slack(six[0]!)), six[0]);
assert.equal(plainLinks('<https://x.test/a|the design doc>'), 'the design doc (https://x.test/a)');
assert.equal(plainLinks('<https://x.test/a>'), 'https://x.test/a');

// Short enough once the links are plain: nothing is cut.
assert.equal(clip('see <https://x.test/a|x.test/a>  now', 40), 'see https://x.test/a now');

// Cut: every link is still there, none of them in half.
const out = clip(text, 120);
for (const u of six) assert.ok(out.includes(u), `${u} is kept`);
assert.equal((out.match(/https:\/\/\S+/g) ?? []).filter((u) => !six.includes(u.replace(/\]$/, ''))).length, 0, 'no half link');
assert.match(out, /… \[links: /);

// Plain prose is cut as before.
assert.equal(clip('a'.repeat(50), 20), `${'a'.repeat(19)}…`);

console.log('clip: all passed');

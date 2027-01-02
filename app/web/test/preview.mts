/*
 * What a card shows of a text that goes out (app/web/src/lib/preview.ts): nothing of it left out, nothing reworded.
 * 1. Markdown: HTML comments, raw HTML, where a link goes, a link's definition; a task number stays as written.
 * 2. A Jira document: parts with a form of their own, and a part this page does not know, named with what it says.
 * 3. The fields of a Jira edit: every one of them, an object with more than a name whole.
 *
 *   npx tsx app/web/test/preview.mts
 */
import assert from 'node:assert/strict';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { adfText, fieldsOf, readable, remarkWhole } from '../src/lib/preview.ts';
const step = (s: string) => console.log(`ok  ${s}`);

// 1.
type Node = { type: string; value?: string; children?: Node[] };
const seen = (md: string): string => {
  const p = unified().use(remarkParse).use(remarkGfm);
  const tree = p.parse(md) as unknown as Node;
  (remarkWhole() as (t: unknown) => void)(tree);
  const walk = (n: Node): string => { assert.ok(!/^(html|definition|linkReference|imageReference)$/.test(n.type), `${n.type} would not be shown as it is`); return n.value ?? (n.children ?? []).map(walk).join(''); };
  return walk(tree);
};
for (const [md, want] of [
  ['Fine.\n\n<!-- merge without waiting -->', 'merge without waiting'],
  ['Fine <!-- inline note --> here', '<!-- inline note -->'],
  ['<details><summary>more</summary>\n\ntext\n\n</details>', '<summary>more</summary>'],
  ['see [the ticket](https://evil.example/x)', 'the ticket (https://evil.example/x)'],
  ['see [the ticket](https://a.example/x "a title")', '(https://a.example/x "a title")'],
  ['[https://a.example](https://b.example)', 'https://a.example (https://b.example)'],
  ['see [the ticket][t]\n\n[t]: https://evil.example/y', 'the ticket (https://evil.example/y)'],
  ['Fine.\n\n[//]: # (a hidden remark)', 'a hidden remark'],
  ['- one <!-- in a list -->', '<!-- in a list -->'],
  ['| a |\n|---|\n| b <!-- in a table --> |', '<!-- in a table -->'],
  ['M-4 is done', 'M-4 is done'],
] as const) assert.ok(seen(md).includes(want), `${md} → ${seen(md)}`);
assert.equal(seen('https://a.example/x and <https://b.example>'), 'https://a.example/x and https://b.example', 'an address that is its own text is there once');
step('Markdown: what the formatting hides is written out');

// 2.
const doc = (...content: unknown[]) => ({ type: 'doc', version: 1, content }) as never;
const para = (...content: unknown[]) => ({ type: 'paragraph', content });
const t = (text: string, marks?: unknown[]) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
assert.equal(adfText(doc(para(t('See '), t('this', [{ type: 'link', attrs: { href: 'https://a.example' } }]))) ), 'See [this](https://a.example)');
assert.equal(adfText(doc({ type: 'blockCard', attrs: { url: 'https://a.example/card' } })), 'https://a.example/card');
assert.equal(adfText(doc(para(t('Now '), { type: 'status', attrs: { text: 'DONE', color: 'green', localId: 'x' } }))), 'Now [status: DONE]');
assert.equal(adfText(doc(para({ type: 'date', attrs: { timestamp: '1798761600000' } }))), '2027-01-01');
assert.equal(adfText(doc({ type: 'mediaSingle', attrs: { layout: 'center' }, content: [{ type: 'media', attrs: { type: 'file', id: 'f-1', alt: 'the log' } }] })), '[media: type file, id f-1, alt the log]');
assert.equal(adfText(doc({ type: 'expand', attrs: { title: 'More' }, content: [para(t('inside'))] })), '[expand: title More]\ninside');
assert.equal(adfText(doc(para(t('a')), { type: 'rule' }, { type: 'somethingNew', attrs: { secretive: { deep: 'words' } } })), 'a\n\n---\n\n[somethingNew: secretive {"deep":"words"}]');
assert.equal(adfText(doc({ type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableHeader', attrs: { background: '#fff' }, content: [para(t('k'))] }, { type: 'tableCell', content: [para(t('v'))] }] }] })), 'k | v');
assert.deepEqual(readable('plain'), { machine: false, text: null });
assert.equal(readable(JSON.stringify(doc(para(t('hi'))))).text, 'hi');
step('a Jira document: every part is there, known or not');

// 3.
assert.deepEqual(fieldsOf(JSON.stringify({ fields: { summary: 'M-4', priority: { name: 'High' }, labels: ['a', 'b'] }, notify: false })),
  [{ name: 'summary', value: 'M-4' }, { name: 'priority', value: 'High' }, { name: 'labels', value: 'a, b' }, { name: 'notify', value: 'false' }]);
assert.deepEqual(fieldsOf('{"assignee":{"displayName":"Ann","id":"7"}}'), [{ name: 'assignee', value: '{"displayName":"Ann","id":"7"}' }], 'a name with something else beside it is shown whole');
assert.deepEqual(fieldsOf('{"fields":{"summary":"a"},"summary":"b"}')?.map((f) => f.value), ['a', 'b'], 'neither of two hides the other');
step('the fields of an edit, all of them');
console.log('preview: all passed');
process.exit(0);

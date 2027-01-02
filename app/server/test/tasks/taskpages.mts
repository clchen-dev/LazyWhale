/*
 * The web pages a task made for the user (pages.ts), on its overview. No model, no browser: a stand-in opens the files.
 * 1. A page in the fixed folder belongs to the task its folder is named after, and to no other.
 * 2. A page in the task's own folder counts once the session named it.
 * 3. A page handed over (show_page) is copied out with what is beside it, never a link's target; another task's is refused.
 * 4. Only a listed page is opened.
 *
 *   npm test -- taskpages
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
const { db } = await import('../../src/db.ts');
const { keepPage, openers, openPage, pagesOf } = await import('../../src/pages.ts');
assert.ok(config.pagesDir.startsWith(process.env.LAZYWHALE_DATA), 'a test never touches the real pages');

const work = realpathSync(mkdtempSync(join(tmpdir(), 'lw-pages-')));
const put = (f: string, text = '') => { mkdirSync(join(f, '..'), { recursive: true }); writeFileSync(f, text); return f; };
const html = (t: string) => `<!doctype html><html><head><title>${t}</title></head></html>`;
const step = (s: string) => console.log(`ok  ${s}`);
const titles = (task: string, dir: string | null = work) => pagesOf(task, dir).map((p) => p.title);
const age = (f: string, min: number) => { const t = Date.now() / 1000 - min * 60; utimesSync(f, t, t); };
try {
  assert.deepEqual(titles('M-5'), [], 'no folder yet');
  const P = config.pagesDir;
  age(put(join(P, 'M-5-old-report', 'index.html'), html('Old &amp; gold')), 60);
  age(put(join(P, 'M-5-ep1', 'index.html'), html('Episode 1')), 5);
  age(put(join(P, 'M-5-ep1', 'review.html'), '<p>no title</p>'), 6);
  put(join(P, 'M-5-ep1', 'out.json'), '{}');
  put(join(P, 'M-51-other', 'index.html'), html('Of another task'));
  put(join(P, 'M-5-empty', 'notes.txt'), 'x');
  assert.deepEqual(titles('M-5'), ['Episode 1', 'ep1 · review', 'Old & gold']);
  assert.deepEqual(titles('M-51'), ['Of another task']);
  step('pages in the fixed folder go to their own task, the newest first, by their own title');

  const app = put(join(work, 'web', 'index.html'), html('Source code'));
  const draft = put(join(work, 'draft', 'plan.html'), html('The plan'));
  assert.ok(!titles('M-5').includes('The plan'), 'a file nobody named is not a page');
  const say = (text: string) => db.prepare("INSERT INTO events (task, kind, title, text, at) VALUES ('M-5', 'progress', 'Ready', ?, ?)").run(text, new Date().toISOString());
  const outside = put(join(realpathSync(tmpdir()), `lw-outside-${process.pid}.html`), html('Outside'));
  say(`See file://${draft} and ${outside}, /etc/none.html`);
  assert.ok(titles('M-5').includes('The plan'));
  assert.ok(!titles('M-5').includes('Outside') && !titles('M-5').includes('Source code'));
  step("a page in the task's folder counts once the session named it; one outside does not");

  put(join(work, 'draft', 'img', 'a.png'), 'png'); symlinkSync(outside, join(work, 'draft', 'img', 'secret.html'));
  const kept = keepPage('M-5', work, 'draft/plan.html');
  assert.equal(kept, join(realpathSync(P), 'M-5-plan', 'plan.html'));
  assert.ok(existsSync(join(kept, '..', 'img', 'a.png')) && !existsSync(join(kept, '..', 'img', 'secret.html')));
  assert.equal(titles('M-5').filter((t) => t === 'The plan').length, 1, 'the copy and its source are one page');
  writeFileSync(draft, html('The plan') + 'v2'); assert.equal(keepPage('M-5', work, draft), kept); assert.match(readFileSync(kept, 'utf8'), /v2/);
  put(join(work, 'package.json'), '{}'); put(join(work, 'index.html'), html('At the top'));
  assert.equal(keepPage('M-5', work, 'index.html'), join(realpathSync(P), 'M-5-page', 'index.html'));
  assert.ok(!existsSync(join(P, 'M-5-page', 'package.json')), "the task's whole folder is not copied");
  for (const [p, why] of [[outside, /Put the page/], [join(P, 'M-51-other', 'index.html'), /another task/], ['draft/none.html', /no \.html/], ['package.json', /no \.html/], ['draft/img/secret.html', /Put the page/]] as const) assert.throws(() => keepPage('M-5', work, p), why);
  step('a page handed over is kept with what is beside it, without links; a page from elsewhere is refused');

  const opened: string[] = []; openers.run = async (f) => { opened.push(f); };
  assert.equal(await openPage('M-5', work, kept), true);
  for (const p of [outside, app, '/etc/hosts', join(P, 'M-51-other', 'index.html')]) assert.equal(await openPage('M-5', work, p), false);
  assert.deepEqual(opened, [kept]);
  rmSync(work, { recursive: true });
  assert.ok(titles('M-5').includes('The plan'), "it outlives the task's folder");
  rmSync(outside);
  step('only a listed page opens, and it outlives the task');
} finally { rmSync(work, { recursive: true, force: true }); }
process.exit(0);

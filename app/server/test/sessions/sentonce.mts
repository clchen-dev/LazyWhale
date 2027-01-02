/*
 * A message you send into a task (the user, 2026-12-31: it had gone in, and still stood in the box).
 * 1. A session at work: typed in within seconds, not after the minute a busy screen never holds still for.
 * 2. The browser drops the request: the page asks how it went; the words go in once and are not taken for unsent.
 * 3. Really not sent, or never arrived: that is said, so the words come back into the box.
 * 4. Two messages at once go in one after the other, each whole; a long one too.
 * 5. A question on the screen: nothing is typed, no Enter, and it says so; a list in the box is not taken for a question.
 * 6. A bottom line LazyWhale does not know (another permission mode): the box itself is enough, at rest and at work.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-$$ npx tsx app/server/test/sessions/sentonce.mts   (writes its own stand-in session)
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const D = process.env.LAZYWHALE_DATA, SOCK = process.env.LAZYWHALE_TMUX;
if (!D || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(D)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!SOCK || /^(lazywhale|lazywhale(-dev)?)$/.test(SOCK)) throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
const { askToQuit, atBox, lastPrompt, NotReady, sendText, tmuxBase, waitReady } = await import('../../src/tmux.ts');
const { once, outcomeOf } = await import('../../src/core/onceSent.ts');
const { sendOnce } = await import('../../../web/src/lib/sendOnce.ts');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// 1. A stand-in that works all the time: its spinner line changes four times a second, over the input box and footer.
const got = join(D, 'got');
writeFileSync(join(D, 'busy.mjs'), `
import { appendFileSync, writeFileSync } from 'node:fs';
let n = 0;
setInterval(() => process.stdout.write('\\x1b[H\\u273b Reading files\\u2026 (' + n++ + 's)\\x1b[K\\r\\n\\u276f \\x1b[K\\r\\nbypass permissions on (shift+tab to cycle)\\x1b[K'), 250);
process.stdin.setRawMode(true); writeFileSync('${D}/up', '');
process.stdin.on('data', (d) => appendFileSync('${got}', d));
`);
execFileSync('tmux', [...tmuxBase, 'new-session', '-d', '-s', 'busy', '-n', 'c', '-x', '100', '-y', '20', process.execPath, join(D, 'busy.mjs')]);
for (let i = 0; !existsSync(join(D, 'up')); i++) { if (i > 200) throw new Error('the stand-in did not start'); await wait(50); }
await wait(600);
const t0 = Date.now();
await sendText('busy:c', '你好 hello');
const took = Date.now() - t0;
assert.ok(took < 10_000, `typed in after ${took} ms`);
assert.match(readFileSync(got, 'utf8'), /你好 hello[\s\S]*\r/);
// No spinner and never still (a conversation being drawn again): not ready.
execFileSync('tmux', [...tmuxBase, 'new-session', '-d', '-s', 'draws', '-n', 'c', '-x', '100', '-y', '20', process.execPath, '-e', "let n=0;setInterval(()=>process.stdout.write('\\x1b[Hline '+n+++'\\r\\n\\u276f \\r\\nbypass permissions on'),100)"]);
assert.equal(await waitReady('draws:c', 4000), false);
console.log(`ok  1. a session at work gets it at once (${(took / 1000).toFixed(1)} s); one still drawing is waited for`);

// 2. The page's request, with a server that is the real `once` and a line that drops the first `drops` answers.
class Dropped extends Error {}
const dropped = (e: unknown) => e instanceof Dropped;
const line = (deliver: () => Promise<unknown>, o: { drops?: number; lost?: boolean } = {}) => {
  let drops = o.drops ?? 0;
  const seen: string[] = [];
  return { seen, post: async (b: { id: string; text?: string; ask?: true }) => {
    seen.push(b.ask ? 'ask' : 'send');
    if (o.lost && !b.ask) throw new Dropped('no connection');
    if (b.ask && !outcomeOf(b.id)) return { ok: false, known: false };
    const p = b.ask ? outcomeOf(b.id)! : once(b.id, deliver);
    if (drops-- > 0) { p.catch(() => undefined); throw new Dropped('no connection'); }
    await p;
    return { ok: true };
  } };
};
let n = 0;
const slow = line(async () => { await wait(120); n++; }, { drops: 3 });
await sendOnce('hi', slow.post, dropped, { every: 10 });
assert.deepEqual([n, slow.seen], [1, ['send', 'ask', 'ask', 'ask']]);
console.log('ok  2. a dropped connection: asked again, delivered once');

// 3.
await assert.rejects(sendOnce('hi', line(async () => { await wait(20); throw new Error('asleep'); }, { drops: 1 }).post, dropped, { every: 5 }), /asleep/);
await assert.rejects(sendOnce('hi', line(async () => { throw new Error('refused'); }).post, dropped), /refused/);
const never = line(async () => { n++; }, { lost: true });
await assert.rejects(sendOnce('hi', never.post, dropped, { every: 5 }), /no connection/);
assert.deepEqual([n, never.seen], [1, ['send', 'ask']]);
console.log('ok  3. not sent is said');

// 4.
writeFileSync(got, '');
const long = 'x'.repeat(40_000);
await Promise.all([sendText('busy:c', 'first'), sendText('busy:c', long), sendText('busy:c', 'third')]);
assert.match(readFileSync(got, 'utf8').replace(/\x1b\[20[01]~/g, ''), /^first\r+x{40000}\r+third\r+$/, 'each with its own Enter, in order');
await assert.rejects(sendText('gone:c', 'hi'), 'a window that is not there');
console.log('ok  4. one at a time, whole');

// 5. A menu, its keys written down.
const keys = join(D, 'keys');
writeFileSync(join(D, 'menu.mjs'), `
import { appendFileSync, writeFileSync } from 'node:fs';
process.stdout.write('Usage limit reached\\r\\n\\u276f 1. Buy more\\r\\n  2. Stop\\r\\nEnter to confirm');
process.stdin.setRawMode(true); writeFileSync('${keys}', '');
process.stdin.on('data', (d) => appendFileSync('${keys}', d));
`);
execFileSync('tmux', [...tmuxBase, 'new-session', '-d', '-s', 'menu', '-n', 'c', '-x', '100', '-y', '20', process.execPath, join(D, 'menu.mjs')]);
for (let i = 0; !existsSync(keys); i++) { if (i > 200) throw new Error('the menu did not start'); await wait(50); }
let noted = false;
await assert.rejects(sendText('menu:c', 'go on', () => { noted = true; }), (e) => e instanceof NotReady);
assert.equal(await askToQuit('menu:c'), false);
assert.deepEqual([readFileSync(keys, 'utf8'), noted], ['', false], 'not a key, and not noted as sent');
const rule = '─'.repeat(40);
assert.deepEqual(lastPrompt(`${rule}\n❯ 1. first do this\n${rule}\n`), { kind: 'box', draft: '1. first do this' });
assert.deepEqual(lastPrompt('❯ 1. Yes\n  2. No\nEsc to cancel'), { kind: 'menu' });
assert.deepEqual(lastPrompt('❯ \n  ? for shortcuts'), { kind: 'box', draft: '' });
console.log('ok  5. a question is left for you');

// 6. The screen as Claude Code 2.1.358 draws it in manual mode, and with a bottom line of a later version.
const drawn = (foot: string, box = '') => `✻ Cogitated for 1m\n${rule} M-19 LazyWhale website ─\n❯ ${box}\n${rule}\n  Opus · 5h 15%\n  ${foot}`;
for (const foot of ['⏸ manual mode on · ← 2 agents', 'something new']) {
  const name = foot.startsWith('⏸') ? 'manual' : 'later', up = join(D, name);
  writeFileSync(join(D, `${name}.mjs`), `
import { appendFileSync, writeFileSync } from 'node:fs';
process.stdout.write(${JSON.stringify(drawn(foot).replaceAll('\n', '\r\n'))});
process.stdin.setRawMode(true); writeFileSync('${up}', '');
process.stdin.on('data', (d) => appendFileSync('${up}', d));
`);
  execFileSync('tmux', [...tmuxBase, 'new-session', '-d', '-s', name, '-n', 'c', '-x', '100', '-y', '20', process.execPath, join(D, `${name}.mjs`)]);
  for (let i = 0; !existsSync(up); i++) { if (i > 200) throw new Error('the stand-in did not start'); await wait(50); }
  const at = Date.now();
  await sendText(`${name}:c`, 'hello');
  assert.ok(Date.now() - at < 10_000, `${name}: after ${Date.now() - at} ms`);
  assert.match(readFileSync(up, 'utf8'), /hello[\s\S]*\r/);
}
assert.equal(atBox(drawn('something new', 'half a\n  message')), true);
assert.equal(atBox(`${rule}\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n`), false);
assert.equal(atBox('❯ an older message\n\n● its answer'), false, 'a conversation still being drawn');
console.log('ok  6. whatever its bottom line says');
execFileSync('tmux', [...tmuxBase, 'kill-server']);
process.exit(0);

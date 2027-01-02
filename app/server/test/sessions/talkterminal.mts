// needs: {"config":{"signals":{"notify":false},"update":{"enabled":false}}}
/*
 * The conversation as a terminal (core/talkTerminal.ts), looked at on a real screen: what it writes goes to a tmux pane,
 * and the pane is read back.
 * 1. What was said is there, with a line to write on below it; control characters of an agent's text are not passed on.
 * 2. Writing: Chinese and long lines fold where the pane folds them, the keys move and delete, a paste sends nothing.
 * 3. A new message goes above the line being written, which stays; a message that could not be sent comes back.
 * 4. Another width, a window of three lines: still one line to write on, and nothing twice.
 *
 *   npm test -- talkterminal
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const SOCK = process.env.LAZYWHALE_TMUX;
if (!SOCK || /^(lazywhale|lazywhale(-dev)?)$/.test(SOCK)) throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
const { db, now } = await import('../../src/db.ts');
const { broadcast } = await import('../../src/bus.ts');
const { addMessage } = await import('../../src/core/executors.ts');
const { printable, talkTerminal, widthOf } = await import('../../src/core/talkTerminal.ts');
const { setSettings } = await import('../../src/settings.ts');
setSettings({ lang: 'en' } as never);

const tmp = mkdtempSync(join(tmpdir(), 'lw-talkterm-'));
const step = (s: string) => console.log(`ok  ${s}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tmux = (...a: string[]) => execFileSync('tmux', ['-L', SOCK, '-f', '/dev/null', ...a], { encoding: 'utf8', env: { ...process.env, LANG: 'en_US.UTF-8', TERM: 'xterm-256color' } });
const ID = '00000000-0000-4000-8000-0000000000aa';
db.prepare("INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at, executor) VALUES (?, NULL, '/tmp', 'idle', 't', ?, ?, 'grok')").run(ID, now(), now());

let doing: string | null = null, sent: string[] = [], stops = 0, fail = '', n = 0;
/** A terminal of this size, and the pane its output is shown on. */
function open(cols: number, rows: number) {
  const name = `p${++n}`, file = join(tmp, name);
  writeFileSync(file, '');
  tmux('new-session', '-d', '-s', name, '-x', String(cols), '-y', String(rows), `stty -opost -echo; exec tail -n +1 -f ${file}`);
  tmux('set-option', '-t', name, 'status', 'off');
  tmux('resize-window', '-t', name, '-x', String(cols), '-y', String(rows));
  const t = talkTerminal({ session: ID, executor: 'grok', cols, rows, out: (d) => appendFileSync(file, d), doing: () => doing, stop: async () => { stops++; }, send: async (text) => { if (fail) throw new Error(fail); sent.push(text); } });
  const screen = () => tmux('capture-pane', '-p', '-t', name).replace(/\n+$/, '').split('\n').map((l) => l.trimEnd());
  /** The screen once it stays the same. */
  const settled = async () => { for (let a = '', i = 0; i < 60; i++) { await sleep(80); const b = screen().join('\n'); if (a && a === b) return b.split('\n'); a = b; } throw new Error('the screen does not settle'); };
  const cursor = () => tmux('display-message', '-p', '-t', name, '#{cursor_x},#{cursor_y}').trim().split(',').map(Number) as [number, number];
  return { ...t, settled, cursor, size: (c: number, r: number) => { tmux('resize-window', '-t', name, '-x', String(c), '-y', String(r)); t.resize(c, r); } };
}
/** The lines being written on: between the rule and the keys. */
const writing = (s: string[]) => { const r = s.findLastIndex((l) => /^─+$/.test(l)); return s.slice(r + 1, -1); };

try {
  // 1.
  assert.equal(printable('a\x1b[2Jb\x07c\r\nd\te\u202ef\x9b1m'), 'a[2Jbc\nd  ef1m');
  assert.deepEqual(['abc', '中文', 'é', 'e\u0301', '，'].map(widthOf), [3, 4, 1, 1, 2]);
  addMessage(ID, 'user', 'Fix the login page');
  addMessage(ID, 'tool', 'npm test\nand more');
  addMessage(ID, 'note', 'LazyWhale action gate: held as A-7 (Push feature-x) for you');
  addMessage(ID, 'assistant', '## Done\n\n**All** good. \x1b]0;title\x07\x1b[2J`code`');
  const a = open(60, 20);
  let s = await a.settled();
  const has = (x: string) => s.filter((l) => l.includes(x)).length;
  assert.equal(has('› Fix the login page'), 1);
  assert.equal(has('· npm test …'), 1);
  assert.equal(has('· Asked for approval: Push feature-x (A-7)'), 1, 'a held step is one of the steps');
  assert.ok(s.includes('Done'), 'a heading without its marks');
  assert.equal(has('All good. ]0;title[2Jcode'), 1, 'what moves the cursor is only text here');
  assert.deepEqual(writing(s), ['›']);
  assert.match(s.at(-1)!, /^Enter: send/);
  step('1. what was said, and a line to write on');

  // 2.
  a.write('hello world');
  a.write('\x1b[D\x1b[D\x7f'); a.write('L');
  s = await a.settled();
  assert.deepEqual(writing(s), ['› hello woLld']);
  assert.equal(a.cursor()[0], 2 + 9);
  a.write('\x15\x0b'); a.write('中'.repeat(40)); a.write('\x1b[D');
  s = await a.settled();
  assert.deepEqual(writing(s), [`› ${'中'.repeat(28)}`, `  ${'中'.repeat(12)}`]);
  assert.equal(a.cursor()[0], 2 + 22);
  a.write('\x03'); a.write('\x1b[200~one\rtwo'); a.write('\nthree\x1b[201~');
  s = await a.settled();
  assert.deepEqual(writing(s), ['› one', '  two', '  three']);
  assert.deepEqual(sent, [], 'a paste sends nothing');
  a.write('\r');
  assert.deepEqual(sent, ['one\ntwo\nthree']);
  a.write('\x1b[A');
  s = await a.settled();
  assert.deepEqual(writing(s), ['› one', '  two', '  three'], 'what was sent before');
  a.write('\x1b[B'); a.write('\r');
  assert.equal(sent.length, 1, 'nothing is not sent');
  step('2. writing');

  // 3.
  a.write('half a');
  doing = 'Reading files'; broadcast({ type: 'session-activity', data: [] });
  addMessage(ID, 'assistant', 'A new answer\nof two lines');
  s = await a.settled();
  assert.deepEqual(writing(s), ['› half a']);
  assert.equal(has('◐ Reading files'), 1);
  assert.ok(s.indexOf('A new answer') < s.findIndex((l) => l.startsWith('◐')) && has('A new answer') === 1);
  a.write('\x1b');
  assert.equal(stops, 1, 'Esc stops it');
  doing = null; broadcast({ type: 'session-activity', data: [] });
  fail = 'no connection';
  a.write(' sentence\r');
  s = await a.settled();
  assert.equal(has('! no connection'), 1);
  assert.deepEqual(writing(s), ['› half a sentence'], 'the words are still there');
  assert.equal(has('◐'), 0);
  step('3. messages come above what is being written');

  // 4.
  a.size(34, 12);
  s = await a.settled();
  assert.deepEqual(writing(s), ['› half a sentence']);
  assert.ok(s.every((l) => widthOf(l) <= 34) && s.filter((l) => /^─+$/.test(l)).length === 1, 'one line to write on');
  a.size(40, 3);
  await sleep(150);
  a.write('x'.repeat(200));
  s = await a.settled();
  assert.ok(s.length <= 3 && s.some((l) => /^ {2}x+$/.test(l)));
  a.kill();
  step('4. other sizes');
  console.log('talkterminal: all passed');
} finally {
  try { tmux('kill-server'); } catch { /* gone */ }
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(0);

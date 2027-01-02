/*
 * Copying out of the page's terminal. A selection in a Claude Code window looked uncopyable: Claude Code takes the
 * mouse and copies through tmux, and the copy reaches the page only as OSC 52, which xterm ignores by itself. On a
 * throwaway data folder and tmux server:
 * 1. osc52Text (what the page's OSC 52 handler puts on the clipboard) decodes tmux's form, refuses a request to read
 *    the clipboard, an empty copy and anything that is not UTF-8 in base64, and drops control characters.
 * 2. Through LazyWhale's own tmux.conf, a copy made inside a pane reaches a page terminal attached the way /ws/term attaches
 *    one (viewArgs: a grouped view session over a pty): Claude Code's `tmux load-buffer -w -`, and tmux's copy mode.
 *    The copy-mode copy pipes to `cat`, so the test never touches your clipboard.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-$$ npx tsx app/server/test/sessions/termcopy.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as pty from 'node-pty';
import { osc52Text } from '@ws/shared';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const SOCK = process.env.LAZYWHALE_TMUX;
if (!SOCK || /^(lazywhale|lazywhale(-dev)?)$/.test(SOCK)) throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');

// ---------- 1. osc52Text ----------
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
assert.equal(osc52Text(`;${b64('pbcopy < /x/install-dvsec-sg.sh')}`), 'pbcopy < /x/install-dvsec-sg.sh', "tmux's form has no selection letter");
assert.equal(osc52Text(`c;${b64('第一行\n  second')}`), '第一行\n  second', 'UTF-8 and new lines are kept');
assert.equal(osc52Text('c;?'), null, 'a request to read the clipboard is never answered');
assert.equal(osc52Text('c;'), null, 'an empty copy would clear the clipboard');
assert.equal(osc52Text(b64('no selection part')), null);
assert.equal(osc52Text('c;not base64!'), null);
assert.equal(osc52Text(`c;${Buffer.from([0xff, 0xfe, 0x41]).toString('base64')}`), null, 'not UTF-8');
assert.equal(osc52Text(`c;${'QUFB'.repeat((1 << 18) + 1)}`), null, 'over the size limit');
assert.equal(osc52Text(`c;${b64('ls\x1b[201~\rrm -rf ~\x07')}`), 'ls[201~\nrm -rf ~', 'no control characters reach the next paste');

// ---------- 2. tmux passes a pane's copy to the page's terminal ----------
const { tmuxBase, viewArgs } = await import('../../src/tmux.ts');
const t = (...a: string[]) => execFileSync('tmux', [...tmuxBase, ...a], { encoding: 'utf8' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
t('new-session', '-d', '-s', 'M-1', '-n', 'claude-x', '-x', '120', '-y', '30', '/bin/zsh', '-f');
const page = pty.spawn('tmux', viewArgs('M-1', 'claude-x', 'view-test'), { name: 'xterm-256color', cols: 120, rows: 30, env: { ...process.env, TERM: 'xterm-256color' } as Record<string, string> });
let out = '';
page.onData((d) => { out += d; });
const OSC52 = /\x1b\]52;([^;\x07\x1b]*;[A-Za-z0-9+/=]*)(?:\x07|\x1b\\)/;
/** The text of the first OSC 52 the page's terminal receives, or null after 8 s. */
async function copied(): Promise<string | null> {
  for (let i = 0; i < 80; i++) {
    const m = OSC52.exec(out);
    if (m) return osc52Text(m[1]!);
    await sleep(100);
  }
  return null;
}
try {
  await sleep(500);
  for (let i = 0; i < 50 && !t('list-sessions', '-F', '#{session_name} #{session_attached}').includes('view-test 1'); i++) await sleep(100);
  assert.equal(t('show-options', '-A', '-v', '-t', 'view-test', 'status').trim(), 'off', "the page's terminal has no tmux status bar");
  assert.equal(t('show-options', '-A', '-v', '-t', 'M-1', 'status').trim(), 'on', 'your own tmux attach keeps it');
  // What Claude Code runs when a selection ends (2.1.332: `tmux load-buffer -w -`, with the pane's $TMUX).
  t('send-keys', '-t', 'M-1:claude-x', "printf 'pbcopy < /x/install-dvsec-sg.sh' | tmux load-buffer -w -", 'Enter');
  assert.equal(await copied(), 'pbcopy < /x/install-dvsec-sg.sh', "Claude Code's copy reaches the page's terminal as OSC 52");

  // tmux's own copy mode in a plain shell pane.
  t('send-keys', '-t', 'M-1:claude-x', 'clear; echo copy-mode-line', 'Enter');
  for (let i = 0; i < 50 && !t('capture-pane', '-p', '-t', 'M-1:claude-x').split('\n').includes('copy-mode-line'); i++) await sleep(100);
  out = '';
  t('copy-mode', '-t', 'M-1:claude-x');
  t('send-keys', '-t', 'M-1:claude-x', '-X', 'cursor-up');
  t('send-keys', '-t', 'M-1:claude-x', '-X', 'select-line');
  t('send-keys', '-t', 'M-1:claude-x', '-X', 'copy-pipe-and-cancel', 'cat >/dev/null');
  assert.equal(await copied(), 'copy-mode-line', "tmux's copy mode reaches the page's terminal as OSC 52");
} finally {
  page.kill();
  try { t('kill-server'); } catch { /* already gone */ }
}
console.log('termcopy: ok');
process.exit(0);

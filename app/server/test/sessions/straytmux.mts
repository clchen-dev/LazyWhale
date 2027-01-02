/*
 * The shells tmux leaves behind when the page opens a terminal (app/server/src/tmux.ts reapStrayShells). tmux 3.8 starts a
 * shell for a grouped view session's first window, then swaps in the task's windows; a shell still starting misses
 * the hangup and keeps one of the Mac's 511 pseudo-terminals forever. On a throwaway data folder and tmux server:
 * 1. etimeSec reads every `ps` elapsed-time form.
 * 2. reapStrayShells ends a login shell that is the server's child and no pane's process, and leaves alone: a pane
 *    running a login shell, a server child that is not a login shell, and a stray younger than the age limit.
 * 3. Terminal views opened the way /ws/term opens them (viewArgs over a pty, then closed): whatever stray shells they
 *    leave, one pass ends them all and every pane survives. Prints how many the views left, so a tmux that no longer
 *    leaks shows up.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_TMUX=lazywhale-test-$$ npx tsx app/server/test/sessions/straytmux.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const SOCK = process.env.LAZYWHALE_TMUX;
if (!SOCK || /^(lazywhale|lazywhale(-dev)?)$/.test(SOCK)) throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');

const { etimeSec, reapStrayShells, tmuxBase, viewArgs } = await import('../../src/tmux.ts');
const pty = await import('node-pty');
const t = (...a: string[]) => execFileSync('tmux', [...tmuxBase, ...a], { encoding: 'utf8' });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- 1. etimeSec ----------
assert.equal(etimeSec('00:07'), 7);
assert.equal(etimeSec('12:34'), 754);
assert.equal(etimeSec('01:02:03'), 3723);
assert.equal(etimeSec('08-22:38:51'), ((8 * 24 + 22) * 60 + 38) * 60 + 51);
assert.ok(Number.isNaN(etimeSec('soon')));
console.log('ok  etimeSec reads mm:ss, hh:mm:ss and dd-hh:mm:ss');

// ---------- 2. what counts as a stray ----------
t('new-session', '-d', '-s', 'M-1', '-n', 'claude-x', '-x', '120', '-y', '30', 'sleep 600');
const server = Number(t('display-message', '-p', '#{pid}').trim());
t('new-window', '-d', '-t', 'M-1:', '-n', 'shell'); // a pane running the default login shell (-zsh)
t('run-shell', '-b', 'exec -a -zsh sleep 600'); // a stray: login-shell name, the server's child, no pane
t('run-shell', '-b', 'exec sleep 601'); // a server child that is not a login shell
await sleep(400);
const children = () => execFileSync('ps', ['-ax', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' }).split('\n')
  .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter((m): m is RegExpExecArray => !!m && Number(m[2]) === server)
  .map((m) => ({ pid: Number(m[1]), command: m[3]! }));
const panePids = () => new Set(t('list-panes', '-a', '-F', '#{pane_pid}').split('\n').map(Number).filter(Boolean));
const strays = () => children().filter((c) => c.command.startsWith('-') && !panePids().has(c.pid));
const shellPane = children().find((c) => panePids().has(c.pid) && c.command.startsWith('-'));
assert.ok(shellPane, 'the shell window runs a login shell');
const fake = strays();
assert.equal(fake.length, 1, 'one stray to start with');

assert.deepEqual(await reapStrayShells(3600), [], 'a stray younger than the age limit is left alone');
const ended = await reapStrayShells(0);
assert.deepEqual(ended, [fake[0]!.pid], 'the stray is ended');
await sleep(200);
assert.equal(strays().length, 0);
assert.ok(children().some((c) => c.pid === shellPane.pid), 'the pane running a login shell is kept');
assert.ok(children().some((c) => /sleep 601/.test(c.command)), 'a server child that is not a login shell is kept');
assert.equal(t('list-panes', '-a', '-F', '#{pane_id}').trim().split('\n').length, 2, 'both panes are still there');
console.log('ok  reapStrayShells: ends a login shell that is no pane, keeps panes, other children and young strays');

// ---------- 3. strays left by real terminal views ----------
let left = 0;
for (let i = 0; i < 8; i++) {
  const view = `view-${i}`;
  const page = pty.spawn('tmux', viewArgs('M-1', 'claude-x', view), { name: 'xterm-256color', cols: 120, rows: 30, env: { ...process.env, TERM: 'xterm-256color' } as Record<string, string> });
  page.onData(() => {});
  await sleep(500);
  await new Promise<void>((res) => { page.onExit(() => res()); page.kill(); });
}
await sleep(500);
left = strays().length;
console.log(`info  8 terminal views left ${left} stray shell(s) on this tmux (${t('display-message', '-p', '#{version}').trim()})`);
const reaped = await reapStrayShells(0);
assert.equal(reaped.length, left, 'one pass ends every stray the views left');
await sleep(200);
assert.equal(strays().length, 0, 'none left');
assert.deepEqual(t('list-windows', '-t', 'M-1', '-F', '#{window_name}').trim().split('\n').sort(), ['claude-x', 'shell'], "the task's windows are untouched");
assert.ok(!t('list-sessions', '-F', '#{session_name}').includes('view-'), 'every view session went with its terminal');
console.log('ok  terminal views: one pass ends the shells they left; the task windows stay');

try { t('kill-server'); } catch { /* already gone */ }
console.log('all stray-shell checks passed');
process.exit(0);

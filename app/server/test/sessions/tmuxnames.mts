/*
 * A task's tmux session is named exactly (app/server/src/tmux.ts exactTarget): tmux alone takes the start of a name, so with
 * M-1 gone everything meant for M-1 reached M-12. On a throwaway tmux server:
 * 1. With only M-12 there, M-1 is not found, and ending M-1 leaves M-12 alone.
 * 2. Opening M-1 makes a session of its own, and the page's terminal on M-1 shows M-1's windows.
 *
 *   npm test -- tmuxnames
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const SOCK = process.env.LAZYWHALE_TMUX;
if (!SOCK || /^(lazywhale|lazywhale(-dev)?)$/.test(SOCK)) throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
const { ensureWindow, exactTarget, hasTarget, tmux, tmuxBase, viewArgs } = await import('../../src/tmux.ts');
const raw = (...a: string[]) => execFileSync('tmux', [...tmuxBase, ...a], { encoding: 'utf8' });
const sessions = () => raw('list-sessions', '-F', '#{session_name}').trim().split('\n').sort();

assert.deepEqual(['M-1', 'M-1:', 'M-1:claude-a', '=M-1', '%3', '@2', '$1'].map(exactTarget), ['=M-1:', '=M-1:', '=M-1:=claude-a', '=M-1', '%3', '@2', '$1']);
try {
  await ensureWindow('M-12', 'claude-ab', '/tmp', 'sleep 600');
  assert.equal(await hasTarget('M-1'), false);
  assert.equal(await hasTarget('M-1:claude-ab'), false);
  for (const a of [['kill-session', '-t', 'M-1'], ['kill-window', '-t', 'M-1:claude-ab'], ['kill-window', '-t', 'M-12:claude-a'], ['send-keys', '-t', 'M-1:claude-ab', 'x'], ['capture-pane', '-p', '-t', 'M-1']]) assert.notEqual((await tmux(a)).code, 0, a.join(' '));
  assert.equal(await hasTarget('M-12:claude-ab'), true);
  console.log('ok  what is meant for M-1 does not reach M-12');

  await ensureWindow('M-1', 'claude-x', '/tmp', 'sleep 600');
  await ensureWindow('M-1', 'shell', '/tmp', 'sleep 600');
  assert.deepEqual(sessions(), ['M-1', 'M-12']);
  assert.equal(raw('list-windows', '-t', '=M-12', '-F', '#{window_name}').trim(), 'claude-ab');
  assert.equal((await tmux(['capture-pane', '-p', '-t', 'M-1:claude-x'])).code, 0);
  const view = viewArgs('M-1', 'claude-x', 'view-1').slice(tmuxBase.length);
  raw(...view.slice(0, view.indexOf(';')), '-d'); // without the page's own terminal the rest would end it at once
  assert.equal(raw('list-windows', '-t', '=view-1', '-F', '#{window_name}').trim().split('\n').sort().join(), 'claude-x,shell', "the page's terminal is on M-1");
  assert.equal((await tmux(['kill-session', '-t', 'M-1'])).code, 0);
  assert.equal((await tmux(['kill-session', '-t', 'view-1'])).code, 0);
  assert.deepEqual(sessions(), ['M-12']);
  console.log('ok  M-1 has a session of its own, and only it ends');
} finally { try { raw('kill-server'); } catch { /* gone */ } }
console.log('tmuxnames: all passed');
process.exit(0);

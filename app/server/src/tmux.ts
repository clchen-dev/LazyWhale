import { pasteSafe } from '@ws/shared';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.ts';
import { isSessionVar, run } from './sh.ts';

/**
 * All LazyWhale task sessions live on their own tmux server (socket "lazywhale"),
 * one tmux session per task, one window per Claude session. You can attach from any
 * terminal with: tmux -L lazywhale attach -t M-<n>
 */
const conf = join(config.dataDir, 'tmux.conf');
writeFileSync(conf, [
  // Your own tmux setup first (vi mode-keys, C-k tree, splits in the current dir, history, …),
  'source-file -q ~/.tmux.conf',
  // then only what the embedded page needs on top.
  // Pane backgrounds come from the page's terminal theme: a pane style such as bg=colour8 is near-black in iTerm
  // Solarized but plain gray in the page's palette, and greyed out the whole Console (2026-10-22).
  'set -g window-style default',
  'set -g window-active-style default',
  'set -g mouse on',
  'set -g default-terminal "xterm-256color"',
  'set -g default-shell /bin/zsh',
  'set -g allow-rename off',
  'set -g window-size latest',
  'set -g focus-events on',
  // Pass OSC 8 hyperlinks (Claude Code marks ticket keys, files and URLs with them) on to the page's terminal; tmux
  // drops them for a terminal it does not know supports them. An index, not -a, so reloading this file adds no copy.
  "set -s terminal-features[9] 'xterm*:hyperlinks'",
  // Copy mode (vi keys: Space to start, Enter to copy) and mouse selections go to the macOS clipboard, and tmux also
  // sends them to the attached terminal as OSC 52 (set-clipboard external, the default), which the page's terminal puts
  // on the clipboard of the browser showing it (XTerm.tsx), on this Mac or not.
  "set -s copy-command 'pbcopy'",
].join('\n') + '\n');

export const tmuxBase = ['-L', config.tmuxSocket, '-f', conf];
export const tmux = (args: string[]) => run('tmux', [...tmuxBase, ...args], { timeoutMs: 10_000 });
/**
 * The tmux command line of the page's terminal on window `win` of session `sess`: a grouped view session of its own, named
 * `view`, that goes when the tab closes. It has no status bar: the page already names the task, and the bar was a loud
 * green line of internal names. Your own `tmux attach` keeps its bar.
 */
export const viewArgs = (sess: string, win: string, view: string) =>
  [...tmuxBase, 'new-session', '-t', sess, '-s', view, ';', 'set-option', '-t', view, 'destroy-unattached', 'on', ';', 'set-option', '-t', view, 'status', 'off', ';', 'select-window', '-t', `${view}:${win}`];

/**
 * A tmux server started by a LazyWhale that ran with a Claude Code session's variables (sh.ts `isSessionVar`) keeps them
 * in its global environment, and every task window opened later gets them. Drops them; returns the names dropped.
 * A window already open keeps its own copy until it is closed.
 */
export async function dropSessionVars(): Promise<string[]> {
  const r = await tmux(['show-environment', '-g']);
  if (r.code !== 0) return [];
  const names = r.stdout.split('\n').map((l) => l.split('=')[0]!).filter((n) => n && isSessionVar(n));
  for (const n of names) await tmux(['set-environment', '-gu', n]);
  return names;
}

// A tmux server that outlived a restart of this service keeps its old settings; load the current ones.
/** The start-up pass over a tmux server that is already running (a test waits for it). */
export const tmuxStarted = tmux(['source-file', conf]).then(() => dropSessionVars()).then((d) => {
  if (d.length) console.warn(`tmux: dropped ${d.length} Claude Code session variables from the global environment (${d.join(', ')})`);
});

/** A `ps` elapsed time (`[[dd-]hh:]mm:ss`) in seconds; NaN when it is not one. */
export function etimeSec(s: string): number {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(s.trim());
  if (!m) return NaN;
  return ((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4]);
}

/**
 * Ends the login shells tmux leaves behind when the page opens a terminal.
 *
 * A terminal view is a grouped session (`viewArgs`). tmux 3.8 still starts a shell for that session's first window
 * (its man page says a grouped session takes no command) and then gives the session the task's windows instead. The
 * pane goes at once, but a shell that was still starting misses the hangup and waits forever on a terminal nobody
 * holds. About 6 views in 10 left one, and each keeps one of the Mac's 511 pseudo-terminals (`kern.tty.ptmx_max`).
 * In 9 days the server gathered 302 of them, and new iTerm tabs and task sessions were hours from failing to open.
 *
 * A stray is a child of this tmux server that is no pane's process, runs a login shell (`argv[0]` starts with "-", the
 * way tmux starts its default shell), and is older than `minAgeSec`, so a window being made right now is left alone.
 * Returns the pids it ended.
 */
export async function reapStrayShells(minAgeSec = 60): Promise<number[]> {
  const pid = await tmux(['display-message', '-p', '#{pid}']);
  const server = Number(pid.stdout.trim());
  if (pid.code !== 0 || !Number.isInteger(server) || server <= 1) return [];
  const panes = await tmux(['list-panes', '-a', '-F', '#{pane_pid}']);
  if (panes.code !== 0) return [];
  const live = new Set(panes.stdout.split('\n').map(Number).filter(Boolean));
  const ps = await run('ps', ['-ax', '-o', 'pid=,ppid=,etime=,command='], { timeoutMs: 10_000 });
  if (ps.code !== 0) return [];
  const ended: number[] = [];
  for (const line of ps.stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (!m || Number(m[2]) !== server) continue;
    const child = Number(m[1]);
    if (live.has(child) || !m[4]!.startsWith('-') || !(etimeSec(m[3]!) >= minAgeSec)) continue;
    try {
      process.kill(child, 'SIGKILL');
      ended.push(child);
    } catch { /* gone meanwhile */ }
  }
  return ended;
}

/** tmux session and window names may not contain '.' or ':'. */
export const safeName = (s: string) => s.replace(/[.:\s]/g, '_');

export async function hasTarget(target: string) {
  const [sess, win] = target.split(':');
  const r = await tmux(['list-windows', '-t', sess, '-F', '#{window_name}']);
  return r.code === 0 && (!win || r.stdout.split('\n').includes(win));
}

/** Makes sure window `win` exists in session `sess`, running `command` (default: a zsh login shell) in `cwd`. */
export async function ensureWindow(sess: string, win: string, cwd: string, command = '/bin/zsh -l') {
  sess = safeName(sess); win = safeName(win);
  const has = await tmux(['has-session', '-t', sess]);
  if (has.code !== 0) {
    const r = await tmux(['new-session', '-d', '-s', sess, '-n', win, '-c', cwd, '-x', '200', '-y', '50', command]);
    if (r.code !== 0) throw new Error('tmux new-session failed: ' + r.stderr);
  } else if (!(await hasTarget(`${sess}:${win}`))) {
    const r = await tmux(['new-window', '-d', '-t', `${sess}:`, '-n', win, '-c', cwd, command]);
    if (r.code !== 0) throw new Error('tmux new-window failed: ' + r.stderr);
  }
  return `${sess}:${win}`;
}

/** The line Claude Code draws while it works ("✻ Reading files… (12s)"). */
export const SPINNER = /^\s*[·✢✳✶✻✽*]\s+(\S.*….*)$/;

/** Text still sitting in Claude Code's input box (after its "❯" prompt), i.e. typed or pasted but not sent. */
export async function pendingInput(target: string): Promise<boolean> {
  const r = await tmux(['capture-pane', '-p', '-t', target, '-S', '-15']);
  if (r.code !== 0) return false;
  const prompt = r.stdout.split('\n').filter((l) => /^\s*❯/.test(l)).pop();
  return !!prompt && prompt.replace(/^\s*❯/, '').trim().length > 0;
}

/**
 * Waits until a Claude session can take input: its input box and status footer are drawn and the screen has stopped
 * changing. A session that is starting or resuming redraws its whole conversation first, and text pasted meanwhile is
 * cut up and its Enter lost (2026-10-21: five woken sessions got their task stuck in the input box). Up to `ms`. A
 * session at work never holds still, but its spinner says it has long started: Claude Code queues what is typed, so
 * three looks in a row that show it are enough. Waiting the whole minute there kept your message on the way so long that
 * the browser gave up on it, and the page put the words back in the box although they went in (2026-12-31).
 */
/**
 * Claude Code's question when a session started under another account is resumed (after you switch accounts): "Exit
 * Claude Code" is listed first and selected, so an Enter meant for a message quits the session (M-562, 2026-12-10).
 * The resumed conversation drawn above it can already show an input box and footer: it is not ready while this shows.
 */
export const ACCOUNT_PROMPT = /This session belongs to another account/i;

/**
 * The key that brings that question closer to going on under this account, or null when it is not on the screen. The
 * answer is called "Continue", or since 2.1.354 "Copy to <account> and continue" (below "Exit Claude Code" and
 * "Change login"); its end may be on the next line in a narrow window. Not "Continue, and don't ask again".
 */
export function accountKey(screen: string): 'Enter' | 'Up' | 'Down' | null {
  const lines = screen.split('\n');
  const at = lines.findLastIndex((l) => ACCOUNT_PROMPT.test(l));
  if (at < 0) return null;
  // The selection under the question: the conversation drawn above it has "❯" lines of its own.
  const sel = (lines.slice(at).find((l) => /^\s*❯/.test(l)) ?? '').replace(/^\s*❯\s*(?:\d+\.\s*)?/, '').trim();
  return /^(Continue|Copy to \S.*)$/i.test(sel) ? 'Enter' : /don.t ask again/i.test(sel) ? 'Up' : 'Down';
}

/**
 * Claude Code's question whether to trust a folder, known by its two answers: the words above them change with the
 * version ("Do you trust the files in this folder?", "Trust this repository?"). Only the end of the screen counts, so
 * a conversation that quotes the question is not taken for it.
 */
export function trustPrompt(screen: string): boolean {
  const end = screen.split('\n').filter((l) => l.trim()).slice(-8);
  const has = (re: RegExp) => end.some((l) => re.test(l));
  return has(/^\s*(❯\s*)?(\d+\.\s*)?No, (exit|continue without\b.*)\s*$/) && has(/^\s*(❯\s*)?(\d+\.\s*)?Yes, (I trust|proceed)/);
}

export async function waitReady(target: string, ms = 60_000): Promise<boolean> {
  let last = '';
  let same = 0;
  let busy = 0;
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const r = await tmux(['capture-pane', '-p', '-t', target]);
    const screen = r.stdout;
    const ready = r.code === 0 && /^\s*❯/m.test(screen) && /shift\+tab|\? for shortcuts|auto mode|accept edits|bypass permissions/.test(screen) && !ACCOUNT_PROMPT.test(screen) && !trustPrompt(screen);
    if (ready && screen === last) { if (++same >= 2) return true; } else same = 0;
    if (ready && screen.split('\n').some((l) => SPINNER.test(l))) { if (++busy >= 3) return true; } else busy = 0;
    last = screen;
    await new Promise((res) => setTimeout(res, 500));
  }
  return false;
}

/**
 * Pastes a message into a session and sends it. A long paste is still being folded into "[Pasted text …]" when a
 * quick Enter arrives, and that Enter gets lost; so check the input box afterwards and press Enter again until it
 * is empty (up to 5 times, over about 12 s).
 */
export async function sendText(target: string, raw: string) {
  // Outside text (Slack, Jira, GitHub, mail, on-call) reaches sessions through here: control characters never do.
  const text = pasteSafe(raw);
  await waitReady(target);
  const buf = 'ws-' + Math.random().toString(36).slice(2, 8);
  await tmux(['set-buffer', '-b', buf, '--', text]);
  await tmux(['paste-buffer', '-p', '-d', '-b', buf, '-t', target]);
  await new Promise((r) => setTimeout(r, Math.min(1500, 250 + text.length / 10)));
  let r = await tmux(['send-keys', '-t', target, 'Enter']);
  for (const wait of [500, 1000, 2000, 3000, 5000]) {
    await new Promise((res) => setTimeout(res, wait));
    if (!(await pendingInput(target))) break;
    r = await tmux(['send-keys', '-t', target, 'Enter']);
  }
  return r;
}

export const sendKey = (target: string, key: string) => tmux(['send-keys', '-t', target, key]);

/**
 * Questions Claude Code asks before a session starts, that LazyWhale answers itself; any other prompt is left for you (it
 * becomes a screen card). Each answer is chosen by its words, not by position.
 * - A fresh task worktree is a folder Claude Code has never seen, so it asks whether to trust it. LazyWhale made that
 *   folder itself, so it answers yes. Claude Code 2.1.327 lists "No, exit" first and selected, so a plain Enter quit
 *   the session (a worktree of an untrusted repo; the workspace repo's worktrees are trusted through their main checkout).
 * - A session started under another account and resumed after you switched accounts: it asks whether to go on, with
 *   "Exit Claude Code" selected. Both are your accounts, so LazyWhale picks "Continue", in any folder; not the "don't ask
 *   again" choice, which would change Claude Code's settings for you.
 *   Its words change with the version too (accountKey). When no answer fits after 12 keys LazyWhale stops pressing, so you
 *   can choose.
 * `done`: the window is no longer needed, so stop looking.
 */
export async function acceptStartupPrompts(target: string, cwd: string, done = () => false) {
  const ours = cwd.startsWith(config.workspace.taskRoot + '/');
  let last = '';
  let keys = 0;
  for (let i = 0; i < 80; i++) {
    await new Promise((r) => setTimeout(r, 750));
    if (done()) return;
    const screen = (await tmux(['capture-pane', '-p', '-t', target])).stdout;
    const chosen = screen.split('\n').find((l) => /^\s*❯/.test(l)) ?? '';
    const key = accountKey(screen);
    if (key) {
      if (++keys > 12) { console.warn(`${target}: Claude Code's account question has no answer LazyWhale knows; left for you`); return; }
      await sendKey(target, key);
      last = '';
      continue;
    }
    if (ours && trustPrompt(screen)) {
      await sendKey(target, /\bYes\b/i.test(chosen) ? 'Enter' : 'Down');
      last = '';
      continue;
    }
    // Started: the input box is drawn and the screen held still for a beat (a resumed conversation is drawn before
    // the account question shows).
    if (/\? for shortcuts|bypass permissions|shift\+tab/.test(screen)) { if (screen === last) return; last = screen; } else last = '';
  }
}

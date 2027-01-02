import * as pty from 'node-pty';
import { config } from './config.ts';
import { doingNow, terminalOf } from './core/executors.ts';
import { logger } from './core/log.ts';
import { talkTerminal, type Screen } from './core/talkTerminal.ts';
import { tr } from './i18n.ts';
import { childEnv } from './sh.ts';
import * as sessions from './sessions.ts';
import { sendToTask } from './tasks.ts';

/*
 * The terminal of a session that is not Claude's (/ws/term, target `agent:<session>`). Its agent runs without a screen,
 * so there is no tmux window to show. Where the agent's own program can be attached to a session that runs, its plugin
 * says how (Executor.terminal) and that program is started here, for this one page; else it is the conversation itself
 * (core/talkTerminal.ts). Either ends when the page closes it; the session goes on.
 */

const log = logger('terminal');
const TARGET = /^agent:([\w-]+)$/;
/** The session a terminal is asked for, when it is one of these. */
export const agentSession = (target: string) => TARGET.exec(target)?.[1] ?? null;

interface Options { session: string; size: () => { cols: number; rows: number }; out: (data: string) => void; ended: () => void; over: () => boolean }
/** Null: there is no such session, or the page went away meanwhile. */
export async function agentTerminal(o: Options): Promise<Screen | null> {
  const row = sessions.sessionRow(o.session);
  if (!row || row.executor === 'claude' || row.role === 'retired') return null;
  const own = await terminalOf(row, async () => {
    if (!sessions.isResumable(row.id) && !sessions.isResuming(row.id)) return;
    o.out(tr('agentTerminal.waking'));
    await sessions.resumeSession(row.id);
  }).catch((e) => { log.warn(`${row.executor}: its own terminal cannot be shown`, e); return null; });
  if (o.over()) return null;
  if (own) {
    // Nothing of the user's environment: it only draws, and what it needs comes from the plugin.
    const { PATH, HOME, USER, LOGNAME, TMPDIR } = childEnv() as Record<string, string | undefined>;
    const env = Object.fromEntries(Object.entries({ PATH, HOME, USER, LOGNAME, TMPDIR, LANG: process.env.LANG ?? 'en_US.UTF-8', ...own.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' }).filter(([, v]) => v !== undefined)) as Record<string, string>;
    o.out('\x1b[2J\x1b[3J\x1b[H');
    const p = pty.spawn(own.command, own.args, { name: 'xterm-256color', ...o.size(), cwd: own.cwd ?? config.home, env });
    p.onData(o.out);
    p.onExit(o.ended);
    return { write: (d) => p.write(d), resize: (c, r) => p.resize(c, r), kill: () => { try { p.kill(); } catch { /* already gone */ } } };
  }
  return talkTerminal({
    session: row.id, executor: row.executor, ...o.size(), out: o.out,
    send: (text) => (row.task ? sendToTask(row.task, text) : sessions.sendMessage(row.id, text)),
    stop: () => sessions.interrupt(row.id),
    doing: () => (sessions.sessionRow(row.id)?.state === 'working' ? doingNow(row.id).text : null),
  });
}

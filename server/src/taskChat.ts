import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { DispatchEntry } from '@ws/shared';
import { config, ME } from './config.ts';
import { db, kv, now } from './db.ts';
import { addResult, linksOf } from './results.ts';
import { changed } from './bus.ts';
import { run } from './sh.ts';
import { L, lang } from './i18n.ts';
import { names } from './slackNames.ts';

const zh = () => lang() === 'zh';

/*
 * One LazyWhale, many places to talk to it. The chat on the LazyWhale page and the chat on each task's 概况 tab are the same
 * assistant (plugins/dispatcher decides every message); this file holds what they share:
 *
 * - the log: every message lives in the dispatch table. `scope` is where it was said (null = the LazyWhale page, else the
 *   task page it was typed on); `task` is the task it is about. The LazyWhale page shows all of it; a task page shows what
 *   was said there or is about that task.
 * - relays: a message LazyWhale passed to a task's session. When that session's turn ends, LazyWhale sums the reply up and
 *   posts it back where the message was typed, with the session's own words one click away.
 * - focusContext: what LazyWhale reads about the task whose page you are on.
 */

const cwd = join(config.dataDir, 'dispatch');
mkdirSync(cwd, { recursive: true });

type Row = { id: number; role: 'you' | 'lazywhale'; text: string; task: string | null; pending: number; at: string; detail: string | null; scope: string | null };
const toEntry = (r: Row): DispatchEntry => ({ id: r.id, role: r.role, text: names(r.text), task: r.task, pending: !!r.pending, at: r.at, detail: r.detail, scope: r.scope });

/** Everything said to LazyWhale, anywhere (the LazyWhale page). */
export const listAllChat = (limit = 60): DispatchEntry[] =>
  (db.prepare('SELECT * FROM (SELECT * FROM dispatch ORDER BY id DESC LIMIT ?) ORDER BY id').all(limit) as Row[]).map(toEntry);

/** Everything said to LazyWhale on one day of this Mac's calendar (2026-12-31), but for an answer still being written. */
export const chatOfDay = (day: string): DispatchEntry[] =>
  (db.prepare("SELECT * FROM dispatch WHERE pending = 0 AND date(at, 'localtime') = ? ORDER BY id").all(day) as Row[]).map(toEntry);

/**
 * What was said on this task's page, or is about this task. A reply about it said elsewhere brings the message it
 * answered (the row just before it, yours, typed in the same place).
 */
export const listTaskChat = (task: string, limit = 80): DispatchEntry[] =>
  (db.prepare(`SELECT * FROM (SELECT * FROM dispatch d WHERE d.scope = ? OR d.task = ?
      OR (d.role = 'you' AND EXISTS (SELECT 1 FROM dispatch m WHERE m.id = d.id + 1 AND m.role = 'lazywhale' AND m.task = ? AND m.scope IS d.scope))
    ORDER BY d.id DESC LIMIT ?) ORDER BY id`).all(task, task, task, limit) as Row[]).map(toEntry);

export function addChat(role: 'you' | 'lazywhale', text: string, opts: { task?: string | null; scope?: string | null; pending?: boolean; detail?: string | null } = {}) {
  const r = db.prepare('INSERT INTO dispatch (role, text, task, pending, at, scope, detail) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(role, text, opts.task ?? null, opts.pending ? 1 : 0, now(), opts.scope ?? null, opts.detail ?? null);
  changed('dispatch'); changed('events');
  return Number(r.lastInsertRowid);
}

export function finishChat(id: number, text: string, opts: { task?: string | null; detail?: string | null } = {}) {
  db.prepare('UPDATE dispatch SET text = ?, task = COALESCE(?, task), detail = ?, pending = 0, at = ? WHERE id = ?').run(text, opts.task ?? null, opts.detail ?? null, now(), id);
  changed('dispatch'); changed('events');
}

/** Tie your message to the task LazyWhale decided it is about, so it shows on that task's page too. */
export function tagChat(id: number, task: string) {
  db.prepare('UPDATE dispatch SET task = COALESCE(task, ?) WHERE id = ?').run(task, id);
}

/** What LazyWhale reads about the task whose page you are on. */
export async function focusContext(task: string): Promise<string> {
  const { getTask, eventsFor, buildQueue } = await import('./tasks.ts');
  const t = getTask(task);
  if (!t) return `Task ${task}: not found.`;
  const events = eventsFor(task, 300).slice(-15).map((e) => `- ${e.at.slice(5, 16)} [${e.kind}] ${e.title}${e.text ? `: ${e.text.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`).join('\n');
  const cards = buildQueue().filter((q) => q.task === task && q.kind !== 'task').map((q) => `- [${q.kind}] ${q.title}${q.body ? `: ${q.body.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`).join('\n');
  const s = db.prepare("SELECT state, last_text FROM sessions WHERE task = ? AND role = 'worker' ORDER BY created_at DESC LIMIT 1").get(task) as { state: string; last_text: string } | undefined;
  return `Task ${t.id} [${t.state}]${t.resident ? ' (resident)' : ''}${t.pinned ? ' (pinned)' : ''} ${t.title}
Goal: ${t.goal.slice(0, 2500)}
${t.summary ? `Conclusion so far: ${t.summary.slice(0, 800)}\n` : ''}${t.next ? `Next (${t.next.owner}): ${t.next.text}\n` : ''}Session: ${s ? s.state : 'none'}
Session's last reply:
<<<
${(s?.last_text ?? '').slice(0, 3500)}
>>>
Cards waiting for ${ME} on this task:
${cards || '- none'}
Recent timeline:
${events || '- none'}`;
}

/**
 * Messages LazyWhale passed to a session: the end of the turn that carries one comes back to where it was typed. Kept in
 * the database (a restart used to lose them: the chat line "I'll tell you when it replies" then stood forever), and a
 * task can hold several: a second message no longer replaces the first one's.
 */
interface Relay { asked: string; since: string; scope: string | null }
const RELAY = (task: string) => `relay.${task}`;
/** One whose reply never came (its session ended) must not claim some later turn. */
const RELAY_MS = 6 * 3600_000;
const relaysOf = (task: string) => (kv.get<Relay[]>(RELAY(task)) ?? []).filter((r) => Date.now() - Date.parse(r.since) < RELAY_MS);
/** The earliest relay still waiting for its reply. */
export const relayOf = (task: string): Relay | undefined => relaysOf(task)[0];
export const setRelay = (task: string, asked: string, scope: string | null) => kv.set(RELAY(task), [...relaysOf(task), { asked, since: now(), scope }].slice(-5));
/** The user typed into the session themselves: the next reply answers them, not the relay. */
export const dropRelay = (task: string) => { if (kv.get(RELAY(task)) !== undefined) kv.set(RELAY(task), []); };

/**
 * The session's turn after a relay ended: sum its reply up where the message was typed. Called from the Stop hook.
 * `began`: when that turn began; it answers every relay sent before then, and a later one waits for its own turn.
 * Unless the turn put cards on the page (they carry what it wants), the reply is also a result card on the 等你 page,
 * tied to the chat line so that reading the chat reads the card.
 */
export async function relayReply(task: string, reply: string, cards: number, o: { began?: string; session?: string; skipCard?: boolean } = {}) {
  const all = relaysOf(task);
  const mine = o.began ? all.filter((x) => x.since <= o.began!) : all;
  if (!mine.length) return false;
  kv.set(RELAY(task), all.filter((x) => !mine.includes(x)));
  const r = { asked: mine.map((x) => x.asked).join('\n\n'), since: mine[0]!.since, scope: mine.at(-1)!.scope };
  const pid = addChat('lazywhale', '…', { task, scope: r.scope, pending: true });
  const more = cards ? L(`\n\n这一轮生成了 ${cards} 张卡片，请在「待处理」中查看。`, `\n\nThis turn it added ${cards} ${cards === 1 ? 'card' : 'cards'} to "Waiting".`) : '';
  try {
    const prompt = `You are LazyWhale, ${ME}'s assistant. You passed ${ME}'s message to task ${task}'s Claude session; this is its reply. Tell ${ME} what it says in 1-4 short ${zh() ? 'Chinese' : 'English'} sentences, conclusion first: what it did or found, and anything ${ME} must decide. Keep code identifiers, PR numbers and ticket keys as they are. No filler.

${ME} asked: ${r.asked}

Session's reply:
<<<
${reply.slice(0, 8000)}
>>>`;
    const out = await run(config.claude, ['-p', '--model', config.chatModel, '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--no-session-persistence',
      '--json-schema', JSON.stringify({ type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] }), prompt], { cwd, timeoutMs: 180_000, input: '', llm: 'user' });
    const summary = (JSON.parse(out.stdout) as { structured_output?: { summary: string } }).structured_output?.summary;
    if (!summary) throw new Error('no summary');
    finishChat(pid, `${summary}${more}`, { detail: reply });
  } catch {
    finishChat(pid, `${L('Agent 已回复，原文如下。', 'The session replied. Its own words are below.')}${more}`, { detail: reply });
  }
  if (!cards && !o.skipCard) addResult({ task, session: o.session ?? null, kind: 'reply', title: L('Claude 已回复', 'Claude replied'), body: reply, links: linksOf({ task, since: r.since, text: reply }), chatId: pid });
  return true;
}

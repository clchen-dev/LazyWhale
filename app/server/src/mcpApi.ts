import { tr } from './i18n.ts';
import { originFor } from './follow.ts';
import { randomUUID } from 'node:crypto';
import type { QueueItem } from '@ws/shared';
import { db, now } from './db.ts';
import { changed } from './bus.ts';
import { freshOf } from './freshness.ts';
import { ME } from './config.ts';
import { restingOn } from './gate.ts';
import { onAnswer as onInUse } from './core/inUse.ts';
import { logger } from './core/log.ts';

const log = logger('mcpApi');

/*
 * What the LazyWhale MCP tools (app/server/src/mcp-stdio.ts) do on the server: questions to you that wait for an answer
 * from the page. Progress, evidence, proposals and report_done go straight to tasks.ts / gate.ts from index.ts.
 */

interface AskRow { origin?: string | null; id: string; task: string | null; question: string; detail: string | null; options: string; blocking: number; source: string | null; answer: string | null; status: string; created_at: string; suggest: string | null }
const waiters = new Map<string, Set<(answer: string) => void>>();

export function ask(a: { task: string | null; question: string; detail?: string; options?: { label: string; description?: string; recommended?: boolean }[]; blocking?: boolean; source?: string }) {
  const id = 'ask-' + randomUUID().slice(0, 8);
  db.prepare('INSERT INTO asks (id, task, question, detail, options, blocking, source, status, created_at, origin) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, a.task, a.question, a.detail ?? null, JSON.stringify(a.options ?? []), a.blocking === false ? 0 : 1, a.source ?? null, 'open', now(), originFor(a.task));
  if (a.task) void import('./tasks.ts').then((t) => t.taskEvent(a.task!, 'note', tr('mcpApi.questionForYou', { question: a.question }), a.detail ?? null, { next: a.question, owner: 'you' }));
  changed('queue');
  // Does a note in memory already answer it? The card then shows that answer (memory.ts).
  if (a.source !== 'LazyWhale') void import('./memory.ts').then((m) => m.suggest(id)).catch((e) => log.warn(`memory: no suggestion for ${id}`, e));
  return id;
}

/** The task a question belongs to (null: none, or no such question). */
export const askTask = (id: string) => (db.prepare('SELECT task FROM asks WHERE id = ?').get(id) as { task: string | null } | undefined)?.task ?? null;

export function getAsk(id: string) {
  const r = db.prepare('SELECT * FROM asks WHERE id = ?').get(id) as AskRow | undefined;
  return r ? { id: r.id, status: r.status as 'open' | 'answered' | 'dismissed' | 'ignored' | 'withdrawn', answer: r.answer } : null;
}

/** Resolves when you answer, or with null after `ms` or once the one who waits is gone (`signal`): an answer after that is typed into the session. */
export function waitForAnswer(id: string, ms: number, signal?: AbortSignal): Promise<string | null> {
  const r = getAsk(id);
  if (!r || r.status !== 'open') return Promise.resolve(r?.answer ?? null);
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const set = waiters.get(id) ?? new Set();
    const done = (a: string | null) => { clearTimeout(t); set.delete(fn); resolve(a); };
    const fn = (a: string) => done(a);
    const t = setTimeout(() => done(null), ms);
    signal?.addEventListener('abort', () => done(null), { once: true });
    set.add(fn);
    waiters.set(id, set);
  });
}

/** How many calls wait for this question's answer now. */
export const waitingFor = (id: string) => waiters.get(id)?.size ?? 0;

/** `byWhale`: LazyWhale answered from a note the user marked 以后直接回答 (memory.ts); the timeline says so and names the note. */
export function answerAsk(id: string, answer: string | null, opts: { byWhale?: string } = {}) {
  const r = db.prepare('SELECT * FROM asks WHERE id = ?').get(id) as AskRow | undefined;
  if (!r || r.status !== 'open') return false;
  db.prepare('UPDATE asks SET answer = ?, status = ?, answered_at = ? WHERE id = ?').run(answer, answer === null ? 'dismissed' : 'answered', now(), id);
  if (r.suggest) void import('./memory.ts').then((m) => m.answered(id, answer, !!opts.byWhale));
  if (r.task && answer !== null && opts.byWhale) void import('./tasks.ts').then((t) => t.taskEvent(r.task!, 'answer', tr('mcpApi.lazywhaleAnsweredForYou', { byWhale: opts.byWhale, question: r.question }), answer, { source: 'LazyWhale' }));
  else if (r.task && answer !== null) void import('./tasks.ts').then((t) => { t.taskEvent(r.task!, 'answer', tr('mcpApi.youAnswered', { question: r.question }), answer, { source: r.source }); t.markYouReplied(r.task!); if (r.source !== 'LazyWhale') void import('./follow.ts').then((f) => f.touched(r.task!)); });
  const waiting = waitingFor(id) > 0;
  // The cards that rest on this answer: the session checks each against it (the answer may change what they send).
  let rests = '';
  if (r.task && answer !== null) {
    try { const cards = restingOn(r.task, id); if (cards.length) rests = `\n(LazyWhale: ${cards.map((c) => `${c.id} (${c.summary})`).join(', ')} ${cards.length === 1 ? 'waits' : 'wait'} on ${ME}'s page and ${cards.length === 1 ? 'rests' : 'rest'} on this answer. For each: if the answer changes what it sends, make the call again with the new content (that replaces the card); if it is moot now, call withdraw_action; if it stands, leave it.)`; } catch { /* the answer goes out without the note */ }
  }
  const said0 = opts.byWhale && answer !== null ? `${answer}\n(LazyWhale answered this from ${ME}'s memory note "${opts.byWhale}", which they marked as their standing answer. If it does not fit this case, ask again and say why.)` : answer;
  const said = said0 === null ? null : `${said0}${rests}`;
  for (const fn of waiters.get(id) ?? []) fn(said ?? `(${ME} dismissed the question without answering)`);
  waiters.delete(id);
  // Nobody is waiting for the reply (the session asked with wait_seconds 0 and has gone idle): type it into the
  // task's session, or it would never see it.
  // LazyWhale's own question about a task it followed up (follow.ts) is answered to LazyWhale, not typed into the session.
  if (onInUse(id, answer)) { /* which agent does the work (core/inUse.ts) */ }
  else if (r.source === 'LazyWhale') void import('./follow.ts').then((f) => f.onAnswer(id, answer)).then((mine) => { if (!mine && !waiting && answer !== null && r.task) void deliverAnswer(r.task, r.question, answer, now()); });
  else if (!waiting && said != null && r.task) void deliverAnswer(r.task, r.question, said, now());
  changed('queue');
  return true;
}

/**
 * A question leaves the user's page without an answer. `ignored`: he set it aside (the session is not told, except a
 * call still waiting on it, which must return). `withdrawn`: the session took it back.
 */
export function closeAsk(id: string, how: 'ignored' | 'withdrawn', reason: string, task?: string | null) {
  const r = db.prepare('SELECT * FROM asks WHERE id = ?').get(id) as AskRow | undefined;
  if (!r || r.status !== 'open') return { ok: false, error: r ? `${id} is already ${r.status}` : `no question ${id}` };
  if (task && r.task !== task) return { ok: false, error: `${id} belongs to ${r.task}, not ${task}` };
  db.prepare('UPDATE asks SET status = ?, answered_at = ? WHERE id = ?').run(how, now(), id);
  for (const fn of waiters.get(id) ?? []) fn(how === 'ignored' ? `(${ME} set this question aside without answering; they may have told you directly in the session)` : '(withdrawn)');
  waiters.delete(id);
  if (r.task) void import('./tasks.ts').then((t) => t.taskEvent(r.task!, 'note', how === 'ignored' ? tr('mcpApi.youIgnoredTheQuestion', { question: r.question }) : tr('mcpApi.theSessionWithdrewThe', { question: r.question }), how === 'withdrawn' ? reason : null));
  changed('queue');
  return { ok: true };
}

export const openAsksFor = (task: string) =>
  (db.prepare("SELECT id, question FROM asks WHERE task = ? AND status = 'open' ORDER BY created_at").all(task) as { id: string; question: string }[]);

async function deliverAnswer(task: string, question: string, answer: string, at: string) {
  const { sessionsForTask, sendOrQueue: sendMessage } = await import('./sessions.ts');
  const s = sessionsForTask(task).filter((x) => x.role === 'worker').pop();
  if (!s) return false;
  // Your answer puts the task back to work: a finished one is open again.
  (await import('./tasks.ts')).reopen(task, 'lazywhale');
  await sendMessage(s.id, `${ME}'s answer to your question "${question.slice(0, 300)}" (answered ${at.slice(0, 16).replace('T', ' ')} UTC): ${answer}
Continue the task with this, from where it stands now.`, { notify: false });
  return true;
}

export function askQueue(): QueueItem[] {
  const rows = db.prepare("SELECT * FROM asks WHERE status = 'open' ORDER BY created_at DESC").all() as AskRow[];
  return rows.map((r) => {
    const opts = JSON.parse(r.options) as { label: string; description?: string; recommended?: boolean }[];
    return {
      id: `ask:${r.id}`, kind: 'question', urgency: r.blocking ? 1 : 3, task: r.task, title: r.question,
      body: [r.detail, ...opts.filter((o) => o.description).map((o) => `**${o.label}** — ${o.description}`)].filter(Boolean).join('\n\n') || undefined,
      options: opts.map((o, i) => ({ id: String(i), label: o.label, recommended: o.recommended })),
      source: r.source ?? 'Claude', createdAt: r.created_at, meta: { askId: r.id }, fresh: freshOf(`ask:${r.id}`), ...(r.origin === 'follow' ? { followUp: true } : {}), suggest: r.suggest ? JSON.parse(r.suggest) as import('@ws/shared').AskSuggest : null,
    } satisfies QueueItem;
  });
}

/** Maps a queue resolve onto the ask: an option index or free text. */
export function resolveAskItem(itemId: string, optionId?: string, text?: string) {
  const id = itemId.slice('ask:'.length);
  const r = db.prepare('SELECT options FROM asks WHERE id = ?').get(id) as { options: string } | undefined;
  if (!r) return false;
  const opts = JSON.parse(r.options) as { label: string }[];
  const answer = text?.trim() || (optionId !== undefined ? opts[Number(optionId)]?.label : undefined) || null;
  return answerAsk(id, answer);
}

/** Drops a task's open questions (teardown). */
export function dismissAsksFor(task: string) {
  db.prepare("UPDATE asks SET status = 'dismissed', answered_at = ? WHERE task = ? AND status = 'open'").run(now(), task);
  changed('queue');
}

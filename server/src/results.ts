import type { QueueItem, ResultLink } from '@ws/shared';
import { L } from './i18n.ts';
import { db, now } from './db.ts';
import { changed } from './bus.ts';

/*
 * Result cards (results): what a task's session said back to you, and a finished
 * task's conclusion, each with the links it produced (a report page, PRs, tickets). They are the "to read" part of the
 * 等你 page: reading is enough, nothing stands still for them.
 *
 * Kept in the database. They used to be reply cards in memory with a copy in kv that some paths forgot to update, so
 * a restart lost some and brought back ones already read; and a finished task's conclusion had no card at all.
 *
 * - reply: the session's last words of a turn your own message started (from a card's reply box, or through LazyWhale chat).
 *   Only a session's latest reply waits: an older one is out of date once it has said more.
 * - done: `report_done`. It stands for the task's replies too, and outlives the task's teardown.
 * A card nobody read in 7 days stops waiting (it stays in the table): the list is for what is current.
 */

const SHOWN = 600;
const KEEP_MS = 7 * 864e5;
const MAX_LINKS = 8;

interface Row { id: number; task: string | null; session: string | null; kind: 'reply' | 'done'; title: string; body: string; links: string; chat_id: number | null; created_at: string; read_at: string | null }

/** A short label for a link, cut from the link itself: "web-platform #3750", "INC-146764", "Report". */
export function labelOf(url: string): string {
  let u: URL;
  try { u = new URL(url); } catch { return url.slice(0, 40); }
  const host = u.hostname.replace(/^www\./, '');
  const path = u.pathname.split('/').filter(Boolean);
  if (host === 'github.com' && path.length >= 4 && (path[2] === 'pull' || path[2] === 'issues')) return `${path[1]} #${path[3]}`;
  if (host.endsWith('atlassian.net')) {
    const key = /\/browse\/([A-Z][A-Z0-9]+-\d+)/.exec(u.pathname)?.[1] ?? u.searchParams.get('selectedIssue');
    if (key) return key;
    if (path[0] === 'wiki') return L('Confluence 页面', 'Confluence page');
  }
  if (host === 'claude.ai' && path.includes('artifact')) return L('报告页面', 'Report page');
  if (host.endsWith('slack.com')) return L('Slack 消息', 'Slack message');
  if (/grafana/.test(host)) return 'Grafana';
  return host;
}

const URL_RE = /https?:\/\/[^\s<>()\[\]"'`，。；）]+/g;
const trim = (u: string) => u.replace(/[.,;:!?)\]}>*_]+$/, '');

/**
 * The links of a result, in this order and without repeats: the ones the session named itself (`links` of
 * report_done / report_progress), the ones it recorded on the task's timeline since the turn began (evidence,
 * progress), then the ones in the text.
 */
export function linksOf(o: { task: string | null; since?: string; text: string; named?: { label?: string; url: string }[] }): ResultLink[] {
  const out: ResultLink[] = [];
  const seen = new Set<string>();
  const add = (url: string, label?: string) => {
    const u = trim(url.trim());
    if (!/^https?:\/\//.test(u) || seen.has(u) || out.length >= MAX_LINKS) return;
    seen.add(u);
    out.push({ label: (label?.trim() || labelOf(u)).slice(0, 60), url: u });
  };
  for (const l of o.named ?? []) add(l.url, l.label);
  if (o.task && o.since) {
    for (const e of db.prepare("SELECT title, url FROM events WHERE task = ? AND url IS NOT NULL AND at >= ? AND kind IN ('progress','evidence') ORDER BY id").all(o.task, o.since) as { title: string; url: string }[]) add(e.url);
  }
  for (const m of o.text.match(URL_RE) ?? []) add(m);
  return out;
}

/** Puts a result on the 等你 page. Returns its id. */
export function addResult(r: { task: string | null; session?: string | null; kind: 'reply' | 'done'; title: string; body: string; links?: ResultLink[]; chatId?: number | null }): number {
  const t = now();
  // Only the latest word waits: a session's earlier reply, and for a conclusion every reply of the task.
  if (r.kind === 'done' && r.task) db.prepare('UPDATE results SET read_at = ? WHERE task = ? AND read_at IS NULL').run(t, r.task);
  else if (r.session) db.prepare("UPDATE results SET read_at = ? WHERE session = ? AND kind = 'reply' AND read_at IS NULL").run(t, r.session);
  const id = Number(db.prepare('INSERT INTO results (task, session, kind, title, body, links, chat_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(r.task, r.session ?? null, r.kind, r.title.slice(0, 200), r.body.slice(0, 20_000), JSON.stringify(r.links ?? []), r.chatId ?? null, t).lastInsertRowid);
  changed('queue');
  return id;
}

/** A task's conclusion was just recorded: the reply that ends the same turn says it again and gets no card of its own. */
export const doneSince = (task: string, since: string) => !!db.prepare("SELECT 1 FROM results WHERE task = ? AND kind = 'done' AND created_at >= ?").get(task, since);

const toItem = (r: Row): QueueItem => {
  const links = JSON.parse(r.links) as ResultLink[];
  return {
    id: `result:${r.id}`, kind: 'answer', urgency: 3, task: r.task, title: r.title, body: r.body.length > SHOWN ? `${r.body.slice(0, SHOWN).trimEnd()}…` : r.body,
    source: 'LazyWhale', createdAt: r.created_at,
    meta: { ...(r.session ? { sessionId: r.session } : {}), result: r.id, done: r.kind === 'done', ...(links.length ? { links } : {}), ...(r.body.length > SHOWN ? { long: true } : {}) },
  };
};

/** The result cards that wait to be read, for the queue. The page gets the first lines; `fullResult` has the rest. */
export const resultQueue = (): QueueItem[] =>
  (db.prepare('SELECT * FROM results WHERE read_at IS NULL AND created_at > ? ORDER BY id').all(new Date(Date.now() - KEEP_MS).toISOString()) as Row[]).map(toItem);

export const isResult = (queueId: string) => /^result:\d+$/.test(queueId);
const idOf = (queueId: string) => Number(queueId.slice(7));
export function resultOf(queueId: string): { task: string | null; session: string | null; body: string } | null {
  const r = db.prepare('SELECT task, session, body FROM results WHERE id = ?').get(idOf(queueId)) as { task: string | null; session: string | null; body: string } | undefined;
  return r ?? null;
}
export const fullResult = (queueId: string) => resultOf(queueId)?.body ?? null;

const mark = (where: string, ...args: unknown[]) => {
  const n = db.prepare(`UPDATE results SET read_at = ? WHERE read_at IS NULL AND ${where}`).run(now(), ...args).changes;
  if (n) changed('queue');
  return n;
};
/** You read it (Seen), or carried on from it. */
export const seenResult = (queueId: string) => mark('id = ?', idOf(queueId)) > 0;
/** You are talking to this session yourself: what it said before is answered. */
export const seenForSession = (session: string) => mark("session = ? AND kind = 'reply'", session);
/** The task's sessions are torn down: its replies go, its conclusion stays to be read. */
export const seenRepliesOfTask = (task: string) => mark("task = ? AND kind = 'reply'", task);
/** You read the LazyWhale chat up to `at`: the results whose summary line is in that chat are read too. */
export function seenInChat(at: string): number {
  return mark('chat_id IS NOT NULL AND chat_id IN (SELECT id FROM dispatch WHERE at <= ?)', at);
}

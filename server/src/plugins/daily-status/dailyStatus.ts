import { schemaNow } from '../../core/oldNames.ts';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DAILY_OWNERS, DAILY_STATUS_SCHEMA, DAILY_STATUS_VERSION, priorityRank,
  type DailyArea, type DailyItem, type DailyLink, type DailyOwner, type DailySection, type DailyStatusDay, type DailyStatusIndexDay, type DailyStatusView,
} from '@ws/shared';
import { db } from '../../db.ts';
import { broadcast } from '../../bus.ts';
import { config, ME, ROLE } from '../../config.ts';
import { L } from '../../i18n.ts';
import { getSettings } from '../../settings.ts';
import { run } from '../../sh.ts';

/*
 * Daily status (the Work stats tab on the LazyWhale page), one local day (midnight to midnight) at a time, written from LazyWhale's
 * own records (task events, tasks opened and closed, what is open, cards and questions) by one tool-less Claude call,
 * so it says only what happened here.
 *
 * - Today is what is open now: one item per task that matters, by whose move it is (you, a Claude session, others).
 *   The timer rewrites it whole at most once an hour, in work hours only (signals.workHours), and only when something
 *   happened since: each write is a model call. Opening the tab brings it up to date when it is older than 10 minutes;
 *   Refresh does it at once.
 * - A finished day is what got done. It is written every morning at settings.dailyStatusAt (08:00, this Mac's time) for
 *   the day before, and replaces that day's "open" file. The very first one (yesterday) is written at once; a day missed
 *   while LazyWhale was off is written later, up to 7 days back, never before the first file. Any past day can be written
 *   from the calendar. A failed write is retried after 30 minutes.
 * - Each day is one file, dataDir/agents/daily-status/<YYYY-MM-DD>.json (mode 600), the shape in shared
 *   (DailyStatusDay, `schema` + `version`). The file is the record; nothing else holds it. A reader upgrades an older
 *   version and skips a newer one, which is never overwritten.
 * - Links are only URLs that appear in the records, and Jira keys that do (linked to config.signals.jiraSite); the
 *   chip's label is cut from the URL, never taken from the model. Tickets first, then Slack, then PRs, then the rest.
 * - Priority: each item's main ticket (its links, or its task's source) puts it in an area (config status.areas, by
 *   Jira project; Other last). Items are ordered by area, the project's place in it (PI before OPS), the ticket's
 *   Jira priority (one read per ticket, when status.jiraPriority; without Jira the rest of the order stands), then
 *   whose move it is.
 */

const H = 3600_000;
const DIR = () => join(config.dataDir, 'agents', 'daily-status');
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const FILE = /^(\d{4}-\d{2}-\d{2})\.json$/;
const CATCH_UP_DAYS = 7;
const RETRY_AFTER = 30 * 60_000;
const TODAY_FRESH = 10 * 60_000;
const TODAY_EVERY = 60 * 60_000;
const MAX_ITEMS = 60;
const MAX_LINKS = 16;
const KEY = /\b[A-Z][A-Z0-9]+-\d+\b/g;
const LINK_ORDER: DailyLink['kind'][] = ['ticket', 'slack', 'pr', 'doc', 'page', 'link'];

// ---------- local days ----------

const pad = (n: number) => String(n).padStart(2, '0');
/** The local date of a moment, YYYY-MM-DD. */
export const dayOf = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
/** Local midnight at the start of a date. */
export const startOf = (date: string) => { const [y, m, d] = date.split('-').map(Number) as [number, number, number]; return new Date(y, m - 1, d).getTime(); };
/** The date `n` days after (before, when negative). Calendar days, so a DST change does not shift it. */
export const addDays = (date: string, n: number) => { const [y, m, d] = date.split('-').map(Number) as [number, number, number]; return dayOf(new Date(y, m - 1, d + n).getTime()); };
const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'local';

// ---------- the files ----------

const fileOf = (date: string) => join(DIR(), `${date}.json`);

/** Brings a stored document to the current version; null when it is not one, or comes from a newer LazyWhale. */
export function upgrade(doc: unknown): DailyStatusDay | null {
  const d = doc as Partial<DailyStatusDay> | null;
  if (!d || typeof d !== 'object' || schemaNow(d.schema) !== DAILY_STATUS_SCHEMA || typeof d.version !== 'number') return null;
  if (d.version > DAILY_STATUS_VERSION) return null;
  // Version 1 is the current one. A later version adds a step here: if (d.version === 1) d = fromV1(d);
  if (typeof d.date !== 'string' || !DATE.test(d.date) || !Array.isArray(d.items)) return null;
  return d as DailyStatusDay;
}

const cache = new Map<string, { mtime: number; day: DailyStatusDay | null }>();
/** One day's file, or null (none, unreadable, or newer than this LazyWhale). */
export function readDay(date: string): DailyStatusDay | null {
  if (!DATE.test(date)) return null;
  const f = fileOf(date);
  let mtime: number;
  try { mtime = statSync(f).mtimeMs; } catch { return null; }
  const hit = cache.get(date);
  if (hit && hit.mtime === mtime) return hit.day;
  let day: DailyStatusDay | null = null;
  try { day = upgrade(JSON.parse(readFileSync(f, 'utf8'))); } catch { day = null; }
  cache.set(date, { mtime, day });
  return day;
}

/** Dates with a file, newest first. */
export function dates(): string[] {
  let names: string[] = [];
  try { names = readdirSync(DIR()); } catch { return []; }
  return names.map((n) => FILE.exec(n)?.[1]).filter((d): d is string => !!d).sort().reverse();
}

/** Writes a day's file whole (a temp file, then a rename), so a reader never sees half of one. */
export function saveDay(day: DailyStatusDay) {
  mkdirSync(DIR(), { recursive: true, mode: 0o700 });
  const tmp = join(DIR(), `.${day.date}.${process.pid}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(day, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, fileOf(day.date));
  cache.delete(day.date);
}

/** No file, or only the "open" one. A file this LazyWhale cannot read (a newer version) is never overwritten. */
function needsWriting(date: string): boolean {
  if (!existsSync(fileOf(date))) return true;
  const d = readDay(date);
  return !!d && !d.complete;
}
const newerFile = (date: string) => existsSync(fileOf(date)) && !readDay(date);

// ---------- the records ----------

export type Mode = 'done' | 'open';
const cut = (s: string | null | undefined, n: number) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/**
 * The records for the prompt, as compact lines; `count`: how many facts. 'done' (a finished day): what happened that
 * day, tasks opened and closed. 'open' (today): what is open now, whose move it is, the cards and questions waiting,
 * and what happened today for context.
 */
export function facts(from: number, to: number, mode: Mode): { text: string; count: number } {
  const f = new Date(from).toISOString();
  const t = new Date(to).toISOString();
  const events = db.prepare(`SELECT e.task, e.kind, e.title, e.text, e.url, e.at, t.title AS taskTitle FROM events e JOIN tasks t ON t.id = e.task
    WHERE e.at >= ? AND e.at < ? AND e.kind IN ('progress', 'state', 'action', 'answer', 'evidence', 'you') ORDER BY e.at`).all(f, t) as
    { task: string; kind: string; title: string; text: string | null; url: string | null; at: string; taskTitle: string }[];
  const byTask = new Map<string, string[]>();
  for (const e of events) {
    const list = byTask.get(e.task) ?? [];
    if (list.length >= 25) continue;
    const time = new Date(e.at).toLocaleString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
    list.push(`  - ${time} [${e.kind}] ${cut(e.title, 240)}${e.text && e.kind !== 'you' ? ` — ${cut(e.text, 300)}` : ''}${e.url ? ` (${e.url})` : ''}`);
    byTask.set(e.task, list);
  }
  const titles = new Map(events.map((e) => [e.task, e.taskTitle]));
  const happened = byTask.size ? `What happened${mode === 'open' ? ' today' : ''}, by task:\n${[...byTask].map(([id, lines]) => `- ${id} ${titles.get(id) ?? ''}\n${lines.join('\n')}`).join('\n')}` : '';
  const parts: string[] = [];
  let count = events.length;
  if (mode === 'done') {
    const opened = db.prepare('SELECT id, title, template FROM tasks WHERE created_at >= ? AND created_at < ? ORDER BY n').all(f, t) as { id: string; title: string; template: string }[];
    const closed = db.prepare("SELECT id, title, state, summary FROM tasks WHERE closed_at >= ? AND closed_at < ? AND state IN ('done', 'dropped', 'archived') ORDER BY n").all(f, t) as { id: string; title: string; state: string; summary: string | null }[];
    if (opened.length) parts.push(`Tasks opened:\n${opened.map((o) => `- ${o.id} ${o.title} (${o.template})`).join('\n')}`);
    if (closed.length) parts.push(`Tasks closed:\n${closed.map((c) => `- ${c.id} ${c.title}: ${c.state}${c.summary ? ` — ${cut(c.summary, 400)}` : ''}`).join('\n')}`);
    if (happened) parts.push(happened);
    count += opened.length + closed.length;
  } else {
    const open = openTasks();
    if (open.length) {
      parts.push(`Open now (state; latest progress; next step and whose; cards and questions waiting for ${ME}):\n${open.map((o) =>
        `- ${o.id} ${o.title}: ${o.state}${o.latest ? `; latest: ${cut(o.latest, 200)}` : ''}${o.next ? `; next: ${cut(o.next, 160)} (${o.owner ?? '?'})` : ''}${o.url ? ` (${o.url})` : ''}${o.waiting.length ? `; waiting for ${ME}: ${o.waiting.join(' | ')}` : ''}`).join('\n')}`);
    }
    if (happened) parts.push(happened);
    count += open.length;
  }
  return { text: parts.join('\n\n').slice(0, 60_000), count };
}

interface OpenTask { id: string; title: string; state: string; latest: string | null; next: string | null; owner: string | null; url: string | null; waiting: string[] }
function openTasks(): OpenTask[] {
  const rows = db.prepare("SELECT id, title, state, source_url FROM tasks WHERE state IN ('running', 'waiting', 'sleeping', 'ready', 'blocked') ORDER BY n").all() as { id: string; title: string; state: string; source_url: string | null }[];
  return rows.map((r) => {
    const latest = db.prepare("SELECT title FROM events WHERE task = ? AND kind IN ('progress', 'action', 'answer', 'evidence') ORDER BY at DESC, id DESC LIMIT 1").get(r.id) as { title: string } | undefined;
    const next = db.prepare('SELECT next, owner FROM events WHERE task = ? AND next IS NOT NULL ORDER BY at DESC, id DESC LIMIT 1').get(r.id) as { next: string; owner: string | null } | undefined;
    const cards = db.prepare("SELECT id, summary FROM actions WHERE task = ? AND state = 'pending' ORDER BY n").all(r.id) as { id: string; summary: string }[];
    const asks = db.prepare("SELECT question FROM asks WHERE task = ? AND status = 'open' ORDER BY created_at").all(r.id) as { question: string }[];
    return {
      id: r.id, title: r.title, state: r.state, latest: latest?.title ?? null, next: next?.next ?? null, owner: next?.owner ?? null, url: r.source_url,
      waiting: [...cards.map((c) => `card ${c.id}: ${cut(c.summary, 140)}`), ...asks.map((a) => `question: ${cut(a.question, 140)}`)],
    };
  });
}

/** Tasks with a card or a question waiting for you: their open item is yours, whatever the model says. */
const waitingOnYou = () => new Set([
  ...(db.prepare("SELECT DISTINCT task FROM actions WHERE state = 'pending' AND task IS NOT NULL").all() as { task: string }[]).map((r) => r.task),
  ...(db.prepare("SELECT DISTINCT task FROM asks WHERE status = 'open' AND task IS NOT NULL").all() as { task: string }[]).map((r) => r.task),
]);

// ---------- links ----------

/** A chip for a URL: its kind and a short label cut from the URL itself. */
export function linkOf(url: string): DailyLink {
  let u: URL;
  try { u = new URL(url); } catch { return { kind: 'link', label: url.slice(0, 40), url }; }
  const host = u.hostname.replace(/^www\./, '');
  const path = u.pathname.split('/').filter(Boolean);
  if (host === 'github.com' && path.length >= 4 && (path[2] === 'pull' || path[2] === 'issues')) {
    return { kind: path[2] === 'pull' ? 'pr' : 'link', label: `${config.status.repoAliases[path[1]!] ?? path[1]} #${path[3]}`, url };
  }
  if (host.endsWith('atlassian.net')) {
    const key = /\/browse\/([A-Z][A-Z0-9]+-\d+)/.exec(u.pathname)?.[1] ?? u.searchParams.get('selectedIssue');
    if (key) return { kind: 'ticket', label: key, url };
    if (path[0] === 'wiki') return { kind: 'doc', label: 'Confluence', url };
  }
  if (host.endsWith('slack.com')) return { kind: 'slack', label: 'Slack', url };
  if (host === 'docs.google.com') return { kind: 'doc', label: 'Google Doc', url };
  if (host === 'claude.ai' && path.includes('artifact')) return { kind: 'page', label: 'Page', url };
  return { kind: 'link', label: host, url };
}

const URLS = /https?:\/\/[^\s)<>\]"'`|]+/g;
const trimUrl = (s: string) => s.replace(/[.,;:!?]+$/, '');

/** What the model wrote, as Claude returned it. */
export interface RawItem { task: string; title: string; text: string; urls: string[]; owner?: string }
export interface RawDay { headline: string; items: RawItem[] }

/**
 * Checks the model's answer against the records: drops tasks that do not exist and URLs the records do not hold; adds a
 * ticket chip for a Jira key the item names when the records name it too. An open item of a task with a card or a
 * question waiting is yours.
 */
export function normalize(raw: RawDay, records: string, mode: Mode): { headline: string; items: DailyItem[] } {
  const known = new Set((records.match(URLS) ?? []).map(trimUrl));
  const taskIds = new Set((db.prepare('SELECT id FROM tasks').all() as { id: string }[]).map((r) => r.id));
  const whaleId = (k: string) => taskIds.has(k) || /^A-\d+$/.test(k) || !!db.prepare('SELECT 1 FROM actions WHERE id = ?').get(k);
  const keysInRecords = new Set(records.match(/\b[A-Z][A-Z0-9]+-\d+\b/g) ?? []);
  const yours = mode === 'open' ? waitingOnYou() : new Set<string>();
  const items: DailyItem[] = [];
  for (const r of (Array.isArray(raw?.items) ? raw.items : []).slice(0, MAX_ITEMS)) {
    const title = String(r?.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const text = String(r?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 700);
    if (!title && !text) continue;
    const task = typeof r.task === 'string' && taskIds.has(r.task.trim()) ? r.task.trim() : null;
    const links: DailyLink[] = [];
    const seen = new Set<string>();
    const add = (l: DailyLink) => { const k = `${l.kind}:${l.label}`; if (!seen.has(l.url) && !seen.has(k)) { seen.add(l.url); seen.add(k); links.push(l); } };
    for (const u of (Array.isArray(r.urls) ? r.urls : []).map((x) => trimUrl(String(x)))) if (known.has(u)) add(linkOf(u));
    for (const k of `${title} ${text}`.match(KEY) ?? []) {
      if (keysInRecords.has(k) && !whaleId(k)) add({ kind: 'ticket', label: k, url: `https://${config.signals.jiraSite}/browse/${k}` });
    }
    const ticket = links.find((l) => l.kind === 'ticket')?.label ?? sourceTicket(task);
    if (ticket && !links.some((l) => l.kind === 'ticket' && l.label === ticket)) links.unshift({ kind: 'ticket', label: ticket, url: `https://${config.signals.jiraSite}/browse/${ticket}` });
    links.sort((a, b) => LINK_ORDER.indexOf(a.kind) - LINK_ORDER.indexOf(b.kind));
    const item: DailyItem = { section: mode as DailySection, task, title, text, links: links.slice(0, MAX_LINKS), ticket: ticket ?? null, area: areaOf(ticket) };
    if (mode === 'open') item.owner = task && yours.has(task) ? 'you' : DAILY_OWNERS.includes(r.owner as DailyOwner) ? r.owner as DailyOwner : 'claude';
    items.push(item);
  }
  return { headline: String(raw?.headline ?? '').replace(/\s+/g, ' ').trim().slice(0, 300), items: ordered(items) };
}

// ---------- areas and priority ----------

/** The areas in priority order, then Other. */
export const areas = (): DailyArea[] => [...config.status.areas.map((a) => ({ id: a.id, label: a.label })), { id: 'other', label: L('其他', 'Other') }];
const projectOf = (ticket: string | null | undefined) => ticket?.split('-')[0] ?? '';
/** The area of a ticket's Jira project, or 'other'. */
export const areaOf = (ticket: string | null | undefined) => config.status.areas.find((a) => a.projects.includes(projectOf(ticket)))?.id ?? 'other';
/** A task's own ticket: what it was started from (jira:KEY, review:KEY). */
function sourceTicket(task: string | null): string | null {
  if (!task) return null;
  const r = db.prepare('SELECT source_key FROM tasks WHERE id = ?').get(task) as { source_key: string | null } | undefined;
  return /^(?:jira|review):([A-Z][A-Z0-9]+-\d+)$/.exec(r?.source_key ?? '')?.[1] ?? null;
}
/**
 * Sorts by area, the project's place in its area, the Jira priority, whose move (open items: yours first), and keeps
 * the model's order otherwise.
 */
export function ordered(items: DailyItem[]): DailyItem[] {
  const ids = areas().map((a) => a.id);
  const projectRank = (it: DailyItem) => { const a = config.status.areas.find((x) => x.id === it.area); const i = a ? a.projects.indexOf(projectOf(it.ticket)) : -1; return i < 0 ? 99 : i; };
  const pri = (it: DailyItem) => priorityRank(it.priority);
  const owner = (it: DailyItem) => (it.owner ? DAILY_OWNERS.indexOf(it.owner) : 0);
  return items.map((it, i) => ({ it, i })).sort((a, b) => {
    const area = (x: DailyItem) => { const i = ids.indexOf(x.area ?? 'other'); return i < 0 ? ids.length : i; };
    return area(a.it) - area(b.it) || projectRank(a.it) - projectRank(b.it) || pri(a.it) - pri(b.it) || owner(a.it) - owner(b.it) || a.i - b.i;
  }).map((x) => x.it);
}

/** Reads Jira priorities for the items' tickets; a stand-in in a test. */
export type PriorityLookup = (keys: string[]) => Promise<Map<string, { name: string; rank: number }>>;
let lookup: PriorityLookup = async (keys) => (await import('../../signals/jira.ts')).priorities(keys);
export const _setLookup = (f: PriorityLookup) => { lookup = f; };

/** Adds each ticket's Jira priority and re-sorts; without Jira (off, no token, slow) the order by area stands. */
export async function prioritize(items: DailyItem[]): Promise<DailyItem[]> {
  const keys = [...new Set(items.map((i) => i.ticket).filter((k): k is string => !!k))];
  if (!config.status.jiraPriority || !keys.length) return items;
  try {
    const found = await Promise.race([lookup(keys), new Promise<never>((_, no) => setTimeout(() => no(new Error('timeout')), 30_000))]);
    for (const it of items) it.priority = (it.ticket && found.get(it.ticket)?.name) || null;
  } catch (e) {
    console.error('daily status: Jira priorities', (e as Error).message);
  }
  return ordered(items);
}

// ---------- writing ----------

/** Writes the day's items from the records; a stand-in in a test. */
export type Writer = (prompt: string, mode: Mode, llm?: 'user' | 'background') => Promise<RawDay>;

const item = (owner: boolean) => ({
  type: 'object', additionalProperties: false, required: [...(owner ? ['owner'] : []), 'task', 'title', 'text', 'urls'],
  properties: {
    ...(owner ? { owner: { type: 'string', enum: [...DAILY_OWNERS] } } : {}),
    task: { type: 'string' }, title: { type: 'string' }, text: { type: 'string' }, urls: { type: 'array', items: { type: 'string' } },
  },
});
const schemaOf = (mode: Mode) => ({ type: 'object', additionalProperties: false, required: ['headline', 'items'], properties: { headline: { type: 'string' }, items: { type: 'array', items: item(mode === 'open') } } });

const claudeWriter: Writer = async (prompt, mode, llm) => {
  const r = await run(config.claude, ['-p', '--model', config.dispatchModel, '--output-format', 'json', '--tools', '', '--strict-mcp-config',
    '--no-session-persistence', '--json-schema', JSON.stringify(schemaOf(mode)), prompt], { cwd: config.dataDir, timeoutMs: 5 * 60_000, input: '', llm });
  const out = JSON.parse(r.stdout) as { structured_output?: RawDay; is_error?: boolean; result?: string };
  if (out.is_error || !out.structured_output || !Array.isArray(out.structured_output.items)) throw new Error(String(out.result ?? r.stderr).slice(0, 200));
  return out.structured_output;
};

function prompt(date: string, mode: Mode, records: string): string {
  const label = new Date(startOf(date)).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const lang = L('用简体中文写，技术名词、任务号、ticket 和 PR 号保留英文。', 'Write in English.');
  const rules = `Each item: task = the LazyWhale task id it belongs to ("M-12"), or "" when none; title = what it is about, at most 10 words, no task id; text = one or two short plain sentences (keep ticket keys and PR numbers); urls = the URLs from the records that belong to this item, copied exactly. One item per task; most important first.

Rules: it is ${ME}'s own status, so write in the first person as ${ME} ("I approved…", "waiting on me"; 我 in Chinese) and never name ${ME}; "you" in the records means ${ME}. Name others and Claude sessions as usual. Only facts in the records, no guesses and no praise. Leave out routine noise (resources, sleep and wake, LazyWhale's own bookkeeping). Never make up a URL.`;
  const what = mode === 'done'
    ? `Write what ${ME} got done on ${label} (this Mac's local time; the day is over), from the records of LazyWhale, the cockpit that runs ${ME}'s (${ROLE}) Claude Code tasks. ${lang}

Return:
- headline: one plain sentence, the day in short (the one or two things that mattered most).
- items: what got done that day, one per task: finished or delivered work, PRs reviewed or approved, comments and messages sent, pushes, tickets moved, reports and docs published, decisions made, a step completed. Nothing that is still to do.

${rules} If nothing got done, return an empty items list and say so in the headline.`
    : `Write where ${ME}'s work stands right now (${label}, this Mac's local time), from the records of LazyWhale, the cockpit that runs ${ME}'s (${ROLE}) Claude Code tasks. ${lang}

Return:
- headline: one plain sentence: what needs me most right now, and how much is moving.
- items: one per open task that matters, with owner = whose move it is now: "you" (${ME} must decide, answer, review or act; a card or question is waiting), "claude" (a Claude session is working on it), "others" (it waits on someone else: a reviewer, a reply, a land, a follow-up date). The text says where it stands and the next step.

${rules} If nothing is open, return an empty items list and say so in the headline.`;
  return `${what}

Records:
${records || '(none)'}`;
}

let writing: string | null = null;
const failedAt = new Map<string, number>();

/**
 * Writes one day and stores it: a finished day (`at` after its end) is what got done; today is what is open. Returns
 * it, or null when one is already being written.
 */
export async function writeDay(date: string, by: DailyStatusDay['by'], writer: Writer = claudeWriter, at = Date.now()): Promise<DailyStatusDay | null> {
  if (writing) return null;
  if (!DATE.test(date)) throw new Error(`not a date: ${date}`);
  const from = startOf(date);
  const end = startOf(addDays(date, 1));
  const complete = at >= end;
  const mode: Mode = complete ? 'done' : 'open';
  const to = Math.min(end, at);
  writing = date;
  broadcast({ type: 'daily-status' });
  try {
    const f = facts(from, to, mode);
    let headline = complete ? L('这一天没有记录。', 'Nothing was recorded on this day.') : L('目前没有进行中的事项。', 'Nothing is open right now.');
    let items: DailyItem[] = [];
    if (f.count) ({ headline, items } = normalize(await writer(prompt(date, mode, f.text), mode, by === 'you' ? 'user' : 'background'), f.text, mode));
    items = await prioritize(items);
    const day: DailyStatusDay = {
      schema: DAILY_STATUS_SCHEMA, version: DAILY_STATUS_VERSION, date, tz: tz(), from: new Date(from).toISOString(), to: new Date(to).toISOString(),
      complete, by, generatedAt: new Date(at).toISOString(), model: f.count ? config.dispatchModel : null, records: f.count, headline, items,
    };
    saveDay(day);
    failedAt.delete(date);
    if (by === 'schedule' && complete && items.length && date === addDays(dayOf(at), -1)) {
      void import('../../notify.ts').then((n) => n.desktopNotify({ title: 'LazyWhale', subtitle: L('昨天完成', 'Done yesterday'), body: headline, tag: 'lazywhale-daily-status', link: { page: 'inbox', tab: 'status' } })).catch(() => undefined);
    }
    return day;
  } catch (e) {
    failedAt.set(date, at);
    throw e;
  } finally {
    writing = null;
    broadcast({ type: 'daily-status' });
  }
}

/** What is due now: the first one (yesterday, at once), yesterday's at the set hour, or a missed day; else null. */
export function due(at = Date.now()): { date: string; by: DailyStatusDay['by'] } | null {
  const s = getSettings();
  if (!s.dailyStatus) return null;
  const today = dayOf(at);
  const yesterday = addDays(today, -1);
  const have = dates().filter((d) => d < today);
  const retryOk = (d: string) => at - (failedAt.get(d) ?? 0) >= RETRY_AFTER;
  if (!have.length) return needsWriting(yesterday) && retryOk(yesterday) ? { date: yesterday, by: 'first' } : null;
  const first = have[have.length - 1]!;
  const wanted = (d: string) => needsWriting(d) && retryOk(d);
  if (at >= startOf(today) + s.dailyStatusAt * H && wanted(yesterday)) return { date: yesterday, by: 'schedule' };
  for (let i = 2; i <= CATCH_UP_DAYS; i++) {
    const d = addDays(today, -i);
    if (d < first) break;
    if (wanted(d)) return { date: d, by: 'schedule' };
  }
  return null;
}

/** The minute loop: a finished day that is due, else today when it is out of date. */
export async function tick(writer: Writer = claudeWriter, at = Date.now()): Promise<DailyStatusDay | null> {
  const d = due(at);
  if (d) return writeDay(d.date, d.by, writer, at);
  return todayDue(at) ? writeDay(dayOf(at), 'schedule', writer, at) : null;
}

// ---------- today stays current ----------

/** Something new since `since`: an event, a card or a question. The database is the truth; notices only hurry it. */
function changedSince(since: string): boolean {
  const n = (sql: string) => (db.prepare(sql).get(since) as { n: number }).n;
  return n("SELECT COUNT(*) AS n FROM events WHERE at > ? AND kind IN ('progress', 'state', 'action', 'answer', 'evidence', 'you')") > 0
    || n('SELECT COUNT(*) AS n FROM actions WHERE created_at > ?') > 0
    || n('SELECT COUNT(*) AS n FROM asks WHERE created_at > ?') > 0;
}

/** Work hours on this Mac's clock (signals.workHours): the only time the timer writes today's file. */
function workHours(at: number): boolean {
  const d = new Date(at), wh = config.signals.workHours, h = d.getHours() + d.getMinutes() / 60;
  return wh.days.includes(d.getDay()) && h >= wh.from && h < wh.to;
}

/**
 * The timer: today, when the daily status is on, it is work hours, the file is missing or an hour old, and something
 * happened since it was written. Each write is a model call, so the timer is slow on purpose: at night and at the
 * weekend it writes nothing, and with nothing new it writes nothing. (It used to write every 30 minutes, or 10 after a
 * card, around the clock: 4 to 7 calls an hour, the largest share of LazyWhale's background tokens, 11-22.) Opening the
 * Work stats tab still brings today up to date at once (todayStale, refreshToday).
 */
export function todayDue(at = Date.now()): boolean {
  if (!getSettings().dailyStatus || !workHours(at)) return false;
  const today = dayOf(at);
  if (newerFile(today) || at - (failedAt.get(today) ?? 0) < RETRY_AFTER) return false;
  const d = readDay(today);
  if (!d) return true;
  return at - Date.parse(d.generatedAt) >= TODAY_EVERY && changedSince(d.generatedAt);
}

/** For the tab: today's file is missing, or older than 10 minutes with something new since. */
export function todayStale(at = Date.now()): boolean {
  const today = dayOf(at);
  if (newerFile(today)) return false;
  const d = readDay(today);
  if (!d) return true;
  return at - Date.parse(d.generatedAt) >= TODAY_FRESH && changedSince(d.generatedAt);
}

/** Opening the Work stats tab: refreshes today when it is out of date (`force`: Refresh). Returns whether it started. */
export function refreshToday(force = false, writer: Writer = claudeWriter, at = Date.now()): boolean {
  if (writing || !(force ? !newerFile(dayOf(at)) : todayStale(at))) return false;
  void writeDay(dayOf(at), force ? 'you' : 'schedule', writer, at).catch((e) => console.error('daily status: today', (e as Error).message));
  return true;
}

/** On request (the calendar, Write again): any past day, or today. */
export function writeOnRequest(date: string, writer: Writer = claudeWriter, at = Date.now()): Promise<DailyStatusDay | null> {
  if (!DATE.test(date) || date > dayOf(at)) throw new Error(L('只能撰写今天或以前的状态', 'Only today or a day before it'));
  if (newerFile(date)) throw new Error(L('这一天的文件由新版 LazyWhale 撰写，不会覆盖', 'That day was written by a newer LazyWhale; it is not overwritten'));
  return writeDay(date, 'you', writer, at);
}

export const isWriting = () => writing;

/** A page of days, newest first, before `before` (exclusive; none = from the newest). */
export function view(before?: string, limit = 7, at = Date.now()): DailyStatusView {
  const s = getSettings();
  const all = dates().filter((d) => !before || d < before);
  const days: DailyStatusDay[] = [];
  let i = 0;
  for (; i < all.length && days.length < limit; i++) { const d = readDay(all[i]!); if (d) days.push(d); }
  return { enabled: s.dailyStatus, hour: s.dailyStatusAt, writing, today: dayOf(at), days, next: i < all.length ? days[days.length - 1]?.date ?? null : null, areas: areas() };
}

/** Every day with a file, for the calendar: the counts and headline, not the items. */
export function index(): DailyStatusIndexDay[] {
  const out: DailyStatusIndexDay[] = [];
  for (const date of dates()) {
    const d = readDay(date);
    if (!d) continue;
    out.push({ date, complete: d.complete, records: d.records, headline: d.headline, done: d.items.filter((i) => i.section === 'done').length, open: d.items.filter((i) => i.section === 'open').length });
  }
  return out;
}

/** For a test: forget failures and the read cache. */
export const _reset = () => { failedAt.clear(); cache.clear(); writing = null; };
export const dir = DIR;

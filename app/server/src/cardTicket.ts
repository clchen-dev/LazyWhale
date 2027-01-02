import type { CardTicket } from '@ws/shared';
import { changed } from './bus.ts';
import { config } from './config.ts';
import { db, kv } from './db.ts';

/*
 * The ticket a card is about, for the line under its header: key and title as a link, the assignee and the status.
 *
 * Which ticket: only one that is certain. In two weeks of real cards (1825), 29% named their ticket themselves (a Jira
 * call's key, a branch like REL.…External.BUG-2006), another 45% belonged to a task about exactly one ticket, and
 * 20% belonged to a task that mentions several (an on-call thread, a comparison): for those the task says nothing, and
 * the card's own PR does (its title starts with the key). So, in this order: the review digest's ticket, the one key
 * in the action itself, the one key in its PR's title, the one key in what the task is about (title, goal, source).
 * More than one at a step is no answer: a wrong ticket on a card is worse than none.
 *
 * The facts are read from Jira in the background, with the API token only (never a model run for a card's
 * decoration), and kept: a card waiting gets them again after 10 minutes, a settled one keeps what it had.
 */

const KEY = /\b([A-Z][A-Z0-9]{1,9}-\d{2,7})\b/g;
/** Look like ticket keys but are not: LazyWhale's own ids, encodings, hashes. */
const NOT_TICKET = /^(M|A|UTF|SHA|ISO|RFC|HTTP|TLS|AES|MD|P|L)-/;
const TTL_MS = 10 * 60_000;
const STORE = 'cardTicket.facts';

type Facts = Omit<CardTicket, 'key' | 'url'> & { at: number };

const keysIn = (...texts: (string | null | undefined)[]): string[] => {
  const out: string[] = [];
  for (const t of texts) for (const m of (t ?? '').matchAll(KEY)) if (!NOT_TICKET.test(m[1]!) && !out.includes(m[1]!)) out.push(m[1]!);
  return out;
};
const only = (k: string[]) => (k.length === 1 ? k[0]! : null);

/** The one ticket a task is about, by its own words (title, goal, source link, a jira: key it owns). */
export function keyOfTask(task: string | null): string | null {
  if (!task) return null;
  const t = db.prepare('SELECT title, goal, source_key, source_url FROM tasks WHERE id = ?').get(task) as { title: string; goal: string; source_key: string | null; source_url: string | null } | undefined;
  if (!t) return null;
  const owned = (db.prepare("SELECT key FROM task_keys WHERE task = ? AND kind = 'jira'").all(task) as { key: string }[]).map((k) => k.key);
  // The title alone when it names one: a goal often quotes other tickets for comparison.
  return only(keysIn(t.title, t.source_key, t.source_url, ...owned)) ?? only(keysIn(t.title)) ?? only(keysIn(t.title, t.goal, t.source_key, t.source_url, ...owned));
}

/** The one ticket an action is about (see the head of this file). `pr` is "owner/repo#n". */
export function keyOfAction(a: { task: string | null; target: string | null; summary: string; command: string | null; pr: string | null }, digestTicket?: string | null): string | null {
  if (digestTicket) return digestTicket;
  const own = only(keysIn(a.target)) ?? only(keysIn(a.target, a.summary, a.command));
  if (own) return own;
  if (a.pr && a.task) {
    const prs = kv.get<{ prs?: { repo: string; n: string; title: string }[] }>(`links.${a.task}`)?.prs ?? [];
    const title = prs.find((p) => `${p.repo}#${p.n}` === a.pr)?.title;
    const k = title ? only(keysIn(title)) : null;
    if (k) return k;
  }
  return keyOfTask(a.task);
}

// ---------- the facts ----------

/** Stand-in point for tests. */
export const net = {
  facts: async (keys: string[]): Promise<Map<string, Omit<Facts, 'at'> | null>> => {
    const jira = await import('./signals/jira.ts');
    if (await jira.via() !== 'api') return new Map();
    const got = await jira.ticketFacts(keys, { llm: 'background' });
    return new Map([...got].map(([k, f]) => [k, f ? { title: f.summary, status: f.status, statusCategory: f.statusCategory, assignee: f.assignee } : null]));
  },
};

let mem: Record<string, Facts> | null = null;
const store = () => (mem ??= kv.get<Record<string, Facts>>(STORE) ?? {});
const wanted = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;
let running = false;

async function fetchWanted() {
  timer = null;
  if (running) { timer = setTimeout(() => void fetchWanted(), 3000); return; }
  running = true;
  const keys = [...wanted].slice(0, 40);
  for (const k of keys) wanted.delete(k);
  try {
    const got = await net.facts(keys);
    const s = store();
    let any = false;
    for (const k of keys) {
      const f = got.get(k);
      // Not found or not readable: remembered as such, so it is not asked again every minute.
      const next: Facts = f ? { ...f, at: Date.now() } : { title: s[k]?.title ?? null, status: s[k]?.status ?? null, statusCategory: s[k]?.statusCategory ?? null, assignee: s[k]?.assignee ?? null, at: Date.now() };
      if (JSON.stringify({ ...next, at: 0 }) !== JSON.stringify({ ...(s[k] ?? {}), at: 0 })) any = true;
      s[k] = next;
    }
    // Keep the store small: the newest 400.
    const all = Object.entries(s);
    if (all.length > 400) mem = Object.fromEntries(all.sort((a, b) => b[1].at - a[1].at).slice(0, 400));
    kv.set(STORE, store());
    if (any) { changed('actions'); changed('queue'); }
  } catch { /* Jira is away: the cards keep what they had */ } finally {
    running = false;
    if (wanted.size && !timer) timer = setTimeout(() => void fetchWanted(), 3000);
  }
}

/**
 * The ticket as a card shows it: what is kept, at once. `live` (a card still waiting) asks for a fresh read when what
 * is kept is older than 10 minutes; anything else asks only when nothing is kept. The page is told when it arrives.
 */
export function cardTicket(key: string | null, live: boolean): CardTicket | null {
  if (!key || !config.signals.jiraSite) return null;
  const f = store()[key];
  if (!f || (live && Date.now() - f.at > TTL_MS)) {
    wanted.add(key);
    timer ??= setTimeout(() => void fetchWanted(), 1500);
  }
  return { key, url: `https://${config.signals.jiraSite}/browse/${key}`, title: f?.title ?? null, status: f?.status ?? null, statusCategory: f?.statusCategory ?? null, assignee: f?.assignee ?? null };
}

import { PR_CLASSES } from './core/actions.ts';
import type { TaskLinks, TicketInfo, PrInfo } from '@ws/shared';
import { config } from './config.ts';
import { db, kv, now } from './db.ts';
import { run } from './sh.ts';
import { prOf } from './freshness.ts';

/*
 * The tickets and PRs a task is about, for its 概况 tab: Jira title, status, priority and assignee; PR title, state,
 * branch, author and review state. Found in the task's title, goal and source link, its actions (gh commands name a
 * PR as a number plus -R owner/repo, and what a write printed: a new PR's link), its timeline, and the PR titles
 * themselves ("[PID-192] …"). Read live from Jira and GitHub and kept 2 minutes per task; the page asks again every
 * 2 minutes while it shows them.
 */

const TTL_MS = 2 * 60_000;
const MAX_TICKETS = 8;
const MAX_PRS = 20;
const KEY = /\b([A-Z][A-Z0-9]{1,9}-\d{2,7})\b/g;
const PR_URL = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g;
/** Look like ticket keys but are not: LazyWhale task ids, encodings, hashes. */
const NOT_TICKET = /^(M|UTF|SHA|ISO|RFC|HTTP|TLS|AES|MD|P)-/;

const key = (task: string) => `links.${task}`;
/** The classes whose action names one PR by its number (a new PR's names its base branch instead, so it is read from what it printed). */
const LINK_CLASSES: string[] = PR_CLASSES.filter((c) => c !== 'code.open');

function sources(task: string): { primary: string; rest: string } {
  const t = db.prepare('SELECT title, goal, summary, source_url FROM tasks WHERE id = ?').get(task) as { title: string; goal: string; summary: string | null; source_url: string | null } | undefined;
  const ev = (db.prepare('SELECT title, text, url FROM events WHERE task = ? ORDER BY id DESC LIMIT 300').all(task) as { title: string; text: string | null; url: string | null }[])
    .map((e) => `${e.title} ${e.text ?? ''} ${e.url ?? ''}`).join('\n');
  const acts = (db.prepare('SELECT target, summary, command FROM actions WHERE task = ?').all(task) as { target: string | null; summary: string; command: string | null }[])
    .map((a) => `${a.target ?? ''} ${a.summary} ${a.command ?? ''}`).join('\n');
  return { primary: `${t?.title ?? ''}\n${t?.goal ?? ''}\n${t?.source_url ?? ''}\n${t?.summary ?? ''}`, rest: `${acts}\n${ev}` };
}

function findPrs(task: string, text: string): { repo: string; n: string }[] {
  const out = new Map<string, { repo: string; n: string }>();
  for (const m of text.matchAll(PR_URL)) out.set(`${m[1]}#${m[2]}`, { repo: m[1], n: m[2] });
  for (const a of db.prepare("SELECT class, target, command, task, result FROM actions WHERE task = ? AND class LIKE 'code.%'").all(task) as { class: string; target: string | null; command: string | null; task: string | null; result: string | null }[]) {
    // What a write printed names the PR it made or touched. A new PR is found only here: its action's target is the
    // base branch, which prOf would misread as a number.
    for (const m of (a.result ?? '').matchAll(PR_URL)) out.set(`${m[1]}#${m[2]}`, { repo: m[1], n: m[2] });
    if (!LINK_CLASSES.includes(a.class)) continue;
    const pr = prOf(a);
    if (pr) out.set(`${pr.repo}#${pr.n}`, pr);
  }
  return [...out.values()].slice(0, MAX_PRS);
}

/** The PRs a task names (repository and number), in the order found; no GitHub call. */
export function prRefs(task: string): { repo: string; n: string }[] {
  const s = sources(task);
  return findPrs(task, `${s.primary}\n${s.rest}`);
}

function findKeys(...texts: string[]): string[] {
  const out: string[] = [];
  for (const t of texts) for (const m of t.matchAll(KEY)) if (!NOT_TICKET.test(m[1]) && !out.includes(m[1])) out.push(m[1]);
  return out;
}

async function pr(repo: string, n: string): Promise<PrInfo | null> {
  const r = await run('gh', ['pr', 'view', n, '-R', repo, '--json', 'title,state,isDraft,baseRefName,author,reviewDecision,reviews,url,additions,deletions,mergedAt'], { timeoutMs: 30_000 });
  if (r.code !== 0) return null;
  const j = JSON.parse(r.stdout) as { title: string; state: string; isDraft: boolean; baseRefName: string; author: { login: string }; reviewDecision: string; reviews: { author: { login: string }; state: string }[]; url: string; additions: number; deletions: number; mergedAt: string | null };
  const mine = j.reviews.filter((x) => x.author.login === config.me.githubLogin && x.state !== 'COMMENTED').at(-1)?.state
    ?? (j.reviews.some((x) => x.author.login === config.me.githubLogin) ? 'COMMENTED' : null);
  return {
    repo, n, title: j.title, url: j.url, base: j.baseRefName, author: j.author.login,
    state: j.state === 'OPEN' && j.isDraft ? 'DRAFT' : j.state as PrInfo['state'],
    reviewDecision: j.reviewDecision || null, myReview: mine, additions: j.additions, deletions: j.deletions,
  };
}

async function ticket(k: string): Promise<TicketInfo | null> {
  try {
    // The token or Claude Code's Atlassian connector, whichever is set up (signals/jira.ts).
    const { ticketFacts } = await import('./signals/jira.ts');
    const f = (await ticketFacts([k], { llm: 'user' })).get(k);
    if (!f) return null;
    return {
      key: f.key, title: f.summary, url: `https://${config.signals.jiraSite}/browse/${f.key}`,
      status: f.status ?? '?', statusCategory: f.statusCategory, priority: f.priority, assignee: f.assignee, type: f.type,
    };
  } catch { return null; }
}

const busy = new Map<string, Promise<TaskLinks>>();

export async function taskLinks(task: string, fresh = false): Promise<TaskLinks> {
  const cached = kv.get<TaskLinks>(key(task));
  if (cached && !fresh && Date.now() - Date.parse(cached.at) < TTL_MS) return cached;
  if (busy.has(task)) return busy.get(task)!;
  const p = (async () => {
    const s = sources(task);
    const prs = (await Promise.all(prRefs(task).map((x) => pr(x.repo, x.n).catch(() => null)))).filter((x): x is PrInfo => !!x)
      .sort((a, b) => a.repo.localeCompare(b.repo) || a.base.localeCompare(b.base) || Number(a.n) - Number(b.n));
    // The tickets named by the task itself and by its PR titles. Only when there are none do the timeline's mentions
    // count: a session that compares with other tickets names them in passing.
    const own = findKeys(s.primary, prs.map((x) => x.title).join(' '));
    const keys = (own.length ? own : findKeys(s.rest)).slice(0, MAX_TICKETS + 4);
    const tickets = (await Promise.all(keys.map((k) => ticket(k)))).filter((x): x is TicketInfo => !!x).slice(0, MAX_TICKETS);
    const out: TaskLinks = { at: now(), tickets, prs };
    kv.set(key(task), out);
    return out;
  })().finally(() => busy.delete(task));
  busy.set(task, p);
  return p;
}

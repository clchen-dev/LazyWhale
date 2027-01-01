import { PR_CLASSES, sqlList } from './core/actions.ts';
import { isPrClose } from './core/actionWhat.ts';

/** A comment, review or approval on one PR: what a digest groups (opening or editing a PR is not a verdict). */
const VERDICT_CLASSES = ['code.comment', 'code.review', 'code.approve'];
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { DigestPr, ReviewDigest } from '@ws/shared';
import { config, ME, ROLE } from './config.ts';
import { db, kv, now } from './db.ts';
import { changed } from './bus.ts';
import { run } from './sh.ts';
import { prOf } from './freshness.ts';
import { L, lang } from './i18n.ts';

const tongue = () => (lang() === 'zh' ? 'Chinese' : 'English');

/*
 * One summary card for a review task that holds two or more PR actions (approve / review / comment), across repos and
 * release branches: what the ticket is about, what the code changes, the review's overall conclusion, every PR with
 * its repo, base branch and verdict, and a recommendation. The PR facts (repo, branch, title) come from GitHub and the
 * verdict from the command itself; only the prose comes from one tool-less Sonnet call. Kept in kv per task and
 * rebuilt when a new PR action joins the task.
 */

const MIN = 2;
const key = (task: string) => `digest.${task}`;
export const digestOf = (task: string): ReviewDigest | null => kv.get<ReviewDigest>(key(task)) ?? null;

interface Row { id: string; task: string | null; class: string; target: string | null; summary: string; payload: string; command: string | null; why: string | null }

// Closing a PR shares the comment class but is no review of it: it stays a card of its own.
const pendingPrActions = (task: string) =>
  (db.prepare(`SELECT id, task, class, target, summary, payload, command, why FROM actions WHERE task = ? AND state = 'pending' AND class IN (${sqlList(VERDICT_CLASSES)}) ORDER BY n`).all(task) as Row[]).filter((a) => !isPrClose(a));

/** What the review says, from the action itself: an approve, a request for changes, or a comment. */
export function verdictOf(a: { class: string; command: string | null }): DigestPr['verdict'] {
  const c = a.command ?? '';
  if (a.class === 'code.approve' || /\s(--approve|-a)\b/.test(c)) return 'approve';
  if (/\s(--request-changes|-r)\b/.test(c) || /request.?changes/i.test(a.class)) return 'request_changes';
  return 'comment';
}

async function prFacts(repo: string, n: string): Promise<{ title: string; base: string; url: string; additions: number; deletions: number } | null> {
  const r = await run('gh', ['pr', 'view', n, '-R', repo, '--json', 'title,baseRefName,url,additions,deletions'], { timeoutMs: 30_000 });
  if (r.code !== 0) return null;
  const j = JSON.parse(r.stdout) as { title: string; baseRefName: string; url: string; additions: number; deletions: number };
  return { title: j.title, base: j.baseRefName, url: j.url, additions: j.additions, deletions: j.deletions };
}

/** Jira summary and description as plain text, if the task names a ticket. */
async function ticketText(k: string): Promise<string> {
  try {
    const { ticketFacts } = await import('./signals/jira.ts');
    const f = (await ticketFacts([k], { text: true })).get(k);
    return f ? `${f.summary}\n${f.text ?? ''}` : '';
  } catch { return ''; }
}

const schema = () => ({
  type: 'object',
  properties: {
    problem: { type: 'string', description: `${tongue()}, 1-2 short sentences: what is wrong or wanted in the ticket, in terms a manager understands (symptom, who is affected).` },
    change: { type: 'array', items: { type: 'string' }, maxItems: 4, description: `${tongue()}, 1-4 short bullets: what the code change does. Keep class / method / config names in English.` },
    verdict: { type: 'string', description: `${tongue()}, 1-2 sentences: the overall review conclusion across all PRs (approve or not, and the main reason; blocking findings if any; test / coverage result if stated).` },
    prs: { type: 'array', items: { type: 'object', properties: { actionId: { type: 'string' }, note: { type: 'string', description: `${L('Chinese, under 30 characters', 'English, under 60 characters')}: what is particular about this PR (e.g. ${L('"与 #3175 改动相同", "只改测试", "缺少 X"', '"same patch as #3175", "tests only", "X is missing"')}). Empty if nothing.` } }, required: ['actionId', 'note'] } },
    recommend: { type: 'string', enum: ['approve', 'edit', 'reject'], description: 'approve = send all as drafted; edit = fix the drafted reviews first; reject = do not send.' },
    reason: { type: 'string', description: `${tongue()}, one or two sentences: why, and what (if anything) to check before clicking.` },
  },
  required: ['problem', 'change', 'verdict', 'prs', 'recommend', 'reason'],
});

const building = new Set<string>();
const timers = new Map<string, NodeJS.Timeout>();

/** Rebuilds a task's digest soon (actions of one review arrive seconds apart). */
export function scheduleDigest(task: string, ms = 15_000) {
  clearTimeout(timers.get(task));
  timers.set(task, setTimeout(() => { timers.delete(task); void buildDigest(task); }, ms));
}

export async function buildDigest(task: string) {
  if (building.has(task)) return scheduleDigest(task);
  const acts = pendingPrActions(task);
  if (acts.length < MIN) return;
  const old = digestOf(task);
  if (old && acts.every((a) => old.actionIds.includes(a.id))) return;
  building.add(task);
  try {
    const t = db.prepare('SELECT title, goal FROM tasks WHERE id = ?').get(task) as { title: string; goal: string } | undefined;
    const prs: DigestPr[] = [];
    for (const a of acts) {
      const pr = prOf({ target: a.target, command: a.command, task: a.task });
      const f = pr ? await prFacts(pr.repo, pr.n).catch(() => null) : null;
      prs.push({ actionId: a.id, repo: pr?.repo ?? '?', n: pr?.n ?? a.target ?? '?', title: f?.title ?? a.summary, base: f?.base ?? '?', url: f?.url ?? null, additions: f?.additions ?? null, deletions: f?.deletions ?? null, verdict: verdictOf(a), note: '' });
    }
    prs.sort((a, b) => a.repo.localeCompare(b.repo) || a.base.localeCompare(b.base));
    const KEY = /\b[A-Z][A-Z0-9]+-\d+\b/;
    const ticket = KEY.exec(prs.map((p) => p.title).join(' '))?.[0] ?? KEY.exec(`${t?.title ?? ''} ${t?.goal ?? ''}`)?.[0] ?? null;
    const jira = ticket ? await ticketText(ticket) : '';
    const prompt = `${ME} (${ROLE}) has to decide on a set of code-review actions an AI review session drafted for one ticket, across several PRs (repos and release branches). Write a summary card so they can decide in under a minute without reading each review. ${lang() === 'zh' ? 'Plain Chinese with Chinese punctuation' : 'Plain English'}, short and concrete, no filler; keep code identifiers, PR numbers, branch names and ticket keys as they are.

Task: ${task} ${t?.title ?? ''}
Task goal: ${(t?.goal ?? '').slice(0, 2000)}
${ticket ? `Ticket ${ticket}:\n${jira || '(could not read Jira)'}\n` : ''}
The PR actions (each one would be posted under ${ME}'s name):
${prs.map((p) => { const a = acts.find((x) => x.id === p.actionId)!; return `--- ${p.actionId}: ${p.repo}#${p.n} into ${p.base} — ${p.title} (+${p.additions ?? '?'}/-${p.deletions ?? '?'}), action: ${p.verdict}
Session's reason: ${a.why ?? '-'}
Review text that would be posted:
<<<
${a.payload.slice(0, 5000)}
>>>`; }).join('\n')}

Field rules: "problem" is the bug or need from the ticket (what goes wrong, for whom), not the review request. "change" is what the code does, not review status. Review findings, gaps and test results go in "verdict" and "reason".`;
    const cwd = join(config.dataDir, 'dispatch');
    mkdirSync(cwd, { recursive: true });
    const r = await run(config.claude, ['-p', '--model', config.dispatchModel, '--output-format', 'json', '--tools', '', '--strict-mcp-config',
      '--no-session-persistence', '--json-schema', JSON.stringify(schema()), prompt], { cwd, timeoutMs: 240_000, input: '' });
    const out = (JSON.parse(r.stdout) as { structured_output?: Omit<ReviewDigest, 'task' | 'at' | 'actionIds' | 'ticket' | 'prs'> & { prs: { actionId: string; note: string }[] } }).structured_output;
    if (!out) return;
    for (const p of prs) p.note = out.prs.find((x) => x.actionId === p.actionId)?.note ?? '';
    const d: ReviewDigest = { task, at: now(), actionIds: acts.map((a) => a.id), ticket, ...(ticket && config.signals.jiraSite ? { ticketUrl: `https://${config.signals.jiraSite}/browse/${ticket}` } : {}), problem: out.problem, change: out.change, verdict: out.verdict, prs, recommend: out.recommend, reason: out.reason };
    kv.set(key(task), d);
    changed('actions');
  } catch (e) {
    console.warn(`review digest for ${task} failed`, e);
  } finally { building.delete(task); }
}

/** Tasks with enough waiting PR actions and no (or an out-of-date) digest. */
export async function digestPending() {
  for (const r of db.prepare(`SELECT task FROM actions WHERE state = 'pending' AND task IS NOT NULL AND class IN (${sqlList(PR_CLASSES)}) GROUP BY task HAVING COUNT(*) >= ?`).all(MIN) as { task: string }[]) await buildDigest(r.task);
}

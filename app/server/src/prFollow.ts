import { REVIEW_CLASSES, classOf, sqlList } from './core/actions.ts';
import { createHash } from 'node:crypto';
import type { PriorReview } from '@ws/shared';
import { diffLines } from './core/diff.ts';
import { config } from './config.ts';
import { db } from './db.ts';
import { changed } from './bus.ts';
import { run } from './sh.ts';
import { prOf } from './freshness.ts';
import { verdictOf } from './reviewDigest.ts';
import { ruleOn } from './autoRules.ts';
import { logger } from './core/log.ts';

const log = logger('prFollow');

/*
 * What LazyWhale itself knows about a PR review action, read from GitHub with no model call, a few seconds after the gate
 * holds it:
 *
 * - which PR it is, its head commit, and a hash of the lines its diff adds and removes (context lines and hunk
 *   positions left out, so the same change on another release branch hashes the same);
 * - a re-review: the user's last review of this PR that went out, and the commits pushed since;
 * - a port that follows: when the user already approved, in the same task, a review of a PR in the same repo with
 *   exactly the same changed lines and the same verdict, this action takes that approval and needs no card.
 *
 * "Same patch" is never taken from the session's word: #3375 was called the same patch as #3374 and differed in three
 * lines. Anything short of identical keeps its own card.
 */

const REVIEW = new Set<string>(REVIEW_CLASSES);
const FOLLOW_DAYS = 14;

interface Row {
  id: string; n: number; task: string | null; class: string; target: string | null; command: string | null; payload: string;
  state: string; choice: string | null; edited_payload: string | null; pr: string | null; head: string | null; patch: string | null;
  follows: string | null; executed_at: string | null; decided_at: string | null;
}
const rowOf = (id: string) => db.prepare('SELECT * FROM actions WHERE id = ?').get(id) as Row | undefined;

/**
 * What a diff changes, hashed: each file's name, its mode, a rename, and every line added or removed. Null for an empty
 * diff, and for one with a file shown only as "Binary files differ": nothing here says whether two of those are the same.
 * `index` lines are left out: they name whole files, which differ between two branches though the change is the same.
 */
export function changeHash(diff: string): string | null {
  const all = diffLines(diff);
  if (all.some((l) => l.combined || (l.header && /^(?:Binary files |GIT binary patch)/.test(l.text)))) return null;
  const lines = all.filter((l) => l.header ? /^(?:diff --git |old mode |new mode |new file mode |deleted file mode |rename |copy )/.test(l.text) : /^[-+\\]/.test(l.text));
  if (!lines.some((l) => !l.text.startsWith('diff --git '))) return null;
  return createHash('sha256').update(lines.map((l) => `${l.header ? 'h' : 'b'}${l.text}`).join('\n')).digest('hex');
}

/** A review text with everything that names a PR, branch or commit taken out, to compare a port's review with its source's. */
const bare = (s: string) => s.toLowerCase().split(/\s+/).filter((w) => w && !/\d/.test(w)).join(' ');

interface Commit { oid: string; messageHeadline: string; committedDate: string }

function priorOf(a: Row, ref: string, head: string, commits: Commit[]): PriorReview | null {
  const prev = db.prepare(`SELECT * FROM actions WHERE pr = ? AND n < ? AND state = 'executed' AND class IN (${sqlList(REVIEW_CLASSES)}) ORDER BY n DESC LIMIT 1`).get(ref, a.n) as Row | undefined;
  if (!prev) return null;
  const at = prev.executed_at ?? prev.decided_at ?? '';
  const i = prev.head ? commits.findIndex((c) => c.oid === prev.head) : -1;
  // After his last review: the commits behind the head he reviewed, or (history rewritten, or an older card with no
  // head kept) the ones committed after that review went out.
  const fresh = prev.head === head ? [] : i >= 0 ? commits.slice(i + 1) : commits.filter((c) => c.committedDate > at);
  const verdict = verdictOf(prev);
  return {
    actionId: prev.id, task: prev.task, verdict, at, sameVerdict: verdict === verdictOf(a), sameHead: prev.head === head, count: fresh.length,
    commits: fresh.slice(-8).map((c) => ({ sha: c.oid.slice(0, 7), title: c.messageHeadline, at: c.committedDate })),
    compareUrl: prev.head && prev.head !== head ? `https://github.com/${ref.split('#')[0]}/compare/${prev.head}...${head}` : null,
  };
}

/** Names the PR on a comment action (`pr`), nothing more: it has no diff to read and follows nothing. */
export function namePr(id: string) {
  const a = rowOf(id);
  if (!a || a.pr || classOf(a.class) !== 'code.comment') return;
  const pr = prOf(a);
  if (pr) db.prepare('UPDATE actions SET pr = ? WHERE id = ?').run(`${pr.repo}#${pr.n}`, id);
}

const busy = new Set<string>();

/** Stand-in point for tests. */
export const net = {
  view: (n: string, repo: string) => run('gh', ['pr', 'view', n, '-R', repo, '--json', 'headRefOid,commits'], { timeoutMs: 30_000 }),
  diff: (n: string, repo: string) => run('gh', ['pr', 'diff', n, '-R', repo], { timeoutMs: 90_000 }),
};

/** Reads the PR behind a held review action and keeps what it finds on the action; then lets it follow if it can. */
export async function annotate(id: string) {
  const a = rowOf(id);
  if (!a || !REVIEW.has(a.class) || busy.has(id)) return;
  const pr = prOf(a);
  if (!pr) return;
  busy.add(id);
  try {
    const ref = `${pr.repo}#${pr.n}`;
    db.prepare('UPDATE actions SET pr = ? WHERE id = ?').run(ref, id);
    const v = await net.view(pr.n, pr.repo);
    if (v.code !== 0) return;
    const view = JSON.parse(v.stdout) as { headRefOid: string; commits: Commit[] };
    const d = await net.diff(pr.n, pr.repo);
    const prior = priorOf(a, ref, view.headRefOid, view.commits ?? []);
    db.prepare('UPDATE actions SET head = ?, patch = ?, prior = ? WHERE id = ?')
      .run(view.headRefOid, d.code === 0 ? changeHash(d.stdout) : null, prior ? JSON.stringify(prior) : null, id);
    changed('actions');
  } catch (e) {
    log.warn(`PR facts for ${id} failed`, e);
  } finally { busy.delete(id); }
  if (a.task) await followTask(a.task);
}

/**
 * Approves a waiting review action that repeats, on a PR with identical changed lines, a review the user approved in
 * the same task. The newest decision on that patch counts: a rejection there stops the follow.
 */
async function tryFollow(id: string): Promise<boolean> {
  if (!ruleOn('follow.port')) return false;
  const a = rowOf(id);
  if (!a || a.state !== 'pending' || !a.task || !a.patch || !a.pr || a.choice || !REVIEW.has(a.class)) return false;
  const since = new Date(Date.now() - FOLLOW_DAYS * 864e5).toISOString();
  const src = db.prepare(`SELECT * FROM actions WHERE task = ? AND id != ? AND patch = ? AND pr != ? AND pr LIKE ? AND follows IS NULL
    AND state IN ('approved', 'executed', 'rejected') AND class IN (${sqlList(REVIEW_CLASSES)}) AND decided_at > ? ORDER BY n DESC LIMIT 1`)
    .get(a.task, id, a.patch, a.pr, `${a.pr.split('#')[0]}#%`, since) as Row | undefined;
  if (!src || src.state === 'rejected' || src.edited_payload) return false;
  const verdict = verdictOf(a);
  if (verdict !== verdictOf(src)) return false;
  // A review that is not a plain approve carries findings: the port's text must say the same as the one he read.
  if (verdict !== 'approve' && bare(a.payload) !== bare(src.payload)) return false;
  const { decide } = await import('./gate.ts');
  return (await decide(id, 'approve', { follows: { id: src.id, pr: src.pr ?? '' } })).ok;
}

/** Every waiting review action of a task that can follow an approval does. */
export async function followTask(task: string) {
  for (const r of db.prepare(`SELECT id FROM actions WHERE task = ? AND state = 'pending' AND class IN (${sqlList(REVIEW_CLASSES)}) ORDER BY n`).all(task) as { id: string }[])
    await tryFollow(r.id).catch((e) => log.warn(`follow for ${r.id} failed`, e));
}

/** The earlier PR action of the same task with exactly the same changed lines, for the card. */
export function samePatchOf(r: { id: string; n: number; task: string | null; patch: string | null; pr: string | null }) {
  if (!r.task || !r.patch || !r.pr) return null;
  const s = db.prepare(`SELECT id, pr, state FROM actions WHERE task = ? AND patch = ? AND pr != ? AND n < ?
    AND state NOT IN ('superseded', 'withdrawn', 'refused', 'expired', 'stale', 'ignored') ORDER BY n LIMIT 1`).get(r.task, r.patch, r.pr, r.n) as { id: string; pr: string; state: string } | undefined;
  return s ? { actionId: s.id, pr: s.pr, state: s.state as import('@ws/shared').ActionState } : null;
}

/** At start: name the PR on recent review actions made before this existed (so a re-review finds them), and read the waiting ones. */
export async function init() {
  const since = new Date(Date.now() - 45 * 864e5).toISOString();
  for (const r of db.prepare(`SELECT * FROM actions WHERE pr IS NULL AND class IN (${sqlList([...REVIEW_CLASSES, 'code.comment'])}) AND created_at > ?`).all(since) as Row[]) {
    const pr = prOf(r);
    if (pr) db.prepare('UPDATE actions SET pr = ? WHERE id = ?').run(`${pr.repo}#${pr.n}`, r.id);
  }
  for (const r of db.prepare(`SELECT id FROM actions WHERE state = 'pending' AND patch IS NULL AND class IN (${sqlList(REVIEW_CLASSES)})`).all() as { id: string }[]) await annotate(r.id);
}

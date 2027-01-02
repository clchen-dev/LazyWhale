import { tr } from './i18n.ts';
import { PR_CLASSES, classOf } from './core/actions.ts';
import type { Freshness } from '@ws/shared';
import { config, ME } from './config.ts';
import { db, kv, now } from './db.ts';
import { changed } from './bus.ts';
import { run } from './sh.ts';
import { openReviews } from './core/appConnectors.ts';
import { MINE, SLACK_AT, type MineMsg } from './core/appConnectors.ts';

/*
 * Is each card on the user's page still needed? Every 10 minutes (and when he presses 刷新) each waiting card is
 * checked against the outside world, without a model call:
 * - PR approve / review / comment: the PR is merged or closed, or he reviewed or commented on it after the card.
 * - Jira comment: he commented on the issue after the card.
 * - Slack post / DM: he wrote in that thread or DM after the card (from the Slack poll's record of his messages).
 * - A question: its task has ended.
 * A card found stale leaves the page (state `stale`) and its session is told; the rest show when they were checked.
 */

const FRESH = 'cards.fresh';
type Map_ = Record<string, Freshness>;
const all = () => kv.get<Map_>(FRESH) ?? {};
export const freshOf = (cardId: string): Freshness | undefined => all()[cardId];
// recheck.ts writes this note; it is stored, so both languages are matched.
const SESSION_RECHECK = /^((session|Agent) 刚重新核对|(the )?session (has )?(just )?re-?checked)/i;
const save = (cardId: string, f: Freshness) => {
  const m = all();
  // A session's own re-check of the source says more than the rule check; keep it for an hour.
  const old = m[cardId];
  if (old && SESSION_RECHECK.test(old.note) && f.status !== 'stale' && Date.now() - Date.parse(old.at) < 3600_000) return;
  m[cardId] = f; kv.set(FRESH, m);
};
export const saveFresh = (cardId: string, f: Freshness) => { const m = all(); m[cardId] = f; kv.set(FRESH, m); };

interface ActionRow { id: string; task: string | null; session: string | null; class: string; adapter: string | null; target: string | null; summary: string; command: string | null; created_at: string; state: string; head: string | null; news: string | null }

const ok = (note: string): Freshness => ({ status: 'ok', note, at: now() });
const stale = (note: string): Freshness => ({ status: 'stale', note, at: now() });
const unknown = (note: string): Freshness => ({ status: 'unknown', note, at: now() });

/**
 * owner/repo#n for a PR action: a link or owner/repo#n in its target, else the number (`3018`, `#7`, `PR 7`, `app#7`) with the
 * repository from the command, the open review list or a PR link in the task. Digits that are part of a name (team42,
 * a branch, a ticket) are no number.
 */
export function prOf(a: Pick<ActionRow, 'target' | 'command' | 'task'>): { repo: string; n: string } | null {
  const target = a.target ?? '', cmd = a.command ?? '';
  const whole = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(target) ?? /(?<![\w./-])([\w.-]+\/[\w.-]+)#(\d+)\b/.exec(target);
  if (whole) return { repo: whole[1]!, n: whole[2]! };
  const inCmd = /\bpr\s+(?:review|comment|merge|edit|ready|reopen|close)\s+(?:https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/)?(\d+)(?![\w.-])/.exec(cmd) ?? /\brepos\/([\w.-]+\/[\w.-]+)\/(?:pulls|issues)\/(\d+)\b/.exec(cmd);
  const named = /(?<![\w./-])([\w.-]+)#(\d+)\b/.exec(target);
  const n = named?.[2] ?? /^\s*#?(\d+)\s*$/.exec(target)?.[1] ?? /(?:^|[\s(])#(\d+)\b/.exec(target)?.[1] ?? /\b(?:PR|pull request)\s*#?(\d+)\b/i.exec(target)?.[1] ?? inCmd?.[2];
  if (!n) return null;
  const fits = (repo: string) => !named || repo.split('/')[1]!.toLowerCase() === named[1]!.toLowerCase();
  const only = (repos: string[]) => { const all = [...new Set(repos.filter(fits))]; return all.length === 1 ? all[0] : undefined; };
  const repo = /(?:-R|--repo)[ =]["']?([\w.-]+\/[\w.-]+)/.exec(cmd)?.[1]
    ?? (inCmd?.[2] === n ? inCmd[1] : undefined)
    ?? only(openReviews().filter((p) => String(p.number) === n).map((p) => p.url.split('/').slice(3, 5).join('/')))
    ?? (() => {
      const t = a.task ? db.prepare('SELECT goal FROM tasks WHERE id = ?').get(a.task) as { goal: string } | undefined : undefined;
      return only([...(t?.goal ?? '').matchAll(new RegExp(`github\\.com/([\\w.-]+/[\\w.-]+)/pull/${n}\\b`, 'g'))].map((m) => m[1]!));
    })();
  return repo ? { repo, n } : null;
}

/** Stand-in point for tests. */
export const net = {
  prView: (n: string, repo: string, fields: string) => run('gh', ['pr', 'view', n, '-R', repo, '--json', fields], { timeoutMs: 30_000 }),
};

async function checkPr(a: ActionRow): Promise<Freshness> {
  const pr = prOf(a);
  if (!pr) return unknown(tr('freshness.cannotTellWhichPr'));
  const r = await net.prView(pr.n, pr.repo, 'state,reviews,comments,headRefOid');
  if (r.code !== 0) return unknown(tr('freshness.lookingUpFailed', { repo: pr.repo.split('/')[1], number: pr.n }));
  const p = JSON.parse(r.stdout) as { state: string; headRefOid?: string; reviews: { author: { login: string }; state: string; submittedAt: string }[]; comments: { author: { login: string }; createdAt: string }[] };
  const name = `${pr.repo.split('/')[1]}#${pr.n}`;
  if (p.state === 'MERGED') return stale(tr('freshness.isAlreadyMerged', { name }));
  if (p.state === 'CLOSED') return stale(tr('freshness.isAlreadyClosed', { name }));
  const me = config.me.githubLogin;
  const mine = p.reviews.filter((x) => x.author.login === me && x.submittedAt > a.created_at);
  if (a.class === 'code.approve' && mine.some((x) => x.state === 'APPROVED')) return stale(tr('freshness.youApprovedYourselfAfter', { name }));
  if (a.class !== 'code.approve' && (mine.length || p.comments.some((c) => c.author.login === me && c.createdAt > a.created_at))) return stale(tr('freshness.youReviewedOrCommented', { name }));
  // New commits since a review card was drafted: it was written for older code (cards.ts asks the session to look).
  if ((a.class === 'code.approve' || a.class === 'code.review') && p.headRefOid && await (await import('./cards.ts')).headMoved(a, p.headRefOid, name))
    return ok(tr('freshness.hasNewCommitsSince', { name }));
  const approved = p.reviews.some((x) => x.author.login === me && x.state === 'APPROVED');
  return ok(tr('freshness.isStillOpenYes', { name, hasApproved: (a.class === 'code.approve') ? !!approved : '', class: a.class === 'code.approve' }));
}

async function checkJira(a: ActionRow): Promise<Freshness> {
  const key = /[A-Z][A-Z0-9]+-\d+/.exec(a.target ?? '')?.[0];
  if (!key) return unknown(tr('freshness.cannotTellWhichJira'));
  const { ticketFacts } = await import('./signals/jira.ts');
  const f = (await ticketFacts([key], { myComments: true }).catch(() => null))?.get(key);
  if (!f) return unknown(tr('freshness.lookingUpFailed2', { key }));
  const mine = f.myLastCommentAt && Date.parse(f.myLastCommentAt) > Date.parse(a.created_at);
  return mine ? stale(tr('freshness.youCommentedOnAfter', { key })) : ok(tr('freshness.youHaveNotReplied', { key }));
}

function checkSlack(a: ActionRow): Freshness {
  const recorded = kv.get<MineMsg[]>(MINE);
  if (!recorded) return unknown(tr('freshness.theSlackRecordIs'));
  const mine = recorded;
  const after = Date.parse(a.created_at) / 1000;
  const [ch, thread] = (a.target ?? '').split('/');
  if (!ch) return unknown(tr('freshness.cannotTellWhereThis'));
  const hit = ch.startsWith('U')
    ? mine.find((m) => m.withId === ch && Number(m.ts) > after)
    : mine.find((m) => m.channel === ch && (!thread || m.threadTs === thread || m.ts === thread) && Number(m.ts) > after);
  const seen = kv.get<{ at: string }>(SLACK_AT)?.at;
  if (hit) return stale(ch.startsWith('U') ? tr('freshness.youSentThemA') : tr('freshness.youRepliedInThat'));
  return ok(tr('freshness.youHaveNotRepliedIn', { text: !!(ch.startsWith('U')), seen: seen ? seen.slice(11, 16) : '', hasSeen: !!seen }));
}

async function checkAction(a: ActionRow): Promise<Freshness> {
  if (a.task) {
    const t = db.prepare('SELECT state FROM tasks WHERE id = ?').get(a.task) as { state: string } | undefined;
    if (t && ['done', 'dropped', 'archived'].includes(t.state)) return stale(tr('freshness.hasAlreadyEnded', { task: a.task }));
  }
  if (classOf(a.class) === 'code.open') return unknown(tr('freshness.aNewPrHas'));
  if (PR_CLASSES.includes(classOf(a.class))) return checkPr(a);
  if (a.class === 'ticket.comment' && a.adapter === 'jira') return checkJira(a);
  if ((a.class === 'chat.post' || a.class === 'chat.dm') && a.adapter === 'slack') return checkSlack(a);
  return unknown(tr('freshness.thisKindOfAction'));
}

/** Takes a stale action off the page and tells its session not to redo it. */
async function retire(a: ActionRow, f: Freshness) {
  const r = db.prepare("UPDATE actions SET state = 'stale', decided_at = ?, reject_reason = ? WHERE id = ? AND state = 'pending'").run(now(), tr('freshness.outOfDate', { note: f.note }), a.id);
  if (!r.changes) return;
  changed('actions');
  if (a.task) void import('./tasks.ts').then((t) => t.taskEvent(a.task!, 'action', tr('freshness.isOutOfDate', { id: a.id, note: f.note }), null));
  if (a.session) {
    const { sendOrQueue: sendMessage } = await import('./sessions.ts');
    await sendMessage(a.session, `LazyWhale: action ${a.id} (${a.summary}) is no longer needed: ${f.note}. It is off ${ME}'s page; do not make that call again. Carry on from where things stand now.`, { notify: false }).catch(() => undefined);
  }
}

/**
 * Approved actions LazyWhale can see were carried out although no call came through the gate: a land job a session
 * submitted in the browser whose PR is merged, an approval that is on the PR. They are marked done, also when the
 * approval's 30 minutes already ran out, so they do not come back to the waiting list as "not run".
 */
export async function settleDone(): Promise<string[]> {
  const rows = db.prepare(`SELECT a.* FROM actions a LEFT JOIN card_marks m ON m.id = 'action:' || a.id
    WHERE (a.state = 'approved' OR (a.state = 'expired' AND m.stuck_at IS NOT NULL AND m.dismissed_at IS NULL))
      AND ((a.tool = 'unseen' AND a.class = 'ci.land') OR a.class = 'code.approve') ORDER BY a.n`).all() as ActionRow[];
  const done: string[] = [];
  for (const a of rows) {
    const pr = prOf(a);
    if (!pr) continue;
    const r = await net.prView(pr.n, pr.repo, 'state,mergedAt,reviews');
    if (r.code !== 0) continue;
    let p: { state: string; mergedAt: string | null; reviews: { author: { login: string }; state: string; submittedAt: string }[] };
    try { p = JSON.parse(r.stdout); } catch { continue; }
    const name = `${pr.repo.split('/')[1]}#${pr.n}`;
    const mine = p.reviews.find((x) => x.author.login === config.me.githubLogin && x.state === 'APPROVED' && x.submittedAt > a.created_at);
    const result = a.class === 'ci.land'
      ? (p.state === 'MERGED' ? tr('freshness.wasMergedAtOther', { name, mergedAt: p.mergedAt, hasMergedAt: p.mergedAt != null }) : null)
      : (mine ? tr('freshness.carriesYourApprovalOf', { name, submittedAt: mine.submittedAt }) : null);
    if (!result) continue;
    (await import('./gate.ts')).settle(a.id, result, tr('freshness.lazywhaleSawTheOutcome'));
    done.push(a.id);
  }
  return done;
}

let busy = false;

/** Checks the given cards (queue ids like "action:A-1", "ask:ask-…"), or every waiting card. */
export async function checkCards(ids?: string[]): Promise<Record<string, Freshness>> {
  if (busy && !ids) return {};
  busy = true;
  const out: Record<string, Freshness> = {};
  try {
    const want = (id: string) => !ids || ids.includes(id);
    for (const a of db.prepare("SELECT * FROM actions WHERE state = 'pending' ORDER BY n").all() as ActionRow[]) {
      const id = `action:${a.id}`;
      if (!want(id)) continue;
      const f = await checkAction(a).catch((e) => unknown(tr('freshness.theCheckFailed', { message: String((e as Error).message).slice(0, 80) })));
      out[id] = f;
      save(id, f);
      if (f.status === 'stale') await retire(a, f);
    }
    const { closeAsk } = await import('./mcpApi.ts');
    for (const q of db.prepare("SELECT a.id, a.task, t.state FROM asks a LEFT JOIN tasks t ON t.id = a.task WHERE a.status = 'open'").all() as { id: string; task: string | null; state: string | null }[]) {
      const id = `ask:${q.id}`;
      if (!want(id)) continue;
      const ended = q.state && ['done', 'dropped', 'archived'].includes(q.state);
      const f = ended ? stale(tr('freshness.hasAlreadyEnded', { task: q.task })) : ok(q.task ? tr('freshness.isStillWaitingFor', { task: q.task }) : tr('freshness.stillWaitingForYour'));
      out[id] = f;
      save(id, f);
      if (ended) closeAsk(q.id, 'withdrawn', f.note);
    }
    (await import('./sessions.ts')).pruneAnswers();
    // Forget results of cards that are gone.
    const m = all();
    const live = new Set([...(db.prepare("SELECT id FROM actions WHERE state = 'pending'").all() as { id: string }[]).map((r) => `action:${r.id}`),
      ...(db.prepare("SELECT id FROM asks WHERE status = 'open'").all() as { id: string }[]).map((r) => `ask:${r.id}`)]);
    for (const k of Object.keys(m)) if (!live.has(k)) delete m[k];
    kv.set(FRESH, m);
    changed('queue');
    changed('actions');
  } finally { busy = false; }
  return out;
}

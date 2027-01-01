import { L } from './i18n.ts';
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

/** owner/repo#n for a PR action: from the command, the open review list, or a PR link in the task. */
export function prOf(a: Pick<ActionRow, 'target' | 'command' | 'task'>): { repo: string; n: string } | null {
  const n = /(\d{2,6})/.exec(a.target ?? '')?.[1] ?? /\bpr\s+(?:review|comment|merge|edit)\s+(\d+)/.exec(a.command ?? '')?.[1];
  if (!n) return null;
  const repo = /(?:-R|--repo)[ =]([\w.-]+\/[\w.-]+)/.exec(a.command ?? '')?.[1]
    ?? /([\w.-]+\/[\w.-]+)#\d+/.exec(a.target ?? '')?.[1]
    ?? openReviews().find((p) => String(p.number) === n)?.url.split('/').slice(3, 5).join('/')
    ?? (() => {
      const t = a.task ? db.prepare('SELECT goal FROM tasks WHERE id = ?').get(a.task) as { goal: string } | undefined : undefined;
      return new RegExp(`github\\.com/([\\w.-]+/[\\w.-]+)/pull/${n}\\b`).exec(t?.goal ?? '')?.[1];
    })();
  return repo ? { repo, n } : null;
}

/** Stand-in point for tests. */
export const net = {
  prView: (n: string, repo: string, fields: string) => run('gh', ['pr', 'view', n, '-R', repo, '--json', fields], { timeoutMs: 30_000 }),
};

async function checkPr(a: ActionRow): Promise<Freshness> {
  const pr = prOf(a);
  if (!pr) return unknown(L('无法识别是哪个 PR，不能自动核对', 'Cannot tell which PR this is, so no automatic check'));
  const r = await net.prView(pr.n, pr.repo, 'state,reviews,comments,headRefOid');
  if (r.code !== 0) return unknown(L(`查询 ${pr.repo.split('/')[1]}#${pr.n} 失败`, `Looking up ${pr.repo.split('/')[1]}#${pr.n} failed`));
  const p = JSON.parse(r.stdout) as { state: string; headRefOid?: string; reviews: { author: { login: string }; state: string; submittedAt: string }[]; comments: { author: { login: string }; createdAt: string }[] };
  const name = `${pr.repo.split('/')[1]}#${pr.n}`;
  if (p.state === 'MERGED') return stale(L(`${name} 已合并`, `${name} is already merged`));
  if (p.state === 'CLOSED') return stale(L(`${name} 已关闭`, `${name} is already closed`));
  const me = config.me.githubLogin;
  const mine = p.reviews.filter((x) => x.author.login === me && x.submittedAt > a.created_at);
  if (a.class === 'code.approve' && mine.some((x) => x.state === 'APPROVED')) return stale(L(`这张卡片生成后，你已自行批准 ${name}`, `You approved ${name} yourself after this card`));
  if (a.class !== 'code.approve' && (mine.length || p.comments.some((c) => c.author.login === me && c.createdAt > a.created_at))) return stale(L(`这张卡片生成后，你已在 ${name} 上评审或评论过`, `You reviewed or commented on ${name} after this card`));
  // New commits since a review card was drafted: it was written for older code (cards.ts asks the session to look).
  if ((a.class === 'code.approve' || a.class === 'code.review') && p.headRefOid && await (await import('./cards.ts')).headMoved(a, p.headRefOid, name))
    return ok(L(`这张卡片生成后，${name} 有新提交，已让 Agent 根据新提交重新查看`, `${name} has new commits since this card; the session was asked to look at them`));
  const approved = p.reviews.some((x) => x.author.login === me && x.state === 'APPROVED');
  return ok(L(`${name} 仍然开放${a.class === 'code.approve' ? (approved ? '，你之前批准过，这是再次批准' : '，你尚未批准') : ''}`, `${name} is still open${a.class === 'code.approve' ? (approved ? '; you approved it before, this approves it again' : '; you have not approved it yet') : ''}`));
}

async function checkJira(a: ActionRow): Promise<Freshness> {
  const key = /[A-Z][A-Z0-9]+-\d+/.exec(a.target ?? '')?.[0];
  if (!key) return unknown(L('无法识别是哪张 Jira 工单', 'Cannot tell which Jira ticket this is'));
  const { ticketFacts } = await import('./signals/jira.ts');
  const f = (await ticketFacts([key], { myComments: true }).catch(() => null))?.get(key);
  if (!f) return unknown(L(`查询 ${key} 失败`, `Looking up ${key} failed`));
  const mine = f.myLastCommentAt && Date.parse(f.myLastCommentAt) > Date.parse(a.created_at);
  return mine ? stale(L(`这张卡片生成后，你已在 ${key} 上留言`, `You commented on ${key} after this card`)) : ok(L(`你尚未在 ${key} 上回复`, `You have not replied on ${key} yet`));
}

function checkSlack(a: ActionRow): Freshness {
  const recorded = kv.get<MineMsg[]>(MINE);
  if (!recorded) return unknown(L('Slack 记录尚未就绪（下次检查 Slack 后才能核对）', 'The Slack record is not ready yet (it can be checked after the next Slack poll)'));
  const mine = recorded;
  const after = Date.parse(a.created_at) / 1000;
  const [ch, thread] = (a.target ?? '').split('/');
  if (!ch) return unknown(L('无法识别发送到哪里', 'Cannot tell where this is sent'));
  const hit = ch.startsWith('U')
    ? mine.find((m) => m.withId === ch && Number(m.ts) > after)
    : mine.find((m) => m.channel === ch && (!thread || m.threadTs === thread || m.ts === thread) && Number(m.ts) > after);
  const seen = kv.get<{ at: string }>(SLACK_AT)?.at;
  if (hit) return stale(ch.startsWith('U') ? L('这张卡片生成后，你已自行私信对方', 'You sent them a DM yourself after this card') : L('这张卡片生成后，你已在那个讨论串中回复', 'You replied in that thread yourself after this card'));
  return ok(L(`你尚未在${ch.startsWith('U') ? '私信' : '讨论串'}中回复（依据 ${seen ? seen.slice(11, 16) : '?'} UTC 的 Slack 记录）`, `You have not replied in the ${ch.startsWith('U') ? 'DM' : 'thread'} yet (by the Slack record of ${seen ? seen.slice(11, 16) : '?'} UTC)`));
}

async function checkAction(a: ActionRow): Promise<Freshness> {
  if (a.task) {
    const t = db.prepare('SELECT state FROM tasks WHERE id = ?').get(a.task) as { state: string } | undefined;
    if (t && ['done', 'dropped', 'archived'].includes(t.state)) return stale(L(`${a.task} 已结束`, `${a.task} has already ended`));
  }
  if (classOf(a.class) === 'code.open') return unknown(L('新 PR 还没有编号，不能自动核对', 'A new PR has no number yet, so no automatic check'));
  if (PR_CLASSES.includes(classOf(a.class))) return checkPr(a);
  if (a.class === 'ticket.comment' && a.adapter === 'jira') return checkJira(a);
  if ((a.class === 'chat.post' || a.class === 'chat.dm') && a.adapter === 'slack') return checkSlack(a);
  return unknown(L('这类操作不能自动核对', 'This kind of action cannot be checked automatically'));
}

/** Takes a stale action off the page and tells its session not to redo it. */
async function retire(a: ActionRow, f: Freshness) {
  const r = db.prepare("UPDATE actions SET state = 'stale', decided_at = ?, reject_reason = ? WHERE id = ? AND state = 'pending'").run(now(), L(`已过时：${f.note}`, `Out of date: ${f.note}`), a.id);
  if (!r.changes) return;
  changed('actions');
  if (a.task) void import('./tasks.ts').then((t) => t.taskEvent(a.task!, 'action', L(`${a.id} 已过时，自动收起：${f.note}`, `${a.id} is out of date, put away: ${f.note}`), null));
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
      ? (p.state === 'MERGED' ? L(`${name} 已于 ${p.mergedAt ?? '?'} 合并`, `${name} was merged at ${p.mergedAt ?? '?'}`) : null)
      : (mine ? L(`你已于 ${mine.submittedAt} 批准 ${name}`, `${name} carries your approval of ${mine.submittedAt}`) : null);
    if (!result) continue;
    (await import('./gate.ts')).settle(a.id, result, L('LazyWhale 已核对到结果', 'LazyWhale saw the outcome'));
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
      const f = await checkAction(a).catch((e) => unknown(L(`核对出错：${String((e as Error).message).slice(0, 80)}`, `The check failed: ${String((e as Error).message).slice(0, 80)}`)));
      out[id] = f;
      save(id, f);
      if (f.status === 'stale') await retire(a, f);
    }
    const { closeAsk } = await import('./mcpApi.ts');
    for (const q of db.prepare("SELECT a.id, a.task, t.state FROM asks a LEFT JOIN tasks t ON t.id = a.task WHERE a.status = 'open'").all() as { id: string; task: string | null; state: string | null }[]) {
      const id = `ask:${q.id}`;
      if (!want(id)) continue;
      const ended = q.state && ['done', 'dropped', 'archived'].includes(q.state);
      const f = ended ? stale(L(`${q.task} 已结束`, `${q.task} has already ended`)) : ok(q.task ? L(`${q.task} 仍在等你回答`, `${q.task} is still waiting for your answer`) : L('仍在等你回答', 'Still waiting for your answer'));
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

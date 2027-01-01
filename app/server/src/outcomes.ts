import type { AutoLook, QueueItem } from '@ws/shared';
import { db, kv, now } from './db.ts';
import { changed } from './bus.ts';
import { config } from './config.ts';
import { L } from './i18n.ts';
import { names } from './slackNames.ts';
import { run } from './sh.ts';
import { AUTOPILOT, movedTo, narrow, ruleOfRow, ruleTitle } from './autoRules.ts';

/*
 * What became of a write that went out alone (narrowing).
 *
 * An approval says a write looked right; what happens to it afterwards says whether it was. For 24 hours after a write
 * that an auto rule let through (or would have), LazyWhale looks, with no model, for one of these:
 * - a ticket's move: the ticket was moved back to the status it came from;
 * - a push: the branch no longer holds the pushed commit (forced over, or reset);
 * - reviewers or draft/ready on a pull request: the pull request was closed without merging;
 * - a Jira comment: it was deleted, or you edited it.
 * One such finding on a write a rule let through turns that rule off at once and tells you. So does your own mark on
 * a write, "this should not have gone out alone" (the Auto rules page, the daily look). Turning the rule on again is
 * your click: widening is slow and yours, narrowing is quick and automatic.
 *
 * The daily look: once a day a card shows a few of yesterday's writes that went out alone, picked at random, each with
 * that mark. Ten a day in the first two weeks, five after.
 */

const DAY = 24 * 3600_000;
const AGAIN_MS = 30 * 60_000;
const KINDS = ['jira.transition', 'git.push.ticket_branch', 'git.push.branch', 'github.pr.set_reviewers', 'github.pr.ready', 'jira.comment'];
interface Row { id: string; task: string | null; kind: string | null; params: string | null; class: string; target: string | null; payload: string; summary: string; result: string | null; granted: string | null; follows: string | null; executed_at: string | null; outcome: string | null }
interface Outcome { bad: string | null; at: string; final?: boolean; mark?: boolean }
const outcomeOf = (r: { outcome: string | null }): Outcome | null => { try { return r.outcome ? JSON.parse(r.outcome) as Outcome : null; } catch { return null; } };

/** Stand-in points for tests: what is read from Jira and GitHub. */
export const net = {
  jira: async <T>(path: string): Promise<T | 'gone' | null> => {
    const jira = await import('./signals/jira.ts');
    if (await jira.via() !== 'api') return null;
    try { return await jira.api<T>(path); } catch (e) { return /^Jira 404 /.test((e as Error).message) ? 'gone' : null; }
  },
  /** How a branch stands to a commit: ahead or identical (it holds the commit), behind or diverged (it does not); null when GitHub did not say. */
  compare: async (slug: string, commit: string, branch: string): Promise<string | null> => {
    const r = await run('gh', ['api', `repos/${slug}/compare/${commit}...${encodeURIComponent(branch)}`, '--jq', '.status'], { timeoutMs: 15_000 }).catch(() => null);
    return r && r.code === 0 ? r.stdout.trim() || null : null;
  },
  pr: async (repo: string, pr: string): Promise<{ state: string } | null> => {
    const r = await run('gh', ['pr', 'view', pr, '-R', repo, '--json', 'state'], { timeoutMs: 15_000 }).catch(() => null);
    try { return r && r.code === 0 ? JSON.parse(r.stdout) as { state: string } : null; } catch { return null; }
  },
};

const jiraTime = (s: string) => Date.parse(s.replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));

/** What became of one write: a sentence when it was undone, '' when nothing of the kind was found, null when it could not be read. */
export async function look(r: Row): Promise<string | null> {
  const p = (() => { try { return JSON.parse(r.params ?? '{}') as Record<string, unknown>; } catch { return {}; } })();
  const at = Date.parse(r.executed_at ?? '');
  if (r.kind === 'jira.transition') {
    const ticket = String(p.ticket ?? ''), to = movedTo(ticket, String(p.transition ?? ''));
    if (!ticket || !to) return null;
    const j = await net.jira<{ changelog?: { histories?: { created: string; author?: { displayName?: string }; items?: { field?: string; fromString?: string; toString?: string }[] }[] } }>(`/rest/api/3/issue/${ticket}?fields=status&expand=changelog`);
    if (!j || j === 'gone') return null;
    const moves = (j.changelog?.histories ?? []).flatMap((h) => (h.items ?? []).filter((i) => i.field === 'status').map((i) => ({ at: jiraTime(h.created), by: h.author?.displayName ?? '', from: i.fromString ?? '', to: i.toString ?? '' }))).sort((a, b) => a.at - b.at);
    // This write's own move, then a later one that takes the ticket back to where it came from. A move onward is progress.
    const own = moves.filter((m) => m.to === to && Math.abs(m.at - at) < 5 * 60_000).pop();
    if (!own) return null;
    const back = moves.find((m) => m.at > own.at && m.from === to && m.to === own.from);
    return back ? L(`${ticket} 被${back.by ? ` ${back.by} ` : ''}从 ${to} 改回 ${back.to}`, `${ticket} was moved back from ${to} to ${back.to}${back.by ? ` by ${back.by}` : ''}`) : '';
  }
  if (r.kind === 'git.push.ticket_branch' || r.kind === 'git.push.branch') {
    const m = /^([^:]+):(.+)$/.exec(r.target ?? '');
    const commit = /^Commits to push:[^\n]*\n\s+([0-9a-f]{7,40})\s/m.exec(r.payload)?.[1];
    if (!m || !commit) return null;
    const s = await net.compare(m[1]!, commit, m[2]!);
    if (!s) return null;
    return s === 'behind' || s === 'diverged' ? L(`分支 ${m[2]} 中已没有当时推送的提交 ${commit}（被强制推送覆盖或重置）`, `The branch ${m[2]} no longer holds the pushed commit ${commit} (forced over, or reset)`) : '';
  }
  if (r.kind === 'github.pr.set_reviewers' || r.kind === 'github.pr.ready') {
    const pr = p.repo && p.pr ? await net.pr(String(p.repo), String(p.pr)) : null;
    if (!pr) return null;
    return pr.state === 'CLOSED' ? L(`${String(p.repo).split('/').pop()}#${p.pr} 未合并就关闭了`, `${String(p.repo).split('/').pop()}#${p.pr} was closed without merging`) : '';
  }
  if (r.kind === 'jira.comment') {
    const m = /\/issue\/(\d+)\/comment\/(\d+)/.exec((r.result ?? '').replace(/\\/g, ''));
    if (!m) return null;
    const c = await net.jira<{ created?: string; updated?: string; updateAuthor?: { accountId?: string } }>(`/rest/api/3/issue/${m[1]}/comment/${m[2]}`);
    if (c === null) return null;
    if (c === 'gone') return L(`${r.target ?? ''} 上的这条评论已被删除`, `The comment on ${r.target ?? 'the ticket'} was deleted`);
    return c.updated && c.created && c.updated !== c.created && !!config.me.jiraAccountId && c.updateAuthor?.accountId === config.me.jiraAccountId ? L(`${r.target ?? ''} 上的这条评论事后被你修改过`, `You edited the comment on ${r.target ?? 'the ticket'} afterwards`) : '';
  }
  return null;
}

const save = (id: string, o: Outcome) => db.prepare('UPDATE actions SET outcome = ? WHERE id = ?').run(JSON.stringify(o), id);

/** A write turned out wrong: its rule, when one let it through and is on, is turned off, and you are told. */
function turnOff(r: Pick<Row, 'id' | 'task' | 'summary' | 'granted' | 'follows' | 'class'>, why: string, how: 'mark' | 'outcome'): string | null {
  const rule = ruleOfRow(r);
  if (!rule) return null;
  // The broad row is your own switch for a stretch of work, where a branch pushed again or a PR closed is ordinary: only your mark turns it off.
  if (rule === AUTOPILOT && how === 'outcome') return rule;
  const was = narrow(rule, { at: now(), action: r.id, why, how });
  if (!was) return rule;
  const title = L(`自动规则「${ruleTitle(rule)}」已自动关闭`, `The auto rule "${ruleTitle(rule)}" was turned off`);
  if (r.task) void import('./tasks.ts').then((t) => t.taskEvent(r.task!, 'action', `${r.id}: ${title}`, why));
  void import('./notify.ts').then((n) => n.desktopNotify({ title, subtitle: r.id, body: why, tag: `auto-narrow-${rule}`, link: { page: 'settings', section: 'auto' } })).catch(() => undefined);
  return rule;
}

let busy = false;
/** Looks at the last day's writes that a rule let through, or would have. Every 30 minutes; each write a last time after 24 hours. */
export async function tick(): Promise<number> {
  if (busy) return 0;
  busy = true;
  let found = 0;
  try {
    const rows = db.prepare(`SELECT id, task, kind, params, class, target, payload, summary, result, granted, follows, executed_at, outcome FROM actions WHERE state = 'executed' AND executed_at > ? AND (granted IS NOT NULL OR auto_would = 1) AND kind IN (${KINDS.map(() => '?').join(',')}) AND (result IS NULL OR result NOT LIKE 'failed:%')`)
      .all(new Date(Date.now() - DAY - 2 * AGAIN_MS).toISOString(), ...KINDS) as Row[];
    for (const r of rows) {
      const old = outcomeOf(r);
      if (old?.final || old?.bad || (old && Date.now() - Date.parse(old.at) < AGAIN_MS - 60_000)) continue;
      const got = await look(r).catch(() => null);
      const final = Date.now() - Date.parse(r.executed_at ?? '') > DAY;
      if (got === null) { if (final) save(r.id, { bad: null, at: now(), final: true }); continue; }
      save(r.id, { bad: got || null, at: now(), final: final || !!got });
      if (got) { found++; turnOff(r, got, 'outcome'); }
    }
  } finally { busy = false; }
  if (found) { changed('actions'); changed('queue'); }
  return found;
}

/** You say a write should not have gone out alone: kept on the write, and the rule that let it through is turned off. */
export function markNotAlone(id: string, reason?: string): { ok: boolean; error?: string; rule?: string | null; title?: string | null } {
  const r = db.prepare('SELECT id, task, summary, class, granted, follows, state, executed_at, outcome FROM actions WHERE id = ?').get(id) as (Pick<Row, 'id' | 'task' | 'summary' | 'class' | 'granted' | 'follows' | 'executed_at' | 'outcome'> & { state: string }) | undefined;
  if (!r) return { ok: false, error: L('没有找到这个操作', 'No such action') };
  if (r.state !== 'executed' || !(r.granted || r.follows || r.class === 'page.publish')) return { ok: false, error: L(`${id} 不是自动执行的操作`, `${id} did not go out alone`) };
  const why = reason?.trim() ? L(`你标记了 ${id} 不应该自动执行：${reason.trim()}`, `You marked ${id} as one that should not have gone out alone: ${reason.trim()}`) : L(`你标记了 ${id} 不应该自动执行`, `You marked ${id} as one that should not have gone out alone`);
  save(id, { bad: why, at: now(), final: true, mark: true });
  const rule = turnOff(r, why, 'mark');
  changed('actions'); changed('queue');
  return { ok: true, rule, title: rule ? ruleTitle(rule) : null };
}

// ---------- the daily look ----------

const LOOK = 'auto.look';
const SINCE = 'auto.look.since';
interface Kept { day: string; ids: string[]; seen: boolean; at?: string }
const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Picks today's look, once, from 09:00 on: a few of the last day's writes that went out alone, at random. */
export function pickLook(nowAt = new Date(), random: () => number = Math.random): Kept | null {
  const day = localDay(nowAt);
  const kept = kv.get<Kept>(LOOK);
  if (kept?.day === day) return kept;
  if (nowAt.getHours() < 9) return kept ?? null;
  const since = kv.get<string>(SINCE) ?? (() => { kv.set(SINCE, nowAt.toISOString()); return nowAt.toISOString(); })();
  const n = nowAt.getTime() - Date.parse(since) < 14 * DAY ? 10 : 5;
  const ids = (db.prepare("SELECT id FROM actions WHERE state = 'executed' AND executed_at > ? AND (granted IS NOT NULL OR follows IS NOT NULL OR class = 'page.publish')").all(new Date(nowAt.getTime() - DAY).toISOString()) as { id: string }[]).map((r) => r.id);
  for (let i = ids.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [ids[i], ids[j]] = [ids[j]!, ids[i]!]; }
  const next: Kept = { day, ids: ids.slice(0, n), seen: false, at: nowAt.toISOString() };
  kv.set(LOOK, next);
  if (next.ids.length) changed('queue');
  return next;
}

export function lookSeen(): { ok: boolean } {
  const k = kv.get<Kept>(LOOK);
  if (k) kv.set(LOOK, { ...k, seen: true });
  changed('queue');
  return { ok: true };
}

/** Today's look as a card on the waiting list: something to read, nothing that blocks. */
export function lookQueue(): QueueItem[] {
  const k = kv.get<Kept>(LOOK);
  if (!k || k.seen || !k.ids.length) return [];
  const rows = db.prepare(`SELECT id, task, summary, class, granted, follows, executed_at, outcome FROM actions WHERE id IN (${k.ids.map(() => '?').join(',')}) ORDER BY n DESC`).all(...k.ids) as Pick<Row, 'id' | 'task' | 'summary' | 'class' | 'granted' | 'follows' | 'executed_at' | 'outcome'>[];
  const look: AutoLook = { day: k.day, items: rows.map((r) => { const rule = ruleOfRow(r); return { id: r.id, task: r.task, summary: names(r.summary), rule, ruleTitle: rule ? ruleTitle(rule) : null, at: r.executed_at ?? '', bad: outcomeOf(r)?.bad ?? null }; }) };
  return [{ id: `look:${k.day}`, kind: 'look', urgency: 3, task: null, title: L(`昨天自动执行的操作，抽查 ${rows.length} 条`, `${rows.length} of the writes that went out alone in the last day`), source: 'LazyWhale', createdAt: k.at ?? now(), meta: { look } }];
}

import { join } from 'node:path';
import { waitLevelOf, type QueueItem, type TaskFollow, type TaskLinks } from '@ws/shared';
import { L } from './i18n.ts';
import { config, ME, ROLE } from './config.ts';
import { db, kv, now } from './db.ts';
import { changed } from './bus.ts';
import { run as sh } from './sh.ts';
import { getSettings } from './settings.ts';
import { people } from './memory.ts';

/*
 * Follow-up: a task that was not reported fully done is never left alone.
 *
 * Every task carries `follow` = 1 from the start. Only three things turn it off: the session reports done with nothing
 * left, the user presses 完成, or he drops it. While it is on, one of these always holds: its session is working, a
 * card of it waits on the user, or it has a time LazyWhale looks at it next (`follow_at`). A task found asleep with none of
 * them gets a time: the one its session named (follow_up, or report_done's check_in_hours), else a default that grows
 * with each follow-up that found nothing new.
 *
 * When the time comes the follow-up goes through the inbox like any event, cheapest step first:
 *   1. facts, no model: the state of the tickets and PRs the task is about;
 *   2. one small model call: with these facts, is it worth waking the session, or is looking again later enough;
 *   3. the session is woken and must end in one of four ways: report done with nothing left, take the next step, name
 *      the next time to look (follow_up), or ask the user.
 * After `maxTries` follow-ups with nothing new from the user or the outside, LazyWhale stops and asks the user: close it,
 * keep following, or he handles it himself.
 */

interface Row {
  id: string; title: string; goal: string; template: string; state: string; summary: string | null; updated_at: string; resident: number;
  follow_keep: number | null; follow: number; follow_at: string | null; follow_on: string | null; follow_n: number; n: number; pinned: number;
}
const getRow = (id: string) => db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Row | undefined;
const CLOSED = ['done', 'dropped', 'archived'];

/**
 * Does the task stay open, and get followed up, once its session's part is done and what is left is someone else's?
 * The user's choice when he made one (the "Follow up" box on its cards); else by kind: a review or a reply ends there
 * (`follow.endTemplates`), everything else stays.
 */
export const keepOf = (r: { template: string; follow_keep: number | null }): boolean =>
  r.follow_keep == null ? !config.follow.endTemplates.includes(r.template) : !!r.follow_keep;

export const followOf = (r: { state: string; template: string; resident: number; follow: number; follow_keep: number | null; follow_at: string | null; follow_on: string | null; follow_n: number }): TaskFollow => {
  const on = !!r.follow && !r.resident && !CLOSED.includes(r.state);
  return { on, at: on ? r.follow_at : null, waitingOn: on ? r.follow_on : null, n: r.follow_n, unattended: on && r.state === 'sleeping' && !r.follow_at, keep: keepOf(r) };
};

/** Moves a time into working hours (weekdays, local time): a follow-up never wakes a session at night or on a weekend. */
export function workTime(d: Date): Date {
  const [from, to] = config.follow.hours;
  const x = new Date(d);
  for (let i = 0; i < 10; i++) {
    const day = x.getDay();
    if (day === 0 || day === 6 || x.getHours() >= to) { x.setDate(x.getDate() + 1); x.setHours(from, 5, 0, 0); continue; }
    if (x.getHours() < from) x.setHours(from, 5, 0, 0);
    break;
  }
  return x;
}
const inHours = (h: number) => workTime(new Date(Date.now() + h * 3600_000)).toISOString();
const defaultDelay = (n: number) => config.follow.delaysH[Math.min(n, config.follow.delaysH.length - 1)] ?? 24;
const fmt = (iso: string) => { const d = new Date(iso); const p = (n: number) => String(n).padStart(2, '0'); return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`; };

/** The session (or the user) names when to look again and what the task waits for. */
export function setFollow(task: string, hours: number, waitingOn?: string | null, by: 'session' | 'you' = 'session', onUser?: boolean): { ok: boolean; at?: string; error?: string } {
  const r = getRow(task);
  if (!r || CLOSED.includes(r.state)) return { ok: false, error: `${task} is not open` };
  const at = inHours(Math.min(Math.max(hours, 0.25), 24 * 30));
  db.prepare('UPDATE tasks SET follow = 1, follow_at = ?, follow_on = COALESCE(?, follow_on) WHERE id = ?').run(at, waitingOn?.trim() || null, task);
  if (waitingOn?.trim() || onUser !== undefined) kv.set(WHO(task), onUser === undefined ? null : onUser ? 'you' : 'other');
  void import('./tasks.ts').then((t) => t.taskEvent(task, 'state', by === 'you' ? L(`你设定了下次跟进：${fmt(at)}`, `You set the next follow-up: ${fmt(at)}`) : L(`下次跟进：${fmt(at)}`, `Next follow-up: ${fmt(at)}`), waitingOn?.trim() ? L(`正在等待：${waitingOn.trim()}`, `Waiting for: ${waitingOn.trim()}`) : null));
  changed('tasks');
  return { ok: true, at };
}

/** What is left, kept when a session reports its part done: shown as what the task waits for. */
export function setWaiting(task: string, waitingOn: string, onUser?: boolean) {
  kv.set(WHO(task), onUser === undefined ? null : onUser ? 'you' : 'other');
  db.prepare('UPDATE tasks SET follow_on = ? WHERE id = ?').run(waitingOn.trim().slice(0, 400), task);
}

/** Something new happened on the task (the user spoke or decided, a message came in): the count starts over and the set time is dropped. */
export function touched(task: string) {
  // Something moved: the looks on its wait start over. ("What now?" stays asked for what it was asked about: your
  // own answer to that question is activity too, and must not make it come back; it is asked again once the task is
  // stuck on something else.)
  if (kv.get(`follow.waits.${task}`) != null) kv.set(`follow.waits.${task}`, null);
  const r = db.prepare('UPDATE tasks SET follow_n = 0, follow_at = NULL WHERE id = ? AND (follow_n != 0 OR follow_at IS NOT NULL)').run(task);
  if (r.changes) changed('tasks');
}

/** The user: stop following this task (he handles it), or follow it again. */
export function setOn(task: string, on: boolean) {
  db.prepare('UPDATE tasks SET follow = ?, follow_at = NULL, follow_n = 0 WHERE id = ?').run(on ? 1 : 0, task);
  void import('./tasks.ts').then((t) => t.taskEvent(task, 'state', on ? L('已重新交给 LazyWhale 跟进', 'LazyWhale follows this task again') : L('由你自行跟进，LazyWhale 不再主动跟进这个任务', 'You follow this task yourself; LazyWhale stops chasing it'), null));
  changed('tasks');
}

/** The user: keep this task and follow it up after its part is done, or let it end there (the "Follow up" box). */
export function setKeep(task: string, keep: boolean): boolean {
  const r = getRow(task);
  if (!r || CLOSED.includes(r.state)) return false;
  if (keepOf(r) === keep && r.follow_keep != null) return true;
  db.prepare('UPDATE tasks SET follow_keep = ? WHERE id = ?').run(keep ? 1 : 0, task);
  void import('./tasks.ts').then((t) => t.taskEvent(task, 'state', keep
    ? L('你勾选了跟进：这部分完成后任务保留，LazyWhale 继续跟进', 'You ticked Follow up: the task stays after its part is done and LazyWhale follows it up')
    : L('你取消了跟进：这部分完成、只剩他人的事项时，任务就会结束', 'You unticked Follow up: the task ends once its part is done and only other people\'s part is left'), null));
  changed('tasks');
  return true;
}

/**
 * The session says the task waits on someone (follow_up) but the task is not one that is kept: with nothing of it
 * waiting on the user, that is where it ends. False when it is kept, or a card or question of it is still open.
 */
export async function endsHere(task: string): Promise<boolean> {
  const r = getRow(task);
  if (!r || r.resident || CLOSED.includes(r.state) || keepOf(r)) return false;
  const open = (db.prepare("SELECT (SELECT COUNT(*) FROM actions WHERE task = ? AND state IN ('pending','approved')) + (SELECT COUNT(*) FROM asks WHERE task = ? AND status = 'open') AS n").get(task, task) as { n: number }).n;
  return !open;
}

const BACKLOG = 'follow.backlog';

/**
 * Every minute: tasks asleep with no time get one, and the ones whose time has come go into the inbox (two at most a
 * minute, so follow-ups never crowd out other work). Returns how many it queued.
 */
export async function tick(): Promise<number> {
  if (!config.follow.enabled) return 0;
  const rows = db.prepare("SELECT * FROM tasks WHERE follow = 1 AND resident = 0 AND state IN ('sleeping','running','waiting')").all() as Row[];
  // A set time that passed while the session was awake anyway, or while a card waits on the user: nothing to chase.
  for (const r of rows) if (r.state !== 'sleeping' && r.follow_at && r.follow_at <= now()) db.prepare('UPDATE tasks SET follow_at = NULL WHERE id = ?').run(r.id);
  await endQuiet(rows).catch((e) => console.warn('follow-up: ending quiet tasks failed', (e as Error).message));
  const lone = rows.filter((r) => r.state === 'sleeping' && !r.follow_at && getRow(r.id)?.state === 'sleeping').sort((a, b) => a.updated_at.localeCompare(b.updated_at));
  if (lone.length) {
    // The first time, everything already asleep is spread out, longest untouched first, so they do not all wake at once.
    const backlog = !kv.get<string>(BACKLOG);
    const perDay = Math.max(1, config.follow.backlogPerDay);
    const st = db.prepare('UPDATE tasks SET follow_at = ? WHERE id = ?');
    lone.forEach((r, i) => {
      if (!backlog) { st.run(inHours(defaultDelay(r.follow_n)), r.id); return; }
      const start = workTime(new Date(Date.now() + 10 * 60_000));
      let at = new Date(start);
      for (let d = 0; d < Math.floor(i / perDay); d++) { at.setDate(at.getDate() + 1); at = workTime(at); }
      at = new Date(at.getTime() + (i % perDay) * 30 * 60_000);
      st.run(workTime(at).toISOString(), r.id);
    });
    if (backlog) kv.set(BACKLOG, now());
    changed('tasks');
  }
  const due = (db.prepare("SELECT id, follow_at FROM tasks WHERE follow = 1 AND resident = 0 AND state = 'sleeping' AND follow_at IS NOT NULL AND follow_at <= ? ORDER BY follow_at LIMIT 2").all(now()) as { id: string; follow_at: string }[]);
  const { put } = await import('./inbox.ts');
  let n = 0;
  for (const r of due) if (put({ id: `follow:${r.id}:${r.follow_at}`, source: 'lazywhale', kind: 'follow', task: r.id, urgent: true })) n++;
  return n;
}

/** What the outside says about a task: the lines a model or a session reads, a mark that changes when any state does, and whether all of it has ended. */
export interface Seen { text: string; mark: string; settled: boolean; open: string[] }
const PR_ENDED = ['MERGED', 'CLOSED'];
let reader = async (task: string): Promise<Seen> => {
  try {
    const { taskLinks, prRefs } = await import('./taskLinks.ts');
    const seen = seenOf(await taskLinks(task, true));
    // A PR that could not be read (GitHub refused, the network) is not a PR that ended.
    if (seen.settled && (await taskLinks(task)).prs.length < prRefs(task).length) seen.settled = false;
    return seen;
  } catch { return { text: '', mark: '', settled: false, open: [] }; }
};
export function seenOf(l: { tickets: { key: string; status: string; statusCategory: string | null; assignee: string | null; title: string }[]; prs: { repo: string; n: string; state: string; reviewDecision: string | null; myReview: string | null; base: string; title: string }[] }): Seen {
  const text = [...l.tickets.map((t) => `- ticket ${t.key} [${t.status}${t.assignee ? `, assignee ${t.assignee}` : ''}] ${t.title}`),
    ...l.prs.map((p) => `- PR ${p.repo}#${p.n} [${p.state}${p.reviewDecision ? `, ${p.reviewDecision}` : ''}${p.myReview ? `, ${ME}'s review: ${p.myReview}` : ''}] → ${p.base}: ${p.title}`)].join('\n');
  const mark = [...l.tickets.map((t) => `${t.key}=${t.status}`), ...l.prs.map((p) => `${p.repo}#${p.n}=${p.state}/${p.reviewDecision ?? ''}`)].sort().join(' ');
  // Jira's own category says a status is an end state (Released, QA Verified, Duplicate, ...), whatever a workflow names it.
  const open = l.tickets.filter((t) => t.statusCategory !== 'done').map((t) => t.key);
  const settled = l.tickets.length + l.prs.length > 0 && !open.length && l.prs.every((p) => PR_ENDED.includes(p.state));
  return { text, mark, settled, open };
}
/** Tests replace the read of Jira and GitHub. */
export const setReader = (f: typeof reader) => { reader = f; };

const schema = {
  type: 'object',
  properties: { wake: { type: 'boolean' }, why: { type: 'string' }, again_hours: { type: 'number' } },
  required: ['wake', 'why'],
};
let asker = async (r: Row, left: string, known: string): Promise<{ wake: boolean; why: string; again_hours?: number }> => {
  const zh = getSettings().lang === 'zh';
  const prompt = `You work inside LazyWhale, the task cockpit of ${ME}, ${ROLE}. A task is open but its Claude session is asleep. It is time to follow up on it. Waking the session costs real money, so decide whether that is needed now.
- wake = true: something it waited for seems to have happened (a PR merged or closed, a ticket moved or closed, a review came), or it has waited long enough that someone should be nudged, or the facts below cannot tell.
- wake = false: it is plainly still waiting for the same thing and nothing changed; looking again later is enough. Give again_hours (4 to 168).
"why": one short sentence in ${zh ? 'Chinese' : 'English'}.

${people()}
Task ${r.id}: ${r.title}
So far: ${(r.summary ?? '').replace(/\s+/g, ' ').slice(0, 600) || '(nothing reported)'}
What is left: ${left || '(not stated)'}
Waiting for: ${r.follow_on ?? '(not stated)'}
Last activity: ${r.updated_at.slice(0, 16)}Z (now ${now().slice(0, 16)}Z). Follow-ups so far with nothing new: ${r.follow_n}.
What LazyWhale read just now:
${known || '(no ticket or PR found for this task)'}`;
  const out = await sh(config.claude, ['-p', '--model', config.dispatchModel, '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--json-schema', JSON.stringify(schema), prompt],
    { cwd: join(config.dataDir, 'dispatch'), timeoutMs: 120_000 });
  const j = JSON.parse(out.stdout) as { structured_output?: { wake: boolean; why: string; again_hours?: number } };
  if (!j.structured_output) throw new Error('no answer');
  return j.structured_output;
};
/** Tests replace the model call. */
export const setAsker = (f: typeof asker) => { asker = f; };

const leftOf = (task: string) => (db.prepare("SELECT next FROM events WHERE task = ? AND next IS NOT NULL AND owner != 'none' ORDER BY id DESC LIMIT 1").get(task) as { next: string } | undefined)?.next ?? '';

// ---------- why a task is asleep ----------
/*
 * A sleeping task is asleep for one of three reasons, and each has one place where it shows: it waits on someone else or on a date (followed up, above), it waits on the user (a card on the 等你
 * page, below), or it waits for nothing, and then it ends. Before this the only tool was "look again later": on 12-10,
 * 64 tasks were asleep, 17 of them over things that had already happened and 11 over a decision of the user's that
 * no card showed.
 */
const MARK = (task: string) => `follow.mark.${task}`;
const WHO = (task: string) => `follow.who.${task}`;
const SINCE = (task: string) => `follow.since.${task}`;
const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** What is left starts with the user: "Robin 决定…", "你补发…", "等你批…", "waiting on you to …". */
const YOU = new RegExp(`^\\s*(?:还?要?等|wait(?:s|ing)? (?:for|on) )?\\s*(?:${[...[config.me.short, config.me.name].filter(Boolean).map(esc), '你', 'you\\b', 'the user\\b'].join('|')})`, 'i');

/**
 * What the task waits for: what it named (follow_up, report_done's `left`), else its latest open next step. `at`: since
 * when it has waited for this; `last`: when its session last said so (a session woken for a look says it again).
 */
function waitOf(r: Row): { on: string; at: string; last: string } {
  const on = r.follow_on?.trim() ?? '';
  if (!on) {
    const e = db.prepare("SELECT next, at FROM events WHERE task = ? AND next IS NOT NULL AND owner != 'none' ORDER BY id DESC LIMIT 1").get(r.id) as { next: string; at: string } | undefined;
    return { on: e?.next ?? '', at: e?.at ?? r.updated_at, last: e?.at ?? r.updated_at };
  }
  const said = db.prepare('SELECT MIN(at) AS first, MAX(at) AS last FROM events WHERE task = ? AND (text IN (?, ?, ?) OR next = ?)').get(r.id, `正在等待：${on}`, `在等：${on}`, `Waiting for: ${on}`, on) as { first: string | null; last: string | null };
  let known = kv.get<{ on: string; at: string }>(SINCE(r.id));
  // First seen: the time the task first said so (its timeline), else now.
  if (known?.on !== on) { known = { on, at: said.first ?? now() }; kv.set(SINCE(r.id), known); }
  return { on, at: known.at, last: said.last ?? known.at };
}

/**
 * The task waits on the user, not on anyone else: its session said so (follow_up / report_done `on_user`), or what is
 * left reads that way. Not once he has spoken to the task since: then the next move is the session's.
 */
export function waitsOnYou(r: Row): boolean {
  const who = kv.get<string>(WHO(r.id));
  const w = waitOf(r);
  if (who ? who !== 'you' : !YOU.test(w.on)) return false;
  const replied = kv.get<string>(`reply.${r.id}`);
  return !(replied && replied > w.last);
}

/** Tasks with something that blocks on the user already (a card, a question, an approval not run): they are attended. */
function blockedIn(items: readonly QueueItem[]): Set<string> {
  const out = new Set<string>();
  for (const q of items) if (q.task && q.kind !== 'yours' && waitLevelOf(q) === 'block') out.add(q.task);
  for (const r of db.prepare("SELECT DISTINCT task FROM actions WHERE task IS NOT NULL AND state IN ('pending','approved') UNION SELECT DISTINCT task FROM asks WHERE task IS NOT NULL AND status = 'open'").all() as { task: string }[]) out.add(r.task);
  return out;
}
const blocking = async (task: string) => blockedIn((await import('./tasks.ts')).buildQueue()).has(task);

const quietSince = (r: Row) => (db.prepare('SELECT MAX(updated_at) AS at FROM sessions WHERE task = ?').get(r.id) as { at: string | null }).at ?? r.updated_at;
const sleepers = () => (db.prepare("SELECT * FROM tasks WHERE follow = 1 AND resident = 0 AND pinned = 0 AND observing = 0 AND state = 'sleeping'").all() as Row[]);

let quietAt = 0;
/**
 * Tasks that sleep over nothing end (every ten minutes; facts in the database only, no model, no network):
 * - a task that is not kept (a review, a reply) whose session handed its part over and went quiet an hour ago. Its
 *   end used to hang on the session calling report_done or follow_up; one that just stopped, or that a new message
 *   reopened after it had ended, stayed asleep for weeks;
 * - any task that named nothing it waits for and whose session has been quiet for `follow.idleEndDays`.
 * Never a pinned or kept-awake task, one with a card or question open, or one that waits on the user (it has a card).
 */
async function endQuiet(rows: Row[]) {
  if (Date.now() - quietAt < 600_000) return;
  quietAt = Date.now();
  const days = config.follow.idleEndDays;
  const asleep = rows.filter((r) => r.state === 'sleeping' && !r.pinned);
  if (!asleep.length) return;
  const { buildQueue, endByWhale } = await import('./tasks.ts');
  const blocked = blockedIn(buildQueue());
  const before = (ms: number) => new Date(Date.now() - ms).toISOString();
  for (const r of asleep) {
    if (blocked.has(r.id) || waitsOnYou(r)) continue;
    const quiet = quietSince(r);
    const idle = days > 0 && quiet < before(days * 864e5);
    if (!keepOf(r)) {
      // Handed over: its latest next step is not the session's own (it reported, and what is left is someone's).
      const owner = (db.prepare('SELECT owner FROM events WHERE task = ? AND next IS NOT NULL ORDER BY id DESC LIMIT 1').get(r.id) as { owner: string | null } | undefined)?.owner;
      const handed = owner === 'you' || owner === 'none';
      if (idle || (handed && quiet < before(3600_000))) endByWhale(r.id, L('这个任务自己的部分已完成，剩下的是他人的事项；评审和回复类任务不保留跟进', 'Its own part is done and what is left is someone else\'s; a review or a reply is not kept for follow-up'));
    } else if (idle && !r.follow_on?.trim()) endByWhale(r.id, L(`会话已 ${days} 天没有活动，也没有说明在等谁`, `Its session has been quiet for ${days} days and it named nothing it waits for`));
  }
}
/** Tests run the pass now. */
export const endQuietNow = async () => { quietAt = 0; await endQuiet(db.prepare("SELECT * FROM tasks WHERE follow = 1 AND resident = 0 AND state = 'sleeping'").all() as Row[]); };

// ---------- cards: what sleeps over the user ----------
const STALE = 'yours:sleepers';
/** Tasks asleep over the same wait on someone else for `follow.staleDays`, longest first. */
function staleSleepers(): { r: Row; on: string; days: number }[] {
  const days = config.follow.staleDays;
  if (!(days > 0)) return [];
  return sleepers().filter((r) => r.follow_on?.trim() && !waitsOnYou(r)).map((r) => ({ r, on: r.follow_on!.trim(), days: Math.floor((Date.now() - Date.parse(waitOf(r).at)) / 864e5) }))
    .filter((x) => x.days >= days).sort((a, b) => b.days - a.days);
}

/**
 * The cards of sleeping tasks (tasks.buildQueue adds them; `items`: the rest of the queue):
 * - one per task that waits on the user with no card of its own. It was only a row under 休眠 before, and a question
 *   he ignored left its task asleep with no end;
 * - one for all the tasks that have waited on the same thing for `follow.staleDays`, instead of a question per task.
 */
export function yoursQueue(items: readonly QueueItem[]): QueueItem[] {
  if (!config.follow.enabled) return [];
  const blocked = blockedIn(items);
  const out: QueueItem[] = [];
  for (const r of db.prepare("SELECT * FROM tasks WHERE follow = 1 AND resident = 0 AND observing = 0 AND state = 'sleeping'").all() as Row[]) {
    if (blocked.has(r.id) || !waitsOnYou(r)) continue;
    const w = waitOf(r);
    out.push({
      id: `yours:${r.id}`, kind: 'yours', urgency: 3, task: r.id, title: L(`${r.id} 在等你：${r.title}`, `${r.id} waits on you: ${r.title}`),
      body: [w.on, r.summary?.trim() ? L(`目前进展：${r.summary.trim().slice(0, 500)}`, `So far: ${r.summary.trim().slice(0, 500)}`) : ''].filter(Boolean).join('\n\n'),
      source: 'LazyWhale', createdAt: w.at,
      options: [{ id: 'done', label: L('已处理，结束任务', 'Handled: close the task') }, { id: 'self', label: L('我自己跟进，不用提醒', "I'll follow it myself")}],
    });
  }
  const stale = staleSleepers();
  if (stale.length) out.push({
    id: STALE, kind: 'yours', urgency: 3, task: null, title: L(`${stale.length} 个任务等待同一件事已超过 ${config.follow.staleDays} 天`, `${stale.length} task(s) have waited on the same thing for over ${config.follow.staleDays} days`),
    body: stale.map((x) => L(`- ${x.r.id} ${x.r.title}（${x.days} 天）：正在等待 ${x.on.slice(0, 120)}`, `- ${x.r.id} ${x.r.title} (${x.days} days): waiting for ${x.on.slice(0, 120)}`)).join('\n'),
    source: 'LazyWhale', createdAt: new Date(Date.parse(waitOf(stale[0]!.r).at) + config.follow.staleDays * 864e5).toISOString(), meta: { digest: true, tasks: stale.map((x) => x.r.id) },
    options: [{ id: 'keep', label: L('全部保留，两周后再问', 'Keep them all; ask again in two weeks'), recommended: true }, { id: 'end', label: L('全部结束', 'Close them all')}],
  });
  return out;
}

/** The user's choice on one of these cards; his own words go to the task's session. */
export async function resolveYours(id: string, optionId?: string, text?: string): Promise<boolean> {
  const tasks = await import('./tasks.ts');
  if (id === STALE) {
    const stale = staleSleepers();
    if (optionId === 'end') for (const x of stale) tasks.reportDone(x.r.id, L(`等待 ${x.days} 天没有变化，你选择了结束`, `Waited ${x.days} days with no change; you chose to close it`), null, { byYou: true });
    else for (const x of stale) kv.set(SINCE(x.r.id), { on: x.on, at: now() });
    changed('tasks');
    return true;
  }
  const task = id.slice('yours:'.length);
  const r = getRow(task);
  if (!r) return false;
  if (text?.trim()) await tasks.sendToTask(task, text.trim());
  else if (optionId === 'done') tasks.reportDone(task, L('需要你处理的一步已经完成，任务结束', 'You handled the step it waited on you for; closed'), null, { byYou: true });
  else if (optionId === 'self') setOn(task, false);
  else return false;
  changed('tasks');
  return true;
}

const ASK = (id: string) => `follow.ask.${id}`;

/**
 * One follow-up of a task. `force` (the user pressed 现在就跟进): wake its session whatever the count and the facts say.
 * Returns what it did, for the inbox record.
 */
export async function run(task: string, opts: { force?: boolean } = {}): Promise<string> {
  const r = getRow(task);
  if (!r || !r.follow || r.resident || CLOSED.includes(r.state) || r.state === 'proposed' || r.state === 'ready') return 'not open';
  const { taskEvent, sendToTask, endByWhale } = await import('./tasks.ts');
  if (!opts.force) {
    // Awake, or a card waits on the user: the task is attended; the time is dropped and set again when it sleeps.
    if (r.state !== 'sleeping') { db.prepare('UPDATE tasks SET follow_at = NULL WHERE id = ?').run(task); return `attended (${r.state})`; }
    // It waits on the user and says so on the 等你 page (yoursQueue): nothing to chase, no question to add, no session to wake.
    if (waitsOnYou(r)) { db.prepare('UPDATE tasks SET follow_at = ? WHERE id = ?').run(inHours(168), task); return 'waits on the user'; }
    if (r.follow_n >= config.follow.maxTries) return askedAbout(r) ? weekly(r) : askUser(r);
  }
  const left = r.follow_on ?? leftOf(task);
  const seen = await reader(task);
  const known = seen.text;
  const n = r.follow_n + 1;
  // Set when this look ends a run of "still waiting on the same thing": the session is woken to remind them.
  let remind = '';
  // Set when everything the task is about has ended: the session is woken once to wrap up.
  let wrapUp = false;
  if (!opts.force) {
    const same = !!seen.mark && kv.get<string>(MARK(task)) === seen.mark;
    kv.set(MARK(task), seen.mark || null);
    let j: { wake: boolean; why: string; again_hours?: number } | null;
    if (seen.settled && !same) {
      // Facts, no model: every ticket is in an end state and every PR merged or closed. A task that is not kept (a
      // review, a reply) ends here; any other is woken once to wrap up, since only its session knows what else is left.
      if (!keepOf(r) && !(await blocking(task))) {
        endByWhale(task, L('相关工单都已结束，PR 都已合并或关闭', 'Every ticket it is about has ended and every PR is merged or closed'), known);
        return 'ended: all settled';
      }
      wrapUp = true;
      j = { wake: true, why: 'settled' };
    } else if (same) {
      // Nothing moved since the last look: no model call, no wake. Each look on the same state waits longer.
      j = { wake: false, why: L('工单和 PR 的状态与上次查看时相同', 'The tickets and PRs are as they were at the last look') };
    } else j = await asker(r, left, known).catch((e) => { console.warn(`follow-up read for ${task} failed`, (e as Error).message); return null; });
    if (j && !j.wake) {
      const on = r.follow_on?.trim() ?? '';
      if (on) {
        // The task said what it waits for, and it still waits: that is not the task going quiet, so it does not
        // count towards "followed up N times with nothing new" (it used to, and a task that rightly waited on a
        // person got the "what now?" question after three looks). It has its own count: at maxTries looks on the same
        // wait a reminder is due, and the session is woken to draft one, which is a card you can approve.
        const w = waitsOf(task, on) + 1;
        const at = inHours(Math.min(Math.max(j.again_hours ?? defaultDelay(w), 4), 168));
        if (w < config.follow.maxTries) {
          kv.set(WAITS(task), { on, n: w });
          db.prepare('UPDATE tasks SET follow_at = ? WHERE id = ?').run(at, task);
          taskEvent(task, 'state', L(`LazyWhale 跟进：仍在等待「${on.slice(0, 80)}」（第 ${w} 次查看），未唤醒 Agent，${fmt(at)} 再查看`, `LazyWhale follow-up: still waiting for "${on.slice(0, 80)}" (look ${w}), session not woken; looking again ${fmt(at)}`), j.why);
          return 'postponed';
        }
        kv.set(WAITS(task), { on, n: 0 });
        remind = on;
      } else {
        const at = inHours(Math.min(Math.max(j.again_hours ?? defaultDelay(n), 4), 168));
        db.prepare('UPDATE tasks SET follow_n = ?, follow_at = ? WHERE id = ?').run(n, at, task);
        taskEvent(task, 'state', L(`LazyWhale 跟进（第 ${n} 次）：仍在等待，未唤醒 Agent，${fmt(at)} 再查看`, `LazyWhale follow-up ${n}: still waiting, session not woken; looking again ${fmt(at)}`), j.why);
        return 'postponed';
      }
    }
  }
  db.prepare('UPDATE tasks SET follow_n = ?, follow_at = NULL WHERE id = ?').run(opts.force || remind ? r.follow_n : n, task);
  taskEvent(task, 'state', opts.force ? L('你让 LazyWhale 立即跟进', 'You had LazyWhale follow up now') : L(`LazyWhale 跟进（第 ${n} 次）：已唤醒 Agent 查看当前进展`, `LazyWhale follow-up ${n}: woke the session to check where things stand`), known || null);
  kv.set(wokeKey(task), now());
  await sendToTask(task, `LazyWhale follow-up${opts.force ? ` (${ME} asked for it now)` : ` #${n}`}: this task is still open and nobody has touched it since ${r.updated_at.slice(0, 16).replace('T', ' ')} UTC.
What was left: ${left || '(you did not say)'}
${known ? `What LazyWhale read just now:\n${known}\n` : ''}Check where things stand now (read first: the ticket, the PRs, the thread). Then end this turn in exactly one of these ways:
1. Nothing is left: wrap up and call report_done without \`left\`.
2. There is a next step you can take: take it (outward writes through the gate as usual), then report as usual.
3. It still waits on someone or something: call follow_up with when to look again and what it waits for. If a reminder to that person is due, draft it (through the gate).
4. It needs ${ME}: ask_user.
${wrapUp ? `Every ticket this task is about is in an end state and every PR is merged or closed (above). Unless something else is really left, wrap up and call report_done without \`left\`.\n` : ''}${remind ? `LazyWhale has looked ${config.follow.maxTries} times and it still waits for "${remind}". A reminder to them is due: draft it now (through the gate, so ${ME} approves it), unless you find it is no longer needed.\n` : ''}Tell ${ME} in one line what you found. Do not redo work that is already done.`, { fromWhale: true });
  return remind ? 'woke the session to remind' : wrapUp ? 'woke the session to wrap up' : 'woke the session';
}

/** How many looks in a row found the task still waiting for the same thing (its own `follow_up(waiting_on)`). */
const WAITS = (task: string) => `follow.waits.${task}`;
const waitsOf = (task: string, on: string) => { const w = kv.get<{ on: string; n: number }>(WAITS(task)); return w && w.on === on ? w.n : 0; };
/**
 * "What now?" is asked once for what a task is stuck on. Asked again each time the count filled up, the same question
 * came back every three looks: after "keep following up" (which starts the count over) and after Ignore (which
 * answers nothing). Once asked, LazyWhale just keeps looking, once a week, until the task is stuck on something else (what
 * it waits for changed) or you close it.
 */
const ASKED = (task: string) => `follow.asked.${task}`;
// What it said it waits for ('' when it never said). Not the timeline's latest "next step": asking the question writes one.
const stuckOn = (r: Row) => (r.follow_on ?? '').trim().slice(0, 200);
const askedAbout = (r: Row) => kv.get<string>(ASKED(r.id)) === stuckOn(r);
async function weekly(r: Row): Promise<string> {
  const at = inHours(168);
  db.prepare('UPDATE tasks SET follow_at = ? WHERE id = ?').run(at, r.id);
  (await import('./tasks.ts')).taskEvent(r.id, 'state', L(`LazyWhale 跟进：没有新进展，已经问过你一次，不再询问；${fmt(at)} 再查看`, `LazyWhale follow-up: nothing new, and you were asked once already; looking again ${fmt(at)}`), null);
  return 'weekly';
}

/** Enough follow-ups with nothing new: the user decides what happens to the task. */
async function askUser(r: Row): Promise<string> {
  kv.set(ASKED(r.id), stuckOn(r));
  const { ask } = await import('./mcpApi.ts');
  const left = r.follow_on ?? leftOf(r.id);
  const id = ask({
    task: r.id, source: 'LazyWhale', blocking: false,
    question: L(`${r.id} 跟进 ${r.follow_n} 次都没有新进展，如何处理？`, `${r.id} was followed up ${r.follow_n} times with nothing new. What now?`),
    detail: L(`${r.title}${left ? `\n\n剩余事项：${left}` : ''}`, `${r.title}${left ? `\n\nLeft: ${left}` : ''}`),
    options: [
      { label: L('继续跟进', 'Keep following up'), recommended: true },
      { label: L('结束这个任务', 'Close this task') },
      { label: L('由你自行处理', 'You handle it yourself'), description: L('任务保留，LazyWhale 不再主动跟进', 'The task stays; LazyWhale stops chasing it') },
    ],
  });
  kv.set(ASK(id), r.id);
  db.prepare('UPDATE tasks SET follow_at = NULL WHERE id = ?').run(r.id);
  return 'asked the user';
}

/** The user's answer to LazyWhale's own question. True when the question was one of these (it is not typed into the session). */
export async function onAnswer(askId: string, answer: string | null): Promise<boolean> {
  const task = kv.get<string>(ASK(askId));
  if (!task) return false;
  const tasks = await import('./tasks.ts');
  const a = (answer ?? '').trim();
  if (/^(结束这个任务|close this task)$/i.test(a)) tasks.reportDone(task, L('多次跟进没有新进展，你选择了结束', 'Followed up several times with nothing new; you chose to close it'), null, { byYou: true });
  else if (/^(由你自行处理|你自己处理|我自己处理|you handle it yourself|i will handle it myself)$/i.test(a)) setOn(task, false);
  else {
    db.prepare('UPDATE tasks SET follow_n = 0, follow_at = NULL WHERE id = ?').run(task);
    // His own words instead of an option are an instruction for the task.
    if (a && !/^(继续跟进|keep following up)$/i.test(a)) await tasks.sendToTask(task, a).catch(() => undefined);
  }
  changed('tasks');
  return true;
}

export function startFollow(every: (ms: number, f: () => unknown, first?: number) => void) {
  if (config.follow.enabled) every(60_000, () => tick(), 45_000);
}

// ---------- cards a follow-up made ----------
/*
 * A follow-up wakes a session to see where things stand, and the session often drafts a reminder or asks what to do.
 * Those cards are not something anyone is waiting on right now: the page keeps them apart from the rest (the 跟进 view)
 * so they do not stand in front of what is urgent. A card counts as one when it is made within WOKE_MS of the wake-up
 * and you have not spoken to the task since (then the session works for you again).
 */
const WOKE_MS = 45 * 60_000;
const wokeKey = (task: string) => `follow.woke.${task}`;
/** 'follow' for a card this task's session makes now, when a follow-up woke it; null otherwise. */
export function originFor(task: string | null, at = Date.now()): 'follow' | null {
  const woke = task ? kv.get<string>(wokeKey(task)) : null;
  return woke && at - Date.parse(woke) < WOKE_MS ? 'follow' : null;
}
/** You spoke to the task: what its session makes from here on is for you, not a follow-up's. */
export const clearWoke = (task: string) => { if (kv.get(wokeKey(task))) kv.set(wokeKey(task), null); };
/**
 * Cards made before this was recorded: made within WOKE_MS after a follow-up woke their session, and the waiting cards
 * that replaced one of those (a recheck, a rewrite). Run at start; a second pass finds nothing.
 */
export function markEarlierFollowUps(): number {
  const where = (t: string) => `origin IS NULL AND EXISTS (SELECT 1 FROM events e WHERE e.task = ${t}.task AND e.kind = 'state'
    AND (e.title LIKE 'LazyWhale follow-up%woke the session%' OR e.title LIKE 'LazyWhale 跟进%叫醒 session%' OR e.title LIKE 'LazyWhale 跟进%已唤醒 Agent%' OR e.title LIKE 'You had LazyWhale follow up now%' OR e.title LIKE '你让 LazyWhale 现在跟进%' OR e.title LIKE '你让 LazyWhale 立即跟进%')
    AND julianday(${t}.created_at) - julianday(e.at) BETWEEN 0 AND ${WOKE_MS / 864e5})`;
  return db.prepare(`UPDATE actions SET origin = 'follow' WHERE ${where('actions')}`).run().changes
    + db.prepare(`UPDATE actions SET origin = 'follow' WHERE state = 'pending' AND origin IS NULL AND EXISTS (SELECT 1 FROM actions o WHERE o.origin = 'follow'
      AND o.state = 'superseded' AND o.fingerprint = actions.fingerprint AND o.n < actions.n AND (instr(o.reject_reason, actions.id || ' ') OR instr(o.reject_reason, actions.id || ':')))`).run().changes
    + db.prepare(`UPDATE asks SET origin = 'follow' WHERE status = 'open' AND ${where('asks')}`).run().changes;
}

import { deferredUntil } from './cardMarks.ts';
import { L } from './i18n.ts';
import { names } from './slackNames.ts';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { HarnessVersion, Priority, QueueItem, TaskDetail, TaskEvent, TaskState, TaskSummary } from '@ws/shared';
import { LIVE_STATES, waitCounts } from '@ws/shared';
import { checkWorkspace, requireWorkspace } from './workspace.ts';
import { config, ME } from './config.ts';
import { db, kv, now } from './db.ts';
import { changed } from './bus.ts';
import { run } from './sh.ts';
import { desktopNotify } from './notify.ts';
import { tmux, safeName } from './tmux.ts';
import { CLAUDE, hasMessages, known as knownExecutor } from './core/executors.ts';
import { hold, keepTranscripts, nestedWorktrees, processesIn, releaseAll, resourcesFor, teardownBlockers } from './ledger.ts';
import { BLANK_TITLE, BLANK_TITLES, getTemplate, sessionRole } from './templates.ts';
import { actionsFor, expireFor, pendingQueue } from './gate.ts';
import { askQueue, dismissAsksFor } from './mcpApi.ts';
import { endFor as endPlans, planQueue } from './plans.ts';
import { lookQueue } from './outcomes.ts';
import { keepSession, keptFor, restoreTranscript } from './core/conversations.ts';
import { agentAvailable, canWake, claudeRunning, clearTask, endForeign, isAsleep, isClosing, isResuming, isResumable, listSessions, markStopped, ready, resumeSession, sendMessage, sendOrQueue, sessionQueue, sessionsForTask, sleepSessions, startSession, transcriptOf, wakeSession } from './sessions.ts';
import { cardKindOff, pluginCards } from './core/plugins.ts';
import { ask } from './core/bus.ts';
import { pausedWhy } from './core/accountRoute.ts';
import { loginCards } from './core/loginExpiry.ts';
import { editUpNext, isHandsOn, memoryFull, queuedFor, queuedSessions, upNext } from './core/slots.ts';
import { getSettings } from './settings.ts';
import { relatedOf } from './related.ts';
import { listTaskChat } from './taskChat.ts';
import { followOf, keepOf, setFollow, setWaiting, touched, yoursQueue } from './follow.ts';
import { addResult, linksOf } from './results.ts';

/*
 * Tasks: the unit the page shows and the unit that owns resources. A task gets its own git worktree of the workspace
 * repo and one Claude session in it; everything it takes goes into the ledger (ledger.ts). When it ends (report_done,
 * or you drop it) a grace period runs, then teardown releases every ledger row. Teardown stops when it finds work
 * that isn't pushed: the task goes to "blocked" and waits for your call.
 */

interface Row {
  id: string; n: number; title: string; goal: string; template: string; source_key: string | null; source_url: string | null;
  state: TaskState; priority: Priority; project: string | null; workdir: string | null; summary: string | null;
  created_at: string; updated_at: string; closed_at: string | null; teardown_at: string | null; resident: number; tags: string; pinned: number;
  harness: string | null; observing: number; follow: number; follow_keep: number | null; follow_at: string | null; follow_on: string | null; follow_n: number;
  executor: string;
}

const getRow = (id: string) => db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Row | undefined;
const setState = (id: string, state: TaskState, extra: Partial<Row> = {}) => {
  // A closed task is no longer followed up; one that opens again is.
  const patch: Partial<Row> = { ...extra, state, ...(['done', 'dropped', 'archived'].includes(state) ? { follow: 0, follow_at: null } : {}) };
  const keys = Object.keys(patch);
  db.prepare(`UPDATE tasks SET ${keys.map((k) => `${k} = @${k}`).join(', ')}, updated_at = @u WHERE id = @id`).run({ ...patch, id, u: now() });
  changed('tasks');
};

export function taskEvent(task: string, kind: TaskEvent['kind'], title: string, text: string | null, extra: { url?: string | null; tag?: string | null; source?: string | null; next?: string | null; owner?: string | null } = {}) {
  db.prepare('INSERT INTO events (task, kind, title, text, url, tag, source, next, owner, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(task, kind, title, text, extra.url ?? null, extra.tag ?? null, extra.source ?? null, extra.next ?? null, extra.owner ?? null, now());
  db.prepare('UPDATE tasks SET updated_at = ? WHERE id = ?').run(now(), task);
  changed('events');
  changed('tasks');
}

export function eventsFor(task: string, limit = 300): TaskEvent[] {
  return (db.prepare('SELECT id, task, kind, title, text, url, tag, source, at FROM events WHERE task = ? ORDER BY id DESC LIMIT ?').all(task, limit) as TaskEvent[])
    .map((e) => ({ ...e, title: names(e.title), text: names(e.text) }));
}

/** You said something to the task (typed into its session or answered its question): a "your move" next step is over. */
export const markYouReplied = (task: string) => { kv.set(`reply.${task}`, now()); changed('tasks'); };

function latestNext(task: string): TaskSummary['next'] {
  const r = db.prepare("SELECT next, owner, at FROM events WHERE task = ? AND next IS NOT NULL ORDER BY id DESC LIMIT 1").get(task) as { next: string; owner: string | null; at: string } | undefined;
  if (!r) return null;
  if (r.owner === 'none') return null;
  const owner = (r.owner === 'you' ? 'you' : r.owner === 'none' ? 'none' : 'claude') as 'you' | 'claude' | 'none';
  const replied = kv.get<string>(`reply.${task}`);
  if (owner === 'you' && replied && replied > r.at) return null;
  return { owner, text: r.next };
}
const lastNote = (task: string) => (db.prepare("SELECT title FROM events WHERE task = ? AND kind IN ('progress','state','action') ORDER BY id DESC LIMIT 1").get(task) as { title: string } | undefined)?.title ?? null;

// ---------- the queue: everything that waits for you ----------

export function buildQueue(): QueueItem[] {
  const items: QueueItem[] = [...planQueue(), ...lookQueue(), ...pendingQueue(), ...askQueue(), ...sessionQueue(), ...pluginCards(), ...loginCards()];
  // Sleeping tasks that wait on you with no card of their own, and the list of the ones long asleep (follow.ts).
  items.push(...yoursQueue(items));
  for (const r of db.prepare("SELECT * FROM tasks WHERE state IN ('blocked','proposed') AND observing = 0 ORDER BY n").all() as Row[]) {
    if (r.state === 'blocked') {
      items.push({
        id: `teardown:${r.id}`, kind: 'teardown', urgency: 2, task: r.id, title: L(`${r.id} 已结束，但有未保存的工作`, `${r.id} ended, but it has unsaved work`),
        body: (kv.get<string[]>(`blockers.${r.id}`) ?? []).join('\n'), source: 'LazyWhale', createdAt: r.updated_at,
        options: [{ id: 'resume', label: L('让它先推送', 'Let it push first'), recommended: true }, { id: 'force', label: L('放弃，直接清理', 'Discard and clean up') }, { id: 'keep', label: L('先保留', 'Keep for now') }],
      });
    } else {
      items.push({
        id: `task:${r.id}`, kind: 'task', urgency: 3, task: r.id, title: r.title, body: r.goal, url: r.source_url ?? undefined,
        source: getTemplate(r.template).label, createdAt: r.created_at,
        options: [{ id: 'go', label: L('开始', 'Start'), recommended: true }, { id: 'drop', label: L('不做了', 'Skip') }],
      });
    }
  }
  // The session's reply that came with these cards (see sessions.ts Stop): shown with them, gone once none waits.
  for (const task of new Set(items.map((i) => i.task).filter(Boolean) as string[])) {
    const note = kv.get<{ text: string; at: string; cards: string[] }>(`turnNote.${task}`);
    if (!note) continue;
    const first = items.find((i) => note.cards.includes(i.id));
    if (first) first.meta = { ...(first.meta ?? {}), turnNote: note.text, turnNoteAt: note.at };
  }
  const rank = (i: QueueItem) => i.urgency * 10 + (i.kind === 'action' ? 0 : 1);
  for (const q of items) { const u = deferredUntil(q.id); if (u !== undefined) q.deferredUntil = u; }
  // Cards of a plugin that is not running are left out (core/plugins.ts `cards`).
  return items.filter((i) => !cardKindOff(i.kind)).sort((a, b) => rank(a) - rank(b) || a.createdAt.localeCompare(b.createdAt));
}

// ---------- listing ----------

function harnessOf(id: string | null) {
  return id ? ((db.prepare('SELECT id, workspace, lazywhale, override, model, cli FROM harness WHERE id = ?').get(id) as HarnessVersion | undefined) ?? null) : null;
}

function toSummary(r: Row, queue: QueueItem[], sessions: ReturnType<typeof listSessions>): TaskSummary {
  return {
    id: r.id, title: r.title, goal: r.goal, template: r.template, sourceKey: r.source_key, sourceUrl: r.source_url,
    state: r.state, priority: r.priority, project: r.project, workdir: r.workdir, createdAt: r.created_at, updatedAt: r.updated_at,
    closedAt: r.closed_at, teardownAt: r.teardown_at,
    // The same rule as the 等你 page (shared/waiting.ts): what blocks now, what is only to read, what you put aside.
    ...((c) => ({ needsYou: c.block, toRead: c.read, later: c.later }))(waitCounts(queue, Date.now(), { task: r.id })),
    sessionIds: sessions.filter((s) => s.task === r.id).map((s) => s.id),
    summary: r.summary, next: latestNext(r.id), lastNote: lastNote(r.id), resident: !!r.resident, down: r.resident ? downSince(r.id) : null, pinned: !!r.pinned, refs: refsOf(r),
    tags: tagsOf(r), queuedBy: r.state === 'ready' ? queuedBy(r) : null, follow: followOf(r), harness: harnessOf(r.harness),
    ...(upNext().includes(r.id) ? { upNext: upNext().indexOf(r.id) + 1 } : {}),
    ...(sessions.some((s) => s.task === r.id && isHandsOn(s.id)) ? { handsOn: true } : {}),
    ...((rel) => (rel.length ? { related: rel } : {}))(relatedOf(r.id)),
    ...(queuedSessions().length ? ((n) => (n ? { queuedMessages: n } : {}))(sessions.filter((s) => s.task === r.id).reduce((n, s) => n + queuedFor(s.id).length, 0)) : {}),
    blank: isBlank(r) && LIVE_STATES.includes(r.state), executor: r.executor,
    // Another executor's window shows only its log: there is nothing to attach to.
    attach: r.executor === CLAUDE && (LIVE_STATES.includes(r.state) || r.state === 'blocked') ? attachCommand(r.id) : null,
  };
}

/**
 * What a starting session is told about the tasks linked to its own (related.ts): who they are and where each one
 * stands, so it builds on what they found instead of finding it again.
 */
export function relatedKickoff(id: string): string {
  const rel = relatedOf(id).slice(0, 5);
  if (!rel.length) return '';
  const found = (t: string) => ((db.prepare('SELECT summary FROM tasks WHERE id = ?').get(t) as { summary: string | null } | undefined)?.summary ?? lastNote(t) ?? '').replace(/\s+/g, ' ').trim().slice(0, 700);
  return `\n\nRelated tasks (about the same ticket or PR; LazyWhale kept them apart from this one):\n${rel.map((t) => `- ${t.id} [${t.template}, ${t.state}] ${t.title}${found(t.id) ? `\n  Where it stands: ${found(t.id)}` : ''}`).join('\n')}\nUse what they already found (the cause, the evidence) and check it against the code; do not redo their work, and do not act for them.`;
}

/** Opened with "+" and not given its first instruction yet. */
const isBlank = (r: { template: string; goal: string }) => r.template === 'blank' && !r.goal.trim();

/**
 * Your own terminal (Terminal, iTerm) on the task's session: wake it if it sleeps, then attach to the same tmux session
 * LazyWhale runs it in, so its hooks, the action gate and LazyWhale's tools keep working. Not `claude --resume`: that would be a
 * second Claude process on the same session, without LazyWhale's hooks.
 */
export const attachCommand = (id: string) =>
  `curl -fsS -o /dev/null -X POST http://localhost:${config.port}/api/tasks/${id}/wake && tmux -L ${config.tmuxSocket} attach -t ${safeName(id)}`;

/** Short labels for what a task is about: its source (a PR, a ticket, a Slack thread) and ticket keys it names. */
function refsOf(r: Row): string[] {
  const out: string[] = [];
  const k = r.source_key ?? '';
  if (k.startsWith('gh:')) out.push(k.slice(3));
  else if (k.startsWith('review:')) {
    out.push(k.slice(7));
    const n = /--- PRs of this ticket waiting for your review \((\d+),/.exec(r.goal)?.[1];
    if (n) out.push(`${n} PR`);
  }
  else if (k.startsWith('jira:')) out.push(k.slice(5));
  else if (k.startsWith('slack:')) out.push('Slack');
  for (const m of `${r.title} ${r.goal.slice(0, 600)}`.matchAll(/\b[A-Z][A-Z0-9]{1,9}-\d+\b/g)) if (!out.includes(m[0])) out.push(m[0]);
  return out.slice(0, 3);
}

/**
 * Live tasks, pinned ones, and the ones closed in the last day. It was 3 days: with on-call problems opening and
 * ending all day that was 84 closed tasks in every snapshot (12-10), a fifth of its size. An older one is found by
 * search, and its page still opens (and can reopen it).
 */
export function listTasks(queue = buildQueue()): TaskSummary[] {
  const sessions = (db.prepare('SELECT id, task FROM sessions').all() as { id: string; task: string | null }[]) as ReturnType<typeof listSessions>;
  const rows = db.prepare("SELECT * FROM tasks WHERE observing = 0 AND (state NOT IN ('archived','done','dropped') OR pinned = 1 OR updated_at > ?) ORDER BY n DESC").all(new Date(Date.now() - 864e5).toISOString()) as Row[];
  return rows.map((r) => toSummary(r, queue, sessions));
}

// ---------- observing: a task with no session yet ----------
/*
 * An observing task only gathers what belongs to one thing (its messages, its keys, its timeline) and has no session:
 * the on-call plugin opens one per problem and starts a session only when there is work for one. It is a suggested
 * task (state proposed) with `observing` set, and is left out of the board, the waiting list and the page snapshot:
 * there can be many, and none of them asks anything of the user. Whoever made it shows it (the on-call page).
 */
/** Makes a task that was just created (start: false) an observing one. */
export function observe(id: string) {
  db.prepare("UPDATE tasks SET observing = 1 WHERE id = ? AND state = 'proposed'").run(id);
  changed('tasks');
}
export const isObserving = (id: string) => !!(db.prepare('SELECT observing FROM tasks WHERE id = ?').get(id) as { observing: number } | undefined)?.observing;
/** There is work for a session now: the task joins the board and the queue. `template`: the kind of session it gets. */
export async function startObserved(id: string, why: string, template?: string): Promise<boolean> {
  const r = getRow(id);
  if (!r || !r.observing || r.state !== 'proposed') return false;
  db.prepare("UPDATE tasks SET observing = 0, state = 'ready', template = COALESCE(?, template), updated_at = ? WHERE id = ?").run(template ?? null, now(), id);
  taskEvent(id, 'state', L('开始处理', 'Work starts'), why);
  changed('tasks');
  await startReady();
  return true;
}
/** Nothing is left to watch: the task ends without ever having had a session. It stays off the board. */
export function endObserved(id: string, summary: string): boolean {
  const r = getRow(id);
  if (!r || !r.observing || r.state !== 'proposed') return false;
  setState(id, 'done', { summary, closed_at: now(), teardown_at: now() });
  taskEvent(id, 'state', L('结束（没有需要处理的事项）', 'Ended (nothing needed doing)'), summary, { next: 'none', owner: 'none' });
  return true;
}
/** What was watched came back: an ended observing task watches again. */
export function resumeObserved(id: string, why: string): boolean {
  const r = getRow(id);
  if (!r || !r.observing || r.state !== 'done') return false;
  setState(id, 'proposed', { closed_at: null, teardown_at: null });
  taskEvent(id, 'state', L('再次出现，继续观察', 'It came back: watching again'), why);
  return true;
}

export function getTask(id: string): TaskSummary | null {
  const r = getRow(id);
  return r ? toSummary(r, buildQueue(), db.prepare('SELECT id, task FROM sessions').all() as ReturnType<typeof listSessions>) : null;
}

export function taskDetail(id: string): TaskDetail | null {
  const task = getTask(id);
  if (!task) return null;
  return { task, events: eventsFor(id), resources: resourcesFor(id), actions: actionsFor(id), sessions: sessionsForTask(id), chat: listTaskChat(id), kept: keptFor(id) };
}

/** Running / waiting / sleeping follow from the sessions and the queue; called whenever either changes. */
export function refreshStates(queue: QueueItem[]) {
  let moved = false;
  let requeued = false;
  for (const r of db.prepare("SELECT * FROM tasks WHERE state IN ('running','waiting','sleeping')").all() as Row[]) {
    const ss = sessionsForTask(r.id);
    // Marked running but no session ever came: its start was cut off (LazyWhale restarted while it made the worktree)
    // or failed without a trace. It would hold a session slot and its tag's slot forever; it goes back in the queue.
    if (!ss.length && !r.resident && !startingIds.has(r.id) && Date.now() - Date.parse(r.updated_at) > 3 * 60_000) {
      db.prepare("UPDATE tasks SET state = 'ready', updated_at = ? WHERE id = ?").run(now(), r.id);
      taskEvent(r.id, 'state', L('启动未完成（没有会话），重新排队', 'The start did not finish (no session), queued again'), L('任务标记为运行中之后一直没有会话，可能是 LazyWhale 在启动过程中重启了。', 'It was marked running but never got a session; most likely I restarted in the middle of starting it.'));
      moved = true; requeued = true;
      continue;
    }
    // Not a `yours` card: it is the card of a task that sleeps (follow.ts yoursQueue), made from that state. Counted
    // here it turned the task to waiting, which took the card away, which put the task back to sleep: the task and
    // the 等你 count flipped with every refresh (12-10).
    const waits = queue.some((q) => q.task === r.id && q.kind !== 'task' && q.kind !== 'answer' && q.kind !== 'yours');
    const awake = ss.some((s) => s.state !== 'stopped' && !isAsleep(s.id));
    const next: TaskState = waits ? 'waiting' : ss.length && !awake ? 'sleeping' : 'running';
    if (next !== r.state) { db.prepare('UPDATE tasks SET state = ? WHERE id = ?').run(next, r.id); moved = true; }
  }
  // A task that started waiting on the user just gave its slot back: the next one in the queue can start.
  if (moved) setTimeout(() => void startReady(), 0);
  return moved;
}

// ---------- resident tasks: a watcher with no live session ----------
/*
 * A resident task is a watcher, and it only runs while its Claude process does: a CronCreate job lives inside that
 * process. LazyWhale never puts a resident session to sleep, but the process can still end (a crash, a /exit, a reboot),
 * and nothing said so: M-2's card still said its Jira watch was running the day after it stopped (2026-11-15). Every minute
 * this looks at each live resident task. With no Claude process on two checks in a row it is down: the board shows it
 * (`down`, the session's last sign of life), its timeline says so, and one macOS notification goes out. When a
 * session runs again the outage is over, and the next one notifies again. It does not know a watcher's interval, so a
 * process that runs while its cron has stopped is not seen.
 */
const DOWN = 'resident.down';
interface Down { since: string; seen: number; told: boolean }
const downs = () => kv.get<Record<string, Down>>(DOWN) ?? {};
/** When a resident task's session was last alive, while it is down; null otherwise. */
const downSince = (id: string) => { const d = downs()[id]; return d?.told ? d.since : null; };

const anySessionAlive = async (task: string) => {
  for (const s of sessionsForTask(task)) if (isResuming(s.id) || (await claudeRunning(s.id))) return true;
  return false;
};
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
async function notifyDown(id: string, title: string, since: string) {
  const t = when(since);
  await desktopNotify({ title: 'LazyWhale', subtitle: L('常驻任务已停止', 'Kept-awake task stopped'), body: L(`${id} ${title}：没有运行中的会话（最后一次运行 ${t}）`, `${id} ${title}: no live session (last seen ${t})`),
    tag: `down:${id}`, link: { page: 'task', id } });
}

/** `alive` and `notify` are stand-ins in a test. */
export async function checkResident(alive = anySessionAlive, notify = notifyDown) {
  const before = downs();
  const after: Record<string, Down> = {};
  for (const t of db.prepare("SELECT id, title FROM tasks WHERE resident = 1 AND state IN ('running','waiting','sleeping') ORDER BY n").all() as { id: string; title: string }[]) {
    const was = before[t.id];
    if (startingIds.has(t.id) || (await alive(t.id))) {
      if (was?.told) taskEvent(t.id, 'state', L('会话已恢复运行', 'Its session is running again'), null);
      continue;
    }
    const last = (db.prepare('SELECT MAX(updated_at) AS at FROM sessions WHERE task = ?').get(t.id) as { at: string | null }).at;
    const d: Down = was ? { ...was, seen: was.seen + 1 } : { since: last ?? now(), seen: 1, told: false };
    if (d.seen >= 2 && !d.told) {
      d.told = true;
      taskEvent(t.id, 'state', L('常驻任务没有运行中的会话', 'Kept-awake task has no live session'),
        L(`最后一次活动是 ${when(d.since)}。打开它的终端，或发一条消息，即可唤醒。`, `Last sign of life ${when(d.since)}. Opening its terminal or sending it a message wakes it.`));
      void notify(t.id, t.title, d.since).catch(() => undefined);
    }
    after[t.id] = d;
  }
  if (JSON.stringify(after) !== JSON.stringify(before)) { kv.set(DOWN, after); changed('tasks'); }
}

// ---------- create / start ----------

export interface NewTask { /** Its session may send nothing; the reason it is told (core/noOutward.ts). */ noOutward?: string | null; title: string; goal: string; template?: string; tags?: string[]; sourceKey?: string | null; sourceUrl?: string | null; priority?: Priority; project?: string | null; start?: boolean; /** What runs it: Claude, or an executor of a plugin. */ executor?: string }

export async function createTask(t: NewTask): Promise<{ task: TaskSummary; existed: boolean }> {
  const executor = knownExecutor(t.executor);
  if (t.sourceKey) {
    const dup = db.prepare(`SELECT * FROM tasks WHERE source_key = ? AND state NOT IN ('archived','dropped') ORDER BY n DESC LIMIT 1`).get(t.sourceKey) as Row | undefined;
    if (dup) return { task: getTask(dup.id)!, existed: true };
  }
  const n = ((db.prepare('SELECT MAX(n) AS n FROM tasks').get() as { n: number | null }).n ?? 0) + 1;
  const id = `M-${n}`;
  const at = now();
  const template = getTemplate(t.template ?? 'generic').id;
  const tags = normTags(t.tags ?? config.tagsByTemplate[template] ?? []);
  db.prepare(`INSERT INTO tasks (id, n, title, goal, template, source_key, source_url, state, priority, project, created_at, updated_at, tags, no_outward, executor)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, n, t.title.slice(0, 200), t.goal, template, t.sourceKey ?? null, t.sourceUrl ?? null,
      t.start === false ? 'proposed' : 'ready', t.priority ?? 'today', t.project ?? null, at, at, JSON.stringify(tags), t.noOutward ?? null, executor);
  taskEvent(id, 'state', t.start === false ? L('建议的任务，等你点「开始」', 'Suggested task, waiting for you to press Start') : L('任务已创建', 'Task created'), t.goal);
  if (t.start !== false) void startReady();
  return { task: getTask(id)!, existed: false };
}

/**
 * The board's "+": a task with no goal yet, started at once (past the session and tag limits: you asked for it by hand)
 * with no kickoff, so its session sits idle and costs nothing until you speak. Your first message to it, in its
 * terminal, your own terminal or the main chat, becomes the goal (fillBlank). Not followed up until then.
 */
export async function createBlankTask(on?: string): Promise<TaskSummary> {
  const executor = knownExecutor(on);
  // No workspace repo, no task: the page shows what to fix instead of an empty row that never starts.
  await requireWorkspace();
  const n = ((db.prepare('SELECT MAX(n) AS n FROM tasks').get() as { n: number | null }).n ?? 0) + 1;
  const id = `M-${n}`;
  const at = now();
  // Straight to running (not ready), so startReady never picks it up as well while its worktree is being made.
  db.prepare(`INSERT INTO tasks (id, n, title, goal, template, state, priority, created_at, updated_at, tags, follow, executor)
    VALUES (?, ?, ?, '', 'blank', 'running', 'today', ?, ?, '[]', 0, ?)`).run(id, n, BLANK_TITLE(), at, at, executor);
  taskEvent(id, 'state', L('你点 + 新建的空白任务，等你说第一句话', 'Opened with +, waiting for your first instruction'),
    L('在任务的对话、你自己的终端或主会话中说第一句话，它就是这个任务的目标。', 'Your first message, in the task\'s conversation, your own terminal or the main chat, becomes this task\'s goal.'),
    { next: L('请说第一句话：这个任务要做什么', 'Give the first instruction: what this task should do'), owner: 'you' });
  startingIds.add(id);
  void startTaskSession(id, getRow(id)!)
    .catch((e) => {
      setState(id, 'blocked', { summary: L(`启动失败：${(e as Error).message}`, `Start failed: ${(e as Error).message}`) });
      kv.set(`blockers.${id}`, [L(`启动失败：${(e as Error).message}`, `Start failed: ${(e as Error).message}`)]);
      taskEvent(id, 'state', L('启动失败', 'Start failed'), String((e as Error).message));
    })
    .finally(() => { startingIds.delete(id); changed('tasks'); });
  changed('tasks');
  return getTask(id)!;
}

/**
 * The first instruction to a task opened with "+": it becomes the goal, follow-up turns on, and one short call names
 * the task and picks its kind (dispatcher.nameBlank). Anything later is an ordinary message. LazyWhale's own messages never
 * count. Returns whether this was that first instruction.
 */
export function fillBlank(id: string, text: string): boolean {
  const goal = text.trim();
  const r = getRow(id);
  if (!r || !isBlank(r) || !goal || /^LazyWhale\b/.test(goal)) return false;
  const res = db.prepare("UPDATE tasks SET goal = ?, follow = 1, follow_n = 0, updated_at = ? WHERE id = ? AND template = 'blank' AND goal = ''").run(goal, now(), id);
  if (!res.changes) return false;
  taskEvent(id, 'you', L('已收到第一句话，记为目标', 'First instruction received, recorded as the goal'), goal, { next: 'none', owner: 'none' });
  writeRole(id);
  changed('tasks');
  void import('./core/contracts.ts').then((c) => c.nameBlank(id)).catch((e) => {
    // Naming failed: the task works anyway, under the generic kind; the title can be set on its page.
    nameTask(id, null, 'generic');
    taskEvent(id, 'state', L('未能自动拟定标题', 'Could not name the task automatically'), String((e as Error).message).slice(0, 300));
  });
  return true;
}

/** The longest board title kept (characters): room for a ticket key and a full Jira summary. */
export const TITLE_MAX = 200;

/**
 * Names a task opened with "+" once its goal is known: the title (unless you already changed the placeholder) and the
 * kind, which brings its tags (unless you set some).
 */
export function nameTask(id: string, title: string | null, template: string): boolean {
  const r = getRow(id);
  if (!r || r.template !== 'blank') return false;
  const kind = getTemplate(template).id;
  const tags = tagsOf(r).length ? tagsOf(r) : normTags(config.tagsByTemplate[kind] ?? []);
  const t = title?.trim().replace(/\s+/g, ' ').slice(0, TITLE_MAX);
  // The placeholder in either language (the page's language may have changed since the task was opened).
  const keep = !t || !BLANK_TITLES.includes(r.title);
  db.prepare('UPDATE tasks SET template = ?, tags = ?, title = ? WHERE id = ?').run(kind, JSON.stringify(tags), keep ? r.title : t, id);
  writeRole(id);
  if (!keep) taskEvent(id, 'state', L(`LazyWhale 拟定了标题：${t}`, `LazyWhale named it: ${t}`), L(`类型：${getTemplate(kind).label}`, `Kind: ${getTemplate(kind).label}`));
  changed('tasks');
  // A new tag may be at its limit; the task keeps running (it already holds its slot) but the counts change.
  void startReady();
  return true;
}

/** The task's role file, rewritten with its current title and goal: a session reads it at its next start or resume. */
function writeRole(id: string) {
  const r = getRow(id);
  if (!r) return;
  for (const s of sessionsForTask(id)) {
    const f = join(config.dataDir, 'sessions', `${s.id}.role`);
    if (existsSync(f)) writeFileSync(f, sessionRole({ id: r.id, title: r.title, goal: r.goal, workdir: r.workdir, blank: isBlank(r) }));
  }
}

/**
 * Before you attach from your own terminal (attachCommand): wait for a task that is still starting to have its session,
 * wake one that sleeps, and return once Claude can take input. Returns the tmux session to attach to.
 */
/**
 * You put a task to sleep by hand: its sessions close now (the conversation is kept) instead of after the idle time.
 * Hands-on is switched off with it. Not while a session is mid-turn (that would cut its work off), and not a
 * kept-awake task (its schedule lives in the process).
 */
export async function sleepTask(id: string): Promise<{ slept: number }> {
  const r = getRow(id);
  if (!r) throw new Error(L('没有找到这个任务', 'No such task'));
  if (r.resident) throw new Error(L(`${id} 是常驻任务，请先关闭「常驻」再休眠`, `${id} is kept awake; switch that off before putting it to sleep`));
  if (!['running', 'waiting'].includes(r.state)) throw new Error(L(`${id} 当前不在运行（${r.state}）`, `${id} is not awake (${r.state})`));
  const ss = sessionsForTask(id);
  if (ss.some((s) => s.state === 'working')) throw new Error(r.executor !== 'claude' ? L('它正在工作，请等这一轮结束，或先在「对话」中点「停止」', 'It is mid-turn; wait for the turn to end, or press Stop in its Conversation tab first')
    : L(`${id} 正在工作，请等这一轮结束，或先在终端中按 Esc 停止`, `${id}'s session is mid-turn; wait for the turn to end, or press Esc in its terminal first`));
  const slept = await sleepSessions(ss.map((s) => s.id));
  taskEvent(id, 'state', L('你让它进入休眠', 'You put it to sleep'), slept ? null : L('它的会话已经没有运行中的窗口。', 'Its sessions had no live window any more.'));
  changed('tasks');
  return { slept };
}

export async function wakeTask(id: string, waitMs = 240_000): Promise<{ tmux: string }> {
  const r = getRow(id);
  if (!r) throw new Error(L('没有找到这个任务', 'No such task'));
  if (!LIVE_STATES.includes(r.state) && r.state !== 'blocked') throw new Error(L(`${id} 已结束（${r.state}），没有可以接入的会话`, `${id} has ended (${r.state}); there is no session to attach to`));
  const until = Date.now() + waitMs;
  let s = sessionsForTask(id).filter((x) => x.role === 'worker').at(-1);
  // Just opened with "+": the worktree is still being made.
  while (!s && (startingIds.has(id) || getRow(id)?.state === 'running') && Date.now() < until) {
    await new Promise((res) => setTimeout(res, 1000));
    s = sessionsForTask(id).filter((x) => x.role === 'worker').at(-1);
  }
  if (!s) throw new Error(L(`${id} 还没有会话`, `${id} has no session yet`));
  if (isAsleep(s.id) || isResuming(s.id) || isResumable(s.id)) await resumeSession(s.id);
  const target = sessionsForTask(id).find((x) => x.id === s!.id)?.target;
  if (!target) throw new Error(L(`${id} 的会话不在 LazyWhale 的 tmux 中`, `${id}'s session is not in LazyWhale's tmux`));
  await ready(s.id, target, Math.max(5_000, until - Date.now()));
  return { tmux: target.split(':')[0]! };
}

/**
 * Tasks that hold a slot: the ones running, and the ones waiting on the user whose session is still working. A task
 * that has handed its cards over and sits idle until the user decides gives its slot (and its tag's slot) to the
 * next one in the queue; it carries on when the answer comes, even if that puts the count over the limit for a while.
 */
function slotHolders(): { tags: string }[] {
  const idleMs = config.limits.idleSlotMin * 60_000;
  // A running task whose sessions have all sat idle for `limits.idleSlotMin` gives its slot up too (it still sleeps
  // after the sleep time as before), so a finished turn does not keep the next task waiting for minutes. A hands-on
  // session is given longer (`limits.handsOnSlotMin`): you may be reading, but one left on must not block the queue.
  const quiet = (id: string) => { const ss = sessionsForTask(id); return ss.length > 0 && !startingIds.has(id) && ss.every((s) => s.state === 'stopped' || (s.state === 'idle' && Date.now() - Date.parse(s.updatedAt) >= (s.handsOn ? config.limits.handsOnSlotMin * 60_000 : idleMs))); };
  return (db.prepare("SELECT id, state, tags FROM tasks WHERE state IN ('running','waiting') AND resident = 0").all() as { id: string; state: string; tags: string }[])
    .filter((r) => (r.state === 'running' ? !quiet(r.id) : sessionsForTask(r.id).some((s) => s.state === 'working')));
}
const running = () => slotHolders().length;
/** How many tasks hold a slot right now (tests read it). */
export const slotsHeld = running;
let starting = false;
/** Tasks between "running" and their first session (worktree being made); not orphans yet. */
const startingIds = new Set<string>();

const tagsOf = (r: { tags: string | null }): string[] => { try { return JSON.parse(r.tags ?? '[]') as string[]; } catch { return []; } };
/** A task's own #tags. `system:` (once `moss:`) is reserved for LazyWhale's labels (computed on the page, never stored), so such a tag is dropped. */
export const normTags = (tags: string[]) => [...new Set(tags.map((x) => x.trim().toLowerCase().replace(/\s+/g, '-')).filter((x) => x && !/^(system|moss):/.test(x)))].slice(0, 8);

/** How many tasks with each tag hold a slot right now. */
function runningByTag(): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of slotHolders())
    for (const tag of tagsOf(r)) m.set(tag, (m.get(tag) ?? 0) + 1);
  return m;
}

/** The first tag of this task that is at its limit, if any. */
function fullTag(r: { tags: string | null }, counts = runningByTag()): { tag: string; limit: number } | null {
  for (const tag of tagsOf(r)) {
    // The review limit is set on the page (settings); other tags come from the config file.
    const limit = tag === 'review' ? getSettings().reviewLimit : config.limits.tags[tag];
    if (limit !== undefined && (counts.get(tag) ?? 0) >= limit) return { tag, limit };
  }
  return null;
}

/** Why a ready task waits: a tag at its limit, or every session slot taken (tag ''). */
function queuedBy(r: Row): { tag: string; limit: number } | null {
  return fullTag(r) ?? (running() >= config.limits.runningSessions ? { tag: '', limit: config.limits.runningSessions } : null);
}

/** The user's 立即开始: start a queued or suggested task now, past the session and tag limits. */
export async function startNow(id: string) {
  const r = getRow(id);
  if (!r) throw new Error(L('没有找到这个任务', 'No such task'));
  if (!['ready', 'proposed'].includes(r.state)) throw new Error(L(`${id} 不在排队中（${r.state}）`, `${id} is not queued (${r.state})`));
  const paused = pausedWhy(null, id);
  if (paused) throw new Error(paused);
  const why = queuedBy(r);
  taskEvent(id, 'state', why ? L(`你让它立即开始（不受${why.tag ? ` ${why.tag} 的 ${why.limit} 个上限` : `全部 ${why.limit} 个会话的上限`}限制）`, `You had it start now (past ${why.tag ? `the limit of ${why.limit} for ${why.tag}` : `the limit of ${why.limit} sessions in total`})`) : L('你让它立即开始', 'You had it start now'), null);
  await startTask(id);
  changed('tasks');
}

/**
 * Starts ready tasks while there are free session slots, oldest first. A task whose tag is at its limit (three code
 * reviews already running) waits; tasks behind it with other tags still start.
 */
export async function startReady() {
  if (starting || config.observe) return;
  starting = true;
  try {
    // While the workspace repo is not usable, queued tasks stay queued; the left column says what to fix.
    if (!(await checkWorkspace()).ok) return;
    for (;;) {
      if (running() >= config.limits.runningSessions) break;
      // Memory nearly full: nothing automatic starts (core/slots.ts); the status tab says so.
      if (await memoryFull()) break;
      const counts = runningByTag();
      // The tasks you lined up (Up next) go first, in your order; then the oldest.
      const order = upNext();
      const rank = (x: Row) => { const i = order.indexOf(x.id); return i < 0 ? order.length : i; };
      const r = (db.prepare("SELECT * FROM tasks WHERE state = 'ready' ORDER BY n").all() as Row[]).sort((x, y) => rank(x) - rank(y) || x.n - y.n).find((x) => !fullTag(x, counts) && !pausedWhy(null, x.id));
      if (!r) break;
      editUpNext(r.id, 'remove');
      await startTask(r.id).catch((e) => {
        setState(r.id, 'blocked', { summary: L(`启动失败：${(e as Error).message}`, `Start failed: ${(e as Error).message}`) });
        kv.set(`blockers.${r.id}`, [L(`启动失败：${(e as Error).message}`, `Start failed: ${(e as Error).message}`)]);
        taskEvent(r.id, 'state', L('启动失败', 'Start failed'), String((e as Error).message));
      });
    }
  } finally { starting = false; }
}

/**
 * Up next (core/slots.ts): tasks you lined up get the next free slots, in your order. A queued one is started by
 * startReady above; a suggested one is queued first; a sleeping one is woken and told to carry on; one that is awake,
 * or ended, just leaves the list. Every 15 s.
 */
let upNextBusy = false;
export async function startUpNext() {
  // One run at a time: two together would both tell the same session to carry on.
  if (upNextBusy) return;
  upNextBusy = true;
  try { await upNextPass(); } finally { upNextBusy = false; }
  await startReady();
}
async function upNextPass() {
  for (const id of upNext()) {
    const r = getRow(id);
    if (!r || !LIVE_STATES.includes(r.state) && r.state !== 'proposed' && r.state !== 'ready') { editUpNext(id, 'remove'); continue; }
    if (r.state === 'proposed') { db.prepare("UPDATE tasks SET state = 'ready' WHERE id = ? AND state = 'proposed'").run(id); changed('tasks'); continue; }
    if (r.state === 'ready') continue;
    const s = sessionsForTask(id).filter((x) => x.role === 'worker').pop();
    if (!s || !(isAsleep(s.id) || isResumable(s.id))) { editUpNext(id, 'remove'); continue; }
    if (!(await canWake(s.id))) break; // in order: the ones behind it wait too
    editUpNext(id, 'remove');
    // Who lined it up: LazyWhale does too (a nudge: its next step is Claude's and it went quiet), and saying "you" for
    // that told both the timeline and the session something that did not happen.
    const byWhale = kv.get<string | null>(`upnext.by.${id}`) === 'lazywhale';
    taskEvent(id, 'state', byWhale ? L('轮到它了（由 LazyWhale 安排：下一步该由 Claude 处理，但它停住了），正在唤醒', "Its turn (LazyWhale lined it up: its next step is Claude's and it went quiet): woken to carry on") : L('轮到它了（你指定的下一个），正在唤醒', 'Its turn (you lined it up next): woken to carry on'), null);
    await sendMessage(s.id, `LazyWhale: ${byWhale ? `${id} went quiet while its next step was yours, so LazyWhale put it first in line` : `${ME} put ${id} first in line`}. Carry on with it now, from where it stands (check what you did last and anything that changed meanwhile), and take it as far as you can. If it is waiting on someone else, or on ${ME}'s answer to something you asked, say so in one line with report_progress and stop.`, { notify: false })
      .catch((e) => taskEvent(id, 'note', L('未能唤醒它的会话', 'Could not wake its session'), String((e as Error).message)));
  }
}

/** The user lines a task up, moves it first, or takes it out. */
export function lineUp(id: string, op: 'add' | 'remove' | 'top', by: 'you' | 'lazywhale' = 'you'): { ok: boolean; error?: string } {
  const r = getRow(id);
  if (!r) return { ok: false, error: L('没有找到这个任务', 'No such task') };
  if (op !== 'remove' && !['proposed', 'ready', 'sleeping', 'running', 'waiting'].includes(r.state)) return { ok: false, error: L(`${id} 已结束（${r.state}）`, `${id} has ended (${r.state})`) };
  editUpNext(id, op);
  kv.set(`upnext.by.${id}`, op === 'remove' ? null : by);
  if (op !== 'remove') { taskEvent(id, by === 'you' ? 'you' : 'note', by === 'you' ? L('你将它排到下一个', 'You lined it up next') : L('LazyWhale 将它排到下一个（下一步该由 Claude 处理，但它停住了）', "LazyWhale lined it up next (its next step is Claude's and it went quiet)"), null); setTimeout(() => void startUpNext().catch(() => undefined), 0); }
  return { ok: true };
}

/** The worktree: a git worktree of the workspace repo on branch lazywhale/<id>, cut from the configured base. */
async function makeWorkdir(id: string): Promise<string> {
  const repo = config.workspace.repo;
  const dir = join(config.workspace.taskRoot, id);
  mkdirSync(config.workspace.taskRoot, { recursive: true });
  if (existsSync(dir)) {
    // A start cut off mid-checkout leaves the folder without an index: finish the checkout before a session uses it.
    const idx = await run('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-path', 'index'], { timeoutMs: 30_000 });
    if (idx.code === 0 && !existsSync(idx.stdout.trim())) {
      const fix = await run('git', ['-C', dir, 'reset', '--hard', '--quiet'], { timeoutMs: 600_000 });
      if (fix.code !== 0) throw new Error(`finishing the checkout in ${dir} failed: ${fix.stderr.trim().slice(0, 300)}`);
    }
    return dir;
  }
  const [remote, ...rest] = config.workspace.base.split('/');
  if (rest.length) await run('git', ['-C', repo, 'fetch', remote!, rest.join('/'), '--quiet'], { timeoutMs: 90_000 });
  const branch = `${config.workspace.branchPrefix}/${id}`;
  // A workspace repo can be large: with several tasks starting at once this has taken over 2 minutes (11-09).
  const g = await run('git', ['-C', repo, 'worktree', 'add', '--quiet', '-B', branch, dir, config.workspace.base], { timeoutMs: 600_000 });
  if (g.code !== 0) throw new Error(`git worktree add failed: ${g.stderr.trim().slice(0, 300)}`);
  hold(id, 'worktree', dir, repo);
  hold(id, 'branch', `${repo}|${branch}`);
  hold(id, 'dir', dir, 'leftovers after the worktree is removed');
  return dir;
}

export async function startTask(id: string, extraMessage?: string) {
  const r = getRow(id);
  if (!r) throw new Error(L('没有找到这个任务', 'No such task'));
  if (!['ready', 'proposed'].includes(r.state)) return;
  // No workspace repo, no task: fail before anything changes, with what to fix.
  await requireWorkspace();
  // Claude accounts nearly used up: it stays queued and starts by itself when there is quota (startReady).
  const paused = pausedWhy(null, id);
  if (paused) throw new Error(paused);
  setState(id, 'running');
  startingIds.add(id);
  try { await startTaskSession(id, r, extraMessage); } catch (e) {
    // Nothing started: the task goes back to where it was, so it is not shown as running without a session.
    if (getRow(id)?.state === 'running') setState(id, r.state);
    throw e;
  } finally { startingIds.delete(id); }
}

async function startTaskSession(id: string, r: Row, extraMessage?: string) {
  const workdir = await makeWorkdir(id);
  db.prepare('UPDATE tasks SET workdir = ? WHERE id = ?').run(workdir, id);
  const tpl = getTemplate(r.template);
  // What the user said before that bears on this goal, by name (memory.ts): the session reads those notes first.
  const remembered = isBlank(r) ? '' : await import('./memory.ts').then((m) => m.forKickoff(id, { title: r.title, goal: r.goal, template: r.template })).catch(() => '');
  const prompt = (tpl.kickoff({ id, title: r.title, goal: r.goal, sourceUrl: r.source_url }) + relatedKickoff(id) + remembered + (extraMessage ? `\n\n${extraMessage}` : '')).trim();
  // A ticket template runs its session as a workspace agent, when this worktree has the agent's file.
  const agent = r.executor === CLAUDE && tpl.agent && agentAvailable(workdir, tpl.agent) ? tpl.agent : undefined;
  // Again: making the folder can take a minute.
  const paused = pausedWhy(null, id);
  if (paused) throw new Error(paused);
  const s = await startSession({ task: id, cwd: workdir, prompt, role: sessionRole({ id, title: r.title, goal: r.goal, workdir, blank: isBlank(r) }), agent, title: `${id} · ${tpl.label}`, name: `${id} ${r.title}`.slice(0, 60), executor: r.executor });
  hold(id, 'claude', s.id, 'task session');
  if (s.target) hold(id, 'tmux-window', s.target);
  const as = agent ? L(`，agent ${agent}`, `, agent ${agent}`) : tpl.agent && r.executor === CLAUDE ? L(`，没有 agent ${tpl.agent}（这个 worktree 里还没有）`, `, without agent ${tpl.agent} (not in this worktree yet)`) : '';
  taskEvent(id, 'state', L('已开始', 'Started'), L(`会话 ${s.id.slice(0, 8)}，位于 ${workdir}${as}`, `session ${s.id.slice(0, 8)} in ${workdir}${as}`));
}

/**
 * A resident task never ends, so its session's transcript grows without end. Past `limitMb` and
 * while the session is idle, the session is retired and a fresh one starts with the same kickoff (which sets up the
 * task's schedule again) and the task's summary so far. Returns whether it renewed.
 */
export async function renewResidentSession(id: string, limitMb: number): Promise<boolean> {
  const r = getRow(id);
  if (!r || !r.resident || !LIVE_STATES.includes(r.state)) return false;
  const s = sessionsForTask(id).filter((x) => x.role === 'worker').at(-1);
  const file = s ? (db.prepare('SELECT transcript FROM sessions WHERE id = ?').get(s.id) as { transcript: string | null } | undefined)?.transcript : null;
  if (!s || s.state !== 'idle' || !file || !existsSync(file)) return false;
  const mb = statSync(file).size / 2 ** 20;
  if (mb <= limitMb) return false;
  const { retireSession } = await import('./sessions.ts');
  await retireSession(s.id);
  // The brief above is the task's first message, sent again so the new session knows its job. Its opening steps were
  // done long ago: run again they would reset what the task has built up (a shift's alert board, a schedule's state).
  const extra = L(`注意：这不是新任务。这是同一个任务换的新 session（上一个 session 的记录到了 ${Math.round(mb)} MB）。上面的说明只是让你知道任务是什么：不要重新执行其中的开场或初始化步骤（不要重新 start、不要清空或归档已有的状态）。先看当前状态，从现在的进度接着做；只把定时检查这类"在进程里才存在"的东西重新建立起来。到目前为止：${r.summary ?? '（没有小结）'}`,
    `Note: this is not a new task. It is a fresh session for the same task (the previous session's transcript reached ${Math.round(mb)} MB). The brief above only tells you what the task is: do not carry out its opening or set-up steps again (no new start, nothing cleared or archived). Look at the state as it is and carry on from there; set up again only what lives inside the process, such as a recurring check. So far: ${r.summary ?? '(no summary)'}`);
  await startTaskSession(id, r, extra);
  taskEvent(id, 'state', L('已更换新会话', 'Fresh session'), L(`上一个会话 ${s.id.slice(0, 8)} 的记录为 ${Math.round(mb)} MB，已结束`, `The previous session ${s.id.slice(0, 8)} had a ${Math.round(mb)} MB transcript and was ended`));
  return true;
}

/**
 * A new conversation for the same task: the task's worker session is ended for good and a fresh one starts with the
 * task's first message and `extra`. The task, its timeline, cards and folder stay. For a task whose session is idle
 * or asleep; one that is mid-turn is left alone (false). Used where the old transcript is not what the next piece of
 * work needs (an on-call problem that fires again after its conclusion).
 */
export async function renewSession(id: string, extra: string, why: string): Promise<boolean> {
  const r = getRow(id);
  if (!r || !LIVE_STATES.includes(r.state) || startingIds.has(id)) return false;
  const s = sessionsForTask(id).filter((x) => x.role === 'worker').at(-1);
  // Messages still queued for the old conversation would be dropped with it: it keeps them, and stays.
  if (!s || s.state === 'working' || queuedFor(s.id).length) return false;
  const { retireSession } = await import('./sessions.ts');
  await retireSession(s.id);
  startingIds.add(id);
  try { await startTaskSession(id, r, extra); } catch (e) {
    // Nothing started: the old conversation is the task's session again, so the task is not left without one.
    db.prepare("UPDATE sessions SET role = 'worker' WHERE id = ?").run(s.id);
    throw e;
  } finally { startingIds.delete(id); }
  if (getRow(id)?.state !== 'running') setState(id, 'running');
  taskEvent(id, 'state', L('同一个任务，已开始新的对话', 'Same task, a new conversation'), L(`上一个会话 ${s.id.slice(0, 8)} 已结束：${why}`, `The previous session ${s.id.slice(0, 8)} was ended: ${why}`));
  return true;
}

// ---------- talking to a task ----------

/** Sends your message to the task's session (starting or waking it as needed). */
/** Adds a line to a task's goal (a suggested task that got more context before it started). */
/** Moves every suggested review task into the queue (auto-review just turned on). */
export function queueSuggestedReviews(): string[] {
  const ids = (db.prepare("SELECT id FROM tasks WHERE state = 'proposed' AND template = 'pr-review' ORDER BY n").all() as { id: string }[]).map((r) => r.id);
  for (const id of ids) { db.prepare("UPDATE tasks SET state = 'ready', updated_at = ? WHERE id = ?").run(now(), id); taskEvent(id, 'state', L('自动评审已开启，已加入队列', 'Auto review was turned on, queued'), null); }
  if (ids.length) { changed('tasks'); void startReady(); }
  return ids;
}

export function setTags(id: string, tags: string[]) {
  const r = getRow(id);
  if (!r) return false;
  const next = normTags(tags);
  db.prepare('UPDATE tasks SET tags = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(next), now(), id);
  taskEvent(id, 'state', L(`标签已改为：${next.join('、') || '（无）'}`, `Tags set to: ${next.join(', ') || '(none)'}`), null);
  changed('tasks');
  void startReady();
  return true;
}

export function addToGoal(id: string, line: string) {
  db.prepare("UPDATE tasks SET goal = goal || ? || ?, updated_at = ? WHERE id = ?").run('\n', line, now(), id);
  changed('tasks');
}

/** `fromWhale`: LazyWhale passing something on (a signal), not you talking: no answer card, your "next" stays. */
/** fromWhale: LazyWhale passes on a signal (no reply card). viaChat: the user's words relayed by the task's LazyWhale chat (the
 * reply comes back to that chat, not as a card). */
export async function sendToTask(id: string, text: string, opts: { fromWhale?: boolean; viaChat?: boolean } = {}) {
  const r = getRow(id);
  if (!r) throw new Error(L('没有找到这个任务', 'No such task'));
  // A task opened with "+" is still being set up: its session is not there yet to take the message.
  // You speaking to the task ends a follow-up's turn: what the session makes next is for you (follow.ts).
  if (!opts.fromWhale) void import('./follow.ts').then((f) => f.clearWoke(id));
  if (startingIds.has(id) && !sessionsForTask(id).length) throw new Error(L(`${id} 正在启动（创建 worktree），请稍等几秒再发送`, `${id} is still starting (making its worktree); try again in a few seconds`));
  // Your words to a task that was cleaned up bring it back (reopenArchived); what LazyWhale passes on does not.
  if (r.state === 'archived') {
    if (opts.fromWhale) throw new Error(L(`${id} 已清理`, `${id} is already cleaned up`));
    const back = await reopenArchived(id, text);
    if (!back.ok) throw new Error(back.error);
    return;
  }
  // Your words to a task opened with "+": the first one is its goal.
  if (!opts.fromWhale) fillBlank(id, text);
  if (r.state === 'proposed' || r.state === 'ready') {
    const full = fullTag(r), paused = pausedWhy(null, id);
    if (!full && !paused) { await startTask(id, `${ME} adds: ${text}`); return; }
    // Its tag is at the limit: keep the words with the task; it starts with them when a slot frees.
    addToGoal(id, `\n${ME} adds: ${text}`);
    if (r.state === 'proposed') db.prepare("UPDATE tasks SET state = 'ready' WHERE id = ? AND state = 'proposed'").run(id);
    taskEvent(id, 'you', !full ? L('排队中（没有可供任务使用的 Claude 额度）。你的话已记下，额度恢复后一起开始', 'Queued (no Claude quota left for tasks); your message is saved and goes in when there is quota again') : L(`排队中（已有 ${full.limit} 个 ${full.tag} 任务在运行）。你的话已记下，轮到它时一起开始`, `Queued (${full.tag} already has ${full.limit} running); your message is saved and goes in when its turn comes`), text);
    changed('tasks');
    return;
  }
  reopen(id, opts.fromWhale ? 'lazywhale' : 'you');
  const s = sessionsForTask(id).filter((x) => x.role === 'worker').pop();
  if (!s) throw new Error(L('这个任务没有会话', 'This task has no session'));
  // His own words count as activity for follow-up (follow.ts); LazyWhale's messages do not.
  if (!opts.fromWhale) { markYouReplied(id); touched(id); }
  // Your own words go in at once. What LazyWhale passes on (a signal) waits for a slot when its session sleeps.
  if (opts.fromWhale) await sendOrQueue(s.id, text, { notify: false });
  // They wait too while tasks are paused, or while LazyWhale is moving the session to another Claude account.
  else if (pausedWhy(s.id, id) || isClosing(s.id)) await sendOrQueue(s.id, text, { notify: !opts.viaChat });
  else await sendMessage(s.id, text, { notify: !opts.viaChat });
}

/**
 * A finished task (done, dropped or blocked) that is put back to work is open again: it shows in progress, its
 * cleanup is called off and follow-up resumes. What puts it back to work: your words, from the page or typed into its
 * terminal (`you`), and your answer to its question or your decision on one of its cards (`lazywhale`, LazyWhale passes them on).
 * LazyWhale's own notices (cleanup soon, a card no longer needed) do not. Without this a pinned task you kept talking to
 * after report_done stayed under Closed.
 */
export function reopen(id: string, by: 'you' | 'lazywhale'): boolean {
  const r = getRow(id);
  if (!r || !['done', 'dropped', 'blocked'].includes(r.state)) return false;
  setState(id, 'running', { teardown_at: null, closed_at: null, follow: 1, follow_n: 0 });
  taskEvent(id, 'state', by === 'lazywhale' ? L('收到新消息，任务已重新开启', 'A new message came in, task reopened') : L('收到你的消息，任务已重新开启', 'You wrote again, task reopened'), null);
  return true;
}

/**
 * A task that ended and was cleaned up is put back to work under the same id: its timeline, summary, cards' history
 * and links stay with it. Its folder is made again (a fresh worktree of the workspace at the base; what the task
 * pushed is on the remotes), and its session is the old conversation when Claude Code still has it (transcripts stay
 * `limits.transcriptDays` after cleanup), else a new one that starts from the task's brief and its summary. With this,
 * ending a task early costs little, so LazyWhale ends sleeping tasks sooner (follow.ts endQuiet).
 */
export async function reopenArchived(id: string, text?: string): Promise<{ ok: boolean; error?: string; resumed?: boolean }> {
  const r = getRow(id);
  if (!r) return { ok: false, error: L('没有找到这个任务', 'No such task') };
  if (r.state !== 'archived') return { ok: false, error: L(`${id} 尚未清理（${r.state}），直接对它说话即可`, `${id} was not cleaned up (${r.state}); just talk to it`) };
  if (r.observing) return { ok: false, error: L(`${id} 从未有过会话`, `${id} never had a session`) };
  if (startingIds.has(id)) return { ok: false, error: L(`${id} 正在重新开启`, `${id} is being reopened`) };
  const paused = pausedWhy(null, id);
  if (paused) return { ok: false, error: paused };
  startingIds.add(id);
  try {
    await requireWorkspace();
    const workdir = await makeWorkdir(id);
    db.prepare('UPDATE tasks SET workdir = ? WHERE id = ?').run(workdir, id);
    setState(id, 'running', { teardown_at: null, closed_at: null, follow: 1, follow_n: 0 });
    const had = kv.get<string[]>(`restore.${id}`) ?? [];
    const says = text?.trim() ? `\n\n${ME} says: ${text.trim()}` : `\n\nSay in one line where the task stood, then wait for ${ME}'s instruction.`;
    const note = `${ME} reopened this task. It had ended and LazyWhale had cleaned it up: this folder is a fresh worktree of the workspace at ${config.workspace.base}, nothing of the old folder is left, and what the task pushed is on the remotes.${had.length ? `\nThe checkouts it had inside the folder (attach again only the ones you need, on their branches):\n${had.join('\n')}` : ''}\nDo not redo work that is finished, and do not carry out the task's opening steps again. So far: ${r.summary ?? '(no summary)'}${says}`;
    const s = sessionsForTask(id).filter((x) => x.role === 'worker').at(-1);
    const resumed = !!s && (r.executor === CLAUDE ? restoreTranscript(transcriptOf(s.id)) : hasMessages(s.id));
    if (resumed) {
      // The transcript was set to be deleted after cleanup: it is in use again. The role is a system prompt, passed again on resume.
      keepTranscripts(id);
      writeFileSync(join(config.dataDir, 'sessions', `${s!.id}.role`), sessionRole({ id, title: r.title, goal: r.goal, workdir, blank: isBlank(r) }));
      const back = await resumeSession(s!.id);
      hold(id, 'claude', s!.id, 'task session');
      if (back.target) await ready(s!.id, back.target, 90_000).catch(() => undefined);
      await sendMessage(s!.id, `LazyWhale: ${note}`, { notify: false });
    } else await startTaskSession(id, r, `Note: ${note}`);
    taskEvent(id, 'state', L('你重新开启了这个任务', 'You reopened this task'), resumed ? L(`新的 worktree 位于 ${workdir}，接着原来的会话`, `A fresh worktree in ${workdir}, the same session as before`) : L(`新的 worktree 位于 ${workdir}，使用新会话（原来的对话记录已过保留期）`, `A fresh worktree in ${workdir} and a new session (the old conversation is past its keep time)`));
    if (text?.trim()) { taskEvent(id, 'you', L('你重新开启时说', 'You said when reopening'), text.trim()); markYouReplied(id); }
    return { ok: true, resumed };
  } catch (e) {
    // Nothing usable came up: it is cleaned-up again, not shown as running without a session.
    if (getRow(id)?.state === 'running' && !sessionsForTask(id).some((x) => x.state !== 'stopped')) setState(id, 'archived');
    return { ok: false, error: (e as Error).message };
  } finally { startingIds.delete(id); }
}

/**
 * LazyWhale ends a task by a rule (follow.ts: all it waited for has ended, it sleeps over nothing, another task follows the
 * same problem). The session's summary stays, with the reason after it, and the reason is a result card on the 等你
 * page, so no task ends unseen.
 */
export function endByWhale(id: string, why: string, detail?: string): boolean {
  const r = getRow(id);
  if (!r || !LIVE_STATES.includes(r.state) || r.resident) return false;
  const at = r.pinned ? null : new Date(Date.now() + config.limits.graceMin * 60_000).toISOString();
  setState(id, 'done', { summary: r.summary?.trim() ? `${r.summary.trim()}\n\n(${why})` : why, closed_at: now(), teardown_at: at });
  taskEvent(id, 'state', L('LazyWhale 结束了这个任务', 'LazyWhale closed this task'), [why, detail].filter(Boolean).join('\n\n'), { next: 'none', owner: 'none' });
  const body = [why, L('如有需要，可以在任务页点「重新开启」。', 'If you need it again, press Reopen on its page.'), r.summary?.trim()].filter(Boolean).join('\n\n');
  addResult({ task: id, kind: 'done', title: L(`${id} 已由 LazyWhale 结束：${r.title}`, `${id} was closed by LazyWhale: ${r.title}`), body, links: linksOf({ task: id, text: body }) });
  changed('tasks');
  return true;
}

// ---------- ending ----------

/** 'done': closed, cleaned up after the grace period. 'open': its part is done but something is left; it stays. */
/**
 * A task's conclusion as a result card on the 等你 page (results.ts): the summary, what is left, and its links, the
 * ones the session named first. `by`: closed by you from the page, where there is nothing new to read.
 */
function concluded(id: string, title: string, summary: string, left: string, named?: { label?: string; url: string }[]) {
  const body = left ? L(`${summary}\n\n剩余事项：${left}`, `${summary}\n\nLeft: ${left}`) : summary;
  addResult({ task: id, kind: 'done', title: `${id} ${title}`, body, links: linksOf({ task: id, text: body, named }) });
}

export function reportDone(id: string, summary: string, left?: string | null, next: { hours?: number; waitingOn?: string | null; onUser?: boolean; links?: { label?: string; url: string }[]; byYou?: boolean } = {}): false | 'done' | 'open' {
  const r = getRow(id);
  if (!r || !LIVE_STATES.includes(r.state)) return false;
  // A resident task keeps going: its report_done is just a milestone.
  if (r.resident) { taskEvent(id, 'progress', L('（常驻任务，不结束）', '(kept awake, it does not end)'), summary); return 'open'; }
  // Its own part is done but the work behind it is not (the ticket still needs a step): keep the task, worktree and
  // session. The session goes to sleep when idle and is resumed when you or a signal talk to it; 完成 closes it.
  // (A review or a reply is kept too when what is left is the user's own step: it waits on him, as a card.)
  if (left?.trim() && getSettings().keepUnfinished && (keepOf(r) || next.onUser === true)) {
    db.prepare('UPDATE tasks SET summary = ?, updated_at = ? WHERE id = ?').run(summary, now(), id);
    taskEvent(id, 'progress', L('这部分已完成，但任务尚未全部结束，先保留（空闲时会休眠，不清理）', 'This part is done but the task is not over; kept for now (it sleeps when idle, no cleanup)'), L(`${summary}\n\n剩余事项：${left.trim()}`, `${summary}\n\nLeft: ${left.trim()}`), { next: left.trim(), owner: 'you' });
    // What is left is what the task waits for; LazyWhale looks at it again at the time the session named, or by default (follow.ts).
    setWaiting(id, next.waitingOn?.trim() || left.trim(), next.onUser);
    if (next.hours) setFollow(id, next.hours, next.waitingOn, 'session', next.onUser);
    concluded(id, L('这部分已完成', 'finished its part'), summary, left.trim(), next.links);
    changed('tasks');
    return 'open';
  }
  // Closed by you from the page or the chat: the conclusion its session wrote stays, with your closing note after it.
  if (next.byYou && r.summary?.trim() && r.summary.trim() !== summary.trim()) summary = `${r.summary.trim()}\n\n(${summary})`;
  // A pinned task is done but keeps everything: no teardown is scheduled until it is unpinned.
  const at = r.pinned ? null : new Date(Date.now() + config.limits.graceMin * 60_000).toISOString();
  setState(id, 'done', { summary, closed_at: now(), teardown_at: at });
  // Something is left, but it is someone else's and this task is not one that is kept (follow.ts keepOf): it ends here.
  const rest = left?.trim() && getSettings().keepUnfinished ? left.trim() : '';
  const body = rest ? L(`${summary}\n\n剩余事项（由他人处理，不跟进）：${rest}`, `${summary}\n\nLeft (someone else's, not followed up): ${rest}`) : summary;
  const title = rest ? L('完成：这个任务自己的部分已完成，剩余事项不再跟进', 'Done: its own part is finished; what is left is not followed up') : L('完成', 'Done');
  taskEvent(id, 'state', r.pinned ? L(`${title}（已置顶：worktree 和会话保留，不清理）`, `${title} (pinned: worktree and session kept, no cleanup)`) : title, body, { next: 'none', owner: 'none' });
  if (!next.byYou) concluded(id, L('已完成', 'is done'), summary, rest, next.links);
  return 'done';
}

export function dropTask(id: string, reason?: string) {
  const r = getRow(id);
  if (!r || r.state === 'archived') return false;
  // What its session concluded stays, with your reason after it (your one sentence used to replace it).
  setState(id, 'dropped', { summary: reason && r.summary?.trim() ? `${r.summary.trim()}\n\n(${reason})` : reason ?? r.summary, closed_at: now(), teardown_at: now() });
  taskEvent(id, 'state', L('你取消了这个任务', 'You dropped this task'), reason ?? null, { next: 'none', owner: 'none' });
  return true;
}

/** Pin: stays on the board and is not cleaned up. Unpinning a task that is already done starts its grace period. */
export function setPinned(id: string, on: boolean): boolean {
  const r = getRow(id);
  if (!r || !!r.pinned === on) return !!r;
  const teardownAt = on ? (r.state === 'done' ? null : r.teardown_at)
    : r.state === 'done' && !r.teardown_at ? new Date(Date.now() + config.limits.graceMin * 60_000).toISOString() : r.teardown_at;
  db.prepare('UPDATE tasks SET pinned = ?, teardown_at = ? WHERE id = ?').run(on ? 1 : 0, teardownAt, id);
  taskEvent(id, 'state', on ? L('你置顶了这个任务：结束后不清理', 'You pinned this task: no cleanup when it ends') : r.state === 'done' ? L(`已取消置顶，${config.limits.graceMin} 分钟后清理`, `Unpinned, cleanup in ${config.limits.graceMin} minutes`) : L('取消置顶', 'Unpinned'), null);
  return true;
}

/**
 * Keep awake (the `resident` flag), switched from the page: for a task that runs on its own timer, such as a watcher or
 * a scheduled report, whose CronCreate job lives inside its Claude process. While on, its session is never put to
 * sleep, report_done does not end it, follow-ups skip it and it takes no session slot; checkResident flags it when its
 * session stops. Turning it on wakes a sleeping session, so the task is awake when you look. A closed task cannot be
 * kept awake.
 */
export function setResident(id: string, on: boolean): { ok: boolean; error?: string } {
  const r = getRow(id);
  if (!r) return { ok: false, error: L(`没有找到 ${id}`, `No task ${id}`) };
  if (!!r.resident === on) return { ok: true };
  if (on && ['dropped', 'archived'].includes(r.state)) return { ok: false, error: L(`${id} 已结束`, `${id} has already ended`) };
  // Keeping a done task awake puts it back to work: it is open again (and under In progress).
  if (on && r.state === 'done') reopen(id, 'you');
  db.prepare('UPDATE tasks SET resident = ? WHERE id = ?').run(on ? 1 : 0, id);
  taskEvent(id, 'state', on
    ? L('你将这个任务设为常驻：会话不再休眠，不会因 report_done 而结束，LazyWhale 也不再主动跟进', 'You set this task to keep awake: its session no longer sleeps, report_done does not end it, LazyWhale does not follow it up')
    : L('已取消常驻：会话闲置 5 分钟后会休眠', 'Keep awake is off: its session sleeps after 5 idle minutes again'), null);
  const asleep = on ? sessionsForTask(id).filter((s) => isAsleep(s.id)).at(-1) : undefined;
  if (asleep) void wakeSession(asleep.id).catch((e) => taskEvent(id, 'note', L('未能唤醒它的会话', 'Could not wake its session'), String((e as Error).message)));
  return { ok: true };
}

const RANK: Record<Priority, number> = { now: 0, today: 1, week: 2 };
/** Sets a task's priority. `onlyRaise`: a later message can make a task more urgent, never less. */
export function setPriority(id: string, priority: Priority, onlyRaise = false): boolean {
  const r = getRow(id);
  if (!r || !(priority in RANK) || r.priority === priority || (onlyRaise && RANK[priority] >= RANK[r.priority])) return false;
  db.prepare('UPDATE tasks SET priority = ? WHERE id = ?').run(priority, id);
  taskEvent(id, 'state', priority === 'now' ? L('标为紧急', 'Marked urgent') : priority === 'week' ? L('已标为不紧急', 'Marked not urgent') : L('优先级已恢复正常', 'Priority back to normal'), null);
  return true;
}

/** The board title: one line that says what the task is, so you can find it at a glance. */
export function setTitle(id: string, title: string): boolean {
  const t = title.trim().replace(/\s+/g, ' ').slice(0, TITLE_MAX);
  if (!t || !getRow(id)) return false;
  db.prepare('UPDATE tasks SET title = ? WHERE id = ?').run(t, id);
  changed('tasks');
  return true;
}
export const titleSource = (id: string) => { const r = getRow(id); return r ? { title: r.title, goal: r.goal, summary: r.summary } : null; };

/** Ends a task's grace period early ("close now") or holds teardown ("keep"). */
export function closeNow(id: string) { const r = getRow(id); if (r && (r.state === 'done' || r.state === 'dropped')) db.prepare('UPDATE tasks SET teardown_at = ? WHERE id = ?').run(now(), id); }

const tearing = new Set<string>();

/** Releases everything a task holds. Without `force`, work that isn't pushed stops it (state blocked). */
export async function teardown(id: string, opts: { force?: boolean } = {}) {
  const r = getRow(id);
  if (!r || tearing.has(id) || r.state === 'archived') return;
  tearing.add(id);
  try {
    if (!opts.force) {
      const blockers = await teardownBlockers(r.workdir);
      if (blockers.length) {
        const lines = blockers.map((b) => `${b.path.replace(config.home, '~')}: ${b.reason}`);
        kv.set(`blockers.${id}`, lines);
        setState(id, 'blocked', { teardown_at: null });
        taskEvent(id, 'state', L('清理已暂停：有未保存的工作', 'Cleanup stopped: there is unsaved work'), lines.join('\n'));
        return;
      }
    }
    taskEvent(id, 'state', opts.force ? L('开始清理（你选择了放弃未保存的工作）', 'Cleaning up (you chose to discard the unsaved work)') : L('开始清理', 'Cleanup started'), null);
    clearTask(id);
    dismissAsksFor(id);
    expireFor(id);
    endPlans(id);
    // Things the session started outside the ledger: processes running in its folder, worktrees it attached inside it.
    if (r.workdir && existsSync(r.workdir)) {
      for (const p of await processesIn(r.workdir)) hold(id, 'process', p.pid, p.command);
      const had: string[] = [];
      for (const w of await nestedWorktrees(r.workdir)) {
        const branch = (await run('git', ['-C', w.path, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeoutMs: 30_000 })).stdout.trim();
        had.push(`- ${w.path.replace(r.workdir + '/', '')}: ${basename(w.repo)}${branch && branch !== 'HEAD' ? `, branch ${branch}` : ''}`);
        await run('git', ['-C', w.repo, 'worktree', 'remove', '--force', w.path], { timeoutMs: 120_000 });
        await run('git', ['-C', w.repo, 'worktree', 'prune']);
        taskEvent(id, 'resource', L(`已移除挂载的 worktree ${w.path.replace(config.home, '~')}`, `Removed the attached worktree ${w.path.replace(config.home, '~')}`), null);
      }
      // What a reopened task is told it had (reopenArchived).
      if (had.length) kv.set(`restore.${id}`, had);
    }
    // The conversation is kept for good (core/conversations.ts). Claude Code's own copy goes some days later (ledger.ts).
    const keepUntil = new Date(Date.now() + config.limits.transcriptDays * 864e5).toISOString();
    for (const s of sessionsForTask(id)) {
      keepSession(s.id);
      const t = transcriptOf(s.id);
      if (t) hold(id, 'transcript', t, `session ${s.id.slice(0, 8)}`, keepUntil);
    }
    await endForeign(id);
    await releaseAll(id);
    await tmux(['kill-session', '-t', safeName(id)]);
    for (const s of sessionsForTask(id)) markStopped(s.id);
    // What was said until the end is in it now, with the task's result.
    for (const s of sessionsForTask(id)) keepSession(s.id);
    kv.set(`blockers.${id}`, []);
    const failed = resourcesFor(id).filter((x) => x.state === 'failed');
    setState(id, 'archived', { teardown_at: null });
    taskEvent(id, 'state', failed.length ? L(`清理完成，${failed.length} 项未能清理`, `Cleaned up, ${failed.length} item(s) could not be removed`) : L('清理完成', 'Cleaned up'), failed.map((f) => `${f.kind} ${f.handle}: ${f.error}`).join('\n') || null);
  } finally { tearing.delete(id); }
}

/** Teardowns whose grace period is over (every minute). */
export async function teardownDue() {
  for (const r of db.prepare("SELECT * FROM tasks WHERE state IN ('done','dropped') AND teardown_at IS NOT NULL AND teardown_at <= ? AND (pinned = 0 OR state = 'dropped')").all(now()) as Row[]) await teardown(r.id);
  // A cleanup that stopped on unsaved work is looked at again: once the work is pushed (or was never the task's own),
  // nothing holds it, and its card goes without a click. Not a task you chose to keep (its list of blockers is empty),
  // and not one that never started (it has no end time).
  for (const r of db.prepare("SELECT * FROM tasks WHERE state = 'blocked' AND closed_at IS NOT NULL AND pinned = 0").all() as Row[]) {
    if (!(kv.get<string[]>(`blockers.${r.id}`) ?? []).length) continue;
    if (!(await teardownBlockers(r.workdir)).length) await teardown(r.id);
  }
  void startReady();
}

/** Your answer on a blocked teardown card or a suggested task. */
export async function resolveTaskItem(itemId: string, optionId?: string, text?: string): Promise<boolean> {
  if (itemId.startsWith('teardown:')) {
    const id = itemId.slice('teardown:'.length);
    if (optionId === 'force') await teardown(id, { force: true });
    else if (optionId === 'resume') {
      setState(id, 'running');
      const s = sessionsForTask(id).filter((x) => x.role === 'worker').pop();
      const blockers = kv.get<string[]>(`blockers.${id}`) ?? [];
      if (s) await sendMessage(s.id, `LazyWhale: before this task is cleaned up, save this work (commit and push to a branch, through the gate), or tell ${ME} why it should be dropped:\n${blockers.join('\n')}\nThen call report_done again.`, { notify: false });
    } else if (optionId === 'keep') { setState(id, 'blocked'); kv.set(`blockers.${id}`, []); }
    changed('queue');
    return true;
  }
  if (itemId.startsWith('task:')) {
    const id = itemId.slice('task:'.length);
    if (optionId === 'go') {
      // What you typed when starting it is the most important part of the goal: it goes in first thing.
      if (text?.trim()) { addToGoal(id, `\n${ME}'s instruction when starting (this overrides the above where they differ): ${text.trim()}`); taskEvent(id, 'you', L('你开始时说', 'You said when starting'), text.trim()); }
      db.prepare("UPDATE tasks SET state = 'ready' WHERE id = ? AND state = 'proposed'").run(id); changed('tasks'); await startReady();
    } else if (optionId === 'drop') dropTask(id, text?.trim() ? L(`不做了：${text.trim()}`, `Skipped: ${text.trim()}`) : L('建议的任务，你选择了不做', 'Suggested task, you skipped it'));
    return true;
  }
  return false;
}

/** Workdirs, sessions and tmux targets that belong to live tasks: the sweeper leaves these alone. */
export function liveSets() {
  const rows = db.prepare("SELECT id, workdir FROM tasks WHERE state != 'archived'").all() as { id: string; workdir: string | null }[];
  const ids = new Set(rows.map((r) => r.id));
  const sessions = db.prepare('SELECT id, task, target FROM sessions').all() as { id: string; task: string | null; target: string | null }[];
  return {
    workdirs: new Set(rows.map((r) => r.workdir).filter(Boolean) as string[]),
    sessions: new Set(sessions.filter((s) => s.task && ids.has(s.task)).map((s) => s.id)),
    targets: new Set(sessions.filter((s) => s.target && s.task && ids.has(s.task)).map((s) => s.target!)),
  };
}

/** Live sessions keep their role file across sleep and wake: rewrite it with the current rules (on startup). */
export function refreshRoles() {
  for (const r of db.prepare("SELECT * FROM tasks WHERE state NOT IN ('archived','dropped','proposed')").all() as Row[]) {
    for (const s of sessionsForTask(r.id)) {
      const f = join(config.dataDir, 'sessions', `${s.id}.role`);
      if (existsSync(f)) writeFileSync(f, sessionRole({ id: r.id, title: r.title, goal: r.goal, workdir: r.workdir, blank: isBlank(r) }));
    }
  }
}

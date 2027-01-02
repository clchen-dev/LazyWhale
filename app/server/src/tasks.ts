import { deferredUntil } from './cardMarks.ts';
import { pause } from './core/pace.ts';
import { liftLimit, markOutside } from './core/outside.ts';
import { goalText } from './core/fence.ts';
import { tr, type Key } from './i18n.ts';
import { names } from './slackNames.ts';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { HarnessVersion, Priority, QueueItem, TaskDetail, TaskEvent, TaskState, TaskSummary } from '@ws/shared';
import { pagesOf } from './pages.ts';
import { LIVE_STATES, waitCounts } from '@ws/shared';
import { checkWorkspace, requireWorkspace } from './workspace.ts';
import { config, ME } from './config.ts';
import { db, kv, now } from './db.ts';
import { changed } from './bus.ts';
import { run } from './sh.ts';
import { desktopNotify } from './notify.ts';
import { tmux, safeName } from './tmux.ts';
import { randomUUID } from 'node:crypto';
import { clip } from './core/clip.ts';
import { CLAUDE, hasMessages, known as knownExecutor, listExecutors } from './core/executors.ts';
import { executorNow, nameOf, settle } from './core/inUse.ts';
import { taskApi } from './core/modelApis.ts';
import { briefOf, withBrief, type Before } from './core/handover.ts';
import { hold, inUse, keepTranscripts, nestedWorktrees, releaseAll, resourcesFor, runningIn, teardownBlockers } from './ledger.ts';
import { BLANK_TITLE, isBlankTitle, getTemplate, sessionRole } from './templates.ts';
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
import { editUpNext, isHandsOn, memoryFull, queueMessage, queuedFor, queuedSessions, takeQueued, upNext } from './core/slots.ts';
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
  id: string; n: number; title: string; goal: string; template: string; source_key: string | null; source_url: string | null; own_words: string | null;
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

/** Its start failed, so it has done nothing yet: no end time, unlike a task whose cleanup stopped on something (teardown). */
const neverStarted = (r: Pick<Row, 'state' | 'closed_at'>) => r.state === 'blocked' && !r.closed_at;
function startFailed(id: string, e: unknown) {
  const message = String((e as Error)?.message ?? e), why = tr('tasks.startFailed', { message });
  kv.set(`blockers.${id}`, [why]); kv.set(`inUse.${id}`, false);
  setState(id, 'blocked', { summary: why, closed_at: null });
  taskEvent(id, 'state', tr('tasks.startFailed2'), message);
}
/** A task whose start failed is queued again, on what is in use now: the other agent may be why the user tries again. */
function queueAgain(id: string) {
  const executor = executorNow();
  if (!db.prepare("UPDATE tasks SET state = 'ready', summary = NULL, executor = ? WHERE id = ? AND state = 'blocked' AND closed_at IS NULL").run(executor, id).changes) return;
  kv.set(`blockers.${id}`, []);
  taskEvent(id, 'state', tr('tasks.youHadItTryAgain'), null);
}

// ---------- the queue: everything that waits for you ----------

export function buildQueue(): QueueItem[] {
  const items: QueueItem[] = [...planQueue(), ...lookQueue(), ...pendingQueue(), ...askQueue(), ...sessionQueue(), ...pluginCards(), ...loginCards()];
  // Sleeping tasks that wait on you with no card of their own, and the list of the ones long asleep (follow.ts).
  items.push(...yoursQueue(items));
  for (const r of db.prepare("SELECT * FROM tasks WHERE state IN ('blocked','proposed') AND observing = 0 ORDER BY n").all() as Row[]) {
    if (neverStarted(r)) {
      items.push({
        id: `teardown:${r.id}`, kind: 'teardown', urgency: 2, task: r.id, title: tr('tasks.didNotStart', { id: r.id }),
        body: (kv.get<string[]>(`blockers.${r.id}`) ?? []).join('\n'), source: 'LazyWhale', createdAt: r.updated_at, meta: { notStarted: true },
        options: [{ id: 'retry', label: tr('common.tryAgain'), recommended: true }, { id: 'drop', label: tr('task.dropTask') }],
      });
    } else if (r.state === 'blocked' && kv.get<boolean>(`inUse.${r.id}`)) {
      items.push({
        id: `teardown:${r.id}`, kind: 'teardown', urgency: 3, task: r.id, title: tr('tasks.endedButYouHaveItOpen', { id: r.id }),
        body: `${(kv.get<string[]>(`blockers.${r.id}`) ?? []).join('\n')}\n\n${tr('tasks.closeThemAndItGoesOn')}`, source: 'LazyWhale', createdAt: r.updated_at,
        options: [{ id: 'keep', label: tr('tasks.keepForNow') }, { id: 'force', label: tr('tasks.cleanUpAnyway') }],
      });
    } else if (r.state === 'blocked') {
      items.push({
        id: `teardown:${r.id}`, kind: 'teardown', urgency: 2, task: r.id, title: tr('tasks.endedButItHas', { id: r.id }),
        body: (kv.get<string[]>(`blockers.${r.id}`) ?? []).join('\n'), source: 'LazyWhale', createdAt: r.updated_at,
        options: [{ id: 'resume', label: tr('tasks.letItPushFirst'), recommended: true }, { id: 'force', label: tr('tasks.discardAndCleanUp') }, { id: 'keep', label: tr('tasks.keepForNow') }],
      });
    } else {
      items.push({
        id: `task:${r.id}`, kind: 'task', urgency: 3, task: r.id, title: r.title, body: r.goal, url: r.source_url ?? undefined,
        source: getTemplate(r.template).label, createdAt: r.created_at,
        options: [{ id: 'go', label: tr('tasks.start'), recommended: true }, { id: 'drop', label: tr('tasks.skip') }],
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
  // What its session runs on: the chosen agent takes over with the next message (handOver).
  const runs = sessions.filter((s) => s.task === r.id && s.role === 'worker').at(-1)?.executor ?? r.executor;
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
    blank: isBlank(r) && LIVE_STATES.includes(r.state), executor: runs,
    // Another executor's window shows only its log: there is nothing to attach to (the page's terminal: agentTerminal.ts).
    attach: runs === CLAUDE && (LIVE_STATES.includes(r.state) || (r.state === 'blocked' && !neverStarted(r))) ? attachCommand(r.id) : null,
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
  taskEvent(id, 'state', tr('tasks.workStarts'), why);
  changed('tasks');
  await startReady();
  return true;
}
/** Nothing is left to watch: the task ends without ever having had a session. It stays off the board. */
export function endObserved(id: string, summary: string): boolean {
  const r = getRow(id);
  if (!r || !r.observing || r.state !== 'proposed') return false;
  setState(id, 'done', { summary, closed_at: now(), teardown_at: now() });
  taskEvent(id, 'state', tr('tasks.endedNothingNeededDoing'), summary, { next: 'none', owner: 'none' });
  return true;
}
/** What was watched came back: an ended observing task watches again. */
export function resumeObserved(id: string, why: string): boolean {
  const r = getRow(id);
  if (!r || !r.observing || r.state !== 'done') return false;
  setState(id, 'proposed', { closed_at: null, teardown_at: null });
  taskEvent(id, 'state', tr('tasks.itCameBackWatching'), why);
  return true;
}

/** A task's state as the page calls it (app/web/src/lib/format.ts). */
const STATE_KEY: Record<TaskState, Key> = {
  proposed: 'format.suggested', ready: 'common.queued', running: 'common.running', waiting: 'format.needsYou', sleeping: 'common.asleep',
  done: 'common.done', dropped: 'format.dropped', blocked: 'format.blocked', archived: 'format.cleanedUp',
};
const stateWord = (s: string) => (s in STATE_KEY ? tr(STATE_KEY[s as TaskState]) : s);

export function getTask(id: string): TaskSummary | null {
  const r = getRow(id);
  return r ? toSummary(r, buildQueue(), db.prepare('SELECT id, task FROM sessions').all() as ReturnType<typeof listSessions>) : null;
}

export function taskDetail(id: string): TaskDetail | null {
  const task = getTask(id);
  if (!task) return null;
  return { task, events: eventsFor(id), resources: resourcesFor(id), actions: actionsFor(id), sessions: sessionsForTask(id), chat: listTaskChat(id), pages: pagesOf(id, task.workdir), kept: keptFor(id) };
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
      taskEvent(r.id, 'state', tr('tasks.theStartDidNot'), tr('tasks.itWasMarkedRunning'));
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
  await desktopNotify({ title: 'LazyWhale', subtitle: tr('tasks.keptAwakeTaskStopped'), body: tr('tasks.noLiveSessionLast', { id, title, time: t }),
    tag: `down:${id}`, link: { page: 'task', id } });
}

/** `alive` and `notify` are stand-ins in a test. */
export async function checkResident(alive = anySessionAlive, notify = notifyDown) {
  const before = downs();
  const after: Record<string, Down> = {};
  for (const t of db.prepare("SELECT id, title FROM tasks WHERE resident = 1 AND state IN ('running','waiting','sleeping') ORDER BY n").all() as { id: string; title: string }[]) {
    const was = before[t.id];
    if (startingIds.has(t.id) || (await alive(t.id))) {
      if (was?.told) taskEvent(t.id, 'state', tr('tasks.itsSessionIsRunning'), null);
      continue;
    }
    const last = (db.prepare('SELECT MAX(updated_at) AS at FROM sessions WHERE task = ?').get(t.id) as { at: string | null }).at;
    const d: Down = was ? { ...was, seen: was.seen + 1 } : { since: last ?? now(), seen: 1, told: false };
    if (d.seen >= 2 && !d.told) {
      d.told = true;
      taskEvent(t.id, 'state', tr('tasks.keptAwakeTaskHas'),
        tr('tasks.lastSignOfLife', { since: when(d.since) }));
      void notify(t.id, t.title, d.since).catch(() => undefined);
    }
    after[t.id] = d;
  }
  if (JSON.stringify(after) !== JSON.stringify(before)) { kv.set(DOWN, after); changed('tasks'); }
}

// ---------- create / start ----------

export interface NewTask { /** Its session may send nothing; the reason it is told (core/noOutward.ts). */ noOutward?: string | null; title: string; goal: string; template?: string; tags?: string[]; sourceKey?: string | null; sourceUrl?: string | null; priority?: Priority; project?: string | null; start?: boolean; /** A message from outside starts it, not the user: it only reads until they take part (core/outside.ts). */ outside?: boolean; /** Its goal is made from someone else's message: its session gets it as data (core/fence.ts). */ fromMessage?: boolean; /** What runs it: Claude, or an executor of a plugin. */ executor?: string }

/**
 * The highest task number the folders and branches of earlier tasks carry. A new or lost database would start at M-1 again,
 * and a task would be given the folder or the branch of an old one. Looked up once per workspace.
 */
const floors = new Map<string, number>(), looked = new Set<string>();
const floorKey = () => `${config.workspace.repo}|${config.workspace.taskRoot}|${config.workspace.branchPrefix}`;
async function usedNumbers() {
  const key = floorKey();
  if (looked.has(key)) return;
  const names: string[] = [];
  try { names.push(...readdirSync(config.workspace.taskRoot)); } catch { /* no task yet */ }
  const g = await run('git', ['-C', config.workspace.repo, 'for-each-ref', '--format=%(refname:lstrip=-1)', `refs/heads/${config.workspace.branchPrefix}/`], { timeoutMs: 30_000 });
  if (g.code === 0) names.push(...g.stdout.split('\n'));
  const top = Math.max(0, ...names.map((x) => Number(/^M-(\d{1,7})(-\d+)?$/.exec(x.trim())?.[1] ?? 0)));
  floors.set(key, top);
  // A repo that is not there yet is asked again next time.
  if (g.code === 0) looked.add(key);
}
const nextNumber = () => Math.max((db.prepare('SELECT MAX(n) AS n FROM tasks').get() as { n: number | null }).n ?? 0, floors.get(floorKey()) ?? 0) + 1;

export async function createTask(t: NewTask): Promise<{ task: TaskSummary; existed: boolean }> {
  if (!t.executor) await settle();
  const executor = knownExecutor(t.executor || executorNow());
  if (t.sourceKey) {
    const dup = db.prepare(`SELECT * FROM tasks WHERE source_key = ? AND state NOT IN ('archived','dropped') ORDER BY n DESC LIMIT 1`).get(t.sourceKey) as Row | undefined;
    if (dup) return { task: getTask(dup.id)!, existed: true };
  }
  await usedNumbers();
  const n = nextNumber();
  const id = `M-${n}`;
  const at = now();
  const template = getTemplate(t.template ?? 'generic').id;
  const tags = normTags(t.tags ?? config.tagsByTemplate[template] ?? []);
  db.prepare(`INSERT INTO tasks (id, n, title, goal, template, source_key, source_url, state, priority, project, created_at, updated_at, tags, no_outward, executor)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, n, t.title.slice(0, 200), t.goal, template, t.sourceKey ?? null, t.sourceUrl ?? null,
      t.start === false ? 'proposed' : 'ready', t.priority ?? 'today', t.project ?? null, at, at, JSON.stringify(tags), t.noOutward ?? null, executor);
  if (t.fromMessage) db.prepare('UPDATE tasks SET from_message = 1 WHERE id = ?').run(id);
  const limited = !!t.outside && t.start !== false;
  if (limited) markOutside(id);
  taskEvent(id, 'state', t.start === false ? tr('tasks.suggestedTaskWaitingFor') : limited ? tr('tasks.aMessageStartedThis') : tr('tasks.taskCreated'), t.goal);
  if (t.start !== false) void startReady();
  return { task: getTask(id)!, existed: false };
}

/**
 * The board's "+": a task with no goal yet, started at once (past the session and tag limits: you asked for it by hand)
 * with no kickoff, so its session sits idle and costs nothing until you speak. Your first message to it, in its
 * terminal, your own terminal or the main chat, becomes the goal (fillBlank). Not followed up until then.
 */
export async function createBlankTask(on?: string): Promise<TaskSummary> {
  if (!on) await settle();
  const executor = knownExecutor(on || executorNow());
  // No workspace repo, no task: the page shows what to fix instead of an empty row that never starts.
  await requireWorkspace();
  await usedNumbers();
  const n = nextNumber();
  const id = `M-${n}`;
  const at = now();
  // Straight to running (not ready), so startReady never picks it up as well while its worktree is being made.
  db.prepare(`INSERT INTO tasks (id, n, title, goal, template, state, priority, created_at, updated_at, tags, follow, executor)
    VALUES (?, ?, ?, '', 'blank', 'running', 'today', ?, ?, '[]', 0, ?)`).run(id, n, BLANK_TITLE(), at, at, executor);
  taskEvent(id, 'state', tr('tasks.openedWithWaitingFor'),
    tr('tasks.yourFirstMessageIn'),
    { next: tr('tasks.giveTheFirstInstruction'), owner: 'you' });
  startingIds.add(id);
  void startTaskSession(id, getRow(id)!)
    .catch((e) => startFailed(id, e))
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
  taskEvent(id, 'you', tr('tasks.firstInstructionReceivedRecorded'), goal, { next: 'none', owner: 'none' });
  writeRole(id);
  changed('tasks');
  void import('./core/contracts.ts').then((c) => c.nameBlank(id)).catch((e) => {
    // Naming failed (without Claude Code it always does): the task works anyway, under the generic kind and its own first line.
    nameTask(id, clip(goal.split('\n')[0]!, 60), 'generic');
    taskEvent(id, 'state', tr('tasks.couldNotNameThe'), String((e as Error).message).slice(0, 300));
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
  const keep = !t || !isBlankTitle(r.title);
  db.prepare('UPDATE tasks SET template = ?, tags = ?, title = ? WHERE id = ?').run(kind, JSON.stringify(tags), keep ? r.title : t, id);
  writeRole(id);
  if (!keep) taskEvent(id, 'state', tr('tasks.lazywhaleNamedIt', { title: t }), tr('tasks.kind', { label: getTemplate(kind).label }));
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
  if (!r) throw new Error(tr('common.noSuchTask'));
  if (r.resident) throw new Error(tr('tasks.isKeptAwakeSwitch', { id }));
  if (!['running', 'waiting'].includes(r.state)) throw new Error(tr('tasks.isNotAwake', { id, state: stateWord(r.state) }));
  const ss = sessionsForTask(id);
  if (ss.some((s) => s.state === 'working')) throw new Error(r.executor !== 'claude' ? tr('tasks.itIsMidTurn')
    : tr('tasks.sSessionIsMid', { id }));
  const slept = await sleepSessions(ss.map((s) => s.id));
  taskEvent(id, 'state', tr('tasks.youPutItTo'), slept ? null : tr('tasks.itsSessionsHadNo'));
  changed('tasks');
  return { slept };
}

export async function wakeTask(id: string, waitMs = 240_000): Promise<{ tmux: string }> {
  const r = getRow(id);
  if (!r) throw new Error(tr('common.noSuchTask'));
  if (!LIVE_STATES.includes(r.state) && r.state !== 'blocked') throw new Error(tr('tasks.hasEndedThereIs', { id, state: stateWord(r.state) }));
  const until = Date.now() + waitMs;
  let s = sessionsForTask(id).filter((x) => x.role === 'worker').at(-1);
  // Just opened with "+": the worktree is still being made.
  while (!s && (startingIds.has(id) || getRow(id)?.state === 'running') && Date.now() < until) {
    await pause(1000);
    s = sessionsForTask(id).filter((x) => x.role === 'worker').at(-1);
  }
  if (!s) throw new Error(tr('tasks.hasNoSessionYet', { id }));
  if (isAsleep(s.id) || isResuming(s.id) || isResumable(s.id)) await resumeSession(s.id);
  const target = sessionsForTask(id).find((x) => x.id === s!.id)?.target;
  if (!target) throw new Error(tr('tasks.sSessionIsNot', { id }));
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
/** Its folder and session are still being made. */
export const isStarting = (id: string) => startingIds.has(id);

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

/** The user took part in a task that a message started: every tool is there from now on. */
export function lifted(id: string) {
  if (liftLimit(id)) taskEvent(id, 'state', tr('tasks.youTookPartIn'), null);
}

/** The user's 立即开始: start a queued or suggested task now, past the session and tag limits. */
export async function startNow(id: string) {
  const r = getRow(id);
  if (!r) throw new Error(tr('common.noSuchTask'));
  if (!['ready', 'proposed'].includes(r.state)) throw new Error(tr('tasks.isNotQueued', { id, state: stateWord(r.state) }));
  const paused = pausedWhy(null, id);
  if (paused) throw new Error(paused);
  lifted(id);
  const why = queuedBy(r);
  taskEvent(id, 'state', why ? tr('tasks.youHadItStart', { limit: why.tag || !why.tag || why.tag || !why.tag ? why.limit : '', tag: why.tag ? why.tag : '', hasTag: !!why.tag }) : tr('tasks.youHadItStartNow'), null);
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
      await startTask(r.id).catch((e) => startFailed(r.id, e));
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
    taskEvent(id, 'state', byWhale ? tr('tasks.itsTurnLazywhaleLined') : tr('tasks.itsTurnYouLined'), null);
    await sendMessage(s.id, `LazyWhale: ${byWhale ? `${id} went quiet while its next step was yours, so LazyWhale put it first in line` : `${ME} put ${id} first in line`}. Carry on with it now, from where it stands (check what you did last and anything that changed meanwhile), and take it as far as you can. If it is waiting on someone else, or on ${ME}'s answer to something you asked, say so in one line with report_progress and stop.`, { notify: false })
      .catch((e) => taskEvent(id, 'note', tr('tasks.couldNotWakeIts'), String((e as Error).message)));
  }
}

/** The user lines a task up, moves it first, or takes it out. */
export function lineUp(id: string, op: 'add' | 'remove' | 'top', by: 'you' | 'lazywhale' = 'you'): { ok: boolean; error?: string } {
  const r = getRow(id);
  if (!r) return { ok: false, error: tr('common.noSuchTask') };
  if (op !== 'remove' && !['proposed', 'ready', 'sleeping', 'running', 'waiting'].includes(r.state)) return { ok: false, error: tr('tasks.hasEnded', { id, state: stateWord(r.state) }) };
  editUpNext(id, op);
  kv.set(`upnext.by.${id}`, op === 'remove' ? null : by);
  if (op !== 'remove') { taskEvent(id, by === 'you' ? 'you' : 'note', by === 'you' ? tr('tasks.youLinedItUp') : tr('tasks.lazywhaleLinedItUp'), null); setTimeout(() => void startUpNext().catch(() => undefined), 0); }
  return { ok: true };
}

/** The task's folder, its worktree and its branch, as rows the cleanup takes away again. */
function holdWorkdir(id: string, repo: string, dir: string, branch: string | null) {
  hold(id, 'worktree', dir, repo);
  if (branch) hold(id, 'branch', `${repo}|${branch}`);
  hold(id, 'dir', dir, 'leftovers after the worktree is removed');
}
/**
 * A branch name for the task: lazywhale/<id>, or with -2, -3 … when that one exists with commits the base does not have (an old
 * task's, never pushed) or is checked out somewhere. `old`: it exists, and nothing on it would be lost.
 */
async function freeBranch(repo: string, id: string): Promise<{ branch: string; old: boolean }> {
  const first = `${config.workspace.branchPrefix}/${id}`;
  for (let i = 1; i < 100; i++) {
    const branch = i === 1 ? first : `${first}-${i}`;
    const at = await run('git', ['-C', repo, 'for-each-ref', '--format=%(refname)|%(worktreepath)', `refs/heads/${branch}`], { timeoutMs: 30_000 });
    if (at.code !== 0) throw new Error(`git for-each-ref failed: ${at.stderr.trim().slice(0, 300)}`);
    const line = at.stdout.split('\n').find((l) => l.startsWith(`refs/heads/${branch}|`));
    if (!line) return { branch, old: false };
    if (line.slice(`refs/heads/${branch}|`.length)) continue;
    if ((await run('git', ['-C', repo, 'merge-base', '--is-ancestor', `refs/heads/${branch}`, config.workspace.base], { timeoutMs: 60_000 })).code === 0) return { branch, old: true };
  }
  throw new Error(`no free branch name for ${first}`);
}

/** The worktree: a git worktree of the workspace repo on branch lazywhale/<id> (freeBranch), cut from the configured base. */
export async function makeWorkdir(id: string): Promise<string> {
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
    // A start cut off before its rows were written, or rows lost with the database: the cleanup would leave the folder for good.
    const top = await run('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { timeoutMs: 30_000 });
    if (top.code === 0 && top.stdout.trim() === realpathSync(dir)) {
      const b = (await run('git', ['-C', dir, 'branch', '--show-current'], { timeoutMs: 30_000 })).stdout.trim(), mine = `${config.workspace.branchPrefix}/${id}`;
      holdWorkdir(id, repo, dir, b === mine || (b.startsWith(`${mine}-`) && /^\d+$/.test(b.slice(mine.length + 1))) ? b : null);
    }
    return dir;
  }
  const [remote, ...rest] = config.workspace.base.split('/');
  if (rest.length) await run('git', ['-C', repo, 'fetch', remote!, rest.join('/'), '--quiet'], { timeoutMs: 90_000 });
  const { branch, old } = await freeBranch(repo, id);
  // Written first: a stop in the middle leaves rows for a folder that may be there, never a folder without rows.
  holdWorkdir(id, repo, dir, branch);
  // workspace repo is large: with several tasks starting at once this has taken over 2 minutes (11-09).
  const g = await run('git', ['-C', repo, 'worktree', 'add', '--quiet', old ? '-B' : '-b', branch, dir, config.workspace.base], { timeoutMs: 600_000 });
  if (g.code !== 0) throw new Error(`git worktree add failed: ${g.stderr.trim().slice(0, 300)}`);
  return dir;
}

export async function startTask(id: string, extraMessage?: string) {
  const r = getRow(id);
  if (!r) throw new Error(tr('common.noSuchTask'));
  if (!['ready', 'proposed'].includes(r.state)) return;
  // No workspace repo, no task: fail before anything changes, with what to fix.
  await requireWorkspace();
  // Claude accounts nearly used up: it stays queued and starts by itself when there is quota (startReady).
  const paused = pausedWhy(null, id);
  if (paused) throw new Error(paused);
  setState(id, 'running');
  startingIds.add(id);
  try { await startTaskSession(id, r, extraMessage); } catch (e) {
    if (e instanceof EndedMeanwhile) return;
    // Nothing started: the task goes back to where it was, so it is not shown as running without a session.
    if (getRow(id)?.state === 'running') setState(id, r.state);
    throw e;
  } finally { startingIds.delete(id); }
}

/** The task was dropped or closed while its folder was being made: no session starts, and its cleanup takes the folder. */
class EndedMeanwhile extends Error {}
const stillWanted = (id: string, before: TaskState) => {
  const cur = getRow(id);
  if (!cur || (['dropped', 'done', 'archived'].includes(cur.state) && cur.state !== before)) throw new EndedMeanwhile(tr('tasks.endedWhileItStarted', { id }));
};

/** `hand`: another agent had the task; `text` is the message that goes on with it. */
async function startTaskSession(id: string, r: Row, extraMessage?: string, hand?: { session: string; prev: string; before: Omit<Before, 'kickoff' | 'cwd'>; text: string }) {
  const workdir = await makeWorkdir(id);
  db.prepare('UPDATE tasks SET workdir = ? WHERE id = ?').run(workdir, id);
  stillWanted(id, r.state);
  const tpl = getTemplate(r.template);
  // What the user said before that bears on this goal, by name (memory.ts): the session reads those notes first.
  const remembered = isBlank(r) ? '' : await import('./memory.ts').then((m) => m.forKickoff(id, { title: r.title, goal: r.goal, template: r.template })).catch(() => '');
  const prompt = (tpl.kickoff({ id, title: r.title, goal: goalText(r.goal, fromMessage(id), r.own_words), sourceUrl: r.source_url, fromMessage: fromMessage(id) }) + relatedKickoff(id) + remembered + (extraMessage ? `\n\n${extraMessage}` : '')).trim();
  // A task opened with "+" that nothing was said to yet has nothing to hand over.
  const first = !hand ? prompt : hand.before.messages.length || r.template !== 'blank' ? withBrief(briefOf(id, { ...hand.before, kickoff: prompt, cwd: workdir }), hand.text) : hand.text;
  // A ticket template runs its session as a workspace agent, when this worktree has the agent's file.
  const agent = r.executor === CLAUDE && tpl.agent && agentAvailable(workdir, tpl.agent) ? tpl.agent : undefined;
  // Again: making the folder can take a minute, and so can looking for what bears on it.
  stillWanted(id, r.state);
  const paused = pausedWhy(null, id);
  if (paused) throw new Error(paused);
  const s = await startSession({ task: id, cwd: workdir, ...(hand ? { id: hand.session, prev: hand.prev } : {}), ...(hand && r.executor !== CLAUDE ? {} : { prompt: first }), role: sessionRole({ id, title: r.title, goal: r.goal, workdir, blank: isBlank(r) }), agent, title: `${id} · ${tpl.label}`, name: `${id} ${r.title}`.slice(0, 60), executor: r.executor });
  hold(id, 'claude', s.id, 'task session');
  if (s.target) hold(id, 'tmux-window', s.target);
  // To the others it goes the way every message does, so its cards and what it remembers come along.
  if (hand) return first;
  const as = agent ? tr('tasks.agent', { agent }) : tpl.agent && r.executor === CLAUDE ? tr('tasks.withoutAgentNotIn', { agent: tpl.agent }) : '';
  taskEvent(id, 'state', tr('common.started'), tr('tasks.sessionIn', { id: s.id.slice(0, 8), workdir, as }));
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
  const extra = tr('tasks.noteThisIsNot', { mb: Math.round(mb), summary: r.summary, hasSummary: r.summary != null });
  await startTaskSession(id, r, extra);
  taskEvent(id, 'state', tr('tasks.freshSession'), tr('tasks.thePreviousSessionHad', { id: s.id.slice(0, 8), mb: Math.round(mb) }));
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
  taskEvent(id, 'state', tr('tasks.sameTaskANew'), tr('tasks.thePreviousSessionWas', { id: s.id.slice(0, 8), why }));
  return true;
}

// ---------- another agent goes on (core/inUse.ts) ----------

const handing = new Map<string, Promise<void>>();
/** The tasks whose old session is ended and whose new one is not there yet, in the database (mendHandOvers). */
const HALF = 'inUse.half';
/** The change of agent a task is in the middle of, if any. */
export const handingOver = (task: string) => handing.get(task);
/** The session runs on another agent than the one chosen for its task. */
export function changesAgent(s: { task: string | null; executor: string }): boolean {
  const r = s.task ? getRow(s.task) : undefined;
  return !!r && r.executor !== s.executor;
}

/**
 * The chosen agent takes the task over: the old session is ended for good, a new one starts in the same folder with what was
 * said so far, and `text` is the first message it gets. Cards, timeline and queued messages stay with the task.
 * Throws, with the old session as it was, when the new agent cannot start.
 */
export function handOver(session: string, text: string, notify: boolean): Promise<void> {
  const id = (db.prepare('SELECT task FROM sessions WHERE id = ?').get(session) as { task: string }).task;
  const p = handOverNow(id, session, text, notify).finally(() => handing.delete(id));
  handing.set(id, p);
  return p;
}
async function handOverNow(id: string, old: string, text: string, notify: boolean): Promise<void> {
  const r = getRow(id)!;
  const was = db.prepare('SELECT executor, api, prev FROM sessions WHERE id = ?').get(old) as { executor: string; api: string | null; prev: string | null };
  // Looked at before anything ends: an agent that is signed out or off must not cost the task its session.
  const problem = (await listExecutors()).find((e) => e.id === r.executor);
  if (!problem || problem.problem) throw new Error(tr('tasks.cannotGoOnWith', { agent: nameOf({ executor: r.executor, api: taskApi()?.id }), problem: problem?.problem ?? tr('inUse.noSuchChoice') }));
  const { noteSent, readMessages, retireSession, sendForeign } = await import('./sessions.ts');
  const messages = readMessages(old, 5000);
  const notes = eventsFor(id, 60).filter((e) => e.kind === 'progress').slice(-8).map((e) => `${e.title}${e.text ? `: ${e.text.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`);
  const next = randomUUID();
  const half = (on: boolean) => { const { [id]: _, ...rest } = kv.get<Record<string, string>>(HALF) ?? {}; kv.set(HALF, on ? { ...rest, [id]: old } : rest); };
  half(true);
  await retireSession(old);
  startingIds.add(id);
  try {
    if (r.executor === CLAUDE) noteSent(next, text, notify);
    const first = await startTaskSession(id, r, undefined, { session: next, prev: old, text, before: { from: nameOf(was), messages, summary: r.summary, notes } });
    db.prepare('UPDATE sessions SET next = ? WHERE id = ?').run(next, old);
    db.prepare("UPDATE actions SET session = ? WHERE session = ? AND state IN ('pending', 'approved')").run(next, old);
    for (const m of takeQueued(old)) queueMessage(next, m);
    taskEvent(id, 'state', tr('tasks.goesOnWith', { agent: nameOf({ executor: r.executor, api: taskApi()?.id }) }), tr('tasks.sameFolderAndConversation', { from: nameOf(was) }));
    changed('sessions'); changed('tasks');
    if (r.executor !== CLAUDE) await sendForeign(next, first!, notify);
  } catch (e) {
    // Nothing started: the old conversation is the task's session again.
    if (!sessionsForTask(id).some((x) => x.id === next)) { db.prepare("UPDATE sessions SET role = 'worker' WHERE id = ?").run(old); changed('sessions'); }
    throw e;
  } finally { startingIds.delete(id); half(false); }
}

/** LazyWhale ended in the middle of a change of agent: a task left with no session has its old one again. */
export function mendHandOvers() {
  for (const [id, old] of Object.entries(kv.get<Record<string, string>>(HALF) ?? {}))
    if (!sessionsForTask(id).some((s) => s.role === 'worker')) db.prepare("UPDATE sessions SET role = 'worker' WHERE id = ? AND next IS NULL").run(old);
  kv.set(HALF, {});
}

// ---------- talking to a task ----------

/** Sends your message to the task's session (starting or waking it as needed). */
/** Adds a line to a task's goal (a suggested task that got more context before it started). */
export function setTags(id: string, tags: string[]) {
  const r = getRow(id);
  if (!r) return false;
  const next = normTags(tags);
  db.prepare('UPDATE tasks SET tags = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(next), now(), id);
  taskEvent(id, 'state', tr('tasks.tagsSetToOther', { next: next.join(tr('common.and')), hasNext: !!(next.join(', ')), hasNext2: !!(next.join('、')) }), null);
  changed('tasks');
  void startReady();
  return true;
}

/** Made from someone else's message: marked when it was made, or, for a task from before that mark, by the message it came from. */
const fromMessage = (id: string) => !!db.prepare("SELECT 1 FROM tasks WHERE id = ? AND (from_message = 1 OR EXISTS (SELECT 1 FROM signals WHERE task = tasks.id AND verdict = 'task'))").get(id);

/** `own`: the user's own words, which a session may follow even where the rest of the goal is someone else's message. */
export function addToGoal(id: string, line: string, own = false) {
  db.prepare("UPDATE tasks SET goal = goal || ? || ?, updated_at = ? WHERE id = ?").run('\n', line, now(), id);
  if (own) db.prepare("UPDATE tasks SET own_words = COALESCE(own_words, '') || ? || ? WHERE id = ?").run('\n', line.trim(), id);
  changed('tasks');
}

/** `fromWhale`: LazyWhale passing something on (a signal), not you talking: no answer card, your "next" stays. */
/** fromWhale: LazyWhale passes on a signal (no reply card). viaChat: the user's words relayed by the task's LazyWhale chat (the
 * reply comes back to that chat, not as a card). */
export async function sendToTask(id: string, text: string, opts: { fromWhale?: boolean; viaChat?: boolean } = {}) {
  // Being cleaned up at this moment: the words wait, and then bring it back as they do any ended task.
  await ending.get(id);
  const r = getRow(id);
  if (!r) throw new Error(tr('common.noSuchTask'));
  // A task opened with "+" is still being set up: its session is not there yet to take the message.
  // You speaking to the task ends a follow-up's turn: what the session makes next is for you (follow.ts).
  if (!opts.fromWhale) { lifted(id); void import('./follow.ts').then((f) => f.clearWoke(id)); }
  await handingOver(id)?.catch(() => undefined);
  if (startingIds.has(id) && !sessionsForTask(id).length) throw new Error(tr('tasks.isStillStartingMaking', { id }));
  // Your words to a task that was cleaned up bring it back (reopenArchived); what LazyWhale passes on does not.
  if (r.state === 'archived') {
    if (opts.fromWhale) throw new Error(tr('tasks.isAlreadyCleanedUp', { id }));
    const back = await reopenArchived(id, text);
    if (!back.ok) throw new Error(back.error);
    return;
  }
  // Your words to a task opened with "+": the first one is its goal.
  const first = !opts.fromWhale && fillBlank(id, text), words = first ? text : `${ME} adds: ${text}`;
  // Its start failed: your words start it again.
  const again = neverStarted(r);
  if (again) { queueAgain(id); Object.assign(r, getRow(id)); }
  if (r.state === 'proposed' || r.state === 'ready') {
    const full = fullTag(r), paused = pausedWhy(null, id);
    if (!full && !paused) {
      try { await startTask(id, words); } catch (e) { if (again) startFailed(id, e); throw e; }
      return;
    }
    // Its tag is at the limit: keep the words with the task; it starts with them when a slot frees.
    if (!first) addToGoal(id, `\n${words}`, true);
    if (r.state === 'proposed') db.prepare("UPDATE tasks SET state = 'ready' WHERE id = ? AND state = 'proposed'").run(id);
    taskEvent(id, 'you', !full ? tr('tasks.queuedNoClaudeQuota') : tr('tasks.queuedAlreadyHasRunning', { tag: full.tag, limit: full.limit }), text);
    changed('tasks');
    return;
  }
  reopen(id, opts.fromWhale ? 'lazywhale' : 'you');
  const s = sessionsForTask(id).filter((x) => x.role === 'worker').pop();
  if (!s) throw new Error(tr('tasks.thisTaskHasNo'));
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
  if (!r || ending.has(id) || !['done', 'dropped', 'blocked'].includes(r.state)) return false;
  setState(id, 'running', { teardown_at: null, closed_at: null, follow: 1, follow_n: 0 });
  taskEvent(id, 'state', by === 'lazywhale' ? tr('tasks.aNewMessageCame') : tr('tasks.youWroteAgainTask'), null);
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
  if (!r) return { ok: false, error: tr('common.noSuchTask') };
  if (r.state !== 'archived') return { ok: false, error: tr('tasks.wasNotCleanedUp', { id, state: stateWord(r.state) }) };
  if (r.observing) return { ok: false, error: tr('tasks.neverHadASession', { id }) };
  if (startingIds.has(id)) return { ok: false, error: tr('tasks.isBeingReopened', { id }) };
  // It comes back on what does the work now, not on what did it then.
  await settle();
  r.executor = executorNow(); db.prepare('UPDATE tasks SET executor = ? WHERE id = ?').run(r.executor, id);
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
    const kept = !!s && (s.executor === CLAUDE ? restoreTranscript(transcriptOf(s.id)) : hasMessages(s.id));
    const resumed = kept;
    if (kept && changesAgent(s)) { keepTranscripts(id); await handOver(s.id, `LazyWhale: ${note}`, false); }
    else if (resumed) {
      // The transcript was set to be deleted after cleanup: it is in use again. The role is a system prompt, passed again on resume.
      keepTranscripts(id);
      writeFileSync(join(config.dataDir, 'sessions', `${s!.id}.role`), sessionRole({ id, title: r.title, goal: r.goal, workdir, blank: isBlank(r) }));
      const back = await resumeSession(s!.id);
      hold(id, 'claude', s!.id, 'task session');
      if (back.target) await ready(s!.id, back.target, 90_000).catch(() => undefined);
      await sendMessage(s!.id, `LazyWhale: ${note}`, { notify: false });
    } else await startTaskSession(id, r, `Note: ${note}`);
    taskEvent(id, 'state', tr('tasks.youReopenedThisTask'), resumed ? tr('tasks.aFreshWorktreeIn', { workdir }) : tr('tasks.aFreshWorktreeInAnd', { workdir }));
    if (text?.trim()) { taskEvent(id, 'you', tr('tasks.youSaidWhenReopening'), text.trim()); markYouReplied(id); }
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
  taskEvent(id, 'state', tr('tasks.lazywhaleClosedThisTask'), [why, detail].filter(Boolean).join('\n\n'), { next: 'none', owner: 'none' });
  const body = [why, tr('tasks.ifYouNeedIt'), r.summary?.trim()].filter(Boolean).join('\n\n');
  addResult({ task: id, kind: 'done', title: tr('tasks.wasClosedByLazywhale', { id, title: r.title }), body, links: linksOf({ task: id, text: body }) });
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
  const body = left ? tr('tasks.left', { summary, left }) : summary;
  addResult({ task: id, kind: 'done', title: `${id} ${title}`, body, links: linksOf({ task: id, text: body, named }) });
}

export function reportDone(id: string, summary: string, left?: string | null, next: { hours?: number; waitingOn?: string | null; onUser?: boolean; links?: { label?: string; url: string }[]; byYou?: boolean } = {}): false | 'done' | 'open' {
  const r = getRow(id);
  if (!r || !LIVE_STATES.includes(r.state)) return false;
  // A resident task keeps going: its report_done is just a milestone.
  if (r.resident) { taskEvent(id, 'progress', tr('tasks.keptAwakeItDoes'), summary); return 'open'; }
  // Its own part is done but the work behind it is not (the ticket still needs a step): keep the task, worktree and
  // session. The session goes to sleep when idle and is resumed when you or a signal talk to it; 完成 closes it.
  // (A review or a reply is kept too when what is left is the user's own step: it waits on him, as a card.)
  if (left?.trim() && getSettings().keepUnfinished && (keepOf(r) || next.onUser === true)) {
    db.prepare('UPDATE tasks SET summary = ?, updated_at = ? WHERE id = ?').run(summary, now(), id);
    taskEvent(id, 'progress', tr('tasks.thisPartIsDone'), tr('tasks.left', { summary, left: left.trim() }), { next: left.trim(), owner: 'you' });
    // What is left is what the task waits for; LazyWhale looks at it again at the time the session named, or by default (follow.ts).
    setWaiting(id, next.waitingOn?.trim() || left.trim(), next.onUser);
    if (next.hours) setFollow(id, next.hours, next.waitingOn, 'session', next.onUser);
    concluded(id, tr('tasks.finishedItsPart'), summary, left.trim(), next.links);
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
  const body = rest ? tr('tasks.leftSomeoneElsesNot', { summary, rest }) : summary;
  const title = rest ? tr('tasks.doneItsOwnPart') : tr('common.done2');
  taskEvent(id, 'state', r.pinned ? tr('tasks.pinnedWorktreeAndSession', { title }) : title, body, { next: 'none', owner: 'none' });
  if (!next.byYou) concluded(id, tr('tasks.isDone'), summary, rest, next.links);
  return 'done';
}

export function dropTask(id: string, reason?: string) {
  const r = getRow(id);
  if (!r || r.state === 'archived') return false;
  // What its session concluded stays, with your reason after it (your one sentence used to replace it).
  setState(id, 'dropped', { summary: reason && r.summary?.trim() ? `${r.summary.trim()}\n\n(${reason})` : reason ?? r.summary, closed_at: now(), teardown_at: now() });
  taskEvent(id, 'state', tr('tasks.youDroppedThisTask'), reason ?? null, { next: 'none', owner: 'none' });
  return true;
}

/** Pin: stays on the board and is not cleaned up. Unpinning a task that is already done starts its grace period. */
export function setPinned(id: string, on: boolean): boolean {
  const r = getRow(id);
  if (!r || !!r.pinned === on) return !!r;
  const teardownAt = on ? (r.state === 'done' ? null : r.teardown_at)
    : r.state === 'done' && !r.teardown_at ? new Date(Date.now() + config.limits.graceMin * 60_000).toISOString() : r.teardown_at;
  db.prepare('UPDATE tasks SET pinned = ?, teardown_at = ? WHERE id = ?').run(on ? 1 : 0, teardownAt, id);
  taskEvent(id, 'state', on ? tr('tasks.youPinnedThisTask') : r.state === 'done' ? tr('tasks.unpinnedCleanupInMinutes', { graceMin: config.limits.graceMin }) : tr('tasks.unpinned'), null);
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
  if (!r) return { ok: false, error: tr('tasks.noTask', { id }) };
  if (!!r.resident === on) return { ok: true };
  if (on && ['dropped', 'archived'].includes(r.state)) return { ok: false, error: tr('common.hasAlreadyEnded', { id }) };
  // Keeping a done task awake puts it back to work: it is open again (and under In progress).
  if (on && r.state === 'done') reopen(id, 'you');
  db.prepare('UPDATE tasks SET resident = ? WHERE id = ?').run(on ? 1 : 0, id);
  taskEvent(id, 'state', on
    ? tr('tasks.youSetThisTask')
    : tr('tasks.keepAwakeIsOff'), null);
  const asleep = on ? sessionsForTask(id).filter((s) => isAsleep(s.id)).at(-1) : undefined;
  if (asleep) void wakeSession(asleep.id).catch((e) => taskEvent(id, 'note', tr('tasks.couldNotWakeIts'), String((e as Error).message)));
  return { ok: true };
}

const RANK: Record<Priority, number> = { now: 0, today: 1, week: 2 };
/** Sets a task's priority. `onlyRaise`: a later message can make a task more urgent, never less. */
export function setPriority(id: string, priority: Priority, onlyRaise = false): boolean {
  const r = getRow(id);
  if (!r || !(priority in RANK) || r.priority === priority || (onlyRaise && RANK[priority] >= RANK[r.priority])) return false;
  db.prepare('UPDATE tasks SET priority = ? WHERE id = ?').run(priority, id);
  taskEvent(id, 'state', priority === 'now' ? tr('common.markedUrgent') : priority === 'week' ? tr('tasks.markedNotUrgent') : tr('tasks.priorityBackToNormal'), null);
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
/** Tasks whose things are being deleted now: nothing calls that off any more, so what comes for them waits for its end. */
const ending = new Map<string, Promise<void>>();
const due = (r: Row | undefined) => !!r && (r.state === 'dropped' || (r.state === 'done' && !r.pinned)) && !!r.teardown_at && r.teardown_at <= now();

/** Releases everything a task holds. Without `force`, work that isn't pushed stops it (state blocked). */
export async function teardown(id: string, opts: { force?: boolean } = {}) {
  const r = getRow(id);
  // Its folder is being made: cleaned up once that is over (startTaskSession), or what comes after would be left behind.
  if (!r || tearing.has(id) || r.state === 'archived' || startingIds.has(id)) return;
  tearing.add(id);
  try {
    if (!opts.force) {
      const unsaved = await teardownBlockers(r.workdir), open = await inUse(r.workdir, id), blockers = [...unsaved, ...open];
      // The check takes a while: a task put back to work, or kept, meanwhile is left alone.
      const cur = getRow(id);
      if (!cur || cur.state !== r.state || cur.teardown_at !== r.teardown_at || cur.pinned !== r.pinned) return;
      if (blockers.length) {
        const lines = blockers.map((b) => `${b.path.replace(config.home, '~')}: ${b.reason}`);
        kv.set(`blockers.${id}`, lines);
        kv.set(`inUse.${id}`, !unsaved.length);
        setState(id, 'blocked', { teardown_at: null, closed_at: r.closed_at ?? now() });
        taskEvent(id, 'state', unsaved.length ? tr('tasks.cleanupStoppedThereIs') : tr('tasks.cleanupWaitsForYourPrograms'), lines.join('\n'));
        return;
      }
    }
    let over = () => {};
    ending.set(id, new Promise<void>((done) => { over = () => { ending.delete(id); done(); }; }));
    try { await destroy(r, !!opts.force); } finally { over(); }
  } finally { tearing.delete(id); }
}

async function destroy(r: Row, force: boolean): Promise<void> {
  const id = r.id;
    taskEvent(id, 'state', force ? tr('tasks.cleaningUpYouChose') : tr('tasks.cleanupStarted'), null);
    clearTask(id);
    dismissAsksFor(id);
    expireFor(id);
    endPlans(id);
    // Things the session started outside the ledger: processes running in its folder, worktrees it attached inside it.
    if (r.workdir && existsSync(r.workdir)) {
      for (const p of (await runningIn(r.workdir, id)).mine) hold(id, 'process', p.pid, p.command);
      const had: string[] = [];
      for (const w of await nestedWorktrees(r.workdir)) {
        const branch = (await run('git', ['-C', w.path, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeoutMs: 30_000 })).stdout.trim();
        had.push(`- ${w.path.replace(r.workdir + '/', '')}: ${basename(w.repo)}${branch && branch !== 'HEAD' ? `, branch ${branch}` : ''}`);
        await run('git', ['-C', w.repo, 'worktree', 'remove', '--force', w.path], { timeoutMs: 120_000 });
        await run('git', ['-C', w.repo, 'worktree', 'prune']);
        taskEvent(id, 'resource', tr('tasks.removedTheAttachedWorktree', { path: w.path.replace(config.home, '~') }), null);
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
    taskEvent(id, 'state', failed.length ? tr('tasks.cleanedUpItemS', { n: failed.length }) : tr('tasks.cleanedUp'), failed.map((f) => `${f.kind} ${f.handle}: ${f.error}`).join('\n') || null);
}

/** Teardowns whose grace period is over (every minute). */
export async function teardownDue() {
  for (const r of db.prepare("SELECT * FROM tasks WHERE state IN ('done','dropped') AND teardown_at IS NOT NULL AND teardown_at <= ? AND (pinned = 0 OR state = 'dropped')").all(now()) as Row[]) if (due(getRow(r.id))) await teardown(r.id); // asked again: the ones before it took a while
  // A cleanup that stopped on unsaved work is looked at again: once the work is pushed (or was never the task's own),
  // nothing holds it, and its card goes without a click. Not a task you chose to keep (its list of blockers is empty),
  // and not one that never started (it has no end time).
  for (const r of db.prepare("SELECT * FROM tasks WHERE state = 'blocked' AND closed_at IS NOT NULL AND pinned = 0").all() as Row[]) {
    if (!(kv.get<string[]>(`blockers.${r.id}`) ?? []).length) continue;
    if (!(await teardownBlockers(r.workdir)).length && !(await inUse(r.workdir, r.id)).length && getRow(r.id)?.state === 'blocked' && !getRow(r.id)?.pinned) await teardown(r.id);
  }
  void startReady();
}

/** Your answer on a blocked teardown card or a suggested task. */
export async function resolveTaskItem(itemId: string, optionId?: string, text?: string): Promise<boolean> {
  if (itemId.startsWith('teardown:')) {
    const id = itemId.slice('teardown:'.length);
    if (optionId === 'retry') { queueAgain(id); await startReady(); }
    else if (optionId === 'drop') { const r = getRow(id); if (r && neverStarted(r)) dropTask(id); }
    else if (optionId === 'force') await teardown(id, { force: true });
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
      if (text?.trim()) { addToGoal(id, `\n${ME}'s instruction when starting (this overrides the above where they differ): ${text.trim()}`, true); taskEvent(id, 'you', tr('tasks.youSaidWhenStarting'), text.trim()); }
      db.prepare("UPDATE tasks SET state = 'ready' WHERE id = ? AND state = 'proposed'").run(id); changed('tasks'); await startReady();
    } else if (optionId === 'drop') dropTask(id, text?.trim() ? tr('tasks.skipped', { text: text.trim() }) : tr('tasks.suggestedTaskYouSkipped'));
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
    // A task that is just starting has its folder before the row says so.
    workdirs: new Set([...rows.map((r) => r.workdir).filter(Boolean) as string[], ...rows.map((r) => join(config.workspace.taskRoot, r.id))]),
    sessions: new Set(sessions.filter((s) => s.task && ids.has(s.task)).map((s) => s.id)),
    targets: new Set(sessions.filter((s) => s.target && s.task && ids.has(s.task)).map((s) => s.target!)),
  };
}

/** Live sessions keep their role file across sleep and wake: rewrite it with the current rules (on startup). */
export function refreshRoles() {
  for (const r of db.prepare("SELECT * FROM tasks WHERE state NOT IN ('archived','dropped','proposed')").all() as Row[]) {
    for (const s of sessionsForTask(r.id)) {
      const f = join(config.dataDir, 'sessions', `${s.id}.role`);
      if (!existsSync(f)) continue;
      // A running agent still has the former fixed-language system prompt in memory.
      if (readFileSync(f, 'utf8').includes('even when their message or the tool output')) kv.set('chat.oldRole.' + s.id, true);
      writeFileSync(f, sessionRole({ id: r.id, title: r.title, goal: r.goal, workdir: r.workdir, blank: isBlank(r) }));
    }
  }
}

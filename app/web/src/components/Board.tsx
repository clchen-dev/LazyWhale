// The task board: every task, grouped by what it needs from you, and the ⌘K palette that jumps to any of them.
import { SideFoot, SideHead } from './Side';
import { taskWords } from '../lib/taskWords';
import { taskOfPath } from '../lib/taskPath';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { messageToRead, taskOfWords, waitCounts, type SearchHit, type TaskState, type TaskSummary, type WaitCounts } from '@ws/shared';
import { api, errorText } from '../api';
import { openDrawer, toast, useUi } from '../store';
import { useNow, useSnapshot } from '../queries';
import { fmtAgo, fmtIn, fmtTime, STATE_LABEL, short } from '../lib/format';
import { tr } from '../lib/i18n';
import { isShortcut, keyWords, useShortcuts } from '../lib/shortcuts';
import { CUP, labelsOf, systemLabel, type SystemLabelKey } from '../lib/labels';
import { composing } from '../lib/composing';

/** A stable hue per tag name: fixed for the template tags so they stay far apart, hashed for the rest. */
const FIXED_HUE: Record<string, number> = { review: 330, code: 28, doc: 190, investigate: 270, quick: 130, report: 165, triage: 55 };
export const tagHue = (name: string) => FIXED_HUE[name] ?? [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
export const Tag = ({ name }: { name: string }) => <span className="tag" style={{ ['--h' as string]: tagHue(name) }}>#{name}</span>;

/** The state as one dot: blue working, amber waits on you, green done, red blocked, hollow asleep, grey not started. */
/**
 * The state a row shows. The stored state keeps a task "waiting" while any card of it is open, also one you put aside
 * (so no follow-up chases it); what you see follows what blocks on you now: asleep with a question open is "needs
 * you", and waiting with nothing for you now is in progress.
 */
export const shownState = (t: Pick<TaskSummary, 'state' | 'needsYou'>): TaskState => (t.needsYou > 0 && (t.state === 'sleeping' || t.state === 'running') ? 'waiting' : t.state === 'waiting' && !t.needsYou ? 'running' : t.state);
export const StateDot = ({ state }: { state: TaskState }) => <i className={`sdot s-${state}`} title={STATE_LABEL[state]} aria-label={STATE_LABEL[state]} />;

const load = <T,>(key: string, or: T): T => { try { const v = localStorage.getItem(key); return v ? (JSON.parse(v) as T) : or; } catch { return or; } };
const save = (key: string, v: unknown) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private window */ } };

/**
 * The pin is a mark of its own, apart from the state: a pinned task is in the tab of its state like any other task, on
 * top there, and the board can show the pinned ones only or leave them out (the switch above the tabs). A kept-awake
 * task is under In progress whatever its state (done too), unless it needs you, or you dropped it or it was cleaned
 * up. Keep awake does not pin it: its row has a small cup.
 */
export const isPinned = (t: TaskSummary) => t.pinned;
const watched = (t: TaskSummary) => t.resident && t.state !== 'dropped' && t.state !== 'archived';

/**
 * Keep awake (the cup, the task's `resident` flag): LazyWhale never puts its session to sleep. For a task that runs on its own
 * timer (a watcher, a daily report), whose schedule lives inside its Claude process. Not offered on a closed task.
 */
export function AwakeButton({ t, label }: { t: TaskSummary; label?: boolean }) {
  // A done task can be kept awake (that reopens it); a dropped or cleaned-up one cannot.
  if (t.state === 'dropped' || t.state === 'archived') return null;
  const on = t.resident;
  return (
    <button type="button" className={`pin ${on ? 'on' : ''} ${label ? 'btn quiet sm' : ''}`} aria-pressed={on}
      title={on
        ? tr('board.keptAwakeItsSession')
        : tr('board.keepAwakeItsSession')}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); void api.keepAwake(t.id, !on).then(() => toast(on ? tr('board.canSleepAgain', { id: t.id }) : tr('board.isKeptAwake', { id: t.id })), (err) => toast(errorText(err), true)); }}>
      <Mark d={CUP} />{label ? (on ? tr('board.keptAwake') : tr('board.keepAwake')) : ''}
    </button>
  );
}

const Mark = ({ d, size = 13 }: { d: string; size?: number }) => <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;

/** One of LazyWhale's settings on a row (lib/labels.ts): a small mark at the end of the second line, words in its tooltip. */
function SystemMark({ k }: { k: SystemLabelKey }) {
  const d = systemLabel(k);
  return <span className="sysmark" role="img" aria-label={d.hint()} title={d.hint()}><Mark d={d.icon} /></span>;
}

/** The tags a row has room for, fewer beside a count of what waits or is to read; the rest are counted, and named in the tooltip. */
const roomFor = (t: TaskSummary) => (t.needsYou > 0 || t.toRead > 0 || t.later > 0 ? 1 : 2);

/** The pin: a pinned task stays on the board and keeps its worktree and session after it is done. */
export function PinButton({ t, label }: { t: TaskSummary; label?: boolean }) {
  return (
    <button type="button" className={`pin ${t.pinned ? 'on' : ''} ${label ? 'btn quiet sm' : ''}`} aria-pressed={t.pinned}
      title={t.pinned ? tr('board.unpin') : tr('board.pinStaysOnThe')}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); void api.pinTask(t.id, !t.pinned).then(() => toast(t.pinned ? tr('board.unpinned', { id: t.id }) : tr('board.pinned', { id: t.id })), (err) => toast(errorText(err), true)); }}>
      {label ? `📌${t.pinned ? tr('board.pinned2') : tr('board.pin')}` : <svg viewBox="0 0 24 24" width="0.75rem" height="0.75rem" fill={t.pinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 17v5" /><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" /></svg>}
    </button>
  );
}

function TaskRow({ t, active }: { t: TaskSummary; active: boolean }) {
  const now = useNow(30_000);
  const quiet = ['sleeping', 'done', 'dropped', 'archived'].includes(t.state) && !t.needsYou && !t.down;
  const yours = t.needsYou > 0 || t.next?.owner === 'you' || !!t.down || t.blank;
  const line = t.blank ? (t.sessionIds.length ? tr('common.waitingForYourFirst') : tr('common.starting')) : t.down ? tr('board.keptAwakeTaskWith', { down: fmtTime(t.down) }) : t.queuedBy ? tr('board.queuedTasksAlreadyRunning', { limit: t.queuedBy.tag || !t.queuedBy.tag || t.queuedBy.tag || !t.queuedBy.tag ? t.queuedBy.limit : '', tag: t.queuedBy.tag ? t.queuedBy.tag : '', hasTag: !!t.queuedBy.tag }) : t.next?.text ?? t.lastNote ?? t.summary;
  // On a low window a row is two lines (styles.css); this one stays then: it says what the title cannot, or it is your move.
  const must = t.blank || !!t.down || !!t.queuedBy || (t.next?.owner === 'you' && !t.needsYou);
  // Ticket keys are shown (the first; the rest counted); what only names a source (Slack, "3 PR") goes to the tooltip.
  const keys = t.refs.filter((r) => /^[A-Z][A-Z0-9]+-\d+$/.test(r));
  const other = t.refs.filter((r) => !keys.includes(r));
  const labels = labelsOf(t), room = roomFor(t), tags = labels.flatMap((l) => (l.kind === 'user' ? [l.name] : [])), marks = labels.flatMap((l) => (l.kind === 'system' ? [l.key] : []));
  return (
    <Link to="/task/$id" params={{ id: t.id }} className={`trow ${active ? 'active' : ''} ${quiet ? 'quiet' : ''} ${t.blank ? 'blank' : ''}`} aria-current={active ? 'page' : undefined}>
      {/*
        A narrow column of marks on the left, the text on the right. Left: the state dot, the urgent mark, the pin.
        Right, each line with one job. 1: what it is. 2, small: its tags, how many things wait for you, how long ago it
        moved. 3: where it stands, in amber when the next move is yours. 4: what tells it from its neighbours: its id,
        its ticket, its pull requests by release line, a warning. What the list already says (the state, by the dot
        and the tab) and what only names a source (Slack, "0 PR") is in the row's tooltip, not on it.
      */}
      <div className="trow-g">
        <StateDot state={shownState(t)} />
        {t.priority === 'now' && !quiet && <span className="urgent" role="img" aria-label={tr('common.urgent')} title={tr('board.urgentAProductionIssue')}><svg viewBox="0 0 16 16" width="0.8125rem" height="0.8125rem" aria-hidden="true"><rect x="1" y="1" width="14" height="14" rx="3.5" fill="currentColor" /><path d="M8 4v5" stroke="var(--urgent-ink, #fff)" strokeWidth="2" strokeLinecap="round" /><circle cx="8" cy="11.6" r="1.1" fill="var(--urgent-ink, #fff)" /></svg></span>}
        <PinButton t={t} />
      </div>
      <div className="trow-b">
        <div className="trow-t" title={[t.title, line].filter(Boolean).join('\n')}>{taskWords(t.title ?? '')}</div>
        <div className="trow-s">
          <span className="trow-no">{taskWords(t.id)}</span>
          {tags.slice(0, room).map((n) => <span key={n} className="tagdot" style={{ ['--h' as string]: tagHue(n) }} title={`#${n}`}><i /><span>{n}</span></span>)}
          {tags.length > room && <span className="trow-more" title={tags.slice(room).map((n) => `#${n}`).join(' ')}>+{tags.length - room}</span>}
          {t.needsYou > 0 && <span className="trow-need" title={tr('board.whatBlocksThisTask')}>{tr('board.waiting', { needsYou: t.needsYou })}</span>}
          {t.toRead > 0 && <span className="trow-read" title={tr('board.resultsFromItReading')}>{tr('board.toRead', { toRead: t.toRead })}</span>}
          {t.later > 0 && <span className="trow-later" title={tr('board.cardsYouPutAside')}>{tr('board.later', { later: t.later })}</span>}
          <span className="trow-ago" title={`${STATE_LABEL[t.state]} · ${fmtTime(t.updatedAt)}`}>{t.teardownAt ? tr('board.cleanup', { teardownAt: fmtIn(t.teardownAt, now) }) : fmtAgo(t.updatedAt, now)}</span>
          {marks.length > 0 && <span className="sysmarks">{marks.map((k) => <SystemMark key={k} k={k} />)}</span>}
        </div>
        {/* A closed task that was cleaned up: its tab says so already, and the note is in the language of that day. */}
        {line && !(t.state === 'archived' && ['清理完成', '清理完', 'Cleaned up'].includes(line)) && <div className={`trow-n ${yours ? 'you-ink' : ''} ${must ? 'must' : ''}`} title={line}>{short(line, 140)}</div>}
      <div className="trow-m">
        {t.down && <span className="pri" title={tr('board.thisKeptAwakeTask', { down: fmtTime(t.down) })}>{tr('board.stopped')}</span>}
        {t.handsOn && <span className="ref handson-chip" title={tr('board.youHaveItsTerminal')}>✋</span>}
        {keys.length > 0 && <span className="trow-key" title={[...keys, ...other].join(' · ')}>{keys[0]}{keys.length > 1 ? ` +${keys.length - 1}` : ''}</span>}
        {t.related?.length ? <span className="trow-key" title={tr('board.relatedTasksSameTicket', { related: t.related.map((r) => `${r.id} ${r.title}`).join('\n') })}>↔ {t.related.length}</span> : null}
        <span className="grow" />
        {t.state === 'ready' && <StartNow id={t.id} />}
        {t.follow?.on && t.follow.at && t.state === 'sleeping' && <span className="trow-key" title={tr('board.whenLazywhaleFollowsUp', { waitingOn: t.follow.waitingOn ? t.follow.waitingOn : '', hasWaitingOn: !!t.follow.waitingOn })}>↻ {fmtTime(t.follow.at)}</span>}
        {t.follow && !t.follow.on && !t.resident && !t.blank && ['sleeping', 'running', 'waiting'].includes(t.state) && <span className="trow-key" title={tr('board.youChoseToFollow')}>{tr('board.youFollowUp')}</span>}
      </div>
      </div>
    </Link>
  );
}

/** 立即开始 on a queued row: starts it past the limits, without opening the task. */
function StartNow({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button className="btn on sm" type="button" disabled={busy} title={tr('board.skipTheQueueAnd')}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); setBusy(true); void api.startNow(id).then(() => toast(tr('board.startingNow', { id })), (err) => toast(errorText(err), true)).finally(() => setBusy(false)); }}>
      {busy ? tr('board.starting') : tr('common.startNow')}
    </button>
  );
}


/** The tabs under the search box, left to right; a task is in the first one it fits. A kept-awake task is under In progress (unless it needs you). `hideEmpty`: not shown while it has no task. */
export const LANES: { id: string; label: () => string; hideEmpty?: boolean; test: (t: TaskSummary) => boolean }[] = [
  // 等你: something of it blocks on you now (shared/waiting.ts). A task whose only cards are put aside (稍后), or wait on
  // someone else, is not here: it is in progress, with "稍后 N" on its row.
  { id: 'you', label: () => tr('board.you'), test: (t) => t.needsYou > 0 || t.state === 'blocked' || !!t.down || t.blank },
  { id: 'run', label: () => tr('board.active'), test: (t) => t.state === 'running' || t.state === 'waiting' || watched(t) },
  { id: 'queue', label: () => tr('common.queued'), hideEmpty: true, test: (t) => t.state === 'ready' },
  { id: 'suggest', label: () => tr('common.todo'), test: (t) => t.state === 'proposed' },
  { id: 'sleep', label: () => tr('common.asleep'), test: (t) => t.state === 'sleeping' },
  { id: 'closed', label: () => tr('board.closed'), test: (t) => ['done', 'dropped', 'archived'].includes(t.state) },
];
export const laneOf = (t: TaskSummary) => LANES.find((l) => l.test(t))?.id ?? 'closed';

/**
 * The two numbers of the 等你 page, for everything that shows them (its tab, the menu button, the pet): what blocks on you
 * now, and what is only to read. One place, so they cannot differ. Messages to read are counted once per message LazyWhale
 * judged a note; an approval that was never run blocks until you retry it or give up.
 */
export function useWaitCounts(): WaitCounts {
  const { data } = useSnapshot();
  const hidden = useUi((s) => s.hidden);
  const now = useNow(30_000);
  if (!data) return { block: 0, read: 0, later: 0 };
  return waitCounts(data.queue, now, { hidden, stuck: data.actions.filter((a) => a.stuck).length, notes: data.signals.filter((s) => messageToRead(s, now) && !hidden.has(`signal:${s.id}`)).length });
}

/** The pages of LazyWhale itself, on top of the column; on the right of each, only what is new or wrong there. */
const ICON = {
  chat: 'M4 5.5h16v11H10l-4.5 3.5v-3.5H4z',
  waiting: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 8v4.5l3 2',
  inbox: 'M4 13l2.5-8h11L20 13v6H4zM4 13h4.5l1.5 2.5h4l1.5-2.5H20',
  back: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.8v4.4M9 14.8v4.4',
};
function NavRows({ path }: { path: string }) {
  const c = useWaitCounts();
  const { data } = useSnapshot();
  const seen = useUi((s) => s.chatSeen);
  const unread = seen === null ? 0 : (data?.dispatch ?? []).filter((e) => e.role !== 'you' && !e.pending && e.at > seen).length;
  const back = (data?.status.memory?.candidates ?? 0) + (data?.queue ?? []).filter((q) => q.kind === 'cron').length;
  const row = (to: '/' | '/waiting' | '/inbox' | '/background', icon: string, label: string, mark: React.ReactNode, title?: string) => {
    const on = to === '/' ? path === '/' : path === to || path.startsWith(`${to}/`);
    return (
      <Link to={to} className={`navrow ${on ? 'active' : ''}`} aria-current={on ? 'page' : undefined} title={title}>
        <svg className="nav-ico" viewBox="0 0 24 24" width="1.0625rem" height="1.0625rem" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={icon} /></svg>
        <span className="nav-name">{label}</span><span className="grow" />{mark}
      </Link>
    );
  };
  return (
    <div className="navrows">
      {row('/', ICON.chat, tr('common.mainChat'), unread > 0 && <b className="nav-n work" aria-label={tr('board.unread', { unread })}>{unread}</b>, tr('board.talkToLazywhaleNew'))}
      {row('/waiting', ICON.waiting, tr('common.waiting'), c.block > 0 && <b className="nav-n you" aria-label={tr('board.waitingForYou', { block: c.block })}>{c.block}</b>, tr('board.forYouToDecide', { block: c.block, read: c.read }))}
      {row('/inbox', ICON.inbox, tr('common.inbox'), null)}
      {row('/background', ICON.back, tr('common.background'), back > 0 && <b className="nav-n">{back}</b>, tr('board.automationsMemoryAndWork'))}
    </div>
  );
}

// ---------- +: a new task without going through LazyWhale ----------

/**
 * Makes an empty task (it gets the next M-number and starts at once) and opens it on its Conversation tab, where the first
 * thing you type becomes its goal.
 */
export function useNewTask() {
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  const make = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const { task } = await api.newTask();
      toast(tr('board.openedYourFirstMessage', { id: task.id }));
      await nav({ to: '/task/$id', params: { id: task.id } });
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return { make, busy };
}

function NewTaskButton() {
  const { make, busy } = useNewTask();
  return (
    <button type="button" className="new-task" disabled={busy} onClick={() => void make()}
      aria-label={tr('templates.newTask')}
      title={tr('board.newTaskOpensAn')}>
      {busy ? <span className="spin" aria-hidden>◐</span> : <span aria-hidden>+</span>}
    </button>
  );
}

// ---------- ⌘K: jump to any task ----------

const RECENT = 'lazywhale.recent';
/** Which tasks the board shows: all of them, the pinned ones, or the urgent ones (priority "now"). */
type View = 'all' | 'pinned' | 'urgent';
const inView = (t: TaskSummary, v: View) => v === 'all' || (v === 'pinned' ? isPinned(t) : t.priority === 'now');
type Order = 'default' | 'updated';
interface Item { id: string; title: string; state: TaskState; note?: string; group: string }
/** The palette's first row: "+ New task", the same as the board's + button. */
const NEW = '+new';

/** `is:waiting`, `is:pinned`, `#review` and plain words; every part must match. */
export function matcher(q: string) {
  const parts = q.toLowerCase().split(/\s+/).filter(Boolean);
  return (t: TaskSummary) => parts.every((p) => {
    if (p.startsWith('is:')) { const k = p.slice(3); return k === 'pinned' ? isPinned(t) : k === 'waiting' ? t.needsYou > 0 || t.state === 'waiting' : t.state === k || STATE_LABEL[t.state].toLowerCase().replace(/\s+/g, '-') === k; }
    if (p.startsWith('#')) return t.tags.some((g) => g.toLowerCase().startsWith(p.slice(1)));
    return `${t.id} ${t.title} ${t.refs.join(' ')} ${t.next?.text ?? ''} ${t.sourceUrl ?? ''}`.toLowerCase().includes(p);
  });
}

/** What the server finds for these words, beyond the board: `is:` and `#` filters are the page's own. */
export function useSearchHits(text: string): SearchHit[] {
  const [hits, setHits] = useState<SearchHit[]>([]);
  // Words that aren't filters also go to the server: it searches timelines, actions, sessions and cleaned-up tasks.
  const free = text.split(/\s+/).filter((w) => w && !w.startsWith('is:') && !w.startsWith('#')).join(' ');
  const filtered = free !== text;
  useEffect(() => {
    if ((free.length < 2 && !taskOfWords(free)) || filtered) { setHits([]); return; }
    let live = true;
    const timer = setTimeout(() => { api.search(free).then((h) => { if (live) setHits(h); }).catch(() => { if (live) setHits([]); }); }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [free, filtered]);
  return hits;
}

function Palette({ onClose }: { onClose: () => void }) {
  const { data } = useSnapshot();
  const nav = useNavigate();
  const fresh = useNewTask();
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const tasks = useMemo(() => data?.tasks ?? [], [data]);
  const text = q.trim();
  const hits = useSearchHits(text);
  const items = useMemo<Item[]>(() => {
    const row = (t: TaskSummary, group: string): Item => ({ id: t.id, title: t.title, state: t.state, group });
    const add: Item = { id: NEW, title: tr('templates.newTask'), note: tr('board.openAnEmptyTask'), state: 'ready', group: tr('common.actions') };
    if (!text) {
      const recent = load<string[]>(RECENT, []).map((id) => tasks.find((t) => t.id === id)).filter(Boolean) as TaskSummary[];
      return [add, ...recent.slice(0, 6).map((t) => row(t, tr('board.recent'))), ...tasks.filter((t) => isPinned(t) && !recent.slice(0, 6).includes(t)).map((t) => row(t, tr('board.pinned3')))];
    }
    // A task's own number names that task: it comes first, from the full search when it is no longer on the board.
    const no = taskOfWords(text);
    const named = no ? tasks.filter((t) => t.id === no) : [];
    const old = no && !named.length ? hits.filter((h) => h.id === no) : [];
    const local = [...named, ...tasks.filter(matcher(text)).filter((t) => t.id !== no)].slice(0, 12);
    const more = hits.filter((h) => !old.includes(h) && !local.some((t) => t.id === h.id)).slice(0, 12);
    return [...old.map((h): Item => ({ id: h.id, title: h.title, state: h.state, group: tr('common.tasks') })), ...local.map((t) => row(t, tr('common.tasks'))), ...more.map((h): Item => ({ id: h.id, title: h.title, state: h.state, note: tr('board.in', { where: h.where, snippet: h.snippet }), group: tr('board.foundInFullText') }))];
  }, [text, tasks, hits]);
  const sel = Math.min(at, Math.max(0, items.length - 1));
  const go = (id: string) => { onClose(); if (id === NEW) void fresh.make(); else void nav({ to: '/task/$id', params: { id } }); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setAt(Math.min(sel + 1, items.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(sel - 1, 0)); }
    else if (e.key === 'Enter' && !composing(e.nativeEvent) && items[sel]) { e.preventDefault(); go(items[sel].id); }
    else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
  };
  return (
    <div className="veil" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pal" role="dialog" aria-label={tr('board.searchOrJumpTo')}>
        <input autoFocus value={q} placeholder={tr('board.searchTasksTicketsPrs')} aria-label={tr('board.searchOrJumpTo')}
          onChange={(e) => { setQ(e.target.value); setAt(0); }} onKeyDown={onKey} />
        <div className="pal-list">
          {items.map((it, i) => (
            <div key={`${it.group}:${it.id}`}>
              {(i === 0 || items[i - 1].group !== it.group) && <div className="pal-g">{it.group}</div>}
              <button type="button" className={`pal-r ${i === sel ? 'on' : ''}`} onMouseEnter={() => setAt(i)} onClick={() => go(it.id)}>
                {it.id === NEW ? <span className="pal-plus" aria-hidden>+</span> : <StateDot state={it.state} />}
                <span className="pal-no">{it.id === NEW ? '' : taskWords(it.id)}</span>
                <span className="pal-t">{taskWords(it.title)}{it.note && <small>{it.note}</small>}</span>
                <span className="pal-s">{it.id === NEW ? '' : STATE_LABEL[it.state]}</span>
              </button>
            </div>
          ))}
          {!items.length && <p className="pal-g">{text ? tr('board.nothingFoundTryA') : tr('board.noTasksOpenedYet')}</p>}
        </div>
        <div className="pal-f"><span><kbd>↑↓</kbd> {tr('board.select')}</span><span><kbd>↵</kbd> {tr('common.open')}</span><span><kbd>is:waiting</kbd> <kbd>is:pinned</kbd> <kbd>#review</kbd></span></div>
      </div>
    </div>
  );
}

export function Board() {
  const { data } = useSnapshot();
  const path = useRouterState({ select: (s) => s.location.pathname });
  const tasks = data?.tasks ?? [];
  // Tag filter and the state tab: remembered in this browser; a tag no task has any more is ignored.
  const [pick, setPick] = useState<string | null>(() => load<string | null>('lazywhale.tag', null));
  const choose = (t: string | null) => { setPick(t); save('lazywhale.tag', t); };
  // A page load always opens on what waits for you: the tab picked last is kept while the page is open, not across a reload.
  const [lane, setLane] = useState<string>('you');
  const chooseLane = (id: string) => setLane(id);
  // You picked a tab by hand since opening the task that is open: the list stays on it.
  const picked = useRef(false);
  // The view (all, pinned, urgent) and the order inside a tab. Both remembered in this browser.
  const [view, setView] = useState<View>(() => { const v = load<string>('lazywhale.pins', 'all'); return v === 'pinned' || v === 'only' ? 'pinned' : v === 'urgent' ? 'urgent' : 'all'; });
  const chooseView = (v: View) => { setView(v); save('lazywhale.pins', v); };
  // The numbers on the tags and on the tabs both count what the view shows, so they say where its tasks are. The
  // tags themselves are those of all tasks, in one fixed order: choosing a view does not shuffle or remove them.
  const all = new Map<string, number>();
  for (const t of tasks) for (const g of t.tags) all.set(g, (all.get(g) ?? 0) + 1);
  const viewed = tasks.filter((t) => inView(t, view));
  const counts = new Map<string, number>();
  for (const t of viewed) for (const g of t.tags) counts.set(g, (counts.get(g) ?? 0) + 1);
  const tagList = [...all].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([g]) => [g, counts.get(g) ?? 0] as const);
  const active = pick && all.has(pick) ? pick : null;
  const [order, setOrder] = useState<Order>(() => (load<string>('lazywhale.order', 'default') === 'default' ? 'default' : 'updated'));
  const chooseOrder = (v: Order) => { setOrder(v); save('lazywhale.order', v); };
  const tagged = active ? tasks.filter((t) => t.tags.includes(active)) : tasks;
  const pinCount = tagged.filter(isPinned).length;
  const urgentCount = tagged.filter((t) => t.priority === 'now').length;
  const shown = tagged.filter((t) => inView(t, view));
  const [pal, setPal] = useState(false);
  useShortcuts();
  const findKey = keyWords('search');
  const drawer = useUi((s) => s.drawer);
  const nav = useRef<HTMLElement>(null);
  useEffect(() => { openDrawer(false); }, [path]);
  useEffect(() => {
    if (!drawer) return;
    nav.current?.querySelector<HTMLElement>('.navrow')?.focus();
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { openDrawer(false); document.querySelector<HTMLElement>('.top .menu-btn')?.focus(); } };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [drawer]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isShortcut(e, 'search')) return;
      e.preventDefault(); e.stopPropagation();
      if (!e.repeat) setPal((v) => !v);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  // The tasks you opened last, newest first: what the palette shows before you type.
  useEffect(() => {
    const id = taskOfPath(path);
    if (!id) return;
    save(RECENT, [id, ...load<string[]>(RECENT, []).filter((x) => x !== id)].slice(0, 12));
  }, [path]);
  // Opening a task (from a link, the palette, a card) shows the tab it is in, with its row selected and in sight. The
  // list follows the open task to another tab when its state changes (it did not, and a page that first drew an older
  // snapshot stayed on the tab the task had left), until you pick a tab yourself: then it stays where you put it.
  const openId = taskOfPath(path);
  const openLane = openId ? (() => { const t = tasks.find((x) => x.id === openId); return t ? laneOf(t) : null; })() : null;
  const known = openLane != null;
  useEffect(() => { picked.current = false; }, [openId]);
  useEffect(() => {
    if (!openLane || picked.current) return;
    chooseLane(openLane);
    // A filter that hides the open task is dropped, so its row is there to select: the tag, then the pinned / urgent view.
    const t = tasks.find((x) => x.id === openId);
    if (t && active && !t.tags.includes(active)) choose(null);
    if (t && !inView(t, view)) chooseView('all');
  }, [openId, openLane]); // eslint-disable-line react-hooks/exhaustive-deps
  // And the list scrolls to its row (only as far as needed: a row already in sight does not move). After the tab and
  // the filters above have been applied, so on the render that has the row.
  useEffect(() => {
    if (!openId || !known) return;
    const f = requestAnimationFrame(() => document.querySelector('.board-list .trow.active')?.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(f);
  }, [openId, known, lane, active, view]);
  const byLane = new Map<string, TaskSummary[]>();
  for (const t of shown) { const l = laneOf(t); byLane.set(l, [...(byLane.get(l) ?? []), t]); }
  // Default order: pinned first, then the newest task (the order the server gives, by task number).
  // Last updated: the task that changed last on top, pinned or not (the time each row shows). Opening a task does
  // not move it: an order by "last opened" made every card jump to the top as soon as it was clicked.
  const inLane = [...(byLane.get(lane) ?? [])].sort((a, b) => Number(isPinned(b)) - Number(isPinned(a)));
  const list = order === 'updated' ? [...inLane].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) : inLane;
  const split = order === 'default' && view === 'all';
  const pinned = split ? list.filter(isPinned) : [];
  const rest = split ? list.filter((t) => !isPinned(t)) : list;
  const row = (t: TaskSummary) => <TaskRow key={t.id} t={t} active={openId === t.id} />;
  return (
    <>
    {drawer && <div className="drawer-veil" onClick={() => openDrawer(false)} />}
    {/* On a phone the column is a drawer (Shell.tsx has its button): choosing something in it closes it. */}
    <nav id="board" ref={nav} className={`board ${drawer ? 'open' : ''}`} aria-label={tr('board.pagesAndTasks')} onClick={(e) => { if ((e.target as HTMLElement).closest('a')) openDrawer(false); }}>
      <SideHead />
      <div className="board-top">
        {/* Navigation first, as plain rows; then the tasks, whose one standing control is the row of state tabs. */}
        <button type="button" className="board-search" onClick={() => setPal(true)} title={findKey ? tr('board.searchOrJumpTo2', { findKey }) : tr('board.searchOrJumpTo')}>
          <svg viewBox="0 0 16 16" width="0.875rem" height="0.875rem" aria-hidden><circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M10.5 10.5 14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
          <span>{tr('board.search')}</span>{findKey && <kbd aria-hidden>{findKey}</kbd>}
        </button>
        <NavRows path={path} />
        <div className="board-h">
          <span className="board-h-t">{tr('common.tasks')}</span>
          <span className="grow" />
          <NewTaskButton />
          <details className="more board-show">
            <summary className={`icon-btn ${view !== 'all' || order !== 'default' ? 'on' : ''}`} aria-label={tr('board.display')} title={tr('board.whichTasksToShow')}>
              <svg viewBox="0 0 16 16" width="0.875rem" height="0.875rem" aria-hidden><path d="M2 4h12M4 8h8M6 12h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
            </summary>
            <div className="more-menu">
              <span className="menu-h">{tr('board.show')}</span>
              <button type="button" role="menuitemradio" aria-checked={view === 'all'} onClick={() => chooseView('all')}>{tr('board.allTasks')}</button>
              <button type="button" role="menuitemradio" aria-checked={view === 'pinned'} title={tr('board.onlyThePinnedTasks')} onClick={() => chooseView('pinned')}>{tr('board.pinnedOnly')}<span className="n">{pinCount}</span></button>
              <button type="button" role="menuitemradio" aria-checked={view === 'urgent'} title={tr('board.onlyTheUrgentTasks')} onClick={() => chooseView('urgent')}>{tr('board.urgentOnly')}<span className="n">{urgentCount}</span></button>
              <div className="menu-sep" />
              <span className="menu-h">{tr('board.order')}</span>
              <button type="button" role="menuitemradio" aria-checked={order === 'default'} title={tr('board.pinnedFirstThenThe')} onClick={() => chooseOrder('default')}>{tr('board.newest')}</button>
              <button type="button" role="menuitemradio" aria-checked={order === 'updated'} title={tr('board.byWhenEachTask')} onClick={() => chooseOrder('updated')}>{tr('board.lastUpdated')}</button>
              {tagList.length > 0 && (
                <div className="low-only">
                  <div className="menu-sep" />
                  <span className="menu-h">{tr('board.tag')}</span>
                  <button type="button" role="menuitemradio" aria-checked={!active} onClick={() => choose(null)}>{tr('common.all')}<span className="n">{viewed.length}</span></button>
                  {tagList.map(([g, n]) => <button key={g} type="button" role="menuitemradio" aria-checked={active === g} onClick={() => choose(g)}>#{g}<span className="n">{n}</span></button>)}
                </div>
              )}
            </div>
          </details>
        </div>
        <div className="lanebar" role="tablist" aria-label={tr('board.tasksByState')}>
          {LANES.filter((l) => !l.hideEmpty || byLane.get(l.id)?.length || l.id === lane).map((l) => {
            const n = byLane.get(l.id)?.length ?? 0;
            return <button key={l.id} type="button" role="tab" className={`lt-${l.id} ${n ? '' : 'zero'}`} aria-selected={lane === l.id} onClick={() => { picked.current = true; chooseLane(l.id); }}>{l.label()}<span className="n">{n}</span></button>;
          })}
        </div>
        {(view !== 'all' || order !== 'default' || active) && (
          <div className={`board-chips ${view === 'all' && order === 'default' ? 'low-only' : ''}`}>
            {active && <button type="button" className="low-only" title={tr('board.clickToShowEvery')} onClick={() => choose(null)}>#{active}<span aria-hidden>×</span></button>}
            {view !== 'all' && <button type="button" title={tr('board.clickToShowAll')} onClick={() => chooseView('all')}>{view === 'pinned' ? tr('board.pinnedOnly') : tr('board.urgentOnly')}<span aria-hidden>×</span></button>}
            {order !== 'default' && <button type="button" title={tr('board.clickToOrderBy')} onClick={() => chooseOrder('default')}>{tr('board.byLastUpdated')}<span aria-hidden>×</span></button>}
          </div>
        )}
        {tagList.length > 0 && (
          <div className="tagbar" role="group" aria-label={tr('board.filterByTag')}>
            <button type="button" aria-pressed={!active} onClick={() => choose(null)}>{tr('common.all')}<span className="n">{viewed.length}</span></button>
            {tagList.map(([g, n]) => (
              <button key={g} type="button" className={n ? '' : 'zero'} aria-pressed={active === g} onClick={() => choose(active === g ? null : g)}>
                <i style={{ ['--h' as string]: tagHue(g) }} />#{g}<span className="n">{n}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="board-list">
        {pinned.length > 0 && (
          <section className="lane lane-pin">
            <div className="lane-h">{tr('board.pinned3')} <span className="n">{pinned.length}</span></div>
            {pinned.map(row)}
          </section>
        )}
        {rest.length > 0 && (
          <section className="lane">
            {pinned.length > 0 && <div className="lane-h">{tr('board.others')} <span className="n">{rest.length}</span></div>}
            {rest.map(row)}
          </section>
        )}
        {tasks.length > 0 && !list.length && <p className="dim empty-note">{view === 'pinned' ? tr('board.noPinnedTaskIn') : view === 'urgent' ? tr('board.noUrgentTaskIn') : active ? tr('board.noTaskInThis', { active }) : tr('board.noTaskInThisTab')}</p>}
        {!tasks.length && <p className="dim empty-note">{tr('board.noTasksYetTell')}</p>}
      </div>
      {/* About LazyWhale itself, apart from the pages and tasks above (Side.tsx). */}
      <SideFoot />
    </nav>
    {pal && <Palette onClose={() => setPal(false)} />}
    </>
  );
}

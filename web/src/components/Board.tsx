// The task board: every task, grouped by what it needs from you, and the ⌘K palette that jumps to any of them.
import { SideFoot, SideHead } from './Side';
import { taskWords } from '../lib/taskWords';
import { taskOfPath } from '../lib/taskPath';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { messageToRead, taskOfWords, waitCounts, type ExecutorInfo, type SearchHit, type TaskState, type TaskSummary, type WaitCounts } from '@ws/shared';
import { api, errorText } from '../api';
import { openDrawer, toast, useUi } from '../store';
import { useExecutors, useNow, useSnapshot } from '../queries';
import { fmtAgo, fmtIn, fmtTime, STATE_LABEL, short } from '../lib/format';
import { tr } from '../lib/i18n';
import { CUP, labelsOf, systemLabel, type SystemLabelKey } from '../lib/labels';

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
        ? tr('常驻中：会话不会休眠。点一下取消，取消后闲置 5 分钟会休眠。', 'Kept awake: its session never sleeps. Click to let it sleep after 5 idle minutes again.')
        : tr('常驻：会话不再休眠，适合自带定时的任务（监控、每日报告）。它不会因报告完成而结束，LazyWhale 也不会主动跟进，且不占会话名额；会话停止时任务列表会标出。', 'Keep awake: its session never sleeps. For a task that runs on its own timer (a watcher, a daily report). report_done does not end it, LazyWhale does not follow it up, and it takes no session slot; the board flags it if its session stops.')}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); void api.keepAwake(t.id, !on).then(() => toast(on ? tr(`已取消 ${t.id} 的常驻`, `${t.id} can sleep again`) : tr(`${t.id} 已设为常驻`, `${t.id} is kept awake`)), (err) => toast(errorText(err), true)); }}>
      <Mark d={CUP} />{label ? (on ? tr('常驻中', 'Kept awake') : tr('常驻', 'Keep awake')) : ''}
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
      title={t.pinned ? tr('取消置顶', 'Unpin') : tr('置顶：始终保留在列表中，结束后也不清理', 'Pin: stays on the board and is not cleaned up when it ends')}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); void api.pinTask(t.id, !t.pinned).then(() => toast(t.pinned ? tr(`已取消置顶 ${t.id}`, `${t.id} unpinned`) : tr(`已置顶 ${t.id}`, `${t.id} pinned`)), (err) => toast(errorText(err), true)); }}>
      {label ? `📌${t.pinned ? tr(' 已置顶', ' Pinned') : tr(' 置顶', ' Pin')}` : <svg viewBox="0 0 24 24" width="12" height="12" fill={t.pinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 17v5" /><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" /></svg>}
    </button>
  );
}

function TaskRow({ t, active }: { t: TaskSummary; active: boolean }) {
  const now = useNow(30_000);
  const quiet = ['sleeping', 'done', 'dropped', 'archived'].includes(t.state) && !t.needsYou && !t.down;
  const yours = t.needsYou > 0 || t.next?.owner === 'you' || !!t.down || t.blank;
  const line = t.blank ? (t.sessionIds.length ? tr('等你说第一句话', 'Waiting for your first instruction') : tr('正在启动…', 'Starting…')) : t.down ? tr(`常驻任务当前没有运行中的会话，最后一次运行是 ${fmtTime(t.down)}。打开终端或发一条消息即可唤醒。`, `Kept-awake task with no live session since ${fmtTime(t.down)}. Open its terminal or send it a message to wake it.`) : t.queuedBy ? tr(`排队中：${t.queuedBy.tag ? `已有 ${t.queuedBy.limit} 个 ${t.queuedBy.tag} 任务在运行` : `已有 ${t.queuedBy.limit} 个任务在运行`}`, `Queued: ${t.queuedBy.tag ? `${t.queuedBy.limit} ${t.queuedBy.tag} tasks already running` : `${t.queuedBy.limit} tasks already running`}`) : t.next?.text ?? t.lastNote ?? t.summary;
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
        {t.priority === 'now' && !quiet && <span className="urgent" role="img" aria-label={tr('紧急', 'Urgent')} title={tr('紧急：生产问题、有人正在等你，或几小时内到期', 'Urgent: a production issue, someone waiting on you, or due within hours')}><svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="1" y="1" width="14" height="14" rx="3.5" fill="currentColor" /><path d="M8 4v5" stroke="var(--urgent-ink, #fff)" strokeWidth="2" strokeLinecap="round" /><circle cx="8" cy="11.6" r="1.1" fill="var(--urgent-ink, #fff)" /></svg></span>}
        <PinButton t={t} />
      </div>
      <div className="trow-b">
        <div className="trow-t" title={[t.title, line].filter(Boolean).join('\n')}>{taskWords(t.title ?? '')}</div>
        <div className="trow-s">
          <span className="trow-no">{taskWords(t.id)}</span>
          {tags.slice(0, room).map((n) => <span key={n} className="tagdot" style={{ ['--h' as string]: tagHue(n) }} title={`#${n}`}><i /><span>{n}</span></span>)}
          {tags.length > room && <span className="trow-more" title={tags.slice(room).map((n) => `#${n}`).join(' ')}>+{tags.length - room}</span>}
          {t.needsYou > 0 && <span className="trow-need" title={tr('任务因这些事项暂停：需要你批准的操作和需要你回答的问题', 'What blocks this task: actions to decide and questions to you')}>{tr(`${t.needsYou} 件待处理`, `${t.needsYou} waiting`)}</span>}
          {t.toRead > 0 && <span className="trow-read" title={tr('任务的结果通知，看一下即可', 'Results from it; reading is enough')}>{tr(`${t.toRead} 条通知`, `${t.toRead} to read`)}</span>}
          {t.later > 0 && <span className="trow-later" title={tr('你选择了稍后处理的卡片，到时间会重新出现', 'Cards you put aside; they come back when due')}>{tr(`稍后 ${t.later}`, `Later ${t.later}`)}</span>}
          <span className="trow-ago" title={`${STATE_LABEL[t.state]} · ${fmtTime(t.updatedAt)}`}>{t.teardownAt ? tr(`${fmtIn(t.teardownAt, now)}清理`, `cleanup ${fmtIn(t.teardownAt, now)}`) : fmtAgo(t.updatedAt, now)}</span>
          {marks.length > 0 && <span className="sysmarks">{marks.map((k) => <SystemMark key={k} k={k} />)}</span>}
        </div>
        {/* A closed task that was cleaned up: its tab says so already, and the note is in the language of that day. */}
        {line && !(t.state === 'archived' && ['清理完成', '清理完', 'Cleaned up'].includes(line)) && <div className={`trow-n ${yours ? 'you-ink' : ''} ${must ? 'must' : ''}`} title={line}>{short(line, 140)}</div>}
      <div className="trow-m">
        {t.down && <span className="pri" title={tr(`常驻任务当前没有运行中的 Claude 会话，最后一次运行是 ${fmtTime(t.down)}`, `This kept-awake task has no live Claude session; last seen ${fmtTime(t.down)}`)}>{tr('已停止', 'Stopped')}</span>}
        {t.handsOn && <span className="ref handson-chip" title={tr('你正开着它的终端：会话不会休眠，LazyWhale 也不会催促。离开终端后，恢复按正常的闲置时间计算。', 'You have its terminal open: this task\'s session does not sleep and is not nudged. Once you leave the terminal its normal idle time counts.')}>✋</span>}
        {keys.length > 0 && <span className="trow-key" title={[...keys, ...other].join(' · ')}>{keys[0]}{keys.length > 1 ? ` +${keys.length - 1}` : ''}</span>}
        {t.related?.length ? <span className="trow-key" title={tr(`相关任务（涉及同一个工单或 PR，未合并）：\n${t.related.map((r) => `${r.id} ${r.title}`).join('\n')}`, `Related tasks (same ticket or PR, kept apart):\n${t.related.map((r) => `${r.id} ${r.title}`).join('\n')}`)}>↔ {t.related.length}</span> : null}
        <span className="grow" />
        {t.state === 'ready' && <StartNow id={t.id} />}
        {t.follow?.on && t.follow.at && t.state === 'sleeping' && <span className="trow-key" title={tr(`LazyWhale 下次跟进这个任务的时间${t.follow.waitingOn ? `；正在等待：${t.follow.waitingOn}` : ''}`, `When LazyWhale follows up on this task next${t.follow.waitingOn ? `; waiting for: ${t.follow.waitingOn}` : ''}`)}>↻ {fmtTime(t.follow.at)}</span>}
        {t.follow && !t.follow.on && !t.resident && !t.blank && ['sleeping', 'running', 'waiting'].includes(t.state) && <span className="trow-key" title={tr('你选择了自己跟进，LazyWhale 不再主动跟进', 'You chose to follow this yourself; LazyWhale does not chase it')}>{tr('由你跟进', 'You follow up')}</span>}
      </div>
      </div>
    </Link>
  );
}

/** 立即开始 on a queued row: starts it past the limits, without opening the task. */
function StartNow({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button className="btn on sm" type="button" disabled={busy} title={tr('不排队，立即开始', 'Skip the queue and start now')}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); setBusy(true); void api.startNow(id).then(() => toast(tr(`${id} 已立即开始`, `${id} starting now`)), (err) => toast(errorText(err), true)).finally(() => setBusy(false)); }}>
      {busy ? tr('启动中…', 'Starting…') : tr('立即开始', 'Start now')}
    </button>
  );
}


/** The tabs under the search box, left to right; a task is in the first one it fits. A kept-awake task is under In progress (unless it needs you). `hideEmpty`: not shown while it has no task. */
const LANES: { id: string; label: () => string; hideEmpty?: boolean; test: (t: TaskSummary) => boolean }[] = [
  // 等你: something of it blocks on you now (shared/waiting.ts). A task whose only cards are put aside (稍后), or wait on
  // someone else, is not here: it is in progress, with "稍后 N" on its row.
  { id: 'you', label: () => tr('待处理', 'You'), test: (t) => t.needsYou > 0 || t.state === 'blocked' || !!t.down || t.blank },
  { id: 'run', label: () => tr('进行中', 'Active'), test: (t) => t.state === 'running' || t.state === 'waiting' || watched(t) },
  { id: 'queue', label: () => tr('排队', 'Queued'), hideEmpty: true, test: (t) => t.state === 'ready' },
  { id: 'suggest', label: () => tr('待办', 'TODO'), test: (t) => t.state === 'proposed' },
  { id: 'sleep', label: () => tr('休眠', 'Asleep'), test: (t) => t.state === 'sleeping' },
  { id: 'closed', label: () => tr('已结束', 'Closed'), test: (t) => ['done', 'dropped', 'archived'].includes(t.state) },
];
const laneOf = (t: TaskSummary) => LANES.find((l) => l.test(t))?.id ?? 'closed';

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
  conn: 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4',
  back: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.8v4.4M9 14.8v4.4',
  more: 'M5.5 12h.01M12 12h.01M18.5 12h.01',
  less: 'M6 14.5l6-6 6 6',
};
const MORE_KEY = 'lazywhale.navMore';
function NavRows({ path }: { path: string }) {
  // Only on a low window (styles.css): what is used less stands in a second line, which More opens and closes.
  const [more, setMore] = useState(() => { try { return localStorage.getItem(MORE_KEY) === '1'; } catch { return false; } });
  const flip = () => { setMore(!more); try { if (more) localStorage.removeItem(MORE_KEY); else localStorage.setItem(MORE_KEY, '1'); } catch { /* private window */ } };
  const c = useWaitCounts();
  const { data } = useSnapshot();
  const seen = useUi((s) => s.chatSeen);
  const unread = seen === null ? 0 : (data?.dispatch ?? []).filter((e) => e.role !== 'you' && !e.pending && e.at > seen).length;
  const down = (data?.watch ?? []).some((w) => w.state === 'down' || (w.state !== 'off' && (w.connector?.state === 'missing' || w.connector?.state === 'auth')));
  const back = (data?.status.memory?.candidates ?? 0) + (data?.queue ?? []).filter((q) => q.kind === 'cron').length;
  const row = (to: '/' | '/waiting' | '/inbox' | '/connections' | '/background', icon: string, label: string, mark: React.ReactNode, title?: string) => {
    const on = to === '/' ? path === '/' : path === to || path.startsWith(`${to}/`);
    return (
      <Link to={to} className={`navrow ${on ? 'active' : ''}`} aria-current={on ? 'page' : undefined} title={title}>
        <svg className="nav-ico" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={icon} /></svg>
        <span className="nav-name">{label}</span><span className="grow" />{mark}
      </Link>
    );
  };
  const inMore = ['/connections', '/background'].some((p) => path === p || path.startsWith(`${p}/`));
  return (
    <div className={`navrows ${more ? 'open' : ''}`}>
      {row('/', ICON.chat, tr('主会话', 'Main chat'), unread > 0 && <b className="nav-n work" aria-label={tr(`${unread} 条未读`, `${unread} unread`)}>{unread}</b>, tr('和 LazyWhale 对话，新的事情从这里开始', 'Talk to LazyWhale; new work starts here'))}
      {row('/waiting', ICON.waiting, tr('待处理', 'Waiting'), c.block > 0 && <b className="nav-n you" aria-label={tr(`${c.block} 件待处理`, `${c.block} waiting for you`)}>{c.block}</b>, tr(`${c.block} 件需要你决定，${c.read} 条仅供了解`, `${c.block} for you to decide, ${c.read} only to read`))}
      {row('/inbox', ICON.inbox, tr('收件箱', 'Inbox'), null)}
      <button type="button" className={`navrow nav-more ${inMore && !more ? 'active' : ''}`} aria-expanded={more} title={more ? tr('收起第二行', 'Hide the second row') : tr('连接、后台', 'Connections, Background')} onClick={flip}>
        <svg className="nav-ico" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth={more ? 1.7 : 2.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={more ? ICON.less : ICON.more} /></svg>
        <span className="nav-name">{more ? tr('收起', 'Less') : tr('更多', 'More')}</span>
        {!more && (down ? <b className="nav-n bad" title={tr('有应用连接失败', 'An app cannot be reached')}>!</b> : back > 0 && <b className="nav-n">{back}</b>)}
      </button>
      <div className="nav-rest">
      {row('/connections', ICON.conn, tr('连接', 'Connections'), down && <b className="nav-n bad" title={tr('有应用连接失败', 'An app cannot be reached')}>!</b>, tr('LazyWhale 从哪些应用读取消息', 'The apps LazyWhale reads messages from'))}
      {row('/background', ICON.back, tr('后台', 'Background'), back > 0 && <b className="nav-n">{back}</b>, tr('自动任务、记忆和工作数据', 'Automations, memory and work stats'))}
      </div>
    </div>
  );
}

// ---------- +: a new task without going through LazyWhale ----------

/**
 * Makes an empty task (it gets the next M-number and starts at once) and opens it on its Conversation tab, where the first
 * thing you type becomes its goal.
 */
function useNewTask() {
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  const make = async (executor?: ExecutorInfo) => {
    if (busy) return;
    setBusy(true);
    try {
      const { task } = await api.newTask(executor?.id);
      toast(executor ? tr(`已新建 ${task.id}，由 ${executor.title} 执行：你在对话中说的第一句话就是它的目标`, `Opened ${task.id} on ${executor.title}: your first message in its conversation becomes its goal`) : tr(`已新建 ${task.id}：你在终端中说的第一句话就是它的目标`, `Opened ${task.id}: your first message in its terminal becomes its goal`));
      await nav({ to: '/task/$id', params: { id: task.id } });
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return { make, busy };
}

function NewTaskButton() {
  const { make, busy } = useNewTask();
  return (
    <button type="button" className="new-task" disabled={busy} onClick={() => void make()}
      aria-label={tr('新任务', 'New task')}
      title={tr('新建任务：立即打开一个空白任务（有独立的 worktree 和会话），你说的第一句话就是它的目标，无需先和 LazyWhale 沟通。', 'New task: opens an empty task right away (its own worktree and session). Your first message to it becomes the goal. No chat with LazyWhale needed.')}>
      {busy ? <span className="spin" aria-hidden>◐</span> : <span aria-hidden>+</span>}
    </button>
  );
}

/** Beside the "+": the same on another agent, when a plugin offers one. Why one cannot be used is written under it. */
function NewTaskOn() {
  const [open, setOpen] = useState(false);
  const { make, busy } = useNewTask();
  const { data, isFetching, refetch } = useExecutors();
  const others = (data ?? []).filter((e) => e.id !== 'claude');
  if (!others.length) return null;
  return (
    <details className="more new-on" open={open} onToggle={(e) => { const now = e.currentTarget.open; if (now && !open) void refetch(); setOpen(now); }} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <summary className="new-task" aria-label={tr('选择其他 Agent 新建任务', 'New task on another agent')} title={tr('选择其他 Agent 新建任务（直接点 + 使用 Claude）', 'New task on another agent (+ uses Claude)')}>
        <svg viewBox="0 0 16 16" width="10" height="10" aria-hidden><path d="M3 6l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </summary>
      {open && (
        <div className="more-menu" tabIndex={-1}>
          {[{ id: 'claude', title: 'Claude', version: null, problem: null }, ...others].map((e) => (
            <div key={e.id}>
              <button type="button" disabled={busy || !!e.problem} onClick={() => { setOpen(false); void make(e.id === 'claude' ? undefined : e); }}>{tr(`用 ${e.title} 新建任务`, `New task on ${e.title}`)}</button>
              {e.problem && <p className="menu-why">{isFetching ? tr('正在检查…', 'Checking…') : e.problem}</p>}
            </div>
          ))}
        </div>
      )}
    </details>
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
function matcher(q: string) {
  const parts = q.toLowerCase().split(/\s+/).filter(Boolean);
  return (t: TaskSummary) => parts.every((p) => {
    if (p.startsWith('is:')) { const k = p.slice(3); return k === 'pinned' ? isPinned(t) : k === 'waiting' ? t.needsYou > 0 || t.state === 'waiting' : t.state === k || STATE_LABEL[t.state].toLowerCase().replace(/\s+/g, '-') === k; }
    if (p.startsWith('#')) return t.tags.some((g) => g.toLowerCase().startsWith(p.slice(1)));
    return `${t.id} ${t.title} ${t.refs.join(' ')} ${t.next?.text ?? ''} ${t.sourceUrl ?? ''}`.toLowerCase().includes(p);
  });
}

function Palette({ onClose }: { onClose: () => void }) {
  const { data } = useSnapshot();
  const nav = useNavigate();
  const fresh = useNewTask();
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const tasks = useMemo(() => data?.tasks ?? [], [data]);
  const text = q.trim();
  // Words that aren't filters also go to the server: it searches timelines, actions, sessions and cleaned-up tasks.
  const free = text.split(/\s+/).filter((w) => w && !w.startsWith('is:') && !w.startsWith('#')).join(' ');
  const filtered = free !== text;
  useEffect(() => {
    if ((free.length < 2 && !taskOfWords(free)) || filtered) { setHits([]); return; }
    let live = true;
    const timer = setTimeout(() => { api.search(free).then((h) => { if (live) setHits(h); }).catch(() => { if (live) setHits([]); }); }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [free, filtered]);
  const items = useMemo<Item[]>(() => {
    const row = (t: TaskSummary, group: string): Item => ({ id: t.id, title: t.title, state: t.state, group });
    const add: Item = { id: NEW, title: tr('新任务', 'New task'), note: tr('打开一个空白任务，直接告诉它要做什么', 'Open an empty task and tell it what to do'), state: 'ready', group: tr('操作', 'Actions') };
    if (!text) {
      const recent = load<string[]>(RECENT, []).map((id) => tasks.find((t) => t.id === id)).filter(Boolean) as TaskSummary[];
      return [add, ...recent.slice(0, 6).map((t) => row(t, tr('最近打开', 'Recent'))), ...tasks.filter((t) => isPinned(t) && !recent.slice(0, 6).includes(t)).map((t) => row(t, tr('置顶', 'Pinned')))];
    }
    // A task's own number names that task: it comes first, from the full search when it is no longer on the board.
    const no = taskOfWords(text);
    const named = no ? tasks.filter((t) => t.id === no) : [];
    const old = no && !named.length ? hits.filter((h) => h.id === no) : [];
    const local = [...named, ...tasks.filter(matcher(text)).filter((t) => t.id !== no)].slice(0, 12);
    const more = hits.filter((h) => !old.includes(h) && !local.some((t) => t.id === h.id)).slice(0, 12);
    return [...old.map((h): Item => ({ id: h.id, title: h.title, state: h.state, group: tr('任务', 'Tasks') })), ...local.map((t) => row(t, tr('任务', 'Tasks'))), ...more.map((h): Item => ({ id: h.id, title: h.title, state: h.state, note: tr(`出现在${h.where}：${h.snippet}`, `In ${h.where}: ${h.snippet}`), group: tr('全文匹配', 'Found in full text') }))];
  }, [text, tasks, hits]);
  const sel = Math.min(at, Math.max(0, items.length - 1));
  const go = (id: string) => { onClose(); if (id === NEW) void fresh.make(); else void nav({ to: '/task/$id', params: { id } }); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setAt(Math.min(sel + 1, items.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(sel - 1, 0)); }
    else if (e.key === 'Enter' && !e.nativeEvent.isComposing && items[sel]) { e.preventDefault(); go(items[sel].id); }
    else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
  };
  return (
    <div className="veil" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pal" role="dialog" aria-label={tr('搜索或跳转', 'Search or jump to')}>
        <input autoFocus value={q} placeholder={tr('搜索任务、工单、PR、链接、会话…', 'Search tasks, tickets, PRs, links, sessions…')} aria-label={tr('搜索或跳转', 'Search or jump to')}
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
          {!items.length && <p className="pal-g">{text ? tr('没有找到。试试工单号、PR 号、链接或会话编号。', 'Nothing found. Try a ticket key, PR number, link or session id.') : tr('还没有打开过任务。', 'No tasks opened yet.')}</p>}
        </div>
        <div className="pal-f"><span><kbd>↑↓</kbd> {tr('选择', 'Select')}</span><span><kbd>↵</kbd> {tr('前往', 'Open')}</span><span><kbd>is:waiting</kbd> <kbd>is:pinned</kbd> <kbd>#review</kbd></span></div>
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
      const el = e.target as HTMLElement;
      const typing = ['INPUT', 'TEXTAREA'].includes(el.tagName) || el.isContentEditable;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); e.stopPropagation(); setPal((v) => !v); }
      else if (e.key === '/' && !typing && !el.closest('.xterm')) { e.preventDefault(); setPal(true); }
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
    <nav id="board" ref={nav} className={`board ${drawer ? 'open' : ''}`} aria-label={tr('页面和任务', 'Pages and tasks')} onClick={(e) => { if ((e.target as HTMLElement).closest('a')) openDrawer(false); }}>
      <SideHead />
      <div className="board-top">
        {/* Navigation first, as plain rows; then the tasks, whose one standing control is the row of state tabs. */}
        <button type="button" className="board-search" onClick={() => setPal(true)} title={tr('搜索或跳转（⌘K 或 /）', 'Search or jump to (⌘K or /)')}>
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden><circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M10.5 10.5 14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
          <span>{tr('搜索', 'Search')}</span><kbd aria-hidden>⌘K</kbd>
        </button>
        <NavRows path={path} />
        <div className="board-h">
          <span className="board-h-t">{tr('任务', 'Tasks')}</span>
          <span className="grow" />
          <NewTaskButton /><NewTaskOn />
          <details className="more board-show">
            <summary className={`icon-btn ${view !== 'all' || order !== 'default' ? 'on' : ''}`} aria-label={tr('显示', 'Display')} title={tr('筛选和排序任务', 'Which tasks to show, and in what order')}>
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden><path d="M2 4h12M4 8h8M6 12h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
            </summary>
            <div className="more-menu">
              <span className="menu-h">{tr('显示', 'Show')}</span>
              <button type="button" role="menuitemradio" aria-checked={view === 'all'} onClick={() => chooseView('all')}>{tr('全部任务', 'All tasks')}</button>
              <button type="button" role="menuitemradio" aria-checked={view === 'pinned'} title={tr('只显示置顶的任务；各标签页和标签上的数字会随之变化', 'Only the pinned tasks; the numbers on the tabs and tags follow')} onClick={() => chooseView('pinned')}>{tr('只看置顶', 'Pinned only')}<span className="n">{pinCount}</span></button>
              <button type="button" role="menuitemradio" aria-checked={view === 'urgent'} title={tr('只显示紧急任务（优先级为“现在”）；各标签页和标签上的数字会随之变化', 'Only the urgent tasks (priority "now"); the numbers on the tabs and tags follow')} onClick={() => chooseView('urgent')}>{tr('只看紧急', 'Urgent only')}<span className="n">{urgentCount}</span></button>
              <div className="menu-sep" />
              <span className="menu-h">{tr('排序', 'Order')}</span>
              <button type="button" role="menuitemradio" aria-checked={order === 'default'} title={tr('置顶的在前，其余按创建时间从新到旧', 'Pinned first, then the newest task')} onClick={() => chooseOrder('default')}>{tr('最近创建', 'Newest')}</button>
              <button type="button" role="menuitemradio" aria-checked={order === 'updated'} title={tr('按任务最近一次更新的时间排序，最近的在前（即每行右侧显示的时间）', 'By when each task changed last, newest first (the time each row shows)')} onClick={() => chooseOrder('updated')}>{tr('最近更新', 'Last updated')}</button>
              {tagList.length > 0 && (
                <div className="low-only">
                  <div className="menu-sep" />
                  <span className="menu-h">{tr('标签', 'Tag')}</span>
                  <button type="button" role="menuitemradio" aria-checked={!active} onClick={() => choose(null)}>{tr('全部', 'All')}<span className="n">{viewed.length}</span></button>
                  {tagList.map(([g, n]) => <button key={g} type="button" role="menuitemradio" aria-checked={active === g} onClick={() => choose(g)}>#{g}<span className="n">{n}</span></button>)}
                </div>
              )}
            </div>
          </details>
        </div>
        <div className="lanebar" role="tablist" aria-label={tr('按状态查看任务', 'Tasks by state')}>
          {LANES.filter((l) => !l.hideEmpty || byLane.get(l.id)?.length || l.id === lane).map((l) => {
            const n = byLane.get(l.id)?.length ?? 0;
            return <button key={l.id} type="button" role="tab" className={`lt-${l.id} ${n ? '' : 'zero'}`} aria-selected={lane === l.id} onClick={() => { picked.current = true; chooseLane(l.id); }}>{l.label()}<span className="n">{n}</span></button>;
          })}
        </div>
        {(view !== 'all' || order !== 'default' || active) && (
          <div className={`board-chips ${view === 'all' && order === 'default' ? 'low-only' : ''}`}>
            {active && <button type="button" className="low-only" title={tr('点击查看全部标签', 'Click to show every tag again')} onClick={() => choose(null)}>#{active}<span aria-hidden>×</span></button>}
            {view !== 'all' && <button type="button" title={tr('点击恢复显示全部任务', 'Click to show all tasks again')} onClick={() => chooseView('all')}>{view === 'pinned' ? tr('只看置顶', 'Pinned only') : tr('只看紧急', 'Urgent only')}<span aria-hidden>×</span></button>}
            {order !== 'default' && <button type="button" title={tr('点击恢复为按最近创建排序', 'Click to order by newest again')} onClick={() => chooseOrder('default')}>{tr('按最近更新排序', 'By last updated')}<span aria-hidden>×</span></button>}
          </div>
        )}
        {tagList.length > 0 && (
          <div className="tagbar" role="group" aria-label={tr('按标签筛选', 'Filter by tag')}>
            <button type="button" aria-pressed={!active} onClick={() => choose(null)}>{tr('全部', 'All')}<span className="n">{viewed.length}</span></button>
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
            <div className="lane-h">{tr('置顶', 'Pinned')} <span className="n">{pinned.length}</span></div>
            {pinned.map(row)}
          </section>
        )}
        {rest.length > 0 && (
          <section className="lane">
            {pinned.length > 0 && <div className="lane-h">{tr('其他', 'Others')} <span className="n">{rest.length}</span></div>}
            {rest.map(row)}
          </section>
        )}
        {tasks.length > 0 && !list.length && <p className="dim empty-note">{view === 'pinned' ? tr('这里没有置顶的任务。', 'No pinned task in this tab.') : view === 'urgent' ? tr('这里没有紧急的任务。', 'No urgent task in this tab.') : active ? tr(`这里没有带 #${active} 标签的任务。`, `No #${active} task in this tab.`) : tr('这里暂时没有任务。', 'No task in this tab right now.')}</p>}
        {!tasks.length && <p className="dim empty-note">{tr('还没有任务。在「主会话」中把要做的事告诉 LazyWhale，或点 + 自己新建一个。', 'No tasks yet. Tell LazyWhale one thing to do in the main chat, or press + to open one yourself.')}</p>}
      </div>
      {/* About LazyWhale itself, apart from the pages and tasks above (Side.tsx). */}
      <SideFoot />
    </nav>
    {pal && <Palette onClose={() => setPal(false)} />}
    </>
  );
}

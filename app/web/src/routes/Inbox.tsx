import { taskWords } from '../lib/taskWords';
// LazyWhale's own pages, one address each (router.tsx), opened from the top of the left column (Board.tsx): the main chat,
// what waits on you across every task, the messages it received and where it put them, and what it does by itself.
import { TaskLink } from '../components/TaskLink';
import { useEffect, useState } from 'react';
import { isParked, messageToRead, waitTypeOf, type ActionItem, type QueueItem, type Signal } from '@ws/shared';
import { api, errorText } from '../api';
import { Link, useParams } from '@tanstack/react-router';
import { Autopilot } from '../components/Autopilot';
import { askAbout, focusCall, focusMemory, hideItem, seenChat, toast, unhideItem, useUi } from '../store';
import { MemoryPane } from './Memory';
import { StatusPane } from './Status';
import { CronPane } from './Cron';
import { tr } from '../lib/i18n';
import { useNow, usePluginState, useSnapshot } from '../queries';
import { useWaitCounts } from '../components/Board';
import { ActionCard, Entries, ApproveAllButton, chainOf, chainShown, inOrder, QueueCard, SignalCard } from '../components/Cards';
import { WhaleChat } from '../components/Chat';
import { CallFilter, CallList, DeferredRow, StuckAll, StuckRow, callBuckets, isDeferred, type CallView } from '../components/CallViews';
import { Markdown } from '../components/Markdown';
import { MessagesPane } from '../components/Messages';

/** What LazyWhale does by itself: the tabs of the 后台 / Background page. */
const BACK = [['cron', () => tr('自动任务', 'Automations')], ['memory', () => tr('记忆', 'Memory')], ['status', () => tr('工作数据', 'Work stats')]] as const;
type Back = (typeof BACK)[number][0];

/** One page: its name in a bar (on a phone the top row says it instead, Shell.tsx), then its content. */
function Page({ title, children }: { title: string; children: React.ReactNode }) {
  return <main className="main task wide" aria-label={title}><header className="page-bar"><h1>{title}</h1></header>{children}</main>;
}
function Loading() {
  const { error } = useSnapshot();
  return <main className="main"><p className="empty-note">{error ? tr('无法连接 LazyWhale 服务，正在后台重试…', 'Cannot reach the LazyWhale server, retrying in the background…') : tr('加载中…', 'Loading…')}</p></main>;
}

/** Cards of one task stay together, in the order the session made them. */
function groupByTask(items: QueueItem[]): [string | null, QueueItem[]][] {
  const m = new Map<string | null, QueueItem[]>();
  for (const q of items) m.set(q.task, [...(m.get(q.task) ?? []), q]);
  for (const list of m.values()) list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return [...m];
}

/**
 * Check every waiting card: the quick rule check (did you already reply, is the PR merged), then each task's session
 * re-reads its sources and confirms, updates or withdraws its cards.
 */
/**
 * Every notification marked as seen at once: the results a card could mark by itself (not a question its session
 * slept on, which is answered or put aside) and the messages no task has. Asked once, since it cannot be taken back here.
 */
function SeenAll({ results, notes }: { results: QueueItem[]; notes: Signal[] }) {
  const [busy, setBusy] = useState(false);
  const n = results.length + notes.length;
  if (!n) return null;
  const go = async () => {
    if (!window.confirm(tr(`将这 ${n} 条通知全部标为已读？`, `Mark all ${n} notifications as seen?`))) return;
    setBusy(true);
    const jobs: [string, () => Promise<unknown>][] = [
      ...results.map((q): [string, () => Promise<unknown>] => [q.id, () => api.resolve(q.id, {})]),
      ...notes.map((x): [string, () => Promise<unknown>] => [`signal:${x.id}`, () => api.dismissSignal(x.id)]),
    ];
    for (const [id] of jobs) hideItem(id);
    let failed = 0;
    // A few at a time: a hundred requests at once would only queue up in the browser.
    for (let i = 0; i < jobs.length; i += 6) {
      await Promise.all(jobs.slice(i, i + 6).map(([id, f]) => f().catch(() => { failed++; unhideItem(id); })));
    }
    setBusy(false);
    toast(failed ? tr(`${n - failed} 条已标为已读，${failed} 条失败`, `${n - failed} marked as seen, ${failed} failed`) : tr(`${n} 条已全部标为已读`, `All ${n} marked as seen`), failed > 0);
  };
  return <button type="button" className="btn small" disabled={busy} onClick={() => void go()}>{busy ? tr('正在标记…', 'Marking…') : tr(`全部标为已读（${n}）`, `Mark all seen (${n})`)}</button>;
}

function RefreshAll({ actionIds }: { actionIds: string[] }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const r = await api.checkCards();
      const v = Object.values(r.results);
      const gone = v.filter((f) => f.status === 'stale').length;
      const live = actionIds.filter((id) => r.results[`action:${id}`]?.status !== 'stale');
      const asked = live.length ? (await api.recheck(live)).tasks : [];
      toast(tr(
        `已核对 ${v.length} 张卡片${gone ? `，收起 ${gone} 张过时的` : ''}${asked.length ? `；已让 ${asked.join('、')} 重新查看原始消息，结果会显示在卡片上` : ''}`,
        `Checked ${v.length} cards${gone ? `, put away ${gone} outdated` : ''}${asked.length ? `; asked ${asked.join(', ')} to reread the original messages, results will show on the cards` : ''}`,
      ));
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return <button type="button" className="btn sm refresh-all" disabled={busy} title={tr('先快速核对（你是否已经回复、PR 是否已经合并），再让每个任务的 Agent 重新读取 Slack 讨论串、工单和 PR：别人已经处理的就撤回，有新情况就修改草稿', "A quick check first (did you already reply, is the PR merged), then each task's session rereads the Slack thread / ticket / PR: a card is withdrawn if someone already handled it, and its draft is updated if something changed")} onClick={() => void go()}>{busy ? tr('核对中…', 'Checking…') : tr('全部重新核对', 'Recheck all')}</button>;
}

/** One task's waiting cards. Two or more plain actions (no choice on them, none held behind one) can be approved in order at once. */
function TaskGroup({ task, items, actions, titleOf }: { task: string | null; items: QueueItem[]; actions: Map<string, ActionItem>; titleOf: (id: string) => string | undefined }) {
  const chain = chainOf(items, actions);
  const one = items.length === 1;
  const note = items.map((q) => q.meta?.turnNote).find((x): x is string => typeof x === 'string');
  return (
    <section className={one ? 'tgroup one' : 'tgroup'}>
      {!one && task && (
        <header className="tgroup-h">
          <TaskLink id={task} />
          <span className="small">{titleOf(task)}</span>
          <span className="dim small">{tr(`· ${items.length} 张卡片，按先后排序`, `· ${items.length} cards, oldest first`)}</span>
          <span className="grow" />
          {chain && !chainShown(items, actions, chain) && <ApproveAllButton acts={chain} />}
        </header>
      )}
      {note && (
        <details className="turn-note">
          <summary className="small">{tr(`${task} 的 Agent 对这${items.length > 1 ? '几张' : '张'}卡片的说明`, `Note from the ${task} session on ${items.length > 1 ? 'these cards' : 'this card'}`)}</summary>
          <Markdown text={note} />
        </details>
      )}
      {/* Every card carries its task link, also under a group header: a long card fills the screen and the header is out of sight. */}
      <Entries items={inOrder(items, actions)} actions={actions} />
    </section>
  );
}

/** How many waiting cards the main chat shows itself; the rest are one click away. */
const IN_CHAT = 3;
/** What waits on you, under the last message: one card in full, several as lines that open. */
function WaitingInChat() {
  const { data } = useSnapshot();
  const now = useNow(30_000);
  const hidden = useUi((s) => s.hidden);
  if (!data) return null;
  const queue = data.queue.filter((q) => { const t = waitTypeOf(q); return !hidden.has(q.id) && (t === 'decide' || t === 'answer'); });
  const items = callBuckets(queue, data.actions, now).active;
  if (!items.length) return null;
  const actions = new Map(data.actions.map((a) => [a.id, a]));
  return (
    <section className="chat-waiting" aria-label={tr('等你决定', 'Waiting for you')}>
      <h2 className="sub-h">{tr('等你决定', 'Waiting for you')} <span className="dim">{items.length}</span></h2>
      {items.length === 1 ? <Entries items={items} actions={actions} /> : items.slice(0, IN_CHAT).map((q) => (
        <details key={q.id} className="chat-wait"><summary>{taskWords(q.title)}</summary><Entries items={[q]} actions={actions} /></details>
      ))}
      {items.length > IN_CHAT && <Link to="/waiting" className="linky small">{tr(`还有 ${items.length - IN_CHAT} 件，前往「待处理」查看 →`, `${items.length - IN_CHAT} more under Waiting →`)}</Link>}
    </section>
  );
}

export function MainPage() {
  const { data } = useSnapshot();
  const asking = useUi((s) => s.asking);
  const seen = useUi((s) => s.chatSeen);
  const lastAt = data?.dispatch.at(-1)?.at ?? '';
  useEffect(() => {
    if (!lastAt || (seen && lastAt <= seen)) return;
    seenChat(lastAt);
    // A reply summed up in the chat is also a result card under Waiting: read here, it is read there.
    void api.chatSeen(lastAt).catch(() => undefined);
  }, [lastAt, seen]);
  if (!data) return <Loading />;
  return <Page title={tr('主会话', 'Main chat')}><WhaleChat entries={data.dispatch} quote={asking} onClearQuote={() => askAbout(null)} waiting={<WaitingInChat />} /></Page>;
}

export function InboxPage() {
  const { data } = useSnapshot();
  if (!data) return <Loading />;
  return (
    <Page title={tr('收件箱', 'Inbox')}>
      <div className="pane"><MessagesPane signals={data.signals} conversations={data.conversations ?? {}} watch={data.watch ?? []} timing={data.status.inbox} /></div>
    </Page>
  );
}

export function BackgroundPage() {
  const { data } = useSnapshot();
  const { tab } = useParams({ strict: false }) as { tab?: string };
  const cronOff = usePluginState('lazywhale.cron') === 'off', dailyOff = usePluginState('daily-status') === 'off';
  // Work stats are there only while the daily status is on, the automations while their plugin is.
  const statusOn = (data?.settings?.dailyStatus ?? true) && !dailyOff;
  const tabs = BACK.filter(([k]) => !((k === 'status' && !statusOn) || (k === 'cron' && cronOff)));
  // Without a tab in the address: the one you were on last.
  const last = (() => { try { return localStorage.getItem('lazywhale.backTab'); } catch { return null; } })();
  const has = (k: string | null | undefined) => tabs.find(([t]) => t === k)?.[0];
  const shown: Back = has(tab) ?? has(last) ?? tabs[0]![0];
  useEffect(() => { if (tab && has(tab)) try { localStorage.setItem('lazywhale.backTab', tab); } catch { /* private window */ } }, [tab]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return <Loading />;
  const n: Record<Back, number> = { memory: data.status.memory?.candidates ?? 0, cron: data.queue.filter((q) => q.kind === 'cron').length, status: 0 };
  return (
    <Page title={tr('后台', 'Background')}>
      <nav className="subtabs" aria-label={tr('后台', 'Background')}>
        {tabs.map(([k, label]) => (
          <Link key={k} to="/background/$tab" params={{ tab: k }} onClick={() => focusMemory(null)} aria-current={shown === k ? 'page' : undefined} className={`subtab ${shown === k ? 'on' : ''}`}>
            {label()}{n[k] ? <span className="chip you">{n[k]}</span> : null}
          </Link>
        ))}
      </nav>
      {shown === 'memory' && <MemoryPane />}
      {shown === 'status' && <div className="pane"><StatusPane /></div>}
      {shown === 'cron' && <div className="pane"><CronPane /></div>}
    </Page>
  );
}

export function WaitingPage() {
  const { data } = useSnapshot();
  const now = useNow(30_000);
  // The page's two numbers, the same everywhere they show (shared/waiting.ts): what blocks, what is to read.
  const count = useWaitCounts();
  // Which cards are shown: waiting, being carried out, put aside, settled. A link on a message's record names one.
  const callFocus = useUi((s) => s.callFocus);
  const [view, setView] = useState<CallView>(callFocus ?? 'active');
  useEffect(() => { if (callFocus) { setView(callFocus); focusCall(null); } }, [callFocus]);
  // What you just decided leaves the list and the count at the click, before the server's next push.
  const hiddenSet = useUi((s) => s.hidden);
  if (!data) return <Loading />;
  const actions = new Map(data.actions.map((a) => [a.id, a]));
  const queue = data.queue.filter((q) => !hiddenSet.has(q.id));
  // The page, top to bottom: what blocks on you (decisions and questions, a task's
  // cards kept together so a question stands before the action that depends on it), then what is only to read
  // (results from tasks, messages LazyWhale has read), then suggestions. Records (what LazyWhale took down, what ran without
  // you) are under 最近完成.
  const calls = callBuckets(queue.filter((q) => { const t = waitTypeOf(q); return t === 'decide' || t === 'answer'; }), data.actions, now);
  // What waits for you right now: not what you put aside (稍后).
  const urgent = calls.active;
  const decide = urgent.filter((q) => waitTypeOf(q) === 'decide').length + calls.stuck.length;
  const answers = queue.filter((q) => waitTypeOf(q) === 'result' && q.kind !== 'login' && !isDeferred(q, now));
  // A Claude login that runs out in some days: to act on when it suits you, so it stands above what is only to read.
  const logins = queue.filter((q) => q.kind === 'login' && waitTypeOf(q) === 'result');
  // A suggestion you put aside comes back at its time; until then it is one line under the others.
  const suggested = queue.filter((q) => q.kind === 'task' && !isDeferred(q, now));
  const suggestedLater = queue.filter((q) => q.kind === 'task' && isDeferred(q, now));
  const auto = data.actions.filter((a) => a.state === 'executed' && !a.decidedAt);
  const notes = data.signals.filter((x) => messageToRead(x, now) && !hiddenSet.has(`signal:${x.id}`));
  // Cards LazyWhale took down itself after new messages (inbox.cards = auto): listed for a day so a wrong call can be undone.
  const taken = data.actions.filter((a) => a.restorable);
  return (
    <Page title={tr('待处理', 'Waiting')}>
          <div className="pane">
            {/* The filter leads the row, on the left where the eye starts; its 待决策 number is the heading's count. */}
            <h2 className="sub-h first call-h" aria-label={tr('需要你处理', 'Yours to settle')}><CallFilter view={view} onView={setView} b={calls} read={count.read} suggest={suggested.length} />
              {count.block > 0 && <span className="dim small call-split">{tr(`待决定 ${decide} · 待回答 ${count.block - decide}`, `${decide} to decide · ${count.block - decide} to answer`)}</span>}
              <span className="grow" />
              {view === 'read' && <SeenAll results={answers.filter((q) => q.kind === 'answer' && !isParked(q))} notes={notes} />}
              <Autopilot />
              {urgent.length > 0 && <RefreshAll actionIds={urgent.map((q) => String(q.meta?.actionId ?? '')).filter((id) => actions.get(id)?.state === 'pending')} />}
            </h2>
            {view !== 'suggest' && view !== 'active' && view !== 'follow' && view !== 'read' && <CallList view={view} b={calls} now={now} />}
            {view === 'done' && taken.length > 0 && <><h2 className="sub-h">{tr('LazyWhale 撤下的卡片，如果撤错了可以恢复', 'Cards LazyWhale took down; put one back if it was wrong')} <span className="dim">{taken.length}</span></h2>{taken.map((a) => <ActionCard key={a.id} a={a} />)}</>}
            {view === 'done' && auto.length > 0 && (
              <>
                <h2 className="sub-h">{tr('LazyWhale 未询问你就执行的操作', 'What LazyWhale did without asking')} <span className="dim">{auto.length}</span></h2>
                <ul className="plain">{auto.map((a) => <li key={a.id} className="small"><span className="mono dim">{a.id}</span> {taskWords(`${a.taskId} · ${a.summary}`)}</li>)}</ul>
              </>
            )}
            {view === 'follow' && <>
            <p className="dim small">{tr('待决策的一部分：LazyWhale 按计划唤醒 Agent 跟进后提出的（多半是提醒对方）。', 'A part of Active: what a session put up after a LazyWhale follow-up woke it (mostly a nudge to someone).')}</p>
            {calls.follow.length === 0 && <p className="dim small">{tr('没有跟进类的卡片。', 'No follow-up cards.')}</p>}
            {groupByTask(calls.follow).map(([task, items]) => <TaskGroup key={task ?? '-'} task={task} items={items} actions={actions} titleOf={(id) => data.tasks.find((t) => t.id === id)?.title} />)}
            </>}
            {view === 'suggest' && <>
            {suggested.length + suggestedLater.length === 0 && <p className="dim small">{tr('LazyWhale 目前没有新的建议。', 'LazyWhale suggests nothing right now.')}</p>}
            {suggested.length > 0 && <><h2 className="sub-h">{tr('LazyWhale 建议做的事，你点「开始」后它就会安排', 'Things LazyWhale suggests; press Start and it arranges them')} <span className="dim">{suggested.length}</span></h2>{suggested.map((q) => <QueueCard key={q.id} item={q} />)}</>}
            {suggestedLater.length > 0 && <details className="later-sugg"><summary className="dim small">{tr(`${suggestedLater.length} 条建议已推迟`, `${suggestedLater.length} suggestion(s) you put aside`)}</summary><div className="callrows">{suggestedLater.map((q) => <DeferredRow key={q.id} q={q} showTask={false} />)}</div></details>}
            </>}
            {view === 'read' && <>
            {logins.map((q) => <QueueCard key={q.id} item={q} />)}
            {answers.length + notes.length + logins.length === 0 && <p className="dim small">{tr('没有通知。', 'No notifications.')}</p>}
            {answers.length > 0 && <><h2 className="sub-h">{tr('结果，看一下即可', 'Results; reading is enough')} <span className="dim">{answers.length}</span></h2>{answers.map((q) => <QueueCard key={q.id} item={q} />)}</>}
            {notes.length > 0 && <><h2 className="sub-h">{tr('没有任务跟进的消息，看一下即可', 'Messages no task has; reading is enough')} <span className="dim">{notes.length}</span></h2>{notes.map((x) => <SignalCard key={x.id} s={x} />)}</>}
            </>}
            {view === 'active' && <>
            <StuckAll acts={calls.stuck} />
            {calls.stuck.map((x) => <StuckRow key={x.id} a={x} />)}
            {urgent.length === 0 && <p className="dim small">{tr('目前没有需要你决定或回答的事，LazyWhale 会持续关注。', 'Nothing is blocked on you right now. LazyWhale is keeping watch.')}</p>}
            {(data.status.memory?.candidates ?? 0) > 0 && (
              <p className="mem-hint small"><Link to="/background/$tab" params={{ tab: 'memory' }} className="linky">{tr(`有 ${data.status.memory!.candidates} 条候选记忆等你确认 →`, `${data.status.memory!.candidates} memory ${data.status.memory!.candidates === 1 ? 'candidate waits' : 'candidates wait'} for you →`)}</Link> <span className="dim">{tr('根据你最近的拒绝原因和回答整理而成，记下后，今后的任务会照此执行', 'Drawn from your recent reject reasons and answers; once noted, later tasks follow them')}</span></p>
            )}
            {groupByTask(urgent).map(([task, items]) => <TaskGroup key={task ?? '-'} task={task} items={items} actions={actions} titleOf={(id) => data.tasks.find((t) => t.id === id)?.title} />)}
            </>}
          </div>
    </Page>
  );
}

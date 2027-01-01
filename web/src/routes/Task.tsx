// One task: what it is, what waits for you, its timeline, what it holds, its terminal, and its chat.
import { fmtSize } from '../components/Attach';
import { taskWords } from '../lib/taskWords';
import { CallFilter, CallList, StuckAll, StuckRow, callBuckets, type CallView } from '../components/CallViews';
import { createContext, useContext, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { isDeferred, shortBranch, waitCounts, waitLevelOf, waitTypeOf, type PrInfo, type QueueItem, type TaskDetail } from '@ws/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import { useExecutors, useNow, useSnapshot, useTask } from '../queries';
import { askAbout, toast, useUi } from '../store';
import { fmtAgo, fmtIn, fmtTime, home, STATE_LABEL } from '../lib/format';
import { byLang, tr } from '../lib/i18n';
import { GoalText } from '../components/GoalText';
import { ActionCard, Entries, ApproveAllButton, chainOf, chainShown, FollowBox, inOrder, QueueCard, RecheckButton } from '../components/Cards';
import { ChatLog, SessionTalk, type Asks, type Quote } from '../components/Chat';
import { Markdown } from '../components/Markdown';
import { XTerm, type TermApi } from '../components/XTerm';
import { VoiceButton, VoicePanel } from '../components/Voice';
import { useVoice } from '../lib/voice';
import { useTermTheme } from '../lib/termTheme';
import { AwakeButton, PinButton, StateDot, Tag } from '../components/Board';
import { copyText } from '../lib/clipboard';
import { safeHref } from '../lib/safeHref';

/** The task's page is its conversation; what LazyWhale keeps about the task is beside it. All of them always show. */
const TABS = [['term', () => tr('对话', 'Conversation')], ['now', () => tr('概况', 'Overview')], ['decide', () => tr('待处理', 'Waiting')], ['actions', () => tr('操作', 'Actions')], ['timeline', () => tr('时间线', 'Timeline')], ['resources', () => tr('资源', 'Resources')]] as const;
type Tab = (typeof TABS)[number][0];

/** The agent a task runs on, when it is not Claude: such a task has a conversation instead of a terminal. */
function useAgent(executor: string | undefined): string | null {
  const other = !!executor && executor !== 'claude';
  const { data } = useExecutors(other);
  return other ? data?.find((e) => e.id === executor)?.title ?? executor : null;
}

/** "跟 LazyWhale 说" next to a part of the 概况 tab: opens the main chat with that part quoted and the box focused. */
const AskCtx = createContext<(q: Omit<Quote, 'task'>) => void>(() => undefined);
function AskWhale({ label, text }: Omit<Quote, 'task'>) {
  const ask = useContext(AskCtx);
  return <button type="button" className="btn quiet sm ask-lazywhale" title={tr('带上这部分，到主会话中说', 'Take this part to the main chat')} onClick={() => ask({ label, text })}>{tr('告诉 LazyWhale', 'Ask LazyWhale')}</button>;
}

const act = async (p: Promise<unknown>, done: string) => { try { await p; toast(done); } catch (e) { toast(errorText(e), true); } };

/** The task's tags; click to edit (space or comma separated). */
function Tags({ id, tags }: { id: string; tags: string[] }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(tags.join(' '));
  if (editing) {
    const save = () => { setEditing(false); void act(api.setTags(id, text.split(/[\s,，]+/)), tr('标签已更新', 'Tags updated')); };
    return (
      <input className="tag-edit" autoFocus value={text} aria-label={tr('标签', 'Tags')} placeholder="review code …"
        onChange={(e) => setText(e.target.value)} onBlur={save}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) save(); if (e.key === 'Escape') { setEditing(false); setText(tags.join(' ')); } }} />
    );
  }
  return (
    <button type="button" className="plainbtn tags" title={tr('编辑标签（可以限制同一标签下同时运行的任务数）', 'Edit tags (tasks sharing a tag can be capped on how many run at once)')} onClick={() => { setText(tags.join(' ')); setEditing(true); }}>
      {tags.length ? tags.map((g) => <Tag key={g} name={g} />) : <span className="dim">{tr('+ 标签', '+ tag')}</span>}
    </button>
  );
}

/** The title; click to edit. An empty box asks LazyWhale to write it again from the goal and what the session reported. */
function Title({ id, title, blank }: { id: string; title: string; blank?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(title);
  if (!editing) return <h1 className={`title-edit ${blank ? 'placeholder' : ''}`} title={blank ? tr('还没有标题：你说了第一句话后，LazyWhale 会自动拟定。也可以点击自己填写。', 'No title yet: LazyWhale writes one from your first instruction. Click to write your own.') : tr('点击修改标题', 'Click to edit the title')} onClick={() => { setText(blank ? '' : title); setEditing(true); }}>{title}</h1>;
  const done = () => { setEditing(false); if (text.trim() !== title) void act(api.setTitle(id, text.trim() || undefined), text.trim() ? tr('标题已更新', 'Title updated') : tr('LazyWhale 已重新拟定标题', 'LazyWhale rewrote the title')); };
  return (
    <input className="title-input" autoFocus value={text} aria-label={tr('标题', 'Title')} placeholder={tr('留空则由 LazyWhale 重新拟定', 'Leave empty to have LazyWhale rewrite it')}
      onChange={(e) => setText(e.target.value)} onBlur={done}
      onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) done(); if (e.key === 'Escape') setEditing(false); }} />
  );
}

function Header({ d, right }: { d: TaskDetail; right: React.ReactNode }) {
  const t = d.task;
  const now = useNow(10_000);
  const agent = useAgent(t.executor);
  const live = ['running', 'waiting', 'sleeping', 'ready'].includes(t.state);
  const handsOn = d.sessions.some((x) => x.role === 'worker' && x.handsOn);
  const drop = () => {
    const kept = t.pinned ? tr('这是置顶任务。', 'This task is pinned. ') : '';
    if (confirm(tr(`${kept}取消 ${t.id}？它的会话和 worktree 都会清除（如果有未推送的工作，会先暂停并询问你）。`, `${kept}Drop ${t.id}? Its session and worktree will be cleaned up (unpushed work is held back and you are asked first).`))) void act(api.dropTask(t.id), tr('已取消', 'Dropped'));
  };
  return (
    <header className="task-h">
      <div className="task-h1">
        <button type="button" className="plainbtn dim small task-no" title={tr('点击复制编号和标题', 'Click to copy the number and title')}
          onClick={async () => { const s = t.blank ? taskWords(t.id) : `${taskWords(t.id)} ${taskWords(t.title)}`; const ok = await copyText(s); toast(ok ? tr(`已复制：${s}`, `Copied: ${s}`) : tr('复制失败', 'Could not copy'), !ok); }}>{taskWords(t.id)}</button>
        <Title id={t.id} title={t.title} blank={t.blank} />
        <span className="grow" />
        {t.resident && <AwakeButton t={t} label />}
        {t.pinned && <PinButton t={t} label />}
        {(t.state === 'ready' || t.state === 'proposed') && <button className="btn on sm" type="button" onClick={() => void act(api.startNow(t.id), tr('马上开始', 'Starting now'))}>{tr('立即开始', 'Start now')}</button>}
        {t.state === 'archived' && <button className="btn sm you" type="button" title={tr('重新开始同一个任务：新建 worktree，时间线和总结都会保留；如果对话记录还在保留期内，会接着原来的会话', 'The same task goes back to work: a fresh worktree, its timeline and summary kept; the old session too while its conversation is still kept')} onClick={() => void act(api.reopenTask(t.id), tr('已重新开启，正在创建 worktree', 'Reopened; making its worktree'))}>{tr('重新开启', 'Reopen')}</button>}
        {live && !t.resident && <button className="btn sm" type="button" onClick={() => void act(api.doneTask(t.id), t.pinned ? tr('标为完成，置顶期间不清理', 'Marked done; pinned, so not cleaned up') : tr('标为完成，稍后清理', 'Marked done; cleanup follows shortly'))}>{tr('完成', 'Done')}</button>}
        {t.state === 'blocked' && <button className="btn bad sm" type="button" onClick={() => { if (confirm(tr('放弃未保存的工作，直接清理？', 'Discard unsaved work and clean up right away?'))) void act(api.teardown(t.id, true), tr('正在清理', 'Cleaning up')); }}>{tr('放弃并清理', 'Discard and clean up')}</button>}
        {(live || ['proposed', 'done', 'dropped'].includes(t.state)) && (
          <details className="more">
            <summary className="btn quiet sm" aria-label={tr('更多', 'More')}>⋯</summary>
            <div className="more-menu">
              {(t.state === 'running' || t.state === 'waiting') && !t.resident && <button type="button" title={agent ? tr(`立即休眠：关闭它的 ${agent}（对话会保留），让出名额。有新消息或你回复时会被唤醒。`, `Put it to sleep now: its ${agent} closes (the conversation is kept), and its slot is freed. A new message or your reply wakes it.`) : tr('立即休眠：关闭它的 Claude（对话会保留），让出名额。有新消息、你回复或打开终端时会被唤醒。', 'Put it to sleep now: its Claude closes (the conversation is kept), and its slot is freed. A new message, your reply or opening its terminal wakes it.')} onClick={() => void act(api.sleepTask(t.id), tr('已休眠', 'Asleep'))}>{tr('休眠', 'Sleep')}</button>}
              {!t.resident && <AwakeButton t={t} label />}
              {!t.pinned && <PinButton t={t} label />}
              <button type="button" onClick={() => { toast(tr('LazyWhale 正在重新拟定标题，大约需要十秒…', 'LazyWhale is rewriting the title; about ten seconds…')); void api.setTitle(t.id).then((r) => toast(r.title ? tr(`标题已改为：${r.title}`, `New title: ${r.title}`) : tr('LazyWhale 已重新拟定标题', 'LazyWhale rewrote the title')), (err) => toast(errorText(err), true)); }}>{tr('让 LazyWhale 重新拟定标题', 'Have LazyWhale rewrite the title')}</button>
              {['proposed', 'ready', 'sleeping'].includes(t.state) && <button type="button" title={tr('有空位时优先运行它，排在所有自动工作之前', 'It gets the next free slot, ahead of all automatic work')} onClick={() => void act(api.upNext(t.id, t.upNext ? 'remove' : 'add'), t.upNext ? tr('已移出队列', 'Taken out of the line') : tr('排到下一个', 'Lined up next'))}>{t.upNext ? tr(`取消排队（当前第 ${t.upNext} 位）`, `Take out of the line (now no. ${t.upNext})`) : tr('排到下一个', 'Line up next')}</button>}
              {live && <button type="button" onClick={() => void act(api.setPriority(t.id, t.priority === 'now' ? 'today' : 'now'), t.priority === 'now' ? tr('不再标为紧急', 'No longer urgent') : tr('标为紧急', 'Marked urgent'))}>{t.priority === 'now' ? tr('取消紧急', 'Clear urgent') : tr('标为紧急', 'Mark urgent')}</button>}
              {(t.state === 'done' || t.state === 'dropped') && <button type="button" onClick={() => void act(api.closeNow(t.id), t.pinned && t.state === 'done' ? tr('已置顶，需要先取消置顶才会清理', 'Pinned: unpin it first to clean up') : tr('立即清理', 'Cleaning up now'))}>{tr('立即清理', 'Clean up now')}</button>}
              {(live || t.state === 'proposed') && <button type="button" className="bad" onClick={drop}>{tr('取消任务', 'Drop task')}</button>}
            </div>
          </details>
        )}
      </div>
      <div className="task-h2 small dim">
        <span className="state" title={handsOn ? tr('你正开着这个终端，所以会话视为使用中：不会休眠，LazyWhale 也不会催促。切换到其他页面、关闭这个标签页，或 30 分钟没有操作后，恢复按正常的闲置时间计算。', 'You have this terminal open, so the session counts as in use: it does not sleep and is not nudged by LazyWhale. Switch to another page, close this tab or leave the page untouched for 30 minutes, and its normal idle time counts.') : undefined}><StateDot state={t.state} />{STATE_LABEL[t.state]}</span>
        {agent && <span className="chip" title={tr(`这个任务由 ${agent} 执行`, `This task runs on ${agent}`)}>{agent}</span>}
        {t.blank && <span className="chip you">{t.sessionIds.length ? tr('等你说第一句话', 'Waiting for your first instruction') : tr('正在启动…', 'Starting…')}</span>}
        {t.priority === 'now' && <span className="pri">{tr('紧急', 'Urgent')}</span>}
        <Tags id={t.id} tags={t.tags} />
        {t.sourceUrl && <a href={safeHref(t.sourceUrl)} target="_blank" rel="noopener noreferrer" className="linky">{t.refs[0] && t.refs[0] !== 'Slack' ? t.refs[0] : t.sourceUrl.replace(/^https?:\/\//, '').slice(0, 48)}</a>}
        {t.related?.map((r) => (
          <Link key={r.id} to="/task/$id" params={{ id: r.id }} className="chip link" title={tr(`相关任务（${STATE_LABEL[r.state]}）：${r.title}${r.why ? `\n都提到了 ${r.why}；两个任务没有合并` : ''}`, `Related task (${STATE_LABEL[r.state]}): ${r.title}${r.why ? `\nBoth name ${r.why}; the two tasks were kept apart` : ''}`)}>↔ {tr('相关', 'Related')} {taskWords(r.id)}</Link>
        ))}
        {t.queuedBy && <span className="you-ink">{tr(`排队中：${t.queuedBy.tag ? `已有 ${t.queuedBy.limit} 个 ${t.queuedBy.tag} 任务在运行` : `已有 ${t.queuedBy.limit} 个任务在运行`}，有空位后自动开始`, `Queued: ${t.queuedBy.tag ? `${t.queuedBy.limit} ${t.queuedBy.tag} tasks already running` : `${t.queuedBy.limit} tasks already running`}; starts by itself when a slot frees up`)}</span>}
        {t.teardownAt && <span className="you-ink">{tr(`${fmtIn(t.teardownAt, now)}清理资源（发送消息即可重新打开）`, `Resources cleaned up ${fmtIn(t.teardownAt, now)} (say something and it reopens)`)}</span>}
        <span className="task-tools">{right}</span>
      </div>
    </header>
  );
}

/** The Claude accounts are nearly used up: the task is paused, and you may have it go on (server core/accountRoute.ts). */
function Paused({ d }: { d: TaskDetail }) {
  const qc = useQueryClient();
  const a = useQuery({ queryKey: ['accounts'], queryFn: api.accounts, staleTime: 30_000 }).data;
  const t = d.task;
  if (a?.choice?.kind !== 'pause' || t.executor !== 'claude' || t.resident || !['ready', 'running', 'waiting', 'sleeping'].includes(t.state)) return null;
  const at = a.choice.until ? fmtTime(a.choice.until) : null;
  const p = a.choice.picked;
  if (p && !p.primary) return (
    <div className="acct-paused">
      <span>{p.signedIn ? tr(`已暂停：你选择的 Claude 账号 ${p.email} 额度已用完。${at ? `将于 ${at} 自动继续。` : '额度恢复后自动继续。'}`, `Paused: ${p.email}, the Claude account you picked, is used up. It carries on by itself ${at ? `at ${at}` : 'when there is quota again'}.`)
        : tr(`已暂停：你选择的 Claude 账号 ${p.email} 未登录。`, `Paused: ${p.email}, the Claude account you picked, is signed out.`)}</span>
      <Link to="/settings/$section" params={{ section: 'accounts' }} className="btn sm">{tr('管理账号', 'Manage accounts')}</Link>
    </div>
  );
  if (a.goOn.includes(t.id)) return <p className="acct-paused small">{tr('这个任务正在使用为消息和报告预留的 Claude 额度。用完后，LazyWhale 将无法接收消息和发布报告。', 'This task is using the Claude quota kept for messages and reports. Once that is gone, LazyWhale can no longer read messages or publish reports.')}</p>;
  const go = async () => {
    if (!confirm(tr('继续运行将使用主账号为消息和报告预留的最后一点额度。用完后，在额度恢复之前，LazyWhale 无法读取 Slack、邮件和 Jira，也无法发布报告。要继续吗？', 'Going on uses the last of the primary account, which is kept for messages and reports. Once it is gone, LazyWhale cannot read Slack, email or Jira, or publish reports, until the quota starts over. Continue?'))) return;
    try { qc.setQueryData(['accounts'], await api.accountsDo('continue', { task: t.id })); toast(tr('已继续', 'Going on')); } catch (e) { toast(errorText(e), true); }
  };
  return (
    <div className="acct-paused">
      <span>{tr(`已暂停：${p ? '主账号' : 'Claude 账号'}的额度即将用完。${at ? `将于 ${at} 自动继续。` : '额度恢复后自动继续。'}`, `Paused: ${p ? 'the primary Claude account is' : 'the Claude accounts are'} nearly used up. It carries on by itself ${at ? `at ${at}` : 'when there is quota again'}.`)}</span>
      {p && <Link to="/settings/$section" params={{ section: 'accounts' }} className="btn sm">{tr('管理账号', 'Manage accounts')}</Link>}
      <button type="button" className="btn sm" onClick={() => void go()}>{tr('仍要继续', 'Continue anyway')}</button>
    </div>
  );
}

/** What this task has waiting for you: the same cards as on the LazyWhale page, only this task's. */
function Decide({ d }: { d: TaskDetail }) {
  const { data } = useSnapshot();
  const now = useNow(30_000);
  const hidden = useUi((s) => s.hidden);
  // Nothing to decide but something to read: opens on that.
  const [view, setView] = useState<CallView>(() => { const w = waitCounts(data?.queue ?? [], now, { task: d.task.id, hidden }); return !w.block && w.read ? 'read' : 'active'; });
  const mine = (data?.queue ?? []).filter((q) => q.task === d.task.id && !hidden.has(q.id));
  // What blocks on you (decisions, questions) in the views; what is only to read (its results) listed under them.
  const calls = callBuckets(mine.filter((q) => { const t = waitTypeOf(q); return t === 'decide' || t === 'answer'; }), d.actions, now);
  const results = mine.filter((q) => waitTypeOf(q) === 'result' && !isDeferred(q, now));
  const cards = view === 'follow';
  const items = cards ? calls.follow : calls.active;
  const actions = new Map(d.actions.map((a) => [a.id, a]));
  const ids = items.map((q) => String(q.meta?.actionId ?? '')).filter((id) => actions.get(id)?.state === 'pending');
  const chain = chainOf(items, actions);
  return (
    <div className="pane">
      <div className="decide-h">
        <CallFilter view={view} onView={setView} b={calls} read={results.length} />
        {view !== 'read' && <span className="dim small">{cards ? tr(`${items.length} 张跟进卡片（LazyWhale 唤醒 Agent 跟进后提出）`, `${items.length} follow-up card(s), put up after a LazyWhale follow-up woke the session`) : items.length ? tr(`${items.length} 件需要你决定或回答，按先后排序`, `${items.length} to decide or answer, oldest first`) : tr('这个任务目前没有需要你处理的事。', 'Nothing in this task is blocked on you right now.')}</span>}
        <span className="grow" />
        {(view === 'active' || cards) && ids.length > 1 && <RecheckButton ids={ids} label={tr(`让 Agent 重新核对这 ${ids.length} 张`, `Have the session recheck these ${ids.length}`)} />}
        {view === 'active' && chain && !chainShown(items, actions, chain) && <ApproveAllButton acts={chain} small={false} />}
      </div>
      {view !== 'suggest' && view !== 'active' && view !== 'follow' && view !== 'read' && <CallList view={view} b={calls} now={now} showTask={false} />}
      {view === 'active' && <StuckAll acts={calls.stuck} />}
      {view === 'active' && calls.stuck.map((x) => <StuckRow key={x.id} a={x} showTask={false} />)}
      {(view === 'active' || cards) && <Entries items={inOrder(items, actions)} actions={actions} showTask={false} />}
      {view === 'read' && results.length === 0 && <p className="dim small">{tr('这个任务没有通知。', 'No notifications in this task.')}</p>}
      {view === 'read' && results.length > 0 && <><h2 className="sub-h">{tr('结果，看一下即可', 'Results; reading is enough')} <span className="dim">{results.length}</span></h2>{results.map((q) => <QueueCard key={q.id} item={q} showTask={false} />)}</>}
    </div>
  );
}

/**
 * What waits for you in this task, as the cards of the 待处理 page, for the end of its conversation. Answered in one place
 * is answered in both. `n` counts what the task stands still over; results are not here: the conversation has them.
 */
function waitingHere(d: TaskDetail, queue: QueueItem[], hidden: ReadonlySet<string>, now: number): Asks {
  const items = callBuckets(queue.filter((q) => q.task === d.task.id && !hidden.has(q.id) && waitLevelOf(q) === 'block'), d.actions, now).active;
  const actions = new Map(d.actions.map((a) => [a.id, a]));
  return { n: items.length, key: items.map((q) => q.id).join(), cards: <Entries items={inOrder(items, actions)} actions={actions} showTask={false} /> };
}

const PR_STATE: Record<PrInfo['state'], [string, string]> = byLang<Record<PrInfo['state'], [string, string]>>(
  { OPEN: ['开放', 'work'], DRAFT: ['草稿', 'off'], MERGED: ['已合并', 'ok'], CLOSED: ['已关闭', 'off'] },
  { OPEN: ['Open', 'work'], DRAFT: ['Draft', 'off'], MERGED: ['Merged', 'ok'], CLOSED: ['Closed', 'off'] },
);
const DECISION: Record<string, [string, string]> = byLang<Record<string, [string, string]>>(
  { APPROVED: ['已批准', 'ok'], CHANGES_REQUESTED: ['要求修改', 'bad'], REVIEW_REQUIRED: ['等待评审', 'you'] },
  { APPROVED: ['Approved', 'ok'], CHANGES_REQUESTED: ['Changes requested', 'bad'], REVIEW_REQUIRED: ['Awaiting review', 'you'] },
);
const MINE: Record<string, string> = byLang<Record<string, string>>(
  { APPROVED: '你已批准', CHANGES_REQUESTED: '你要求修改', COMMENTED: '你评论过', DISMISSED: '你的评审已被撤销' },
  { APPROVED: 'You approved', CHANGES_REQUESTED: 'You requested changes', COMMENTED: 'You commented', DISMISSED: 'Your review was dismissed' },
);
const TICKET_TONE: Record<string, string> = { new: 'off', indeterminate: 'work', done: 'ok' };

/** The tickets and PRs this task is about, read live from Jira and GitHub. */
function Related({ id }: { id: string }) {
  const now = useNow(30_000);
  const [fresh, setFresh] = useState(0);
  // Read again every 2 minutes while shown (the server keeps a read as long), so a merge or a new PR shows up.
  const { data, isFetching, error } = useQuery({ queryKey: ['links', id, fresh], queryFn: () => api.links(id, fresh > 0), staleTime: 2 * 60_000, refetchInterval: 2 * 60_000 });
  const refresh = <button type="button" className="linky plainbtn small" disabled={isFetching} onClick={() => setFresh((n) => n + 1)}>{isFetching ? tr('读取中…', 'Loading…') : tr('刷新', 'Refresh')}</button>;
  if (!data) return <section className="block"><p className="dim small">{error ? tr(`读取 Jira / GitHub 出错：${errorText(error)}`, `Could not read Jira / GitHub: ${errorText(error)}`) : tr('正在读取相关的工单和 PR…', 'Reading related tickets and PRs…')}</p></section>;
  if (!data.tickets.length && !data.prs.length) return null;
  return (
    <>
      {data.tickets.length > 0 && (
        <section className="block">
          <h2 className="sub-h">{tr('相关工单', 'Related tickets')} <span className="dim">{data.tickets.length}</span> <span className="dim small">· {tr(`${fmtAgo(data.at, now)}读取`, `read ${fmtAgo(data.at, now)}`)}</span> {refresh}</h2>
          <table className="tbl links">
            <thead><tr><th>ticket</th><th>{tr('标题', 'Title')}</th><th>{tr('状态', 'Status')}</th><th>{tr('优先级', 'Priority')}</th><th>{tr('负责人', 'Assignee')}</th><th /></tr></thead>
            <tbody>
              {data.tickets.map((t) => (
                <tr key={t.key}>
                  <td className="mono"><a className="linky" href={safeHref(t.url)} target="_blank" rel="noopener noreferrer">{t.key}</a></td>
                  <td><a className="plainlink" href={safeHref(t.url)} target="_blank" rel="noopener noreferrer">{taskWords(t.title ?? '')}</a>{t.type ? <span className="dim small"> · {t.type}</span> : null}</td>
                  <td><span className={`chip ${TICKET_TONE[t.statusCategory ?? ''] ?? 'off'}`}>{t.status}</span></td>
                  <td>{t.priority ?? '—'}</td>
                  <td>{t.assignee ?? <span className="dim">{tr('未分配', 'Unassigned')}</span>}</td>
                  <td><AskWhale label={`${t.key} ${t.title}`} text={`${t.url}\n${tr('状态', 'Status')}: ${t.status} · ${tr('优先级', 'Priority')}: ${t.priority ?? '—'} · ${tr('负责人', 'Assignee')}: ${t.assignee ?? '—'}`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {data.prs.length > 0 && (
        <section className="block">
          <h2 className="sub-h">{tr('相关 PR', 'Related PRs')} <span className="dim">{data.prs.length}</span> <span className="dim small">· {tr(`${fmtAgo(data.at, now)}读取`, `read ${fmtAgo(data.at, now)}`)}</span> {refresh}</h2>
          <table className="tbl links">
            <thead><tr><th>repo</th><th>{tr('分支', 'Branch')}</th><th>PR</th><th>{tr('标题', 'Title')}</th><th>{tr('状态', 'Status')}</th><th>review</th><th>{tr('作者', 'Author')}</th><th /></tr></thead>
            <tbody>
              {data.prs.map((p) => {
                const [sl, st] = PR_STATE[p.state];
                const dec = p.reviewDecision ? DECISION[p.reviewDecision] : undefined;
                return (
                  <tr key={`${p.repo}#${p.n}`}>
                    <td className="mono small">{p.repo.split('/')[1]}</td>
                    <td><span className="chip off mono" title={p.base}>{shortBranch(p.base)}</span></td>
                    <td className="mono"><a className="linky" href={safeHref(p.url)} target="_blank" rel="noopener noreferrer">#{p.n}</a></td>
                    <td><a className="plainlink" href={safeHref(p.url)} target="_blank" rel="noopener noreferrer">{p.title}</a> <span className="dim small mono">+{p.additions}/−{p.deletions}</span></td>
                    <td><span className={`chip ${st}`}>{sl}</span></td>
                    <td>{dec ? <span className={`chip ${dec[1]}`}>{dec[0]}</span> : <span className="dim">—</span>}{p.myReview && <div className="dim small">{MINE[p.myReview] ?? p.myReview}</div>}</td>
                    <td className="small">{p.author}</td>
                    <td><AskWhale label={`${p.repo.split('/')[1]}#${p.n} ${p.title}`} text={`${p.url}\n${tr('分支', 'Branch')}: ${p.base} · ${sl}${dec ? ` · ${dec[0]}` : ''}${p.myReview ? ` · ${MINE[p.myReview] ?? p.myReview}` : ''} · ${tr('作者', 'Author')}: ${p.author}`} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}

/** Follow-up: when LazyWhale looks at an open task next and what it waits for; the user can have it look now, or take the task over. */
function FollowLine({ d }: { d: TaskDetail }) {
  const t = d.task;
  const f = t.follow;
  if (!f || t.resident || !['sleeping', 'running', 'waiting'].includes(t.state)) return null;
  const when = !f.on ? tr('由你自行跟进，LazyWhale 不再主动跟进这个任务。', 'You follow this yourself; LazyWhale does not chase it.')
    : t.state === 'running' ? tr('Agent 正在处理；停下后如果任务还没结束，LazyWhale 会安排下次跟进。', 'The session is on it; if the task is still open when it stops, LazyWhale schedules the next follow-up.')
    : t.state === 'waiting' ? tr('有事项等你处理；处理后 LazyWhale 会继续跟进。', 'Something waits on you; LazyWhale carries on after you decide.')
    : f.at ? tr(`LazyWhale 下次跟进：${fmtTime(f.at)}${f.n ? `（已跟进 ${f.n} 次，暂无新进展）` : ''}`, `LazyWhale follows up next: ${fmtTime(f.at)}${f.n ? ` (${f.n} follow-up${f.n === 1 ? '' : 's'} so far with nothing new)` : ''}`)
    : tr('还没有安排跟进时间，LazyWhale 会在一分钟内安排。', 'No follow-up time yet; LazyWhale sets one within a minute.');
  return (
    <section className="block">
      <h2 className="sub-h">{tr('跟进', 'Follow-up')}</h2>
      <p>{when}{f.on && f.waitingOn ? <><br /><span className="dim">{tr('正在等待：', 'Waiting for: ')}{f.waitingOn}</span></> : null}
        {!f.keep && <><br /><span className="dim">{tr('未勾选跟进：这个任务完成自己的部分、只剩他人的事项时，就会结束并清理。', 'Follow up is not ticked: once its own part is done and only other people\'s part is left, the task ends and is cleaned up.')}</span></>}</p>
      <div className="btns">
        <FollowBox task={t.id} />
        {f.on && t.state === 'sleeping' && <button className="btn sm" type="button" onClick={() => void act(api.follow(t.id, { now: true }), tr('已唤醒 Agent 查看当前进展', 'Woke the session to check where things stand'))}>{tr('立即跟进', 'Follow up now')}</button>}
        {f.on && t.state === 'sleeping' && [4, 24, 72].map((h) => <button key={h} className="btn sm quiet" type="button" onClick={() => void act(api.follow(t.id, { inHours: h }), tr('已修改', 'Updated'))}>{h < 24 ? tr(`${h} 小时后`, `In ${h}h`) : tr(`${h / 24} 天后`, `In ${h / 24}d`)}</button>)}
        {f.on ? <button className="btn sm quiet" type="button" title={tr('任务保留，LazyWhale 不再定时唤醒它', 'The task stays; LazyWhale no longer wakes it on a timer')} onClick={() => void act(api.follow(t.id, { on: false }), tr('LazyWhale 不再跟进这个任务', 'LazyWhale stops chasing this task'))}>{tr('由你跟进', 'You follow it yourself')}</button>
          : <button className="btn sm" type="button" onClick={() => void act(api.follow(t.id, { on: true }), tr('交给 LazyWhale 跟进', 'LazyWhale follows it again'))}>{tr('交给 LazyWhale 跟进', 'Let LazyWhale follow it')}</button>}
      </div>
    </section>
  );
}

/**
 * A task opened with "+" and not told what to do yet: where to say it. `here`: the Conversation tab itself (the box is
 * right below), else the Overview.
 */
function BlankHint({ here }: { here?: boolean }) {
  return (
    <div className="blank-hint">
      <p><b>{here ? tr('在下方输入第一句话。', 'Type the first instruction below.') : tr('还没有目标。返回对话，输入第一句话。', 'No goal yet. Give the first instruction in the conversation.')}</b>{' '}
        {tr('这句话就是任务的目标，LazyWhale 会据此拟定标题和类型。在主会话中说也可以。', "It becomes this task's goal; LazyWhale names the task and picks its kind from it. The main chat works too.")}</p>
    </div>
  );
}

function Now({ d }: { d: TaskDetail }) {
  const t = d.task;
  return (
    <div className="pane">
      <Related id={t.id} />
      <section className="block">
        <h2 className="sub-h">{tr('目标', 'Goal')}{!t.blank && <AskWhale label={tr('目标', 'Goal')} text={t.goal} />}</h2>
        {t.blank ? <BlankHint /> : <GoalText text={t.goal} />}
      </section>
      {t.summary && <section className="block"><h2 className="sub-h">{tr('结论', 'Outcome')}<AskWhale label={tr('结论', 'Outcome')} text={t.summary} /></h2><Markdown text={t.summary} /></section>}
      <FollowLine d={d} />
      {d.chat.length > 0 && (
        <details className="block task-chat">
          <summary>{tr(`与 LazyWhale 的相关对话（${d.chat.length} 条）`, `What was said to LazyWhale about it (${d.chat.length})`)}</summary>
          <div className="lazywhale-history"><ChatLog entries={d.chat} task={t.id} /></div>
        </details>
      )}
      {t.harness && <p className="dim" title={tr('这个任务最近一次会话使用的 harness 版本：工作区提交、LazyWhale 提交、个人覆盖配置的 hash、模型、Claude Code 版本', 'The harness version of this task\'s latest session run: workspace commit, LazyWhale commit, hash of the personal overrides, model, Claude Code version')}>Harness {t.harness.id} · ws {t.harness.workspace} · lazywhale {t.harness.lazywhale} · ov {t.harness.override} · {t.harness.model}{t.harness.cli ? ` · cli ${t.harness.cli}` : ''}</p>}
      {t.next && <section className="block"><h2 className="sub-h">{tr('下一步', 'Next step')}<AskWhale label={tr('下一步', 'Next step')} text={`${t.next.owner === 'you' ? tr('你：', 'You: ') : 'Claude: '}${t.next.text}`} /></h2><p>{t.next.owner === 'you' ? <b className="you-ink">{tr('你：', 'You: ')}</b> : tr('Claude：', 'Claude: ')}{t.next.text}</p></section>}
    </div>
  );
}

function Actions({ d }: { d: TaskDetail }) {
  if (!d.actions.length) return <div className="pane"><p className="dim empty-note">{tr('这个任务还没有对外操作。', 'This task has no outgoing actions yet.')}</p></div>;
  return <div className="pane">{d.actions.map((a) => <ActionCard key={a.id} a={a} showTask={false} />)}</div>;
}

const EV_ICON: Record<string, string> = { progress: '●', evidence: '◆', note: '?', answer: '↩', state: '■', action: '▲', resource: '▣', you: '›' };

function Timeline({ d }: { d: TaskDetail }) {
  const now = useNow(30_000);
  return (
    <div className="pane">
      <ol className="timeline">
        {d.events.map((e) => (
          <li key={e.id} className={`ev ev-${e.kind}`}>
            <span className="ev-i" aria-hidden>{EV_ICON[e.kind] ?? '·'}</span>
            <div>
              <div><b>{taskWords(e.title ?? '')}</b> <span className="dim small">{fmtAgo(e.at, now)}{e.source ? ` · ${e.source}` : ''}</span></div>
              {e.url && <a className="linky small" href={safeHref(e.url)} target="_blank" rel="noopener noreferrer">{e.url}</a>}
              {e.text && (e.kind === 'evidence' ? <pre className="payload">{taskWords(e.text ?? '')}</pre> : <Markdown text={e.text} />)}
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

const RES_LABEL: Record<string, string> = byLang<Record<string, string>>(
  { worktree: 'git worktree', branch: '分支', 'tmux-window': 'tmux 窗口', claude: 'Claude 进程', process: '进程', dir: '目录', port: '端口', transcript: '对话记录' },
  { worktree: 'git worktree', branch: 'Branch', 'tmux-window': 'tmux window', claude: 'Claude process', process: 'Process', dir: 'Directory', port: 'Port', transcript: 'Transcript' },
);

const PLACE_LABEL: Record<string, string> = byLang<Record<string, string>>(
  { main: '主线', port: '其他发布线', review: '评审的 PR', scratch: '只读检出', other: '位置不规范' },
  { main: 'First line', port: 'Other release line', review: 'PR under review', scratch: 'Read-only look', other: 'Outside the layout' },
);

/** The code checkouts inside the task's folder, asked of git when the tab is open. */
function Checkouts({ d }: { d: TaskDetail }) {
  const q = useQuery({ queryKey: ['checkouts', d.task.id], queryFn: () => api.checkouts(d.task.id), enabled: !!d.task.workdir, staleTime: 15_000 });
  const rows = q.data ?? [];
  if (!d.task.workdir || (!q.isLoading && !rows.length)) return null;
  const rel = (p: string) => (p.startsWith(d.task.workdir + '/') ? p.slice(d.task.workdir!.length + 1) : home(p));
  return (
    <>
      <h3 className="small">{tr('代码检出', 'Code checkouts')}</h3>
      {q.isLoading ? <p className="dim small">{tr('读取中…', 'Reading…')}</p> : (
        <table className="tbl">
          <thead><tr><th>{tr('位置', 'Place')}</th><th>{tr('目录', 'Folder')}</th><th>{tr('分支', 'Branch')}</th><th>{tr('未保存', 'Not saved')}</th></tr></thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.path}>
                <td className={c.place === 'other' ? 'bad' : ''} title={c.place === 'other' ? tr('不在约定的位置（<repo>/、ports/<发布线>/<repo>/、review/…、scratch/wt/…）。任务清理时仍会检查并移除。', 'Not at one of the agreed places (<repo>/, ports/<line>/<repo>/, review/…, scratch/wt/…). Cleanup still checks and removes it.') : undefined}>{PLACE_LABEL[c.place] ?? c.place}</td>
                <td className="mono small">{rel(c.path)}{c.clone && <span className="dim" title={tr('这是一份完整的 clone，不是 worktree：占用空间较大，会随任务目录一起删除。', 'A whole clone, not a worktree: it takes more disk and goes with the task folder.')}> · clone</span>}</td>
                <td className="mono small">{c.branch ?? <span className="dim">{tr(`不在任何分支上（${c.head ?? '?'}）`, `detached (${c.head ?? '?'})`)}</span>}</td>
                <td className={c.dirty || c.unpushed ? 'bad' : 'dim'}>{[c.dirty ? tr(`${c.dirty} 个文件未提交`, `${c.dirty} file(s) not committed`) : '', c.unpushed ? tr(`${c.unpushed} 个提交未推送`, `${c.unpushed} commit(s) not pushed`) : ''].filter(Boolean).join(' · ') || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

function Resources({ d }: { d: TaskDetail }) {
  return (
    <div className="pane">
      <p className="dim small">{tr(`创建于 ${fmtTime(d.task.createdAt)}`, `Created ${fmtTime(d.task.createdAt)}`)}{d.task.workdir ? <> · <span className="mono">{home(d.task.workdir)}</span></> : null}</p>
      <p className="dim small">{d.task.pinned ? tr('已置顶：任务结束后这些内容都会保留，取消置顶后才会释放。', 'Pinned: all of this is kept after the task ends, and released only once you unpin it.') : tr('任务结束后，按此表逐项释放。对话会一直保存在这台电脑上。', 'When the task ends, everything in this table is released one by one. The conversation stays on this Mac for good.')}</p>
      {d.kept && <p className="small">{tr(`对话已保存在本机 · ${fmtSize(d.kept.bytes)} · 截至 ${fmtTime(d.kept.lastAt)}`, `Conversation saved on this Mac · ${fmtSize(d.kept.bytes)} · up to ${fmtTime(d.kept.lastAt)}`)}</p>}
      <table className="tbl">
        <thead><tr><th>{tr('类型', 'Type')}</th><th>{tr('内容', 'What')}</th><th>{tr('状态', 'Status')}</th></tr></thead>
        <tbody>
          {d.resources.map((r) => (
            <tr key={r.id}>
              <td>{RES_LABEL[r.kind] ?? r.kind}</td>
              <td className="mono small">{home(r.handle)}{r.note ? <span className="dim"> · {home(r.note)}</span> : null}</td>
              <td className={r.state === 'failed' ? 'bad' : r.state === 'held' ? '' : 'dim'}>
                {({ held: tr('占用中', 'In use'), released: tr('已释放', 'Released'), kept: tr('保留', 'Kept'), failed: tr('失败', 'Failed') } as const)[r.state]}
                {r.state === 'held' && r.releaseAfter ? tr(`（${fmtTime(r.releaseAfter)}删除）`, ` (deletes at ${fmtTime(r.releaseAfter)})`) : ''}
                {r.error ? ` · ${r.error}` : ''}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Checkouts d={d} />
    </div>
  );
}

/** `tools`: the slot at the right end of the header, where the terminal's mic goes. */
function Term({ d, tools }: { d: TaskDetail; tools: HTMLElement | null }) {
  const s = d.sessions.filter((x) => x.role === 'worker').at(-1);
  const term = useRef<TermApi | null>(null);
  const pane = useRef<HTMLDivElement>(null);
  // Speech goes in as a paste at the session's prompt; the user reads it there and presses Enter to send. While the
  // terminal is not connected the paste would be dropped, so the result stays in the panel.
  const voice = useVoice('terminal', `term:${d.task.id}`, pane, (text) => {
    const t = term.current;
    if (!t?.connected()) return false;
    t.paste(text);
    t.focus();
  });
  // The pane around the terminal takes the terminal's background, so a light scheme has no dark frame.
  const { theme } = useTermTheme();
  if (!s?.target) {
    // Opened with "+" a moment ago: the worktree is still being made.
    if (d.task.blank && ['running', 'ready'].includes(d.task.state)) return <div className="pane"><p className="dim empty-note"><span className="spin" aria-hidden>◐</span> {tr('正在启动会话（创建 worktree，通常不到一分钟）。完成后终端会显示在这里。', 'Starting the session (making the worktree, usually under a minute). The terminal shows up here when it is ready.')}</p></div>;
    return <div className="pane"><p className="dim empty-note">{tr('这个任务当前没有运行中的终端。', 'This task has no running terminal.')}</p></div>;
  }
  return (
    <div className="pane term-pane" ref={pane} style={{ background: theme.background, ['--term-line' as string]: theme.selectionBackground }}>
      {d.task.blank && <BlankHint here />}
      <XTerm target={s.target} label={d.task.id} onApi={(a) => { term.current = a; }}>
        <VoicePanel c={voice} overlay hint={tr('点击文字可以修改。插入后停在输入行，不会自动发送；确认后按 Enter 发给 Agent。', 'Click the text to correct a word. It lands on the input line and is not sent; read it, then press Enter to send it to the session.')} />
      </XTerm>
      {tools && createPortal(<VoiceButton c={voice} />, tools)}
    </div>
  );
}

export function TaskPage() {
  const { id } = useParams({ from: '/task/$id' });
  const { data: d, error } = useTask(id);
  const { data: snap } = useSnapshot();
  // The task's own two numbers, by the same rule as the LazyWhale page (shared/waiting.ts).
  const now = useNow(30_000);
  const hiddenIds = useUi((s) => s.hidden);
  const wait = waitCounts(snap?.queue ?? [], now, { task: id, hidden: hiddenIds });
  // Opens on the conversation (a cleaned-up task: on its overview); what waits for you is counted on its tab. Decided once
  // per task; switching tasks starts over.
  const [picked, setPicked] = useState<{ id: string; tab: Tab } | null>(null);
  const landed = useRef<{ id: string; tab: Tab } | null>(null);
  if (d && landed.current?.id !== id) landed.current = { id, tab: d.task.state === 'archived' ? 'now' : 'term' };
  const tab: Tab = picked?.id === id ? picked.tab : landed.current?.id === id ? landed.current.tab : 'term';
  const setTab = (t: Tab) => setPicked({ id, tab: t });
  // "跟 LazyWhale 说": the part goes along to the main chat, until it is sent or removed there.
  const nav = useNavigate();
  const ask = (q: Omit<Quote, 'task'>) => { askAbout({ task: id, ...q }); void nav({ to: '/' }); };
  // Right in the header: tools for the conversation (the terminal's mic).
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const agent = useAgent(d?.task.executor);
  // Claude's session shows as a chat or as its terminal; the choice holds for every task, in this browser.
  const [talkAs, setTalkAs] = useState<'chat' | 'term'>(() => { try { return localStorage.getItem('lazywhale.talkAs') === 'term' ? 'term' : 'chat'; } catch { return 'chat'; } });
  const showAs = (v: 'chat' | 'term') => { setTalkAs(v); setTab('term'); try { localStorage.setItem('lazywhale.talkAs', v); } catch { /* private window */ } };
  if (!d) return <main className="main"><p className="empty-note">{error ? errorText(error) : tr('加载中…', 'Loading…')}</p></main>;
  const chat = !!agent || talkAs === 'chat';
  const pendingActions = d.actions.filter((a) => a.state === 'pending').length;
  return (
    <>
      <main className="main task wide" aria-label={tr(`任务 ${id}`, `Task ${id}`)}>
        <Header d={d} right={<>
          <span className="tab-slot" ref={setTools} />
          {tab === 'term' && !agent && (
            <span className="seg" role="group" aria-label={tr('显示方式', 'Show as')}>
              <button type="button" aria-pressed={talkAs === 'chat'} onClick={() => showAs('chat')}>{tr('对话', 'Chat')}</button>
              <button type="button" aria-pressed={talkAs === 'term'} onClick={() => showAs('term')}>{tr('终端', 'Terminal')}</button>
            </span>
          )}
        </>} />
        <Paused d={d} />
        <div className="tabs">
          <div className="tab-list" role="tablist" aria-label={tr('这个任务', 'This task')}>
            {TABS.map(([k, label]) => (
              <button key={k} role="tab" type="button" aria-selected={tab === k} className={`tab ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>
                {label()}
                {k === 'actions' && pendingActions ? <span className="chip you">{pendingActions}</span> : null}
                {k === 'decide' && (wait.block ? <span className="chip you">{wait.block}</span> : wait.read ? <span className="chip" title={tr('未读通知', 'Unread notifications')}>{wait.read}</span> : null)}
              </button>
            ))}
          </div>
        </div>
        {/* The chat shows what waits for you itself; the terminal cannot. */}
        {tab === 'term' && !chat && wait.block > 0 && (
          <button type="button" className="task-wait" onClick={() => setTab('decide')}>
            <span>{tr(`${wait.block} 件事待处理`, `${wait.block} thing${wait.block === 1 ? '' : 's'} waiting for you`)}</span><span aria-hidden>{tr('前往处理 →', 'Open →')}</span>
          </button>
        )}
        {tab === 'decide' && <Decide d={d} />}
        <AskCtx.Provider value={ask}>{tab === 'now' && <Now d={d} />}</AskCtx.Provider>
        {tab === 'actions' && <Actions d={d} />}
        {tab === 'timeline' && <Timeline d={d} />}
        {tab === 'resources' && <Resources d={d} />}
        {tab === 'term' && (chat
          ? <SessionTalk key={id} onTerminal={agent ? undefined : () => showAs('term')} taskId={id} agent={agent ?? 'Claude'} asks={waitingHere(d, snap?.queue ?? [], hiddenIds, now)} session={d.sessions.filter((x) => x.role === 'worker').at(-1)} closed={d.task.state === 'archived'} top={d.task.blank ? <BlankHint here /> : null} />
          : <Term d={d} tools={tools} />)}
      </main>
    </>
  );
}

// The five views of a 等你 list (the LazyWhale page's tab and a task's tab share them): what waits for you (待决策),
// the part of it a session put up only because a LazyWhale follow-up woke it (跟进: a filter on the same cards),
// what you approved and the session is carrying out (处理中), what you put aside (稍后), and what was decided in the
// last day (最近完成). A card you approve moves to 处理中 and on to 最近完成 when it has run; one that was not run within
// its 30 minutes comes back to 待决策 as a "stuck" row, to retry or give up.
import { TaskLink } from './TaskLink';
import { useState } from 'react';
import { What } from './What';
import { isDeferred, type ActionItem, type QueueItem } from '@ws/shared';
export { isDeferred };
import { api, errorText } from '../api';
import { toast } from '../store';
import { fmtAgo, fmtTime, short } from '../lib/format';
import { byLang, tr } from '../lib/i18n';
import { safeHref } from '../lib/safeHref';
import { useAway } from '../lib/menus';

export type CallView = 'suggest' | 'active' | 'follow' | 'read' | 'processing' | 'deferred' | 'done';

export interface CallBuckets { active: QueueItem[]; follow: QueueItem[]; deferred: QueueItem[]; processing: ActionItem[]; stuck: ActionItem[]; done: ActionItem[] }

/** Sorts a list's cards into the views. `items`: the queue cards that need your call; `actions`: the actions of the same scope. */
export function callBuckets(items: QueueItem[], actions: ActionItem[], now: number): CallBuckets {
  const dayAgo = new Date(now - 864e5).toISOString();
  return {
    // What waits on you now, the same cards the number counts (shared/waiting.ts): also the ones a follow-up brought
    // (跟进 lists those alone). A card whose next move is someone else's is with the ones put aside.
    active: items.filter((q) => !isDeferred(q, now) && !q.waitingOn),
    follow: items.filter((q) => !isDeferred(q, now) && !q.waitingOn && !!q.followUp),
    deferred: items.filter((q) => isDeferred(q, now) || !!q.waitingOn),
    processing: actions.filter((a) => a.state === 'approved').sort((x, y) => (x.decidedAt ?? '').localeCompare(y.decidedAt ?? '')),
    stuck: actions.filter((a) => a.stuck),
    done: actions.filter((a) => a.state !== 'pending' && a.state !== 'approved' && !a.stuck && !!a.decidedAt && a.decidedAt > dayAgo && !a.restorable)
      .sort((x, y) => (y.executedAt ?? y.decidedAt ?? '').localeCompare(x.executedAt ?? x.decidedAt ?? '')),
  };
}

/** The filter next to the list's heading. Only 待决策 counts as waiting for you; the other numbers are quiet. */
export function CallFilter({ view, onView, b, read, suggest }: { view: CallView; onView: (v: CallView) => void; b: CallBuckets; read: number; suggest?: number }) {
  const opts: [CallView, string, number][] = [
    ['active', tr('待决策', 'Active'), b.active.length + b.stuck.length],
    // Things LazyWhale suggests (the LazyWhale page only): they wait for your Start, and block nothing.
    ...(suggest === undefined ? [] : [['suggest', tr('待办', 'TODO'), suggest] as [CallView, string, number]]),
    // What is only to read (results, messages LazyWhale has read) is a view of its own: one kind of card on the screen.
    ['read', tr('通知', 'Notifications'), read],
    ['follow', tr('跟进', 'Follow-ups'), b.follow.length],
    ['processing', tr('处理中', 'Processing'), b.processing.length],
    ['deferred', tr('稍后', 'Deferred'), b.deferred.length],
    ['done', tr('最近完成', 'Done'), b.done.length],
  ];
  return (
    <span className="seg callseg" role="group" aria-label={tr('按状态查看卡片', 'Cards by state')}>
      {opts.map(([k, label, n]) => (
        <button key={k} type="button" aria-pressed={view === k} className={k === 'active' && n ? 'you' : ''} onClick={() => onView(k)}>{label}<i className={n ? '' : 'zero'}>{n}</i></button>
      ))}
    </span>
  );
}

const TaskChip = ({ id }: { id: string | null | undefined }) => id ? <TaskLink id={id} /> : null;

const call = (p: Promise<unknown>, ok: string) => p.then(() => toast(ok), (e) => toast(tr(`操作失败：${errorText(e)}`, `Failed: ${errorText(e)}`), true));

/** 稍后: a small menu of when the card comes back. */
export function DeferButton({ id, suggestion = false }: { id: string; suggestion?: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useAway<HTMLSpanElement>(open, () => setOpen(false));
  const at = (h: number, addDays = 0) => { const d = new Date(); d.setDate(d.getDate() + addDays); d.setHours(h, 0, 0, 0); return d; };
  const now = new Date();
  const opts: [string, Date | null][] = [
    [tr('1 小时后', 'In 1 hour'), new Date(now.getTime() + 3600_000)],
    ...(now.getHours() < 15 ? [[tr('今天下午 4 点', 'This afternoon, 4 pm'), at(16)] as [string, Date]] : []),
    [tr('明天上午 9 点', 'Tomorrow, 9 am'), at(9, 1)],
    [tr('3 天后', 'In 3 days'), at(9, 3)],
    [tr('一周后', 'In a week'), at(9, 7)],
    [tr('不设时间', 'No set time'), null],
  ];
  const pick = (d: Date | null) => { setOpen(false); void call(api.defer(id, d ? d.toISOString() : null), suggestion ? tr('已收起，到时间会再提醒', 'Put aside; it is suggested again when due') : tr('已移到「稍后」，到时间会回到「待决策」', 'Put under Deferred; it comes back when due')); };
  return (
    <span className="defer" ref={box}>
      <button className="btn quiet" type="button" aria-expanded={open} title={suggestion ? tr('暂不决定：先收起这条建议，到你选的时间再提醒', 'Not deciding now: the suggestion is put away and comes back at the time you pick') : tr('暂时搁置：卡片移到「稍后」，不会通知 Agent，任务继续等你', 'Put it aside: the card moves to Deferred, the session is not told, and the task keeps waiting for you')} onClick={() => setOpen((v) => !v)}>{tr('稍后', 'Later')}</button>
      {open && <span className="defer-menu" role="menu">{opts.map(([label, d]) => <button key={label} type="button" role="menuitem" onClick={() => pick(d)}>{label}</button>)}</span>}
    </span>
  );
}

const DONE: Partial<Record<ActionItem['state'], [string, string]>> = byLang<Partial<Record<ActionItem['state'], [string, string]>>>(
  { executed: ['已发出', 'ok'], rejected: ['已拒绝', 'bad'], withdrawn: ['已撤回', 'off'], ignored: ['已忽略', 'off'], stale: ['已过时', 'off'], superseded: ['有新版本', 'off'], redirected: ['已改用其他做法', 'off'], refused: ['被硬性规则拒绝', 'bad'], expired: ['已过期', 'off'] },
  { executed: ['Sent', 'ok'], rejected: ['Rejected', 'bad'], withdrawn: ['Withdrawn', 'off'], ignored: ['Ignored', 'off'], stale: ['Out of date', 'off'], superseded: ['Newer version', 'off'], redirected: ['Changed approach', 'off'], refused: ['Refused by hard rule', 'bad'], expired: ['Expired', 'off'] },
);

function ActionLine({ a, showTask, children }: { a: ActionItem; showTask: boolean; children: React.ReactNode }) {
  return (
    <div className="callrow">
      <span className="mono dim small">{a.id}</span>
      {showTask && <TaskChip id={a.taskId} />}
      {a.what
        ? <span className="callrow-t"><What w={a.what} title={`${a.actionClass}\n${a.summary}`} /></span>
        : <><span className="chip off">{a.actionClass}</span>
          <span className="callrow-t" title={a.summary}>{a.targetUrl ? <a href={safeHref(a.targetUrl)} target="_blank" rel="noopener noreferrer" className="linky">{short(a.summary, 140)}</a> : short(a.summary, 140)}</span></>}
      <span className="grow" />
      {children}
    </div>
  );
}

/** You approved it; the session has not made the call yet. */
export const ProcessingRow = ({ a, now, showTask = true }: { a: ActionItem; now: number; showTask?: boolean }) => (
  <ActionLine a={a} showTask={showTask}>
    {a.waitsFor?.length
      ? <span className="callrow-s" title={tr('它会等这些卡片成功发出后再发送，在此之前一直显示为已批准', 'It is sent once these went out and worked; until then it stays approved')}>{tr(`已批准，等待 ${a.waitsFor.map((id) => id + (a.after?.find((x) => x.id === id)?.failed ? '（发送失败）' : '')).join('、')} 发出 · ${fmtAgo(a.decidedAt, now)}`, `Approved, waits for ${a.waitsFor.map((id) => id + (a.after?.find((x) => x.id === id)?.failed ? ' (failed)' : '')).join(', ')} · ${fmtAgo(a.decidedAt, now)}`)}</span>
      : <span className="callrow-s work"><span className="typing-dots" aria-hidden><i /><i /><i /></span>{tr(`已批准，执行中 · ${fmtAgo(a.decidedAt, now)}`, `Approved, running · ${fmtAgo(a.decidedAt, now)}`)}</span>}
  </ActionLine>
);

/** Above two or more stuck rows: give up on all of them in one click (the rows of one task, or of the whole list). */
export const StuckAll = ({ acts }: { acts: ActionItem[] }) => {
  if (acts.length < 2) return null;
  const go = () => {
    if (!confirm(tr(`放弃这 ${acts.length} 张已批准但未执行的卡片？放弃后它们不会再发出。`, `Give up on these ${acts.length} approvals that were not run? They will not be sent.`))) return;
    void call(api.dismissStuckAll(acts.map((a) => a.id)), tr(`已放弃 ${acts.length} 张`, `Gave up on ${acts.length}`));
  };
  return (
    <div className="callrow stuck-all">
      <span className="small dim">{tr(`${acts.length} 张已批准但未执行`, `${acts.length} approved and not run`)}</span>
      <span className="grow" />
      <button type="button" className="btn sm" onClick={go}>{tr(`全部放弃（${acts.length}）`, `Give up on all (${acts.length})`)}</button>
    </div>
  );
};

/**
 * Approved and not run within 30 minutes: back on the waiting list. A step the gate cannot see (a click in a browser)
 * may well have been done without LazyWhale hearing of it, so it is asked about, not run again.
 */
export const StuckRow = ({ a, showTask = true }: { a: ActionItem; showTask?: boolean }) => {
  const unseen = a.tool === 'unseen';
  return (
    <div className="callrow stuck">
      <span className="mono small">{a.id}</span>
      {showTask && <TaskChip id={a.taskId} />}
      <span className="callrow-t" title={unseen ? tr('这一步在浏览器中完成，审批系统无法观测，所以 LazyWhale 不知道是否已经完成。', 'This step is done in a browser, where the gate cannot see it, so LazyWhale does not know whether it was done.') : a.summary}>
        <b>{unseen ? tr('批准后未收到完成回报（可能已经完成）：', 'Approved, never reported done (it may be done): ') : tr('批准后 30 分钟仍未执行：', 'Approved but not run in 30 minutes: ')}</b>{short(a.summary, 110)}
      </span>
      <span className="grow" />
      {unseen
        ? <button type="button" className="btn sm you" title={tr('让 Agent 先核对是否已完成：已完成就回报，没完成就现在执行一次', 'Have the session check first: report it if it was done, do it once now only if it was not')} onClick={() => void call(api.retryAction(a.id), tr('已向 Agent 询问', 'The session is asked'))}>{tr('询问 Agent', 'Ask the session')}</button>
        : <button type="button" className="btn sm you" title={tr('再次批准，并通知 Agent 立即执行', 'Approve it again and tell the session to make the call now')} onClick={() => void call(api.retryAction(a.id), tr('已重新批准，并通知 Agent', 'Approved again; the session is told'))}>{tr('重试', 'Retry')}</button>}
      <button type="button" className="btn sm" onClick={() => void call(api.dismissAction(a.id), tr('已放弃', 'Given up'))}>{tr('放弃', 'Give up')}</button>
    </div>
  );
};

export const DoneRow = ({ a, now, showTask = true }: { a: ActionItem; now: number; showTask?: boolean }) => {
  const [label, tone] = DONE[a.state] ?? [a.state, 'off'];
  return (
    <ActionLine a={a} showTask={showTask}>
      <span className={`chip ${tone}`}>{label}</span>
      <span className="dim small callrow-w">{fmtAgo(a.executedAt ?? a.decidedAt, now)}</span>
    </ActionLine>
  );
};

/**
 * A card you put aside: one line, when it comes back, and 现在处理. Also a card LazyWhale put aside because the next move
 * is someone else's (`waitingOn`: a land card after you asked for the re-approval).
 */
export const DeferredRow = ({ q, showTask = true }: { q: QueueItem; showTask?: boolean }) => {
  return (
  <div className="callrow">
    {q.kind === 'action' && <span className="mono dim small">{String(q.meta?.actionId ?? '')}</span>}
    {showTask && <TaskChip id={q.task} />}
    <span className="callrow-t" title={q.title}>{short(q.title, 140)}</span>
    <span className="grow" />
    <span className="dim small callrow-w" title={q.waitingOn ? tr('正在等对方：对方批准、PR 有新提交，或到这个时间仍无进展时，卡片会回到「待决策」', 'The next move is theirs: the card returns to Active when they approve, a PR gets new commits, or at this time with no answer') : undefined}>{q.waitingOn ? tr(`等待 ${q.waitingOn} · 若无进展，${fmtTime(q.deferredUntil ?? '')} 重新提醒`, `Waiting for ${q.waitingOn} · back at ${fmtTime(q.deferredUntil ?? '')} if nothing happens`) : q.deferredUntil ? tr(`${fmtTime(q.deferredUntil)} 重新提醒`, `back at ${fmtTime(q.deferredUntil)}`) : tr('未设时间', 'no set time')}</span>
    <button type="button" className="btn sm" onClick={() => void call(api.undefer(q.id), q.kind === 'task' ? tr('已放回建议', 'Back with the suggestions') : tr('已回到「待决策」', 'Back under Active'))}>{q.kind === 'task' ? tr('现在查看', 'Look now') : tr('现在处理', 'Handle now')}</button>
  </div>
  );
};

/** The body of a view other than 待决策 (that one is the cards themselves, drawn by the page). */
export function CallList({ view, b, now, showTask = true }: { view: Exclude<CallView, 'suggest' | 'active' | 'follow' | 'read'>; b: CallBuckets; now: number; showTask?: boolean }) {
  if (view === 'processing') return b.processing.length ? <div className="callrows">{b.processing.map((a) => <ProcessingRow key={a.id} a={a} now={now} showTask={showTask} />)}</div>
    : <p className="dim small">{tr('没有正在执行的卡片。你批准的卡片会先出现在这里，执行完成后移到「最近完成」。', 'Nothing is being carried out. A card you approve comes here first, then moves to Done once it has run.')}</p>;
  if (view === 'deferred') return b.deferred.length ? <div className="callrows">{b.deferred.map((q) => <DeferredRow key={q.id} q={q} showTask={showTask} />)}</div>
    : <p className="dim small">{tr('没有稍后处理的卡片。在卡片上点「稍后」就会移到这里，到时间或有新消息时回到「待决策」。', 'Nothing is deferred. "Later" on a card puts it here; it returns to Active when due or when something new comes in for it.')}</p>;
  return b.done.length ? <div className="callrows">{b.done.map((a) => <DoneRow key={a.id} a={a} now={now} showTask={showTask} />)}</div>
    : <p className="dim small">{tr('过去 24 小时没有处理完成的卡片。', 'No card was settled in the last 24 hours.')}</p>;
}

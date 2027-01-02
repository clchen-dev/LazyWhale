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
import { tr, byLanguage } from '../lib/i18n';
import { confirmed } from '../lib/confirmed';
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
    ['active', tr('callViews.active'), b.active.length + b.stuck.length],
    // Things LazyWhale suggests (the LazyWhale page only): they wait for your Start, and block nothing.
    ...(suggest === undefined ? [] : [['suggest', tr('common.todo'), suggest] as [CallView, string, number]]),
    // What is only to read (results, messages LazyWhale has read) is a view of its own: one kind of card on the screen.
    ['read', tr('common.notifications'), read],
    ['follow', tr('callViews.followUps'), b.follow.length],
    ['processing', tr('callViews.processing'), b.processing.length],
    ['deferred', tr('callViews.deferred'), b.deferred.length],
    ['done', tr('callViews.done'), b.done.length],
  ];
  return (
    <span className="seg callseg" role="group" aria-label={tr('callViews.cardsByState')}>
      {opts.map(([k, label, n]) => (
        <button key={k} type="button" aria-pressed={view === k} className={k === 'active' && n ? 'you' : ''} onClick={() => onView(k)}>{label}<i className={n ? '' : 'zero'}>{n}</i></button>
      ))}
    </span>
  );
}

const TaskChip = ({ id }: { id: string | null | undefined }) => id ? <TaskLink id={id} /> : null;

const call = (p: Promise<unknown>, ok: string) => p.then(() => toast(ok), (e) => toast(tr('callViews.failed', { error: errorText(e) }), true));

/** 稍后: a small menu of when the card comes back. */
export function DeferButton({ id, suggestion = false }: { id: string; suggestion?: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useAway<HTMLSpanElement>(open, () => setOpen(false));
  const at = (h: number, addDays = 0) => { const d = new Date(); d.setDate(d.getDate() + addDays); d.setHours(h, 0, 0, 0); return d; };
  const now = new Date();
  const opts: [string, Date | null][] = [
    [tr('callViews.in1Hour'), new Date(now.getTime() + 3600_000)],
    ...(now.getHours() < 15 ? [[tr('callViews.thisAfternoon4Pm'), at(16)] as [string, Date]] : []),
    [tr('callViews.tomorrow9Am'), at(9, 1)],
    [tr('callViews.in3Days'), at(9, 3)],
    [tr('callViews.inAWeek'), at(9, 7)],
    [tr('callViews.noSetTime'), null],
  ];
  const pick = (d: Date | null) => { setOpen(false); void call(api.defer(id, d ? d.toISOString() : null), suggestion ? tr('callViews.putAsideItIs') : tr('callViews.putUnderDeferredIt')); };
  return (
    <span className="defer" ref={box}>
      <button className="btn quiet" type="button" aria-expanded={open} title={suggestion ? tr('callViews.notDecidingNowThe') : tr('callViews.putItAsideThe')} onClick={() => setOpen((v) => !v)}>{tr('callViews.later')}</button>
      {open && <span className="defer-menu" role="menu">{opts.map(([label, d]) => <button key={label} type="button" role="menuitem" onClick={() => pick(d)}>{label}</button>)}</span>}
    </span>
  );
}

const DONE: Partial<Record<ActionItem['state'], [string, string]>> = byLanguage<Partial<Record<ActionItem['state'], [string, string]>>>(() => ({
  executed: [tr('common.sent'), 'ok'],
  rejected: [tr('common.rejected'), 'bad'],
  withdrawn: [tr('common.withdrawn'), 'off'],
  ignored: [tr('common.ignored'), 'off'],
  stale: [tr('common.outOfDate'), 'off'],
  superseded: [tr('common.newerVersion'), 'off'],
  redirected: [tr('common.changedApproach'), 'off'],
  refused: [tr('common.refusedByHardRule'), 'bad'],
  expired: [tr('common.expired'), 'off'],
}));

function ActionLine({ a, showTask, children }: { a: ActionItem; showTask: boolean; children: React.ReactNode }) {
  return (
    <div className="callrow">
      <span className="mono dim small">{a.id}</span>
      {showTask && <TaskChip id={a.taskId} />}
      {a.what
        ? <span className="callrow-t"><What w={a.what} title={`${a.actionClass}\n${a.summary}`} /></span>
        : <><span className="chip off">{a.actionClass}</span>
          <span className="callrow-t" title={a.summary}>{a.targetUrl ? <a href={safeHref(a.targetUrl)} target="_blank" rel="noopener noreferrer" className="linky">{short(a.summary, 140)}</a> : short(a.summary, 140)}</span></>}
      {a.account && <span className="chip off" title={tr('cards.fromAccountHint')}>{tr('cards.fromAccount', { account: a.account })}</span>}
      <span className="grow" />
      {children}
    </div>
  );
}

const waitName = (a: ActionItem, id: string) => (a.after?.find((x) => x.id === id)?.failed ? tr('callViews.waitsForFailed', { id }) : id);
/** You approved it; the session has not made the call yet. */
export const ProcessingRow = ({ a, now, showTask = true }: { a: ActionItem; now: number; showTask?: boolean }) => (
  <ActionLine a={a} showTask={showTask}>
    {a.waitsFor?.length
      ? <span className="callrow-s" title={tr('callViews.itIsSentOnce')}>{tr('callViews.approvedWaitsFor', { waitsFor: a.waitsFor.map((id) => waitName(a, id)).join(tr('common.and')), decidedAt: fmtAgo(a.decidedAt, now) })}</span>
      : <span className="callrow-s work"><span className="typing-dots" aria-hidden><i /><i /><i /></span>{tr('callViews.approvedRunning', { decidedAt: fmtAgo(a.decidedAt, now) })}</span>}
  </ActionLine>
);

/** Above two or more stuck rows: give up on all of them in one click (the rows of one task, or of the whole list). */
export const StuckAll = ({ acts }: { acts: ActionItem[] }) => {
  if (acts.length < 2) return null;
  const go = async () => {
    if (!await confirmed(tr('callViews.giveUpOnThese', { n: acts.length }), { yes: tr('callViews.giveUp'), bad: true })) return;
    void call(api.dismissStuckAll(acts.map((a) => a.id)), tr('callViews.gaveUpOn', { n: acts.length }));
  };
  return (
    <div className="callrow stuck-all">
      <span className="small dim">{tr('callViews.approvedAndNotRun', { n: acts.length })}</span>
      <span className="grow" />
      <button type="button" className="btn sm" onClick={go}>{tr('callViews.giveUpOnAll', { n: acts.length })}</button>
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
      <span className="callrow-t" title={unseen ? tr('callViews.thisStepIsDone') : a.summary}>
        <b>{unseen ? tr('callViews.approvedNeverReportedDone') : tr('callViews.approvedButNotRun')}</b>{short(a.summary, 110)}
      </span>
      <span className="grow" />
      {unseen
        ? <button type="button" className="btn sm you" title={tr('callViews.haveTheSessionCheck')} onClick={() => void call(api.retryAction(a.id), tr('callViews.theSessionIsAsked'))}>{tr('callViews.askTheSession')}</button>
        : <button type="button" className="btn sm you" title={tr('callViews.approveItAgainAnd')} onClick={() => void call(api.retryAction(a.id), tr('callViews.approvedAgainTheSession'))}>{tr('common.retry')}</button>}
      <button type="button" className="btn sm" onClick={() => void call(api.dismissAction(a.id), tr('callViews.givenUp'))}>{tr('callViews.giveUp')}</button>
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
    <span className="dim small callrow-w" title={q.waitingOn ? tr('callViews.theNextMoveIs') : undefined}>{q.waitingOn ? tr('callViews.waitingForBackAt', { waitingOn: q.waitingOn, deferredUntil: fmtTime(q.deferredUntil ?? '') }) : q.deferredUntil ? tr('callViews.backAt', { deferredUntil: fmtTime(q.deferredUntil) }) : tr('callViews.noSetTime2')}</span>
    <button type="button" className="btn sm" onClick={() => void call(api.undefer(q.id), q.kind === 'task' ? tr('callViews.backWithTheSuggestions') : tr('callViews.backUnderActive'))}>{q.kind === 'task' ? tr('callViews.lookNow') : tr('callViews.handleNow')}</button>
  </div>
  );
};

/** The body of a view other than 待决策 (that one is the cards themselves, drawn by the page). */
export function CallList({ view, b, now, showTask = true }: { view: Exclude<CallView, 'suggest' | 'active' | 'follow' | 'read'>; b: CallBuckets; now: number; showTask?: boolean }) {
  if (view === 'processing') return b.processing.length ? <div className="callrows">{b.processing.map((a) => <ProcessingRow key={a.id} a={a} now={now} showTask={showTask} />)}</div>
    : <p className="dim small">{tr('callViews.nothingIsBeingCarried')}</p>;
  if (view === 'deferred') return b.deferred.length ? <div className="callrows">{b.deferred.map((q) => <DeferredRow key={q.id} q={q} showTask={showTask} />)}</div>
    : <p className="dim small">{tr('callViews.nothingIsDeferredLater')}</p>;
  return b.done.length ? <div className="callrows">{b.done.map((a) => <DoneRow key={a.id} a={a} now={now} showTask={showTask} />)}</div>
    : <p className="dim small">{tr('callViews.noCardWasSettled')}</p>;
}

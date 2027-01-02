// One task: what it is, what waits for you, its timeline, what it holds, its terminal, and its chat.
import { fmtSize } from '../components/Attach';
import { taskWords } from '../lib/taskWords';
import { CallFilter, CallList, StuckAll, StuckRow, callBuckets, type CallView } from '../components/CallViews';
import { createContext, lazy, Suspense, useContext, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { shortBranch, isDeferred, waitCounts, waitLevelOf, waitTypeOf, type PrInfo, type QueueItem, type TaskDetail } from '@ws/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, errorText } from '../api';
import { useExecutors, useNow, useSnapshot, useTask } from '../queries';
import { askAbout, toast, useUi } from '../store';
import { fmtAgo, fmtIn, fmtTime, home, STATE_LABEL } from '../lib/format';
import { tr, byLanguage } from '../lib/i18n';
import { confirmed } from '../lib/confirmed';
import { GoalText } from '../components/GoalText';
import { ActionCard, Entries, ApproveAllButton, chainOf, chainShown, FollowBox, inOrder, QueueCard, RecheckButton } from '../components/Cards';
import { ChatLog, SessionTalk, type Asks, type Quote } from '../components/Chat';
import { Markdown } from '../components/Markdown';
import type { TermApi } from '../components/XTerm';
import { PHONE } from '../lib/view';
import { VoiceButton, VoicePanel } from '../components/Voice';
import { useVoice } from '../lib/voice';
import { useTermTheme } from '../lib/termTheme';
import { AwakeButton, PinButton, StateDot, Tag } from '../components/Board';
import { TabRow } from '../components/TabRow';
import { copyText } from '../lib/clipboard';
import { safeHref } from '../lib/safeHref';
import { composing } from '../lib/composing';

/** The task's page is its conversation; what LazyWhale keeps about the task is beside it. All of them always show. */
const TABS = [['term', () => tr('task.conversation')], ['now', () => tr('task.overview')], ['decide', () => tr('common.waiting')], ['actions', () => tr('common.actions')], ['timeline', () => tr('task.timeline')], ['resources', () => tr('task.resources')]] as const;
type Tab = (typeof TABS)[number][0];

/** The terminal is the one large part: it loads with the first one shown, never on a phone's page. */
const XTerm = lazy(() => import('../components/XTerm').then((m) => ({ default: m.XTerm })));

/** The agent a task runs on, when it is not Claude: such a task has a conversation instead of a terminal. */
export function useAgent(executor: string | undefined): string | null {
  const other = !!executor && executor !== 'claude';
  const { data } = useExecutors(other);
  return other ? data?.find((e) => e.id === executor)?.title ?? executor : null;
}

/** "跟 LazyWhale 说" next to a part of the 概况 tab: opens the main chat with that part quoted and the box focused. */
export const AskCtx = createContext<(q: Omit<Quote, 'task'>) => void>(() => undefined);
function AskWhale({ label, text }: Omit<Quote, 'task'>) {
  const ask = useContext(AskCtx);
  return <button type="button" className="btn quiet sm ask-lazywhale" title={tr('task.takeThisPartTo')} onClick={() => ask({ label, text })}>{tr('task.askLazywhale')}</button>;
}

export const act = async (p: Promise<unknown>, done: string) => { try { await p; toast(done); } catch (e) { toast(errorText(e), true); } };

/** The task's tags; click to edit (space or comma separated). */
function Tags({ id, tags }: { id: string; tags: string[] }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(tags.join(' '));
  if (editing) {
    const save = () => { setEditing(false); void act(api.setTags(id, text.split(/[\s,，]+/)), tr('task.tagsUpdated')); };
    return (
      <input className="tag-edit" autoFocus value={text} aria-label={tr('task.tags')} placeholder="review code …"
        onChange={(e) => setText(e.target.value)} onBlur={save}
        onKeyDown={(e) => { if (e.key === 'Enter' && !composing(e.nativeEvent)) save(); if (e.key === 'Escape' && !composing(e.nativeEvent)) { setEditing(false); setText(tags.join(' ')); } }} />
    );
  }
  return (
    <button type="button" className="plainbtn tags" title={tr('task.editTagsTasksSharing')} onClick={() => { setText(tags.join(' ')); setEditing(true); }}>
      {tags.length ? tags.map((g) => <Tag key={g} name={g} />) : <span className="dim">{tr('task.tag')}</span>}
    </button>
  );
}

/** The title; click to edit. An empty box asks LazyWhale to write it again from the goal and what the session reported. */
function Title({ id, title, blank }: { id: string; title: string; blank?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(title);
  if (!editing) return <h1 className={`title-edit ${blank ? 'placeholder' : ''}`} title={blank ? tr('task.noTitleYetLazywhale') : tr('task.clickToEditThe')} onClick={() => { setText(blank ? '' : title); setEditing(true); }}>{title}</h1>;
  const done = () => { setEditing(false); if (text.trim() !== title) void act(api.setTitle(id, text.trim() || undefined), text.trim() ? tr('task.titleUpdated') : tr('task.lazywhaleRewroteTheTitle')); };
  return (
    <input className="title-input" autoFocus value={text} aria-label={tr('task.title')} placeholder={tr('task.leaveEmptyToHave')}
      onChange={(e) => setText(e.target.value)} onBlur={done}
      onKeyDown={(e) => { if (e.key === 'Enter' && !composing(e.nativeEvent)) done(); if (e.key === 'Escape' && !composing(e.nativeEvent)) setEditing(false); }} />
  );
}

function Header({ d, right }: { d: TaskDetail; right: React.ReactNode }) {
  const t = d.task;
  const now = useNow(10_000);
  const agent = useAgent(t.executor);
  const live = ['running', 'waiting', 'sleeping', 'ready'].includes(t.state);
  const handsOn = d.sessions.some((x) => x.role === 'worker' && x.handsOn);
  const drop = async () => {
    const kept = t.pinned ? tr('task.thisTaskIsPinned') : '';
    if (await confirmed(tr('task.dropItsSessionAnd', { kept, id: t.id }), { yes: tr('task.dropTask'), bad: true })) void act(api.dropTask(t.id), tr('task.dropped'));
  };
  return (
    <header className="task-h">
      <div className="task-h1">
        <button type="button" className="plainbtn dim small task-no" title={tr('task.clickToCopyThe')}
          onClick={async () => { const s = t.blank ? taskWords(t.id) : `${taskWords(t.id)} ${taskWords(t.title)}`; const ok = await copyText(s); toast(ok ? tr('task.copied', { s }) : tr('common.couldNotCopy'), !ok); }}>{taskWords(t.id)}</button>
        <Title id={t.id} title={t.title} blank={t.blank} />
        <span className="grow" />
        {t.resident && <AwakeButton t={t} label />}
        {t.pinned && <PinButton t={t} label />}
        {(t.state === 'ready' || t.state === 'proposed') && <button className="btn on sm" type="button" onClick={() => void act(api.startNow(t.id), tr('task.startingNow'))}>{tr('common.startNow')}</button>}
        {t.state === 'archived' && <button className="btn sm you" type="button" title={tr('task.theSameTaskGoes')} onClick={() => void act(api.reopenTask(t.id), tr('task.reopenedMakingItsWorktree'))}>{tr('task.reopen')}</button>}
        {live && !t.resident && <button className="btn sm" type="button" onClick={() => void act(api.doneTask(t.id), t.pinned ? tr('task.markedDonePinnedSo') : tr('task.markedDoneCleanupFollows'))}>{tr('common.done2')}</button>}
        {t.state === 'blocked' && !t.closedAt && <>
          <button className="btn on sm" type="button" onClick={() => void act(api.resolve(`teardown:${t.id}`, { optionId: 'retry' }), tr('task.startingNow'))}>{tr('common.tryAgain')}</button>
          <button className="btn sm" type="button" onClick={drop}>{tr('task.dropTask')}</button>
        </>}
        {t.state === 'blocked' && t.closedAt && <button className="btn bad sm" type="button" onClick={async () => { if (await confirmed(tr('task.discardUnsavedWorkAnd'), { yes: tr('task.discardAndCleanUp'), bad: true })) void act(api.teardown(t.id, true), tr('task.cleaningUp')); }}>{tr('task.discardAndCleanUp')}</button>}
        {(live || ['proposed', 'done', 'dropped'].includes(t.state)) && (
          <details className="more">
            <summary className="btn quiet sm" aria-label={tr('task.more')}>⋯</summary>
            <div className="more-menu">
              {(t.state === 'running' || t.state === 'waiting') && !t.resident && <button type="button" title={agent ? tr('task.putItToSleep', { agent }) : tr('task.putItToSleepNow')} onClick={() => void act(api.sleepTask(t.id), tr('task.asleep'))}>{tr('task.sleep')}</button>}
              {!t.resident && <AwakeButton t={t} label />}
              {!t.pinned && <PinButton t={t} label />}
              <button type="button" onClick={() => { toast(tr('task.lazywhaleIsRewritingThe')); void api.setTitle(t.id).then((r) => toast(r.title ? tr('task.newTitle', { title: r.title }) : tr('task.lazywhaleRewroteTheTitle')), (err) => toast(errorText(err), true)); }}>{tr('task.haveLazywhaleRewriteThe')}</button>
              {['proposed', 'ready', 'sleeping'].includes(t.state) && <button type="button" title={tr('task.itGetsTheNext')} onClick={() => void act(api.upNext(t.id, t.upNext ? 'remove' : 'add'), t.upNext ? tr('common.takenOutOfThe') : tr('task.linedUpNext'))}>{t.upNext ? tr('task.takeOutOfThe', { upNext: t.upNext }) : tr('task.lineUpNext')}</button>}
              {live && <button type="button" onClick={() => void act(api.setPriority(t.id, t.priority === 'now' ? 'today' : 'now'), t.priority === 'now' ? tr('task.noLongerUrgent') : tr('common.markedUrgent'))}>{t.priority === 'now' ? tr('task.clearUrgent') : tr('task.markUrgent')}</button>}
              {(t.state === 'done' || t.state === 'dropped') && <button type="button" onClick={() => void act(api.closeNow(t.id), t.pinned && t.state === 'done' ? tr('task.pinnedUnpinItFirst') : tr('task.cleaningUpNow'))}>{tr('task.cleanUpNow')}</button>}
              {(live || t.state === 'proposed') && <button type="button" className="bad" onClick={drop}>{tr('task.dropTask')}</button>}
            </div>
          </details>
        )}
      </div>
      <div className="task-h2 small dim">
        <span className="state" title={handsOn ? tr('task.youHaveThisTerminal') : undefined}><StateDot state={t.state} />{STATE_LABEL[t.state]}</span>
        {t.blank && <span className="chip you">{t.sessionIds.length ? tr('common.waitingForYourFirst') : tr('common.starting')}</span>}
        {t.priority === 'now' && <span className="pri">{tr('common.urgent')}</span>}
        <Tags id={t.id} tags={t.tags} />
        {t.sourceUrl && <a href={safeHref(t.sourceUrl)} target="_blank" rel="noopener noreferrer" className="linky">{t.refs[0] && t.refs[0] !== 'Slack' ? t.refs[0] : t.sourceUrl.replace(/^https?:\/\//, '').slice(0, 48)}</a>}
        {t.related?.map((r) => (
          <Link key={r.id} to="/task/$id" params={{ id: r.id }} className="chip link" title={tr('task.relatedTaskBothName', { state: STATE_LABEL[r.state], title: r.title, why: r.why ? r.why : '', hasWhy: !!r.why })}>↔ {tr('task.related')} {taskWords(r.id)}</Link>
        ))}
        {t.queuedBy && <span className="you-ink">{tr('task.queuedTasksAlreadyRunning', { limit: t.queuedBy.tag || !t.queuedBy.tag || t.queuedBy.tag || !t.queuedBy.tag ? t.queuedBy.limit : '', tag: t.queuedBy.tag ? t.queuedBy.tag : '', hasTag: !!t.queuedBy.tag })}</span>}
        {t.teardownAt && <span className="you-ink">{tr('task.resourcesCleanedUpSay', { teardownAt: fmtIn(t.teardownAt, now) })}</span>}
        <span className="task-tools">{right}</span>
      </div>
    </header>
  );
}

/** The Claude accounts are nearly used up: the task is paused, and you may have it go on (server core/accountRoute.ts). */
export function Paused({ d }: { d: TaskDetail }) {
  const qc = useQueryClient();
  const a = useQuery({ queryKey: ['accounts'], queryFn: api.accounts, staleTime: 30_000 }).data;
  const t = d.task;
  if (a?.choice?.kind !== 'pause' || t.executor !== 'claude' || t.resident || !['ready', 'running', 'waiting', 'sleeping'].includes(t.state)) return null;
  const at = a.choice.until ? fmtTime(a.choice.until) : null;
  const p = a.choice.picked;
  if (p && !p.primary) return (
    <div className="acct-paused">
      <span>{p.signedIn ? tr('task.pausedTheClaudeAccount', { email: p.email, at, hasAt: !!at })
        : tr('task.pausedTheClaudeAccountYou', { email: p.email })}</span>
      <Link to="/settings/$section" params={{ section: 'accounts' }} className="btn sm">{tr('task.manageAccounts')}</Link>
    </div>
  );
  if (a.goOn.includes(t.id)) return <p className="acct-paused small">{tr('task.thisTaskIsUsing')}</p>;
  const go = async () => {
    if (!await confirmed(tr('task.goingOnUsesThe'), { yes: tr('task.continueAnyway') })) return;
    try { qc.setQueryData(['accounts'], await api.accountsDo('continue', { task: t.id })); toast(tr('task.goingOn')); } catch (e) { toast(errorText(e), true); }
  };
  return (
    <div className="acct-paused">
      <span>{tr('task.pausedYesOtherNearly', { hasP: !!p, at, hasAt: !!at })}</span>
      {p && <Link to="/settings/$section" params={{ section: 'accounts' }} className="btn sm">{tr('task.manageAccounts')}</Link>}
      <button type="button" className="btn sm" onClick={() => void go()}>{tr('task.continueAnyway')}</button>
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
        {view !== 'read' && <span className="dim small">{cards ? tr('task.followUpCardS', { n: items.length }) : items.length ? tr('task.toDecideOrAnswer', { n: items.length }) : tr('task.nothingInThisTask')}</span>}
        <span className="grow" />
        {(view === 'active' || cards) && ids.length > 1 && <RecheckButton ids={ids} label={tr('task.haveTheSessionRecheck', { n: ids.length })} />}
        {view === 'active' && chain && !chainShown(items, actions, chain) && <ApproveAllButton acts={chain} small={false} />}
      </div>
      {view !== 'suggest' && view !== 'active' && view !== 'follow' && view !== 'read' && <CallList view={view} b={calls} now={now} showTask={false} />}
      {view === 'active' && <StuckAll acts={calls.stuck} />}
      {view === 'active' && calls.stuck.map((x) => <StuckRow key={x.id} a={x} showTask={false} />)}
      {(view === 'active' || cards) && <Entries items={inOrder(items, actions)} actions={actions} showTask={false} />}
      {view === 'read' && results.length === 0 && <p className="dim small">{tr('task.noNotificationsInThis')}</p>}
      {view === 'read' && results.length > 0 && <><h2 className="sub-h">{tr('common.resultsReadingIsEnough')} <span className="dim">{results.length}</span></h2>{results.map((q) => <QueueCard key={q.id} item={q} showTask={false} />)}</>}
    </div>
  );
}

/**
 * What waits for you in this task, as the cards of the 待处理 page, for the end of its conversation. Answered in one place
 * is answered in both. `n` counts what the task stands still over; results are not here: the conversation has them.
 */
export function waitingHere(d: TaskDetail, queue: QueueItem[], hidden: ReadonlySet<string>, now: number): Asks {
  const items = callBuckets(queue.filter((q) => q.task === d.task.id && !hidden.has(q.id) && waitLevelOf(q) === 'block'), d.actions, now).active;
  const actions = new Map(d.actions.map((a) => [a.id, a]));
  return { n: items.length, key: items.map((q) => q.id).join(), cards: <Entries items={inOrder(items, actions)} actions={actions} showTask={false} /> };
}

const PR_STATE: Record<PrInfo['state'], [string, string]> = byLanguage<Record<PrInfo['state'], [string, string]>>(() => ({
  OPEN: [tr('task.open'), 'work'],
  DRAFT: [tr('common.draft'), 'off'],
  MERGED: [tr('common.merged'), 'ok'],
  CLOSED: [tr('common.closed'), 'off'],
}));
const DECISION: Record<string, [string, string]> = byLanguage<Record<string, [string, string]>>(() => ({
  APPROVED: [tr('common.approved'), 'ok'],
  CHANGES_REQUESTED: [tr('task.changesRequested'), 'bad'],
  REVIEW_REQUIRED: [tr('task.awaitingReview'), 'you'],
}));
const MINE: Record<string, string> = byLanguage<Record<string, string>>(() => ({
  APPROVED: tr('task.youApproved'),
  CHANGES_REQUESTED: tr('task.youRequestedChanges'),
  COMMENTED: tr('task.youCommented'),
  DISMISSED: tr('task.yourReviewWasDismissed'),
}));
const TICKET_TONE: Record<string, string> = { new: 'off', indeterminate: 'work', done: 'ok' };

/** The tickets and PRs this task is about, read live from Jira and GitHub. */
function Related({ id }: { id: string }) {
  const now = useNow(30_000);
  const [fresh, setFresh] = useState(0);
  // Read again every 2 minutes while shown (the server keeps a read as long), so a merge or a new PR shows up.
  const { data, isFetching, error } = useQuery({ queryKey: ['links', id, fresh], queryFn: () => api.links(id, fresh > 0), staleTime: 2 * 60_000, refetchInterval: 2 * 60_000 });
  const refresh = <button type="button" className="linky plainbtn small" disabled={isFetching} onClick={() => setFresh((n) => n + 1)}>{isFetching ? tr('common.loading2') : tr('common.refresh')}</button>;
  if (!data) return <section className="block"><p className="dim small">{error ? tr('task.couldNotReadJira', { error: errorText(error) }) : tr('task.readingRelatedTicketsAnd')}</p></section>;
  if (!data.tickets.length && !data.prs.length) return null;
  return (
    <>
      {data.tickets.length > 0 && (
        <section className="block">
          <h2 className="sub-h">{tr('task.relatedTickets')} <span className="dim">{data.tickets.length}</span> <span className="dim small">· {tr('task.read', { at: fmtAgo(data.at, now) })}</span> {refresh}</h2>
          <table className="tbl links">
            <thead><tr><th>ticket</th><th>{tr('task.title')}</th><th>{tr('common.status')}</th><th>{tr('task.priority')}</th><th>{tr('task.assignee')}</th><th /></tr></thead>
            <tbody>
              {data.tickets.map((t) => (
                <tr key={t.key}>
                  <td className="mono"><a className="linky" href={safeHref(t.url)} target="_blank" rel="noopener noreferrer">{t.key}</a></td>
                  <td className="lk-title"><a className="plainlink" href={safeHref(t.url)} target="_blank" rel="noopener noreferrer">{taskWords(t.title ?? '')}</a>{t.type ? <span className="dim small"> · {t.type}</span> : null}</td>
                  <td><span className={`chip ${TICKET_TONE[t.statusCategory ?? ''] ?? 'off'}`}>{t.status}</span></td>
                  <td className={t.priority ? undefined : 'lk-none'}>{t.priority ?? '—'}</td>
                  <td>{t.assignee ?? <span className="dim">{tr('task.unassigned')}</span>}</td>
                  <td><AskWhale label={`${t.key} ${t.title}`} text={`${t.url}\n${tr('common.status')}: ${t.status} · ${tr('task.priority')}: ${t.priority ?? '—'} · ${tr('task.assignee')}: ${t.assignee ?? '—'}`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {data.prs.length > 0 && (
        <section className="block">
          <h2 className="sub-h">{tr('task.relatedPrs')} <span className="dim">{data.prs.length}</span> <span className="dim small">· {tr('task.read', { at: fmtAgo(data.at, now) })}</span> {refresh}</h2>
          <table className="tbl links">
            <thead><tr><th>repo</th><th>{tr('task.branch')}</th><th>PR</th><th>{tr('task.title')}</th><th>{tr('common.status')}</th><th>review</th><th>{tr('task.author')}</th><th /></tr></thead>
            <tbody>
              {data.prs.map((p) => {
                const [sl, st] = PR_STATE[p.state];
                const dec = p.reviewDecision ? DECISION[p.reviewDecision] : undefined;
                return (
                  <tr key={`${p.repo}#${p.n}`}>
                    <td className="mono small">{p.repo.split('/')[1]}</td>
                    <td><span className="chip off mono" title={p.base}>{shortBranch(p.base)}</span></td>
                    <td className="mono"><a className="linky" href={safeHref(p.url)} target="_blank" rel="noopener noreferrer">#{p.n}</a></td>
                    <td className="lk-title"><a className="plainlink" href={safeHref(p.url)} target="_blank" rel="noopener noreferrer">{p.title}</a> <span className="dim small mono">+{p.additions}/−{p.deletions}</span></td>
                    <td><span className={`chip ${st}`}>{sl}</span></td>
                    <td className={dec || p.myReview ? undefined : 'lk-none'}>{dec ? <span className={`chip ${dec[1]}`}>{dec[0]}</span> : !p.myReview && <span className="dim">—</span>}{p.myReview && <div className="dim small">{MINE[p.myReview] ?? p.myReview}</div>}</td>
                    <td className="small">{p.author}</td>
                    <td><AskWhale label={`${p.repo.split('/')[1]}#${p.n} ${p.title}`} text={`${p.url}\n${tr('task.branch')}: ${p.base} · ${sl}${dec ? ` · ${dec[0]}` : ''}${p.myReview ? ` · ${MINE[p.myReview] ?? p.myReview}` : ''} · ${tr('task.author')}: ${p.author}`} /></td>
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
  const when = !f.on ? tr('task.youFollowThisYourself')
    : t.state === 'running' ? tr('task.theSessionIsOn')
    : t.state === 'waiting' ? tr('task.somethingWaitsOnYou')
    : f.at ? tr('task.lazywhaleFollowsUpNext', { at: fmtTime(f.at), n: f.n ? f.n : '', hasN: !!f.n })
    : tr('task.noFollowUpTime');
  return (
    <section className="block">
      <h2 className="sub-h">{tr('task.followUp')}</h2>
      <p>{when}{f.on && f.waitingOn ? <><br /><span className="dim">{tr('task.waitingFor')}{f.waitingOn}</span></> : null}
        {!f.keep && <><br /><span className="dim">{tr('task.followUpIsNot')}</span></>}</p>
      <div className="btns">
        <FollowBox task={t.id} />
        {f.on && t.state === 'sleeping' && <button className="btn sm" type="button" onClick={() => void act(api.follow(t.id, { now: true }), tr('task.wokeTheSessionTo'))}>{tr('task.followUpNow')}</button>}
        {f.on && t.state === 'sleeping' && [4, 24, 72].map((h) => <button key={h} className="btn sm quiet" type="button" onClick={() => void act(api.follow(t.id, { inHours: h }), tr('task.updated'))}>{h < 24 ? tr('task.inH', { hours: h }) : tr('task.inD', { days: h / 24 })}</button>)}
        {f.on ? <button className="btn sm quiet" type="button" title={tr('task.theTaskStaysLazywhale')} onClick={() => void act(api.follow(t.id, { on: false }), tr('task.lazywhaleStopsChasingThis'))}>{tr('task.youFollowItYourself')}</button>
          : <button className="btn sm" type="button" onClick={() => void act(api.follow(t.id, { on: true }), tr('task.lazywhaleFollowsItAgain'))}>{tr('task.letLazywhaleFollowIt')}</button>}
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
      <p><b>{here ? tr('task.typeTheFirstInstruction') : tr('task.noGoalYetGive')}</b>{' '}
        {tr('task.itBecomesThisTasks')}</p>
    </div>
  );
}

const PAGES_SHOWN = 3;
/** The web pages it made: files on this computer, so LazyWhale opens them (a browser follows no link to a file from a page). */
function Pages({ d }: { d: TaskDetail }) {
  const now = useNow();
  const [all, setAll] = useState(false);
  if (!d.pages.length) return null;
  // The newest few: a task can make dozens, and the next step below must stay in sight. One more is shown rather than hidden behind a button.
  const few = d.pages.length > PAGES_SHOWN + 1;
  const open = (path: string) => api.openPage(d.task.id, path).then(() => { if (PHONE) toast(tr('phoneView.openedOnYourMac')); }).catch((e) => toast(errorText(e), true));
  return (
    <section className="block">
      <h2 className="sub-h">{tr('task.pages')}{PHONE && <span className="dim small"> {tr('phoneView.pagesOpenOnYour')}</span>}</h2>
      <ul className="task-pages">
        {(few && !all ? d.pages.slice(0, PAGES_SHOWN) : d.pages).map((p) => (
          <li key={p.path}>
            <button type="button" className="plainbtn" title={home(p.path)} onClick={() => void open(p.path)}>
              <PageIcon /><span className="tp-name">{p.title}</span><span className="dim small">{fmtAgo(p.at, now)}</span>
            </button>
          </li>
        ))}
      </ul>
      {few && <button type="button" className="btn sm quiet" aria-expanded={all} onClick={() => setAll(!all)}>{all ? tr('cards.showLess') : tr('planCard.showAll', { n: d.pages.length })}</button>}
    </section>
  );
}
const PageIcon = () => (
  <svg width="1rem" height="1rem" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2" /><path d="M1.75 5.9h12.5M4 4.35h.01M5.9 4.35h.01" strokeLinecap="round" /></svg>
);

export function Now({ d }: { d: TaskDetail }) {
  const t = d.task;
  return (
    <div className="pane">
      <Related id={t.id} />
      <section className="block">
        <h2 className="sub-h">{tr('task.goal')}{!t.blank && <AskWhale label={tr('task.goal')} text={t.goal} />}</h2>
        {t.blank ? <BlankHint /> : <GoalText text={t.goal} />}
      </section>
      {t.summary && <section className="block"><h2 className="sub-h">{tr('task.outcome')}<AskWhale label={tr('task.outcome')} text={t.summary} /></h2><Markdown text={t.summary} /></section>}
      <Pages d={d} />
      <FollowLine d={d} />
      {d.chat.length > 0 && (
        <details className="block task-chat">
          <summary>{tr('task.whatWasSaidTo', { n: d.chat.length })}</summary>
          <div className="lazywhale-history"><ChatLog entries={d.chat} task={t.id} /></div>
        </details>
      )}
      {t.harness && <p className="dim" title={tr('task.theHarnessVersionOf')}>Harness {t.harness.id} · ws {t.harness.workspace} · lazywhale {t.harness.lazywhale} · ov {t.harness.override} · {t.harness.model}{t.harness.cli ? ` · cli ${t.harness.cli}` : ''}</p>}
      {t.next && <section className="block"><h2 className="sub-h">{tr('task.nextStep')}<AskWhale label={tr('task.nextStep')} text={`${t.next.owner === 'you' ? tr('task.you') : 'Claude: '}${t.next.text}`} /></h2><p>{t.next.owner === 'you' ? <b className="you-ink">{tr('task.you')}</b> : tr('task.claude')}{t.next.text}</p></section>}
    </div>
  );
}

function Actions({ d }: { d: TaskDetail }) {
  if (!d.actions.length) return <div className="pane"><p className="dim empty-note">{tr('task.thisTaskHasNo')}</p></div>;
  return <div className="pane">{d.actions.map((a) => <ActionCard key={a.id} a={a} showTask={false} />)}</div>;
}

const EV_ICON: Record<string, string> = { progress: '●', evidence: '◆', note: '?', answer: '↩', state: '■', action: '▲', resource: '▣', you: '›' };

export function Timeline({ d }: { d: TaskDetail }) {
  const now = useNow(30_000);
  return (
    <div className="pane">
      {!d.events.length && <p className="empty-note">{tr('common.nothingYet')}</p>}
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

const RES_LABEL: Record<string, string> = byLanguage<Record<string, string>>(() => ({
  worktree: 'git worktree',
  branch: tr('task.branch'),
  'tmux-window': tr('common.tmuxWindow'),
  claude: tr('common.claudeProcess'),
  process: tr('common.process'),
  dir: tr('task.directory'),
  port: tr('task.port'),
  transcript: tr('task.transcript'),
}));

const PLACE_LABEL: Record<string, string> = byLanguage<Record<string, string>>(() => ({
  main: tr('task.firstLine'),
  port: tr('task.otherReleaseLine'),
  review: tr('task.prUnderReview'),
  scratch: tr('task.readOnlyLook'),
  other: tr('task.outsideTheLayout'),
}));

/** The code checkouts inside the task's folder, asked of git when the tab is open. */
function Checkouts({ d }: { d: TaskDetail }) {
  const q = useQuery({ queryKey: ['checkouts', d.task.id], queryFn: () => api.checkouts(d.task.id), enabled: !!d.task.workdir, staleTime: 15_000 });
  const rows = q.data ?? [];
  if (!d.task.workdir || (!q.isLoading && !rows.length)) return null;
  const rel = (p: string) => (p.startsWith(d.task.workdir + '/') ? p.slice(d.task.workdir!.length + 1) : home(p));
  return (
    <>
      <h3 className="small">{tr('task.codeCheckouts')}</h3>
      {q.isLoading ? <p className="dim small">{tr('task.reading2')}</p> : (
        <table className="tbl">
          <thead><tr><th>{tr('task.place')}</th><th>{tr('task.folder')}</th><th>{tr('task.branch')}</th><th>{tr('task.notSaved')}</th></tr></thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.path}>
                <td className={c.place === 'other' ? 'bad' : ''} title={c.place === 'other' ? tr('task.notAtOneOf') : undefined}>{PLACE_LABEL[c.place] ?? c.place}</td>
                <td className="mono small">{rel(c.path)}{c.clone && <span className="dim" title={tr('task.aWholeCloneNot')}> · clone</span>}</td>
                <td className="mono small">{c.branch ?? <span className="dim">{tr('task.detachedOther', { head: c.head, hasHead: c.head != null })}</span>}</td>
                <td className={c.dirty || c.unpushed ? 'bad' : 'dim'}>{[c.dirty ? tr('task.fileSNotCommitted', { dirty: c.dirty }) : '', c.unpushed ? tr('task.commitSNotPushed', { unpushed: c.unpushed }) : ''].filter(Boolean).join(' · ') || '—'}</td>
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
      <p className="dim small">{tr('task.created', { createdAt: fmtTime(d.task.createdAt) })}{d.task.workdir ? <> · <span className="mono">{home(d.task.workdir)}</span></> : null}</p>
      <p className="dim small">{d.task.pinned ? tr('task.pinnedAllOfThis') : tr('task.whenTheTaskEnds')}</p>
      {d.kept && <p className="small">{tr('task.conversationSavedOnThis', { bytes: fmtSize(d.kept.bytes), lastAt: fmtTime(d.kept.lastAt) })}</p>}
      <table className="tbl">
        <thead><tr><th>{tr('common.type')}</th><th>{tr('task.what')}</th><th>{tr('common.status')}</th></tr></thead>
        <tbody>
          {d.resources.map((r) => (
            <tr key={r.id}>
              <td>{RES_LABEL[r.kind] ?? r.kind}</td>
              <td className="mono small">{home(r.handle)}{r.note ? <span className="dim"> · {home(r.note)}</span> : null}</td>
              <td className={r.state === 'failed' ? 'bad' : r.state === 'held' ? '' : 'dim'}>
                {({ held: tr('task.inUse'), released: tr('task.released'), kept: tr('task.kept'), failed: tr('common.failed') } as const)[r.state]}
                {r.state === 'held' && r.releaseAfter ? tr('task.deletesAt', { releaseAfter: fmtTime(r.releaseAfter) }) : ''}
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
    if (d.task.blank && ['running', 'ready'].includes(d.task.state)) return <div className="pane"><p className="dim empty-note"><span className="spin" aria-hidden>◐</span> {tr('task.startingTheSessionMaking')}</p></div>;
    return <div className="pane"><p className="dim empty-note">{tr('task.thisTaskHasNoRunning')}</p></div>;
  }
  return (
    <div className="pane term-pane" ref={pane} style={{ background: theme.background, ['--term-line' as string]: theme.selectionBackground }}>
      {d.task.blank && <BlankHint here />}
      <Suspense fallback={null}><XTerm target={s.target} label={d.task.id} onApi={(a) => { term.current = a; }}>
        <VoicePanel c={voice} overlay hint={tr('task.clickTheTextTo')} />
      </XTerm></Suspense>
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
  if (!d) return <main className="main"><p className="empty-note">{error ? errorText(error) : tr('common.loading')}</p></main>;
  const chat = !!agent || talkAs === 'chat';
  const pendingActions = d.actions.filter((a) => a.state === 'pending').length;
  return (
    <>
      <main className="main task wide" aria-label={tr('task.task', { id })}>
        <Header d={d} right={<>
          <span className="tab-slot" ref={setTools} />
          {tab === 'term' && !agent && (
            <span className="seg" role="group" aria-label={tr('task.showAs')}>
              <button type="button" aria-pressed={talkAs === 'chat'} onClick={() => showAs('chat')}>{tr('task.chat')}</button>
              <button type="button" aria-pressed={talkAs === 'term'} onClick={() => showAs('term')}>{tr('common.terminal')}</button>
            </span>
          )}
        </>} />
        <Paused d={d} />
        <div className="tabs">
          <TabRow label={tr('task.thisTask')} on={tab} pick={(k) => setTab(k as Tab)} items={TABS.map(([key, label]) => ({
            key, label: label(),
            mark: key === 'actions' && pendingActions ? <span className="chip you">{pendingActions}</span>
              : key !== 'decide' ? null : wait.block ? <span className="chip you">{wait.block}</span> : wait.read ? <span className="chip" title={tr('task.unreadNotifications')}>{wait.read}</span> : null,
          }))} />
        </div>
        {/* The chat shows what waits for you itself; the terminal cannot. */}
        {tab === 'term' && !chat && wait.block > 0 && (
          <button type="button" className="task-wait" onClick={() => setTab('decide')}>
            <span>{tr('task.thingOneOtherWaiting', { block: wait.block })}</span><span aria-hidden>{tr('task.open2')}</span>
          </button>
        )}
        {tab === 'decide' && <Decide d={d} />}
        <AskCtx.Provider value={ask}>{tab === 'now' && <Now d={d} />}</AskCtx.Provider>
        {tab === 'actions' && <Actions d={d} />}
        {tab === 'timeline' && <Timeline d={d} />}
        {tab === 'resources' && <Resources d={d} />}
        {tab === 'term' && (chat
          ? <SessionTalk executor={d.task.executor} key={id} onTerminal={agent ? undefined : () => showAs('term')} taskId={id} agent={agent ?? 'Claude'} asks={waitingHere(d, snap?.queue ?? [], hiddenIds, now)} session={d.sessions.filter((x) => x.role === 'worker').at(-1)} closed={d.task.state === 'archived'} top={d.task.blank ? <BlankHint here /> : null} />
          : <Term d={d} tools={tools} />)}
      </main>
    </>
  );
}

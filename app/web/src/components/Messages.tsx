import { TaskLink } from './TaskLink';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { messageToRead, type Conversation, type Signal, type SignalBucket, type SignalSource, type WatchHealth, type WatchItem } from '@ws/shared';
import { api, errorText } from '../api';
import { focusCall, toast, useUi } from '../store';
import { useNow } from '../queries';
import { fmtAgo } from '../lib/format';
import { taskWords } from '../lib/taskWords';
import { AppState, CheckNow, isBlocked, isUnset, useWatching, watchState } from './Watching';
import { tr } from '../lib/i18n';
import { Markdown } from './Markdown';
import { SIG_KIND, slackText, useSourceName } from './Cards';
import { safeHref } from '../lib/safeHref';

/*
 * The inbox: every message LazyWhale's watchers found in the last 3 days and where each went, one line per conversation
 * (a Slack thread or DM, an email thread, a ticket, a PR, a page) that opens to what was written. Nothing is settled
 * here: a message that is yours has its card on the Waiting page, and its line links to it. Beside it the same apps as
 * Settings → Message watcher, in the same order and groups and with the same states (Watching.tsx); picking one shows
 * only its messages. The watched Slack channels (settings signals.slackChannels) are one of them: everything said in
 * them in the last day, by category.
 */

/** How a message under Done was closed, when it is one Done still lists. */
const CLOSED: Record<NonNullable<Signal['closed']>, () => string> = {
  seen: () => tr('messages.youSawIt'), handed: () => tr('messages.youHandedItTo'), ignored: () => tr('messages.lazywhaleJudgedNothingNeeded'),
};
const RANK: Record<SignalBucket, number> = { you: 0, check: 1, fyi: 2, lazywhale: 3, done: 4 };

/** The list's views, by where a message went: to you (its card is on the Waiting page), to a task, put away. */
type MsgView = 'all' | 'open' | 'lazywhale' | 'done';
const inView = (v: MsgView, b: SignalBucket) => v === 'all' || v === (b === 'lazywhale' || b === 'done' ? b : 'open');

interface Group { key: string; signals: Signal[]; bucket: SignalBucket; priority: number; at: string; conv: Conversation | null }

/** Signals grouped by conversation; a conversation sits in the neediest bucket of its messages. */
export function groupMessages(signals: Signal[], conversations: Record<string, Conversation>): Group[] {
  const by = new Map<string, Signal[]>();
  for (const s of signals) by.set(s.conversation, [...(by.get(s.conversation) ?? []), s]);
  return [...by].map(([key, list]) => {
    const sorted = [...list].sort((a, b) => b.at.localeCompare(a.at));
    const bucket = sorted.reduce<SignalBucket>((b, s) => (RANK[s.bucket] < RANK[b] ? s.bucket : b), 'done');
    const open = sorted.filter((s) => s.bucket !== 'done');
    return { key, signals: sorted, bucket, priority: Math.max(...(open.length ? open : sorted).map((s) => s.priority)), at: sorted[0]!.at, conv: conversations[key] ?? null };
  }).sort((a, b) => RANK[a.bucket] - RANK[b.bucket] || b.priority - a.priority || b.at.localeCompare(a.at));
}

/** What the list is narrowed to: everything, an app (`app:atlassian`), or one thing watched (`jira`). */
type Pick = string;

export function MessagesPane({ signals, conversations, watch }: { signals: Signal[]; conversations: Record<string, Conversation>; watch: WatchHealth[] }) {
  const watching = useWatching();
  const now = useNow(15_000);
  const q = useQuery({ queryKey: ['watches'], queryFn: api.watches, refetchInterval: 30_000 });
  const [pick, setPick] = useState<Pick>('all');
  const [view, setView] = useState<MsgView>('all');
  const hidden = useUi((st) => st.hidden);
  // What you just marked seen is gone at the click, and shows again (under Done) once the server says it is put away.
  const all = useMemo(() => groupMessages(signals.filter((s) => s.state === 'seen' || !hidden.has(`signal:${s.id}`)), conversations), [signals, conversations, hidden]);

  const has = new Set(all.map((g) => g.signals[0]!.source));
  // The snapshot knows first when a look starts and ends; the list of what is watched says the rest.
  // Watched channels are there only once some are named (signals.slackChannels).
  const items = (q.data ?? []).filter((w) => w.id !== 'channels' || watch.some((h) => h.source === 'channels' && h.state !== 'off')).map((w): WatchItem => {
    const h = watch.find((x) => x.source === w.id);
    return h && h.state !== 'off' ? { ...w, running: h.running, lastOkAt: h.lastOkAt, nextAt: h.nextAt } : w;
  });
  const isOn = (w: WatchItem) => w.on && !isUnset(w);
  const shownItems = items.filter((w) => isOn(w) || has.has(w.id));
  const apps = [...new Set(shownItems.map((w) => w.app))].map((a) => shownItems.filter((w) => w.app === a));
  const rest = items.filter((w) => !shownItems.includes(w) && !w.id.startsWith('via:')).map((w) => w.title);

  const current = pick.startsWith('app:') ? shownItems.filter((w) => `app:${w.app}` === pick) : shownItems.filter((w) => w.id === pick);
  const only: Pick = current.length ? pick : 'all';
  const ofPick = (g: Group) => only === 'all' || current.some((w) => w.id === g.signals[0]!.source);
  const count = (v: MsgView) => all.filter((g) => ofPick(g) && inView(v, g.bucket)).length;
  const from = (ids: string[]) => all.filter((g) => ids.includes(g.signals[0]!.source) && inView(view, g.bucket)).length;
  const shown = all.filter((g) => ofPick(g) && inView(view, g.bucket));
  // What needs you leads its own view; everywhere else the newest is first.
  if (view !== 'open') shown.sort((a, b) => b.at.localeCompare(a.at));
  const channels = only === 'channels' ? watch.find((h) => h.source === 'channels') ?? null : null;
  const views: [MsgView, string][] = [['all', tr('common.all')], ['open', tr('messages.forYou')], ['lazywhale', tr('messages.inATask')], ['done', tr('messages.done')]];

  const line = (id: Pick, name: string, n: number | null, w: WatchItem | null, part = false) => {
    const state = w && watchState(w, watching, now), off = !!w && (!isOn(w) || !watching), bad = !!w && !off && !isBlocked(w) && !!w.error && !!w.lastOkAt; // never worked here: not set up yet, not broken
    return (
      <button key={id} type="button" className={`in-src${part ? ' part' : ''}${off ? ' off' : ''}`} aria-pressed={only === id} title={typeof state === 'string' ? state : w?.error ?? undefined} onClick={() => setPick(id)}>
        <b>{name}</b>{bad && <i className="in-bad" role="img" aria-label={tr('messages.cannotBeReadNow')} />}{w?.running && <i className="in-look" role="img" aria-label={tr('watches.lookingNow')} />}
        {!!n && <span className="n">{n}</span>}
      </button>
    );
  };
  const one = current.length === 1 ? current[0]! : null;
  const lastLook = (only === 'all' ? items : current).filter(isOn).map((w) => w.lastOkAt ?? '').sort().at(-1);
  const looked = one ? watchState(one, watching, now) : lastLook ? tr('watches.looked', { lastOkAt: fmtAgo(lastLook, now) }) : null;
  return (
    <div className="inbox">
      <nav className="in-srcs" aria-label={tr('messages.sourcesAndWatchers')}>
        {line('all', tr('common.all'), all.filter((g) => inView(view, g.bucket)).length, null)}
        {apps.map((list) => {
          const named = list.some((w) => w.part) || list.length > 1, first = list[0]!;
          return (
            <div key={first.app} className="in-app" role="group" aria-label={first.appName}>
              {named ? line(`app:${first.app}`, first.appName, from(list.map((w) => w.id)), null) : line(first.id, first.appName, from([first.id]), first)}
              {watching && <AppState items={list.filter(isOn).length ? list.filter(isOn) : list} />}
              {named && list.map((w) => line(w.id, w.part ?? w.title, w.id === 'channels' ? null : from([w.id]), w, true))}
            </div>
          );
        })}
        <Link to="/settings/$section" params={{ section: 'messages' }} className="in-set" title={rest.length ? tr('messages.notWatched', { apps: rest.join(tr('common.and')) }) : undefined}>{tr('messages.watcherSettings')}</Link>
      </nav>
      <div className="in-main">
        {!watching && <p className="set-note">{tr('messages.theMessageWatcherIs')} <Link to="/settings/$section" params={{ section: 'messages' }} className="linky">{tr('messages.settings')}</Link></p>}
        {q.isError && <p className="bad small">{errorText(q.error)}</p>}
        <div className="in-bar">
          {!channels && <span className="seg callseg" role="group" aria-label={tr('messages.messagesByState')}>
            {views.map(([k, label]) => { const n = count(k); return <button key={k} type="button" aria-pressed={view === k} onClick={() => setView(k)}>{label}<i className={n ? '' : 'zero'}>{n}</i></button>; })}
          </span>}
          <span className="grow" />
          {looked && <span className="dim small in-when">{looked}</span>}
          <CheckNow />
        </div>
        {channels ? <ChannelsView health={channels} />
          : shown.length ? <div className="in-list">{shown.map((g) => <ConversationRow key={g.key} g={g} />)}</div>
            : <p className="empty-note">{view === 'all' ? tr('messages.noMessagesInThe') : tr('messages.nothingHere')}</p>}
      </div>
    </div>
  );
}

/** Everything said in the watched channels in the last day, one card per thread, the newest first; a chip per category. */
function ChannelsView({ health }: { health: WatchHealth }) {
  const now = useNow(15_000);
  const q = useQuery({ queryKey: ['channel-signals'], queryFn: api.channelSignals, refetchInterval: 30_000 });
  const [cat, setCat] = useState<string | 'all'>('all');
  const groups = useMemo(() => groupMessages(q.data?.signals ?? [], q.data?.conversations ?? {}).sort((a, b) => b.at.localeCompare(a.at)), [q.data]);
  const cats = [...new Set((q.data?.channels ?? []).map((c) => c.category))];
  const shown = groups.filter((g) => cat === 'all' || g.signals.some((s) => s.category === cat));
  const bad = health.state === 'down' || health.state === 'retrying';
  return (
    <section className="msg-sec">
      <p className={`small ${bad ? 'bad' : 'dim'}`}>
        {(q.data?.channels ?? []).map((c) => `#${c.name ?? c.id}`).join(' · ')}
        {' · '}{bad ? `${STATE_TEXT[health.state]()}: ${health.error ?? ''}` : health.lastOkAt ? tr('messages.lastRead', { lastOkAt: fmtAgo(health.lastOkAt, now) }) : STATE_TEXT[health.state]()}
        {' · '}{tr('messages.theLastDayNot')}
      </p>
      {cats.length > 1 && (
        <div className="src-bar" role="group" aria-label={tr('messages.byCategory')}>
          {['all', ...cats].map((c) => <button key={c} type="button" className={`src-chip${cat === c ? ' on' : ''}`} aria-pressed={cat === c} onClick={() => setCat(c)}><b>{c === 'all' ? tr('common.all') : c}</b></button>)}
        </div>
      )}
      {q.isLoading && <p className="dim small">{tr('common.loading')}</p>}
      {q.isError && <p className="bad small">{errorText(q.error)}</p>}
      {q.data && !shown.length && <p className="dim small">{tr('messages.nothingNewInThese')}</p>}
      {shown.length > 0 && <div className="in-list">{shown.map((g) => <ConversationRow key={g.key} g={g} />)}</div>}
    </section>
  );
}

const STATE_TEXT: Record<WatchHealth['state'], () => string> = {
  ok: () => tr('common.ok'), starting: () => tr('messages.starting'), retrying: () => tr('common.retrying'), down: () => tr('messages.down'), off: () => tr('messages.off'),
};

/** What the task that has a message is doing now. */
const TASK_NOW: Partial<Record<NonNullable<Signal['taskState']>, () => string>> = {
  proposed: () => tr('messages.suggestedTaskWaitingFor'), ready: () => tr('messages.queued'), running: () => tr('common.running'),
  waiting: () => tr('messages.waitingOnYou'), sleeping: () => tr('messages.asleep'),
  done: () => tr('messages.taskDone'), dropped: () => tr('messages.taskDropped'), archived: () => tr('messages.taskArchived'),
};

const textOf = (source: SignalSource, t: string) => (source === 'slack' ? slackText(t) : t);
/** "Dispatching…" with how long LazyWhale has had the message: the card's time is when it was written, which can be much earlier. */
const dispatching = (receivedAt: string | undefined, now: number) => {
  const got = fmtAgo(receivedAt, now);
  return got ? tr('messages.dispatchingGotIt', { got }) : tr('messages.dispatching');
};

/** One conversation: who, what and where it went on one line; a click opens what was written. */
function ConversationRow({ g }: { g: Group }) {
  const nameOf = useSourceName();
  const now = useNow(30_000);
  const [isOpen, setOpen] = useState(false);
  const top = g.signals[0]!;
  const open = g.signals.filter((s) => s.bucket !== 'done');
  const conv = g.conv;
  // The messages as written, oldest first like a chat: the conversation's last three, else the signals. Messages with no
  // text (a review request) are left out; the title says it all.
  const msgs = (conv?.recent.length ? conv.recent : g.signals.slice(0, 3).reverse().map((s) => ({ id: s.id, author: s.author, text: s.text, at: s.at, url: s.url })))
    .filter((m) => m.text.trim());
  const fresh = new Set(g.signals.map((s) => s.id));
  const withTask = g.signals.find((s) => s.task) ?? null;
  const task = withTask?.task ?? null;
  const taskState = withTask?.taskState ?? null;
  const urgent = g.priority >= 85 && g.bucket !== 'done';
  const category = g.signals.find((s) => s.category)?.category ?? null;
  // A channel message is not waiting for anybody: there is nothing to mark as seen.
  const channelOnly = g.signals.every((s) => s.kind === 'channel');
  // Where its card is on the 等你 page: a suggested task under 建议, a message to read under 待看. Not yet there
  // while LazyWhale is still routing it.
  const suggested = open.some((s) => s.task && s.taskState === 'proposed');
  const toRead = open.some((s) => messageToRead(s, now));
  const where = channelOnly || g.bucket === 'lazywhale' ? null : suggested ? 'suggest' as const : toRead ? 'read' as const : null;
  // How a put-away conversation got under Done: every message of it was closed the same way, or it says nothing.
  const closed = g.signals.every((s) => s.closed && s.closed === top.closed) ? top.closed : undefined;
  const bringBack = async () => {
    try { for (const s of g.signals.filter((x) => x.closed === 'ignored')) await api.restoreSignal(s.id); toast(tr('messages.broughtBackUnderFyi')); } catch (e) { toast(errorText(e), true); }
  };
  const last = msgs.at(-1);
  const excerpt = last ? textOf(top.source, last.text).replace(/[*_`>#]+/g, '').replace(/\s+/g, ' ').trim() : '';
  const state = top.state === 'new' ? tr('messages.dispatching') : closed ? CLOSED[closed]()
    : top.state === 'handled' ? tr('messages.youAnsweredItYourself')
      : task ? `${taskWords(task)}${taskState && TASK_NOW[taskState] ? ` · ${TASK_NOW[taskState]!()}` : ''}`
        : where ? tr('messages.forYou') : '';
  return (
    <article className={`in-row${isOpen ? ' open' : ''}${g.bucket === 'done' ? ' past' : ''}`} aria-label={top.title}>
      <button type="button" className="in-head" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        <span className="in-from">{nameOf(top.source)} · {SIG_KIND[top.kind]}{urgent && <em>{tr('common.urgent')}</em>}{category && <> · {category}</>}</span>
        <span className="in-state">{state}</span>
        <time className="in-time" dateTime={top.at}>{fmtAgo(top.at, now)}</time>
        <span className="in-text"><b>{top.title}</b>{excerpt && <span>{excerpt}</span>}</span>
      </button>
      {isOpen && <div className="in-body">
        {conv && conv.earlier > 0 && conv.summary && (
          <p className="conv-sum small"><span className="dim">{tr('messages.before', { earlier: conv.earlier })}</span>{textOf(top.source, conv.summary).replace(/\s+/g, ' ')}</p>
        )}
        {msgs.length > 0 && <ol className="conv-msgs">
          {msgs.map((m) => (
            <li key={m.id} className={fresh.has(m.id) ? 'new' : ''}>
              <div className="conv-meta small"><b>{m.author ?? nameOf(top.source)}</b> <span className="dim">{fmtAgo(m.at, now)}</span>{m.url && <> <a className="linky" href={safeHref(m.url)} target="_blank" rel="noopener noreferrer">↗</a></>}</div>
              <div className="conv-text"><Markdown text={textOf(top.source, m.text)} /></div>
            </li>
          ))}
        </ol>}
        <footer className="conv-f small">
          <span className="dim">{task ? <TaskLink id={task} /> : null} {top.why ?? (top.state === 'new' ? dispatching(top.receivedAt, now) : '')}</span>
          <span className="grow" />
          {(conv?.url ?? top.url) && <a className="btn small" href={safeHref((top.url ?? conv?.url)!)} target="_blank" rel="noopener noreferrer">{tr('common.open')}</a>}
          {where && <Link to="/waiting" className="btn small" onClick={() => focusCall(where)} title={tr('messages.thisOneIsSettled')}>{where === 'suggest' ? tr('messages.onWaitingTodo') : tr('messages.onWaitingNotifications')}</Link>}
          {closed === 'ignored' && <button type="button" className="btn small" title={tr('messages.lazywhaleJudgedItWrong')} onClick={() => void bringBack()}>{tr('messages.bringBack')}</button>}
        </footer>
      </div>}
    </article>
  );
}

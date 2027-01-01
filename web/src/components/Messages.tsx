import { TaskLink } from './TaskLink';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { SIGNAL_SOURCES, messageToRead, type ConnectorHealth, type Conversation, type Signal, type SignalBucket, type SignalSource, type WatchHealth } from '@ws/shared';
import { api, errorText } from '../api';
import { focusCall, toast, useUi } from '../store';
import { useNow } from '../queries';
import { fmtAgo, fmtIn } from '../lib/format';
import { tr } from '../lib/i18n';
import { Markdown } from './Markdown';
import { SIG_KIND, SRC, slackText } from './Cards';
import { safeHref } from '../lib/safeHref';

/*
 * The Messages tab: a record of every message LazyWhale's watchers found in the last 3 days and where each went, one card
 * per conversation (a Slack thread or DM, an email thread, a ticket, a PR, a page). Nothing is settled here and nothing
 * is counted: a message that is yours has its card on the 等你 page, and the record links to it (before this the same
 * message asked for you on both tabs, with two numbers). On top, one chip per watcher: whether it works, when it
 * looked, and a Check now button. A fourth view, when Slack channels are watched
 * (settings signals.slackChannels): everything said in them in the last day, by category. It counts for nothing here.
 */

const BUCKETS: [SignalBucket, () => string, () => string][] = [
  ['you', () => tr('待回复', 'Needs you'), () => tr('有人在等你回应：私信、发给你的邮件、评审请求、分配给你的工作', 'Someone is waiting on you: DMs, emails to you, review requests, assignments')],
  ['check', () => tr('值得留意', 'To check'), () => tr('@你、讨论串中的新回复、评论、抄送你的邮件', 'Mentions, new replies in your threads, comments, emails you are copied on')],
  ['fyi', () => tr('仅供了解', 'FYI'), () => tr('LazyWhale 已看过，没有人在等你回应', 'LazyWhale has read these and nobody waits on you')],
  ['lazywhale', () => tr('LazyWhale 处理中', 'LazyWhale is on it'), () => tr('已经有任务在跟进；需要你处理的会出现在「待处理」', 'A task has these; what needs you shows under Waiting')],
  ['done', () => tr('已处理', 'Done'), () => tr('你已回复或已读、负责的任务已经结束，或 LazyWhale 判断无需查看（判断有误可以移回）', 'You answered or saw these, the task that had them is over, or LazyWhale judged nothing was needed (bring one back if it was wrong)')],
];
/** How a message under Done was closed, when it is one Done still lists. */
const CLOSED: Record<NonNullable<Signal['closed']>, () => string> = {
  seen: () => tr('你已读', 'You saw it'), handed: () => tr('你已交给 LazyWhale', 'You handed it to LazyWhale'), ignored: () => tr('LazyWhale 判断无需查看', 'LazyWhale judged: nothing needed'),
};
const RANK: Record<SignalBucket, number> = { you: 0, check: 1, fyi: 2, lazywhale: 3, done: 4 };

/** The three views of the tab, by where a message went: to you (its card is on the 等你 page), to a task, put away. */
export type MsgView = 'open' | 'lazywhale' | 'done';
export const viewOf = (b: SignalBucket): MsgView => (b === 'lazywhale' ? 'lazywhale' : b === 'done' ? 'done' : 'open');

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

/** "2 分钟", "1 小时": a duration in the page's words. */
const dur = (sec: number) => (sec >= 3600 && sec % 3600 === 0 ? tr(`${sec / 3600} 小时`, `${sec / 3600} h`) : sec >= 60 ? tr(`${Math.round(sec / 60)} 分钟`, `${Math.round(sec / 60)} min`) : tr(`${sec} 秒`, `${sec} s`));

export function MessagesPane({ signals, conversations, watch, timing }: { signals: Signal[]; conversations: Record<string, Conversation>; watch: WatchHealth[]; timing?: { quietSec?: number; maxWaitSec?: number } }) {
  // How often LazyWhale looks, from the watchers that are on (the watched channels are another view, with their own line).
  const on = watch.filter((h) => h.state !== 'off' && h.source !== 'channels');
  const fastest = on.length ? Math.min(...on.map((h) => h.minMs ?? h.everyMs)) / 1000 : null;
  const slowest = on.length ? Math.max(...on.map((h) => h.maxMs ?? h.everyMs)) / 1000 : null;
  const quiet = timing?.quietSec ?? 60, maxWait = timing?.maxWaitSec ?? 180;

  const [only, setOnly] = useState<SignalSource | 'all'>('all');
  const [view, setView] = useState<MsgView | 'channels'>('open');
  const chan = watch.find((h) => h.source === 'channels' && h.state !== 'off') ?? null;
  const hidden = useUi((st) => st.hidden);
  // What you just marked seen is gone at the click, and shows again (under Done) once the server says it is put away.
  const all = useMemo(() => groupMessages(signals.filter((s) => s.state === 'seen' || !hidden.has(`signal:${s.id}`)), conversations), [signals, conversations, hidden]);
  const groups = useMemo(() => all.filter((g) => only === 'all' || g.signals[0]!.source === only), [all, only]);
  const count = (v: MsgView) => groups.filter((g) => viewOf(g.bucket) === v).length;
  const views: [MsgView, string, number][] = [['open', tr('在「待处理」中', 'On the Waiting page'), count('open')], ['lazywhale', tr('LazyWhale 处理中', 'LazyWhale is on it'), count('lazywhale')], ['done', tr('已处理', 'Done'), count('done')]];
  const shown = groups.filter((g) => viewOf(g.bucket) === view);
  return (
    <div className="msgs">
      {/* How the inbox works, in sight on top: nothing here is yours to settle one by one. */}
      <div className="inbox-how small">
        <p><b>{tr('这里的消息不需要你逐条处理。', 'Nothing here needs handling one by one.')}</b>{tr('LazyWhale 会阅读每一条发给你的消息，并替你分好类：', ' LazyWhale reads every message sent to you and sorts it for you:')}</p>
        <ul>
          <li><span className="what">{tr('与已有任务相关', 'About a task you already have')}</span><i>→</i><em>{tr('交给那个任务，需要你时会在「待决策」中提出', 'goes to that task; it asks you under Active when it needs you')}</em></li>
          <li><span className="what">{tr('值得新建一个任务', 'Worth a new task')}</span><i>→</i><em><Link to="/waiting" className="linky" onClick={() => focusCall('suggest')}>{tr('待处理 · 待办', 'Waiting · TODO')}</Link>{tr('，你点「开始」后才会执行', '; it starts when you press Start')}</em></li>
          <li><span className="what">{tr('只需要让你知道', 'Only for you to know')}</span><i>→</i><em><Link to="/waiting" className="linky" onClick={() => focusCall('read')}>{tr('待处理 · 通知', 'Waiting · Notifications')}</Link></em></li>
          <li><span className="what">{tr('你已经回复，或无需处理', 'Already answered, or needs nothing')}</span><i>→</i><em>{tr('直接归入「已处理」', 'put away under Done')}</em></li>
        </ul>
        <ul className="when">
          {fastest != null && slowest != null && <li><span className="what">{tr('多久接收一次', 'How often it looks')}</span><i>→</i><em>{fastest === slowest
            ? tr(`每个来源每 ${dur(fastest)}检查一次。`, `Each source every ${dur(fastest)}.`)
            : tr(`每个来源每 ${dur(fastest)}到 ${dur(slowest)}检查一次：刚有新消息时更频繁，安静时放慢。`, `Each source every ${dur(fastest)} to ${dur(slowest)}: often right after new messages, slower while it is quiet.`)}
            {tr('各来源当前的间隔显示在下方标签上；不想等的话，点「立即检查」。', ' Each source\'s pace is on its chip below; press Check now when you cannot wait.')}</em></li>}
          <li><span className="what">{tr('多久处理一次', 'How soon it sorts')}</span><i>→</i><em>{tr(`收到消息后，会等这段对话安静 ${dur(quiet)}再一并处理（连续发来的几条算作一次），最多等 ${dur(maxWait)}；紧急消息不等待。`, `Once a message is in, it waits until that conversation is quiet for ${dur(quiet)} and sorts the lot together (a run of messages counts once), ${dur(maxWait)} at most; an urgent one does not wait.`)}</em></li>
        </ul>
        <p className="dim">{tr('所以需要你处理的事都在「待处理」页。这一页只是记录，想知道某条消息的去向时再来查看。', 'So everything that needs you is on the Waiting page. This page is the record: come here to see where a message went.')}</p>
      </div>
      <SourceBar watch={watch} sources={[...new Set(signals.map((s) => s.source))]} only={only} setOnly={setOnly} />
      <div className="msgs-view">
        <span className="seg callseg" role="group" aria-label={tr('按状态查看消息', 'Messages by state')}>
          {views.map(([k, label, n]) => (
            <button key={k} type="button" aria-pressed={view === k} onClick={() => setView(k)}>{label}<i className={n ? '' : 'zero'}>{n}</i></button>
          ))}
          {chan && <button type="button" aria-pressed={view === 'channels'} className={chan.state === 'down' || chan.state === 'retrying' ? 'bad' : ''} title={chan.error ?? ''} onClick={() => setView('channels')}>{tr('关注的频道', 'Watched channels')}</button>}
        </span>
      </div>
      {view === 'channels' && chan && <ChannelsView health={chan} />}
      {view !== 'channels' && !shown.length && <p className="dim small">{view === 'open'
        ? tr('「待处理」页目前没有来自消息的事项。LazyWhale 会持续关注，有新情况会通知你。', 'No message is on the Waiting page right now. LazyWhale keeps watching and notifies you when one comes.')
        : view === 'lazywhale' ? tr('当前没有任务正在跟进的消息。', 'No message is with a task right now.') : tr('最近 3 天没有已处理的消息。', 'No message was done in the last 3 days.')}</p>}
      {BUCKETS.map(([b, label, hint]) => {
        const list = shown.filter((g) => g.bucket === b);
        if (!list.length) return null;
        return (
          <section key={b} className={`msg-sec b-${b}`}>
            <h2 className="sub-h">{label()} <span className="dim">{list.length}</span> <span className="dim small msg-hint">{hint()}</span></h2>
            {list.map((g) => <ConversationCard key={g.key} g={g} />)}
          </section>
        );
      })}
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
      <p className={`small ${bad ? 'src-err' : 'dim'}`}>
        {(q.data?.channels ?? []).map((c) => `#${c.name ?? c.id}`).join(' · ')}
        {' · '}{bad ? `${STATE_TEXT[health.state]()}: ${health.error ?? ''}` : health.lastOkAt ? tr(`上次读取 ${fmtAgo(health.lastOkAt, now)}`, `last read ${fmtAgo(health.lastOkAt, now)}`) : STATE_TEXT[health.state]()}
        {' · '}{tr('最近一天，不计入待决策', 'The last day; not counted as waiting for you')}
      </p>
      {cats.length > 1 && (
        <div className="src-bar" role="group" aria-label={tr('按类别查看', 'By category')}>
          {['all', ...cats].map((c) => <button key={c} type="button" className={`src-chip${cat === c ? ' on' : ''}`} aria-pressed={cat === c} onClick={() => setCat(c)}><b>{c === 'all' ? tr('全部', 'All') : c}</b></button>)}
        </div>
      )}
      {q.isLoading && <p className="dim small">{tr('加载中…', 'Loading…')}</p>}
      {q.isError && <p className="src-err small">{errorText(q.error)}</p>}
      {q.data && !shown.length && <p className="dim small">{tr('最近一天这些频道没有新消息。', 'Nothing new in these channels in the last day.')}</p>}
      {shown.map((g) => <ConversationCard key={g.key} g={g} />)}
    </section>
  );
}

const STATE_TEXT: Record<WatchHealth['state'], () => string> = {
  ok: () => tr('正常', 'OK'), starting: () => tr('准备中', 'Starting'), retrying: () => tr('重试中', 'Retrying'), down: () => tr('连接中断', 'Down'), off: () => tr('关闭', 'Off'),
};

/** The order the sources always show in: Slack, the mailboxes, Jira, GitHub, Confluence. */
const ORDER: readonly SignalSource[] = SIGNAL_SOURCES;

/** A connector that is surely not usable: not added to Claude Code, or signed out. */
export const connectorBlocked = (c: ConnectorHealth | null | undefined): c is ConnectorHealth => !!c && (c.state === 'missing' || c.state === 'auth');
/** The connector line of a chip's tooltip. */
export const connectorLine = (c: ConnectorHealth) => (c.state === 'ok'
  ? tr(`${c.label} 连接器：已连接（${c.server ?? ''}）`, `${c.label} connector: connected (${c.server ?? ''})`)
  : [c.text, c.fixCommand].filter(Boolean).join('\n'));

/**
 * The one row on top: All, then each source as a chip that filters to it and shows its watcher's health (a dot) and
 * how often it looks; the tooltip has the last good look, the next one and the error. Then one small
 * Check now that makes every watcher look at once.
 */
export function SourceBar({ watch, sources, only, setOnly }: {
  watch: WatchHealth[]; sources: SignalSource[];
  only: SignalSource | 'all'; setOnly: (s: SignalSource | 'all') => void;
}) {
  const now = useNow(15_000);
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    try { await api.checkWatch(); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  const span = (ms: number) => (ms >= 3_600_000 && ms % 3_600_000 === 0 ? tr(`${ms / 3_600_000} 小时`, `${ms / 3_600_000} h`) : ms >= 60_000 ? tr(`${Math.round(ms / 60_000)} 分钟`, `${Math.round(ms / 60_000)} min`) : tr(`${Math.round(ms / 1000)} 秒`, `${Math.round(ms / 1000)} s`));
  const every = (ms: number) => tr(`每 ${span(ms)}`, `every ${span(ms)}`);
  // An adaptive source shows its ceiling on the chip; the tooltip says where it is now and why it moves.
  const chipEvery = (h: WatchHealth) => (h.maxMs && h.minMs !== h.maxMs ? tr(`自动调整，最长 ${span(h.maxMs)}`, `auto, max ${span(h.maxMs)}`) : every(h.everyMs));
  const everyLine = (h: WatchHealth) => (h.maxMs && h.minMs != null && h.minMs !== h.maxMs
    ? tr(`当前${every(h.everyMs)}；自动调整：有新消息或你刚发过消息时恢复为 ${span(h.minMs)}，没有新消息时逐步放慢，最长 ${span(h.maxMs)}`,
      `now ${every(h.everyMs)}; adjusts by itself: back to ${span(h.minMs)} after new messages or one you sent, slower while it stays quiet, at most ${span(h.maxMs)}`)
    : every(h.everyMs));
  const byId = new Map(watch.map((h) => [h.source, h]));
  const shown = ORDER.filter((s) => byId.has(s) || sources.includes(s));
  if (!shown.length) return null;
  const failing = shown.map((src) => byId.get(src)).filter((h): h is WatchHealth => !!h && (h.state === 'down' || h.state === 'retrying') && !!h.error && !connectorBlocked(h.connector));
  // A connector missing or signed out: one line each (Jira and Confluence share Atlassian's), with where to fix it.
  const missing = [...new Map(shown.map((src) => byId.get(src)).filter((h): h is WatchHealth => !!h && h.state !== 'off' && connectorBlocked(h.connector))
    .map((h) => [h.connector!.id, { c: h.connector!, sources: shown.filter((s) => byId.get(s)?.connector?.id === h.connector!.id && byId.get(s)?.state !== 'off').map((s) => byId.get(s)!.label) }])).values()];
  const pick = (s: SignalSource | 'all') => setOnly(only === s ? 'all' : s);
  return (
    <div className="src-bar" role="group" aria-label={tr('来源与监听', 'Sources and watchers')}>
      <button type="button" className={`src-chip${only === 'all' ? ' on' : ''}`} aria-pressed={only === 'all'} onClick={() => setOnly('all')}>
        <b>{tr('全部', 'All')}</b>
      </button>
      {shown.map((src) => {
        const h = byId.get(src);
        const looking = !!h && (h.running || busy);
        const blocked = h?.state !== 'off' && connectorBlocked(h?.connector);
        const state = h?.state ?? 'off';
        const title = h ? [
          `${h.label}: ${STATE_TEXT[h.state]()}`,
          h.state !== 'off' ? everyLine(h) : null,
          h.lastOkAt ? tr(`上次成功 ${fmtAgo(h.lastOkAt, now)}`, `last good look ${fmtAgo(h.lastOkAt, now)}`) : null,
          h.nextAt && !looking ? tr(`下次 ${fmtIn(h.nextAt, now)}`, `next ${fmtIn(h.nextAt, now)}`) : null,
          h.connector ? connectorLine(h.connector) : null,
          h.connector ? tr(`连接器检查于 ${fmtAgo(h.connector.checkedAt, now)}`, `connector checked ${fmtAgo(h.connector.checkedAt, now)}`) : null,
          connectorBlocked(h.connector) ? null : h.error,
          tr('点击只看这个来源', 'Click to show only this source'),
        ].filter(Boolean).join('\n') : SRC[src];
        return (
          <button key={src} type="button" className={`src-chip w-${blocked ? 'down' : state}${looking ? ' looking' : ''}${only === src ? ' on' : ''}`} title={title} aria-pressed={only === src} onClick={() => pick(src)}>
            <span className="wdot" aria-hidden="true" />{h && <span className="sr-only">{STATE_TEXT[h.state]()}</span>}
            <b>{h?.label ?? SRC[src]}</b>
            <span className={`src-sla${blocked || state === 'down' || state === 'retrying' ? ' bad' : ''}`}>{looking ? tr('正在检查…', 'looking…') : blocked ? tr('未连接连接器', 'No connector') : state === 'off' || state === 'down' || state === 'retrying' ? STATE_TEXT[state]() : h ? chipEvery(h) : ''}</span>
          </button>
        );
      })}
      <button type="button" className="btn small src-check" disabled={busy} onClick={() => void check()} title={tr('让每个来源立即检查一遍', 'Make every source look now')}>
        <span aria-hidden="true">↻</span> {busy ? tr('正在检查…', 'Looking…') : tr('立即检查', 'Check now')}
      </button>
      {failing.map((h) => <p key={h.source} className="src-err small" title={h.error ?? ''}>{h.error!.startsWith(h.label) ? h.error : `${h.label}: ${h.error}`}</p>)}
      {missing.map(({ c, sources }) => (
        <p key={c.id} className="src-err small" title={[c.text, c.fixCommand].filter(Boolean).join('\n')}>
          {tr(`无法读取 ${sources.join('、')}：`, `${sources.join(', ')} cannot be read: `)}{c.text}
          {c.fixUrl && <>{' '}<a className="linky" href={safeHref(c.fixUrl)} target="_blank" rel="noopener noreferrer">{tr('前往连接', 'Connect it')} ↗</a></>}
          {c.fixCommand && <>{' '}<code>{c.fixCommand}</code></>}
        </p>
      ))}
    </div>
  );
}

/** What the task that has a message is doing now. */
const TASK_NOW: Partial<Record<NonNullable<Signal['taskState']>, () => string>> = {
  proposed: () => tr('建议的任务，等你开始', 'Suggested task, waiting for you to start'), ready: () => tr('排队中', 'Queued'), running: () => tr('运行中', 'Running'),
  waiting: () => tr('等你处理', 'Waiting on you'), sleeping: () => tr('休眠中', 'Asleep'),
  done: () => tr('任务已完成', 'Task done'), dropped: () => tr('任务已取消', 'Task dropped'), archived: () => tr('任务已归档', 'Task archived'),
};

const textOf = (source: SignalSource, t: string) => (source === 'slack' ? slackText(t) : t);
/** "Dispatching…" with how long LazyWhale has had the message: the card's time is when it was written, which can be much earlier. */
const dispatching = (receivedAt: string | undefined, now: number) => {
  const got = fmtAgo(receivedAt, now);
  return got ? tr(`正在分派… · ${got}收到`, `Dispatching… · got it ${got}`) : tr('正在分派…', 'Dispatching…');
};

function ConversationCard({ g }: { g: Group }) {
  const now = useNow(30_000);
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
    try { for (const s of g.signals.filter((x) => x.closed === 'ignored')) await api.restoreSignal(s.id); toast(tr('已移回「仅供了解」', 'Brought back, under FYI')); } catch (e) { toast(errorText(e), true); }
  };
  return (
    <article className={`conv card src-${top.source}${urgent ? ' urgent' : ''}`} aria-label={top.title}>
      <header className="card-h">
        <span className="chip">{SRC[top.source]} · {SIG_KIND[top.kind]}</span>
        {category && <span className="chip off">{category}</span>}
        {urgent && <span className="chip you">{tr('紧急', 'Urgent')}</span>}
        <span className="title">{top.title}</span>
        <span className="grow" />
        <span className="dim small">{fmtAgo(top.at, now)}</span>
      </header>
      {conv && conv.earlier > 0 && conv.summary && (
        <p className="conv-sum small"><span className="dim">{tr(`之前 ${conv.earlier} 条：`, `Before (${conv.earlier}): `)}</span>{textOf(top.source, conv.summary).replace(/\s+/g, ' ')}</p>
      )}
      {msgs.length > 0 && <ol className="conv-msgs">
        {msgs.map((m) => (
          <li key={m.id} className={fresh.has(m.id) ? 'new' : ''}>
            <div className="conv-meta small"><b>{m.author ?? SRC[top.source]}</b> <span className="dim">{fmtAgo(m.at, now)}</span>{m.url && <> <a className="linky" href={safeHref(m.url)} target="_blank" rel="noopener noreferrer">↗</a></>}</div>
            <div className="conv-text"><Markdown text={textOf(top.source, m.text)} /></div>
          </li>
        ))}
      </ol>}
      <footer className="conv-f small">
        <span className="dim">
          {task ? <TaskLink id={task} /> : null}
          {task && taskState && TASK_NOW[taskState] ? <> <span className={`chip ${taskState === 'waiting' ? 'you' : 'off'}`}>{TASK_NOW[taskState]!()}</span></> : null}
          {closed ? <span className="chip off">{CLOSED[closed]()}</span> : null}
          {' '}{top.why ?? (top.state === 'new' ? dispatching(top.receivedAt, now) : top.state === 'handled' ? tr('你已自行回复', 'You answered it yourself') : '')}
        </span>
        <span className="grow" />
        {(conv?.url ?? top.url) && <a className="btn small" href={safeHref((top.url ?? conv?.url)!)} target="_blank" rel="noopener noreferrer">{tr('前往', 'Open')}</a>}
        {where && <Link to="/waiting" className="btn small" onClick={() => focusCall(where)} title={tr('这条消息在「待处理」页处理，这里仅作记录', 'This one is settled on the Waiting page; here is only the record')}>{where === 'suggest' ? tr('在待处理 · 待办 →', 'On Waiting · TODO →') : tr('在待处理 · 通知 →', 'On Waiting · Notifications →')}</Link>}
        {closed === 'ignored' && <button type="button" className="btn small" title={tr('LazyWhale 判断有误：把它移回「仅供了解」和「待处理」页', 'LazyWhale judged it wrong: bring it back under FYI and onto the Waiting page')} onClick={() => void bringBack()}>{tr('移回', 'Bring back')}</button>}
      </footer>
    </article>
  );
}

// Settings → Conversations (/settings/history): every conversation that is kept, to find by its title and to read again
// (/settings/history/5, /settings/history/2026-12-31), and to export (components/TalkExport.tsx). Nothing here changes one.
// Server: core/history.ts. It is the page of the plugin lazywhale.history: off, conversations are kept all the same.
import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import type { PastTalk, SessionMessage } from '@ws/shared';
import { api, errorText } from '../api';
import { useExecutors } from '../queries';
import { ChatLog, SaidRows } from '../components/Chat';
import { TalkExport, useTalkExport, type Scope } from '../components/TalkExport';
import { fmtTime } from '../lib/format';
import { qk } from '../store';
import { taskOfSeg, taskSeg } from '../lib/taskPath';
import { taskWords } from '../lib/taskWords';
import { lang, tr } from '../lib/i18n';

/** How many rows show at first, and how many more each time. */
const ROWS = 100;
const midnight = (back = 0) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - back); return d.getTime(); };
const dayOf = (iso: string) => { const d = new Date(iso); d.setHours(0, 0, 0, 0); return d.getTime(); };
const fmtDay = (at: number | string) => {
  const d = new Date(at), year = d.getFullYear() !== new Date().getFullYear();
  return d.toLocaleDateString(lang() === 'zh' ? 'zh-CN' : 'en-US', { ...(year ? { year: 'numeric' as const } : {}), month: 'long', day: 'numeric' });
};
/** The heading a row stands under: today, yesterday, this week, this month, then the month. */
function groupOf(iso: string): string {
  const at = dayOf(iso);
  if (at >= midnight()) return tr('今天', 'Today');
  if (at >= midnight(1)) return tr('昨天', 'Yesterday');
  if (at >= midnight(6)) return tr('最近 7 天', 'Last 7 days');
  if (at >= midnight(29)) return tr('最近 30 天', 'Last 30 days');
  return new Date(iso).toLocaleDateString(lang() === 'zh' ? 'zh-CN' : 'en-US', { year: 'numeric', month: 'long' });
}
const size = (b: number) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${b / 1024 / 1024 < 10 ? (b / 1024 / 1024).toFixed(1) : Math.round(b / 1024 / 1024)} MB`);
const titleOf = (t: PastTalk) => (t.kind === 'main' ? tr(`主会话 · ${fmtDay(`${t.id}T12:00:00`)}`, `Main chat · ${fmtDay(`${t.id}T12:00:00`)}`) : taskWords(t.title) || (t.task ? taskWords(t.task) : tr('未命名对话', 'Conversation without a title')));

function useAgentName() {
  const { data } = useExecutors();
  return (id: string | null) => (!id ? '' : id === 'claude' ? 'Claude Code' : data?.find((e) => e.id === id)?.title ?? id);
}

type Kind = 'all' | 'main' | 'task';
type Span = '' | '1' | '7' | '30';
// What was looked for stays while you read one and come back.
const last: { q: string; kind: Kind; span: Span } = { q: '', kind: 'all', span: '' };

export function History() {
  const { data, error } = useQuery({ queryKey: ['past-talks'], queryFn: api.pastTalks, refetchOnMount: 'always' });
  const [f, set] = useState(last);
  const [rows, setRows] = useState(ROWS);
  const change = (p: Partial<typeof last>) => { Object.assign(last, p); set({ ...last }); setRows(ROWS); };
  const agent = useAgentName();
  const [exporting, setExporting] = useState(false), [scope, setScope] = useState<Scope>('all'), [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const zip = useTalkExport(true);
  // One that runs, or that you have not seen the end of, shows by itself.
  const panel = exporting || !!zip?.job || !!zip?.last || !!zip?.failure, picking = panel && scope === 'pick' && !zip?.job && !zip?.last;
  const pick = (id: string) => setPicked((was) => { const now = new Set(was); if (!now.delete(id)) now.add(id); return now; });
  const about = (t: PastTalk) => <span className="past-t"><b>{titleOf(t)}</b><small>{(t.kind === 'main' ? [tr(`${t.messages} 条消息`, `${t.messages} message${t.messages === 1 ? '' : 's'}`)] : [t.task && taskWords(t.task), agent(t.agent), t.bytes !== null && size(t.bytes)]).filter(Boolean).join(' · ')}</small></span>;
  if (error) return <p className="empty-note">{errorText(error)}</p>;
  if (!data) return <p className="dim small">{tr('读取中…', 'Loading…')}</p>;
  if (!data.length) return <p className="dim empty-note">{tr('还没有对话。你和懒鲸的对话，以及每个任务的对话，都会出现在这里。', 'No conversations yet. What you say to LazyWhale and to each task will be here.')}</p>;
  const q = f.q.trim().toLowerCase(), from = f.span ? midnight(Number(f.span) - 1) : 0;
  const list = data.filter((t) => (f.kind === 'all' || t.kind === f.kind) && Date.parse(t.lastAt) >= from
    && (!q || `${titleOf(t)} ${t.task ? `${taskWords(t.task)} ${t.task}` : ''} ${agent(t.agent)} ${t.id}`.toLowerCase().includes(q)));
  const groups: [string, PastTalk[]][] = [];
  for (const t of list.slice(0, rows)) { const g = groupOf(t.lastAt); if (groups.at(-1)?.[0] === g) groups.at(-1)![1].push(t); else groups.push([g, [t]]); }
  const kinds: [Kind, string][] = [['all', tr('全部', 'All')], ['main', tr('主会话', 'Main chat')], ['task', tr('任务', 'Tasks')]];
  return (
    <>
      <div className="past-find">
        <input type="search" className="set-find" value={f.q} placeholder={tr('搜索标题，或「任务 5」', 'Search titles, or "Task-5"')} aria-label={tr('搜索对话的标题', 'Search the titles of conversations')} onChange={(e) => change({ q: e.target.value })} />
        <div className="segc" role="radiogroup" aria-label={tr('对话类型', 'Which conversations')}>
          {kinds.map(([k, name]) => <button key={k} type="button" role="radio" aria-checked={f.kind === k} onClick={() => change({ kind: k })}>{name}</button>)}
        </div>
        <select className="input" value={f.span} aria-label={tr('时间范围', 'From when')} onChange={(e) => change({ span: e.target.value as Span })}>
          <option value="">{tr('全部时间', 'Any time')}</option><option value="1">{tr('今天', 'Today')}</option><option value="7">{tr('最近 7 天', 'Last 7 days')}</option><option value="30">{tr('最近 30 天', 'Last 30 days')}</option>
        </select>
        {!panel && <button type="button" className="btn sm" onClick={() => setExporting(true)}>{tr('导出…', 'Export…')}</button>}
      </div>
      {panel && <TalkExport talks={data} scope={scope} setScope={setScope} picked={picked} size={size} state={zip} close={() => { setExporting(false); setPicked(new Set()); setScope('all'); if (zip?.failure) void api.clearTalkExport(); }} />}
      {groups.map(([g, ts]) => (
        <section key={g} className="past-g" aria-label={g}>
          <h2 className="set-group-h">{g}</h2>
          <div className="set-card">
            {ts.map((t) => (picking ? (
              <label key={t.id} className="past-row">
                <input type="checkbox" checked={picked.has(t.id)} onChange={() => pick(t.id)} />
                {about(t)}
                <time dateTime={t.lastAt}>{fmtTime(t.lastAt)}</time>
              </label>
            ) : (
              <Link key={t.id} to="/settings/$section/$item" params={{ section: 'history', item: taskSeg(t.id) }} className="past-row">
                {about(t)}
                <time dateTime={t.lastAt}>{fmtTime(t.lastAt)}</time>
              </Link>
            )))}
          </div>
        </section>
      ))}
      {!list.length && <p className="dim empty-note">{tr('没有找到。搜索只匹配标题，不包括对话内容。', 'Nothing found. The search looks at titles, not at what was said.')}</p>}
      {list.length > rows && <button type="button" className="btn sm" onClick={() => setRows(rows + ROWS)}>{tr(`显示更多（还有 ${list.length - rows} 个）`, `Show more (${list.length - rows} left)`)}</button>}
      <CleanedUp talks={data} />
    </>
  );
}

/** Tasks that were cleaned up, with what came of each. One whose conversation is kept leads to it. */
function CleanedUp({ talks }: { talks: PastTalk[] }) {
  const list = useQuery({ queryKey: qk.history, queryFn: api.history, staleTime: 10_000 }).data;
  if (!list?.length) return null;
  const kept = new Set(talks.map((t) => t.id));
  return (
    <details className="fold past-done">
      <summary><span className="fold-t">{tr('已清理的任务', 'Cleaned-up tasks')}</span><span className="chip off">{list.length}</span></summary>
      <div className="set-card">
        {list.map((h) => {
          const row = <><span className="past-t"><b>{taskWords(h.title)}</b><small>{taskWords([h.id, h.summary].filter(Boolean).join(' · '))}</small></span><time dateTime={h.closedAt ?? undefined}>{h.closedAt ? fmtTime(h.closedAt) : ''}</time></>;
          return kept.has(h.id) ? <Link key={h.id} to="/settings/$section/$item" params={{ section: 'history', item: taskSeg(h.id) }} className="past-row">{row}</Link> : <div key={h.id} className="past-row">{row}</div>;
        })}
      </div>
    </details>
  );
}

/** One conversation to read, from its end; there is no box to write in. */
export function PastTalkView({ id: seg }: { id: string }) {
  const id = taskOfSeg(seg), agent = useAgentName();
  const { data, error, fetchNextPage, hasNextPage, isFetching } = useInfiniteQuery({
    queryKey: ['past-talk', id], queryFn: ({ pageParam }) => api.pastTalk(id, pageParam), initialPageParam: undefined as string | undefined,
    getNextPageParam: (p) => p.earlier ?? undefined, staleTime: Infinity, gcTime: 0, retry: 1,
  });
  const box = useRef<HTMLDivElement>(null);
  // Opened at its end; an earlier piece goes in above, and what you were reading stays where it was.
  const was = useRef<{ height: number; top: number } | null>(null);
  const pieces = data?.pages.length ?? 0;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !pieces) return;
    el.scrollTop = was.current ? was.current.top + el.scrollHeight - was.current.height : el.scrollHeight;
    was.current = null;
  }, [pieces]);
  const earlier = () => { const el = box.current; if (el) was.current = { height: el.scrollHeight, top: el.scrollTop }; void fetchNextPage(); };
  const talk = data?.pages[0]!.talk, entries = data?.pages[0]!.entries;
  const messages = data ? [...data.pages].reverse().flatMap((p) => p.messages) : [];
  // A task's conversations one after the other, each under the day it goes on from.
  const parts: SessionMessage[][] = [];
  for (const m of messages) { const p = parts.at(-1); if (p && p[0]!.sessionId === m.sessionId) p.push(m); else parts.push([m]); }
  const span = talk && (dayOf(talk.firstAt) === dayOf(talk.lastAt) ? fmtDay(talk.lastAt) : tr(`${fmtDay(talk.firstAt)}至 ${fmtDay(talk.lastAt)}`, `${fmtDay(talk.firstAt)} to ${fmtDay(talk.lastAt)}`));
  return (
    <main className="main wide past" aria-label={tr('对话历史', 'Conversations')}>
      <header className="past-h">
        <Link to="/settings/$section" params={{ section: 'history' }} className="set-back"><span aria-hidden>←</span> {tr('对话历史', 'Conversations')}</Link>
        {talk && (
          <div className="past-hl">
            <div><h1 className="set-h">{titleOf(talk)}</h1><p className="set-intro">{(talk.kind === 'main' ? [tr(`${talk.messages} 条消息`, `${talk.messages} message${talk.messages === 1 ? '' : 's'}`)] : [talk.task && taskWords(talk.task), agent(talk.agent), span]).filter(Boolean).join(' · ')}</p></div>
            {talk.kind === 'main' ? <Link to="/" className="btn sm">{tr('前往主会话', 'Open the main chat')}</Link> : talk.task && talk.known && <Link to="/task/$id" params={{ id: taskSeg(talk.task) }} className="btn sm">{tr('打开任务', 'Open the task')}</Link>}
          </div>
        )}
      </header>
      <div className="lazywhale-log" ref={box} tabIndex={0} role="region" aria-label={tr('对话内容', 'What was said')}>
        <div className="lazywhale-history">
          {error && !data && <p className="empty-note">{errorText(error)}</p>}
          {!data && !error && <p className="dim empty-note">{tr('读取中…', 'Loading…')}</p>}
          {hasNextPage && <button type="button" className="btn quiet sm talk-more" disabled={isFetching} onClick={earlier}>{isFetching ? tr('读取中…', 'Loading…') : tr('查看更早的消息', 'Show earlier')}</button>}
          {error && data && <p className="empty-note">{errorText(error)}</p>}
          {entries ? <ChatLog entries={entries} /> : parts.map((p, i) => (
            <div key={`${p[0]!.sessionId}`} className="lazywhale-history">
              {i > 0 && <p className="past-new"><span>{tr('以下是新的一段对话', 'A new conversation starts here')}</span></p>}
              <SaidRows list={p} />
            </div>
          ))}
          {data && !entries && !messages.length && !hasNextPage && <p className="dim empty-note">{tr('这个对话没有可以显示的内容。', 'There is nothing to show in this conversation.')}</p>}
        </div>
      </div>
    </main>
  );
}

// The Work stats tab on the LazyWhale page (called Status before 2026-12-29; under Background): a timeline, one dot per day, newest first (app/server/src/plugins/daily-status/dailyStatus.ts).
// - Today, at the top: what is open now, grouped by area (Production issues, Bugs, SUP, FP, …, highest priority first)
//   or by whose move it is. Opening the tab refreshes it when it is out of date; it also refreshes itself every 30
//   minutes; Refresh does it at once.
// - A finished day: what got done, written every morning for the day before, grouped by area.
// Every day folds. The first 7 days load; older ones load only when you scroll to the end. The calendar marks the days
// that have one and jumps to any of them.
import { TaskLink } from '../components/TaskLink';
import { taskWords } from '../lib/taskWords';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { DAILY_OWNERS, urgentPriority, type DailyArea, type DailyItem, type DailyLink, type DailyLinkKind, type DailyOwner, type DailyStatusDay, type DailyStatusIndexDay } from '@ws/shared';
import { api, errorText } from '../api';
import { toast } from '../store';
import { tr } from '../lib/i18n';
import { safeHref } from '../lib/safeHref';

// ---------- local days (the same as the server's: this Mac's calendar) ----------

const pad = (n: number) => String(n).padStart(2, '0');
const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dateOf = (s: string) => { const [y, m, d] = s.split('-').map(Number) as [number, number, number]; return new Date(y, m - 1, d); };
const addDays = (s: string, n: number) => { const d = dateOf(s); d.setDate(d.getDate() + n); return dayOf(d); };
const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

function dayLabel(date: string, today: string): { rel: string; full: string } {
  const d = dateOf(date);
  const sameYear = d.getFullYear() === dateOf(today).getFullYear();
  const full = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
  if (date === today) return { rel: tr('今天', 'Today'), full };
  if (date === addDays(today, -1)) return { rel: tr('昨天', 'Yesterday'), full };
  return { rel: d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }), full: d.toLocaleDateString(undefined, { weekday: 'long', ...(sameYear ? {} : { year: 'numeric' }) }) };
}

// How today is grouped: by area (default) or by whose move. Kept in this browser.
type Grouping = 'area' | 'owner';
const GROUP_KEY = 'lazywhale.status.group';
const readGrouping = (): Grouping => { try { return localStorage.getItem(GROUP_KEY) === 'owner' ? 'owner' : 'area'; } catch { return 'area'; } };
const saveGrouping = (g: Grouping) => { try { if (g === 'area') localStorage.removeItem(GROUP_KEY); else localStorage.setItem(GROUP_KEY, g); } catch { /* private window */ } };

// ---------- icons ----------

const svg = (children: ReactNode, size = 14) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
);
const DONE_ICON = svg(<polyline points="20 6 9 17 4 12" />);
const OWNER_ICON: Record<DailyOwner, ReactNode> = {
  you: svg(<><circle cx="12" cy="8" r="4" /><path d="M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1" /></>),
  claude: svg(<polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />),
  others: svg(<><circle cx="12" cy="12" r="9" /><polyline points="12 7 12 12 15 14" /></>),
};
const LINK_ICON: Record<DailyLinkKind, ReactNode> = {
  pr: svg(<><circle cx="18" cy="18" r="3" /><circle cx="6" cy="6" r="3" /><path d="M13 6h3a2 2 0 0 1 2 2v7" /><line x1="6" y1="9" x2="6" y2="21" /></>, 13),
  ticket: svg(<path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z" />, 13),
  slack: svg(<><line x1="4" y1="9" x2="20" y2="9" /><line x1="4" y1="15" x2="20" y2="15" /><line x1="10" y1="3" x2="8" y2="21" /><line x1="16" y1="3" x2="14" y2="21" /></>, 13),
  doc: svg(<><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /><line x1="8" y1="13" x2="16" y2="13" /><line x1="8" y1="17" x2="13" y2="17" /></>, 13),
  page: svg(<><rect x="3" y="4" width="18" height="16" rx="2" /><line x1="3" y1="9" x2="21" y2="9" /></>, 13),
  link: svg(<><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></>, 13),
};
const CAL_ICON = svg(<><rect x="3" y="4" width="18" height="18" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /></>, 15);
const REFRESH_ICON = svg(<><polyline points="23 4 23 10 17 10" /><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" /></>, 13);
const CARET = (open: boolean) => <span className={`tl-caret ${open ? 'up' : ''}`} aria-hidden>{svg(<polyline points="6 9 12 15 18 9" />, 16)}</span>;

const OWNER_LABEL: Record<DailyOwner, () => string> = {
  you: () => tr('待处理', 'Waiting on you'),
  claude: () => tr('Claude 处理中', 'Claude is on it'),
  others: () => tr('等待他人', 'Waiting on others'),
};
const OWNER_SHORT: Record<DailyOwner, () => string> = { you: () => tr('你', 'You'), claude: () => 'Claude', others: () => tr('等待他人', 'Others') };
const OWNER_STAT: Record<DailyOwner, (n: number) => string> = {
  you: (n) => tr(`${n} 件待处理`, `${n} waiting on you`),
  claude: (n) => tr(`${n} 件 Claude 处理中`, `${n} with Claude`),
  others: (n) => tr(`${n} 件等待他人`, `${n} waiting on others`),
};

const ownerOf = (i: DailyItem): DailyOwner => i.owner ?? 'claude';
/** Groups in the server's order (area, then priority inside it): by area, or by whose move. */
function groupItems(items: DailyItem[], by: Grouping, areas: DailyArea[]): { key: string; label: string; icon: ReactNode; items: DailyItem[] }[] {
  if (by === 'owner') return DAILY_OWNERS.map((o) => ({ key: o, label: OWNER_LABEL[o](), icon: OWNER_ICON[o], items: items.filter((i) => ownerOf(i) === o) })).filter((g) => g.items.length);
  const known = new Set(areas.map((a) => a.id));
  return areas.map((a) => ({ key: a.id, label: a.label, icon: null, items: items.filter((i) => (known.has(i.area ?? '') ? i.area : 'other') === a.id) })).filter((g) => g.items.length);
}

// ---------- the pane ----------

export function StatusPane() {
  const qc = useQueryClient();
  // A day picked in the calendar: the timeline starts there (and goes back from it).
  const [anchor, setAnchor] = useState<string | null>(null);
  const [grouping, setGrouping] = useState<Grouping>(readGrouping);
  const q = useInfiniteQuery({
    queryKey: ['daily-status', anchor],
    queryFn: ({ pageParam }) => api.dailyStatus(pageParam ?? (anchor ? addDays(anchor, 1) : undefined), 7),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next ?? undefined,
    refetchInterval: (query) => (query.state.data?.pages[0]?.writing ? 4000 : false),
  });
  const top = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = q;
  // Opening the tab brings today up to date (the server skips it when nothing changed in the last 10 minutes).
  useEffect(() => { void api.dailyStatusToday(false).then((r) => { if (r.started) void qc.invalidateQueries({ queryKey: ['daily-status'] }); }).catch(() => undefined); }, [qc]);
  // Older days load only when you scroll to the end yourself: folded days are short, and an observer alone would keep
  // loading page after page while the end stays in view.
  useEffect(() => {
    const el = end.current;
    const pane = top.current?.closest('.pane');
    if (!el || !pane) return;
    let scrolled = false;
    const onScroll = () => { scrolled = true; };
    pane.addEventListener('scroll', onScroll, { passive: true });
    const io = new IntersectionObserver((es) => {
      if (scrolled && es.some((e) => e.isIntersecting) && hasNextPage && !isFetchingNextPage) { scrolled = false; void fetchNextPage(); }
    }, { root: pane, rootMargin: '0px 0px 120px 0px' });
    io.observe(el);
    return () => { io.disconnect(); pane.removeEventListener('scroll', onScroll); };
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  useEffect(() => { if (anchor) top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }, [anchor]);

  const head = q.data?.pages[0];
  if (!head) return <p className="dim small">{q.error ? errorText(q.error) : tr('读取中…', 'Loading…')}</p>;
  const { today, writing, enabled, hour, areas } = head;
  const days = q.data?.pages.flatMap((p) => p.days) ?? [];
  const refresh = async () => {
    try { const r = await api.dailyStatusToday(true); if (!r.started) toast(tr('正在撰写另一份，请稍候', 'Another one is being written; try again in a moment'), true); void qc.invalidateQueries({ queryKey: ['daily-status'] }); }
    catch (e) { toast(errorText(e), true); }
  };
  const write = async (date: string) => {
    try {
      const r = await api.dailyStatusWrite(date);
      toast(tr(`正在撰写 ${r.date}，需要一两分钟`, `Writing ${r.date}; a minute or two`));
      setAnchor(r.date === today ? null : r.date);
      void qc.invalidateQueries({ queryKey: ['daily-status'] });
    } catch (e) { toast(errorText(e), true); }
  };
  const regroup = (g: Grouping) => { setGrouping(g); saveGrouping(g); };
  const hh = `${pad(hour)}:00`;
  const shown = new Set(days.map((d) => d.date));
  return (
    <div className="ds" ref={top}>
      <header className="ds-head">
        <div className="ds-title">
          <h2>{tr('每日状态', 'Daily status')}</h2>
          <p className="dim small">
            {tr('今天：正在做什么、在等谁。工作时间内最多每小时更新一次，打开这个标签页时也会更新。', 'Today: what is open and whose move it is, updated at most once an hour in work hours, and when you open this tab. ')}
            {enabled
              ? tr(`过去的每一天：完成了什么。每天 ${hh} 撰写前一天的。`, `Each past day: what got done, written at ${hh} the next morning.`)
              : tr('定时撰写已关闭，可以手动刷新。', 'The schedule is off; you can still refresh by hand.')}
            {' '}{tr('按领域分组，优先级高的在前。', 'Grouped by area, highest priority first.')}
            {' '}<Link to="/settings/$section" params={{ section: 'autopilot' }} className="linky">{tr('设置', 'Settings')}</Link>
          </p>
        </div>
        <div className="ds-tools">
          <CalendarButton today={today} selected={anchor} writing={writing} onPick={setAnchor} onWrite={(d) => void write(d)} />
        </div>
      </header>
      {anchor && <button type="button" className="ds-back" onClick={() => setAnchor(null)}>↑ {tr('返回今天', 'Back to today')}</button>}
      <ol className="tl">
        {!anchor && !shown.has(today) && <TodayStub today={today} writing={writing === today} onRefresh={() => void refresh()} busy={!!writing} />}
        {writing && writing !== today && !shown.has(writing) && (!anchor || writing <= anchor) && <WritingStub date={writing} today={today} />}
        {days.map((d) => d.complete
          ? <DoneDay key={d.date} day={d} today={today} areas={areas} writing={writing === d.date} defaultOpen={d.date === addDays(today, -1) || d.date === anchor} onRewrite={() => void write(d.date)} busy={!!writing} />
          : <OpenDay key={d.date} day={d} today={today} areas={areas} hour={hh} grouping={grouping} onGrouping={regroup} writing={writing === d.date} onRefresh={() => void refresh()} busy={!!writing} />)}
      </ol>
      {!days.length && !writing && <p className="dim empty-note">{tr('暂无记录。', 'Nothing yet.')}</p>}
      <div ref={end} className="tl-end dim small">
        {isFetchingNextPage ? tr('正在读取更早的记录…', 'Loading earlier days…')
          : hasNextPage ? <button type="button" className="btn sm" onClick={() => void fetchNextPage()}>{tr('更早的 7 天', 'Earlier days')}</button>
          : days.length > 1 ? tr('最早的一天', 'The first day') : ''}
      </div>
    </div>
  );
}

// ---------- today (or a day not finished yet): what is open ----------

function OpenDay({ day, today, areas, hour, grouping, onGrouping, writing, onRefresh, busy }: {
  day: DailyStatusDay; today: string; areas: DailyArea[]; hour: string; grouping: Grouping; onGrouping: (g: Grouping) => void; writing: boolean; onRefresh: () => void; busy: boolean;
}) {
  const [open, setOpen] = useState(true);
  const { rel, full } = dayLabel(day.date, today);
  const items = useMemo(() => day.items.filter((i) => i.section === 'open'), [day.items]);
  const groups = useMemo(() => groupItems(items, grouping, areas), [items, grouping, areas]);
  const owners = useMemo(() => DAILY_OWNERS.map((o) => [o, items.filter((i) => ownerOf(i) === o).length] as const).filter(([, n]) => n), [items]);
  const isToday = day.date === today;
  return (
    <li className={`tl-day live ${open ? 'open' : ''}`} id={`day-${day.date}`}>
      <span className={`tl-dot ${writing ? 'writing' : 'today'}`} aria-hidden />
      <article className="tl-card">
        {/* A click anywhere on the header folds it, as on the other days; Refresh and the links keep their own click. */}
        <div className="tl-day-h" onClick={(e) => { if (!(e.target as HTMLElement).closest('button, a')) setOpen((v) => !v); }}>
          <span className="tl-date">
            <button type="button" className="tl-fold" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              <span className="tl-rel">{rel}</span>
              <span className="tl-full">{full}</span>
            </button>
            {isToday ? <span className="tl-flag live">{tr('实时', 'Live')}</span> : <span className="tl-flag">{tr(`${hour} 定稿`, `Final at ${hour}`)}</span>}
            <span className="grow" />
            <span className="tl-upd">
              <span className="tl-updated">{writing ? tr('正在更新…', 'Updating…') : tr(`${clock(day.generatedAt)} 更新`, `Updated ${clock(day.generatedAt)}`)}</span>
              {isToday && <button type="button" className={`tl-refresh ${writing ? 'turning' : ''}`} disabled={busy} onClick={onRefresh} aria-label={tr('刷新', 'Refresh')} title={tr('刷新', 'Refresh')}>{REFRESH_ICON}</button>}
              <button type="button" className="tl-refresh" aria-expanded={open} aria-label={open ? tr('收起', 'Fold') : tr('展开', 'Unfold')} onClick={() => setOpen((v) => !v)}>{CARET(open)}</button>
            </span>
          </span>
          <span className="tl-headline">{day.headline}</span>
          {owners.length > 0 && <span className="tl-stats">{owners.map(([o, n]) => <span key={o} className={`tl-stat ${o}`}>{OWNER_ICON[o]}{OWNER_STAT[o](n)}</span>)}</span>}
        </div>
        {open && items.length > 0 && (
          <div className="tl-body">
            <div className="tl-groupby" role="group" aria-label={tr('分组', 'Group by')}>
              <span className="dim small">{tr('分组', 'Group by')}</span>
              <button type="button" className={grouping === 'area' ? 'on' : ''} aria-pressed={grouping === 'area'} onClick={() => onGrouping('area')}>{tr('领域', 'Area')}</button>
              <button type="button" className={grouping === 'owner' ? 'on' : ''} aria-pressed={grouping === 'owner'} onClick={() => onGrouping('owner')}>{tr('负责人', 'Whose move')}</button>
            </div>
            {groups.map((g) => (
              <section key={g.key} className={`tl-sec ${grouping === 'owner' ? g.key : `area ${g.key}`}`}>
                <h4>{g.icon}{g.label}<span className="tl-n">{g.items.length}</span></h4>
                <ul className="tl-items">{g.items.map((it, i) => <Item key={i} item={it} showOwner={grouping === 'area'} />)}</ul>
              </section>
            ))}
            <footer className="tl-meta"><span>{tr(`根据 ${day.records} 条记录撰写`, `From ${day.records} records`)}</span></footer>
          </div>
        )}
      </article>
    </li>
  );
}

// ---------- a finished day: what got done ----------

function DoneDay({ day, today, areas, writing, defaultOpen, onRewrite, busy }: { day: DailyStatusDay; today: string; areas: DailyArea[]; writing: boolean; defaultOpen: boolean; onRewrite: () => void; busy: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const { rel, full } = dayLabel(day.date, today);
  const done = useMemo(() => day.items.filter((i) => i.section === 'done'), [day.items]);
  const groups = useMemo(() => groupItems(done, 'area', areas), [done, areas]);
  const written = new Date(day.generatedAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const canOpen = done.length > 0;
  return (
    <li className={`tl-day ${open && canOpen ? 'open' : ''}`} id={`day-${day.date}`}>
      <span className={`tl-dot ${writing ? 'writing' : done.length ? 'full' : 'empty'}`} aria-hidden />
      <article className="tl-card">
        <button type="button" className={`tl-day-h ${canOpen ? '' : 'static'}`} aria-expanded={canOpen ? open : undefined} disabled={!canOpen} onClick={() => setOpen((v) => !v)}>
          <span className="tl-date">
            <span className="tl-rel">{rel}</span>
            <span className="tl-full">{full}</span>
            <span className="grow" />
            {done.length > 0 && <span className="tl-stat done">{DONE_ICON}{tr(`完成 ${done.length} 件`, `${done.length} done`)}</span>}
            {canOpen && CARET(open)}
          </span>
          <span className={`tl-headline ${done.length ? '' : 'dim'}`}>{day.headline}</span>
          {!open && groups.length > 1 && <span className="tl-areas">{groups.map((g) => <span key={g.key} className="tl-area-pill">{g.label} {g.items.length}</span>)}</span>}
        </button>
        {open && canOpen && (
          <div className="tl-body">
            {groups.map((g) => (
              <section key={g.key} className={`tl-sec area ${g.key} done`}>
                <h4>{g.label}<span className="tl-n">{g.items.length}</span></h4>
                <ul className="tl-items">{g.items.map((it, i) => <Item key={i} item={it} showOwner={false} />)}</ul>
              </section>
            ))}
            <footer className="tl-meta">
              <span>{tr(`${day.records} 条记录 · ${written} 撰写`, `${day.records} records · written ${written}`)}{day.by === 'you' ? tr(' · 应你的要求撰写', ' · on request') : ''}</span>
              <button type="button" className="linky tl-rewrite" disabled={busy} onClick={onRewrite}>{tr('重新撰写', 'Write again')}</button>
            </footer>
          </div>
        )}
      </article>
    </li>
  );
}

function Item({ item, showOwner }: { item: DailyItem; showOwner: boolean }) {
  const hot = urgentPriority(item.priority);
  return (
    <li className={`tl-item ${item.section === 'open' ? `own-${ownerOf(item)}` : ''}`}>
      <div className="tl-item-h">
        {item.task && <TaskLink id={item.task} className="tl-task" />}
        <span className="tl-title">{taskWords(item.title ?? '')}</span>
        {hot && <span className="tl-pri" title={tr('Jira 优先级', 'Jira priority')}>{item.priority}</span>}
        {showOwner && item.section === 'open' && <span className={`tl-owner ${ownerOf(item)}`}>{OWNER_ICON[ownerOf(item)]}{OWNER_SHORT[ownerOf(item)]()}</span>}
      </div>
      {item.text && <p className="tl-text">{taskWords(item.text ?? '')}</p>}
      {item.links.length > 0 && <Links links={item.links} />}
    </li>
  );
}

// ---------- links: tickets, then Slack, then PRs (one chip per repo), then the rest; long lists fold ----------

const ORDER: DailyLinkKind[] = ['ticket', 'slack', 'pr', 'doc', 'page', 'link'];
const SHOW = 5;
const PR_SHOW = 3;

function Links({ links }: { links: DailyLink[] }) {
  const [all, setAll] = useState(false);
  const sorted = [...links].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  // PRs of one repo share a chip: "fp #3439 #3440 #3441".
  const chips: ({ kind: 'one'; l: DailyLink } | { kind: 'repo'; repo: string; prs: { n: string; url: string }[] })[] = [];
  for (const l of sorted) {
    const m = l.kind === 'pr' ? /^(.*) #(\d+)$/.exec(l.label) : null;
    if (!m) { chips.push({ kind: 'one', l }); continue; }
    const repo = m[1]!;
    const g = chips.find((c) => c.kind === 'repo' && c.repo === repo);
    if (g && g.kind === 'repo') g.prs.push({ n: m[2]!, url: l.url }); else chips.push({ kind: 'repo', repo, prs: [{ n: m[2]!, url: l.url }] });
  }
  const shown = all ? chips : chips.slice(0, SHOW);
  const visible = shown.reduce((n, c) => n + (c.kind === 'repo' ? (all ? c.prs.length : Math.min(c.prs.length, PR_SHOW)) : 1), 0);
  const hidden = links.length - visible;
  return (
    <div className="tl-links">
      {shown.map((c, i) => c.kind === 'one'
        ? <a key={c.l.url} className={`lchip ${c.l.kind}`} href={safeHref(c.l.url)} target="_blank" rel="noreferrer" title={c.l.url}>{LINK_ICON[c.l.kind] ?? LINK_ICON.link}<span>{c.l.label}</span></a>
        : (
          <span key={`r${i}`} className="lchip pr group">
            {LINK_ICON.pr}<span className="lchip-repo">{c.repo}</span>
            {(all ? c.prs : c.prs.slice(0, PR_SHOW)).map((p) => <a key={p.url} href={safeHref(p.url)} target="_blank" rel="noreferrer" title={p.url}>#{p.n}</a>)}
          </span>
        ))}
      {hidden > 0 && <button type="button" className="lchip more" onClick={() => setAll(true)} title={tr('显示全部链接', 'Show all links')}>+{hidden}</button>}
      {all && <button type="button" className="lchip more" onClick={() => setAll(false)}>{tr('收起', 'Less')}</button>}
    </div>
  );
}

function TodayStub({ today, writing, onRefresh, busy }: { today: string; writing: boolean; onRefresh: () => void; busy: boolean }) {
  const { rel, full } = dayLabel(today, today);
  return (
    <li className="tl-day stub">
      <span className={`tl-dot ${writing ? 'writing' : 'today'}`} aria-hidden />
      <article className="tl-card">
        <div className="tl-day-h static">
          <span className="tl-date"><span className="tl-rel">{rel}</span><span className="tl-full">{full}</span><span className="tl-flag live">{tr('实时', 'Live')}</span></span>
          <span className="tl-headline dim">
            {writing ? <><span className="spin" aria-hidden>◐</span> {tr('正在查看当前的进展…', 'Looking at what is open right now…')}</> : tr('今天的还没有写。', "Today isn't written yet.")}
          </span>
          {!writing && <span><button type="button" className="btn sm" disabled={busy} onClick={onRefresh}>{tr('立即撰写', 'Write it now')}</button></span>}
        </div>
      </article>
    </li>
  );
}

function WritingStub({ date, today }: { date: string; today: string }) {
  const { rel, full } = dayLabel(date, today);
  return (
    <li className="tl-day stub">
      <span className="tl-dot writing" aria-hidden />
      <article className="tl-card">
        <div className="tl-day-h static">
          <span className="tl-date"><span className="tl-rel">{rel}</span><span className="tl-full">{full}</span></span>
          <span className="tl-headline dim"><span className="spin" aria-hidden>◐</span> {tr('正在整理这一天完成的工作…', 'Writing what got done that day…')}</span>
        </div>
      </article>
    </li>
  );
}

// ---------- the calendar ----------

function CalendarButton({ today, selected, writing, onPick, onWrite }: { today: string; selected: string | null; writing: string | null; onPick: (d: string | null) => void; onWrite: (d: string) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div className="cal-wrap" ref={box}>
      <button type="button" className={`btn sm cal-btn ${open ? 'on' : ''}`} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((v) => !v)}>
        {CAL_ICON}<span>{selected ? dateOf(selected).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : tr('日历', 'Calendar')}</span>
      </button>
      {open && <Calendar today={today} selected={selected} writing={writing} onPick={(d) => { onPick(d); setOpen(false); }} onWrite={(d) => { onWrite(d); setOpen(false); }} />}
    </div>
  );
}

function Calendar({ today, selected, writing, onPick, onWrite }: { today: string; selected: string | null; writing: string | null; onPick: (d: string | null) => void; onWrite: (d: string) => void }) {
  const idx = useQuery({ queryKey: ['daily-status-index'], queryFn: api.dailyStatusIndex });
  const byDate = useMemo(() => new Map((idx.data?.days ?? []).map((d) => [d.date, d] as [string, DailyStatusIndexDay])), [idx.data]);
  const start = dateOf(selected ?? today);
  const [month, setMonth] = useState(new Date(start.getFullYear(), start.getMonth(), 1));
  const [pending, setPending] = useState<string | null>(null);
  const thisMonth = dateOf(today);
  const atLatest = month.getFullYear() === thisMonth.getFullYear() && month.getMonth() === thisMonth.getMonth();
  const move = (n: number) => { setPending(null); setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1)); };
  const lead = month.getDay();
  const inMonth = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const cells: (string | null)[] = [...Array.from({ length: lead }, () => null), ...Array.from({ length: inMonth }, (_, i) => dayOf(new Date(month.getFullYear(), month.getMonth(), i + 1)))];
  const weekdays = Array.from({ length: 7 }, (_, i) => new Date(2026, 10, 1 + i).toLocaleDateString(undefined, { weekday: 'narrow' })); // Nov 1, 2026 is a Sunday
  const withStatus = cells.filter((c) => c && byDate.get(c)?.complete).length;
  return (
    <div className="cal-pop" role="dialog" aria-label={tr('选择日期', 'Pick a day')}>
      <div className="cal-h">
        <button type="button" className="cal-nav" aria-label={tr('上个月', 'Previous month')} onClick={() => move(-1)}>{svg(<polyline points="15 18 9 12 15 6" />, 16)}</button>
        <div className="cal-month">
          <strong>{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</strong>
          <span className="dim small">{tr(`${withStatus} 天有记录`, `${withStatus} ${withStatus === 1 ? 'day' : 'days'} written`)}</span>
        </div>
        <button type="button" className="cal-nav" aria-label={tr('下个月', 'Next month')} disabled={atLatest} onClick={() => move(1)}>{svg(<polyline points="9 18 15 12 9 6" />, 16)}</button>
      </div>
      <div className="cal-grid">
        {weekdays.map((w, i) => <span key={`w${i}`} className="cal-wd">{w}</span>)}
        {cells.map((c, i) => {
          if (!c) return <span key={`b${i}`} />;
          const d = byDate.get(c);
          const lv = !d ? '' : !d.complete ? 'partial' : !d.done ? 'lv0' : d.done < 4 ? 'lv1' : d.done < 10 ? 'lv2' : 'lv3';
          const cls = ['cal-day', d ? 'has' : '', lv, c === today ? 'today' : '', c === selected ? 'sel' : '', c === pending ? 'pending' : '', c === writing ? 'writing' : ''].filter(Boolean).join(' ');
          const title = d ? (d.complete ? tr(`完成 ${d.done} 件：${d.headline}`, `${d.done} done: ${d.headline}`) : d.headline) : c > today ? '' : tr('这一天没有记录', 'Not written');
          return (
            <button key={c} type="button" className={cls} disabled={c > today} title={title} onClick={() => (d ? onPick(c === today ? null : c) : setPending(c))}>
              {dateOf(c).getDate()}
            </button>
          );
        })}
      </div>
      <div className="cal-foot">
        {pending ? (
          <>
            <span className="small">{tr(`${dateOf(pending).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} 的还没有写。`, `${dateOf(pending).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} is not written.`)}</span>
            <button type="button" className="btn sm" disabled={!!writing} onClick={() => onWrite(pending)}>{tr('撰写这一天', 'Write it')}</button>
          </>
        ) : (
          <>
            <span className="cal-legend"><i className="cal-key" />{tr('已完成', 'Done')}</span>
            <span className="cal-legend"><i className="cal-key partial" />{tr('今天', 'Today')}</span>
            <span className="grow" />
            {selected && <button type="button" className="linky small" onClick={() => onPick(null)}>{tr('返回今天', 'Today')}</button>}
          </>
        )}
      </div>
    </div>
  );
}

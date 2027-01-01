// How much of an agent's own account is used (GET /api/executors/:id/usage), for the agents that can tell, like Codex:
// one line on Settings → Models, and on the agent's page its limits, its tokens and a year of days.
import { useEffect, useRef, useState } from 'react';
import type { ExecutorUsage } from '@ws/shared';
import { errorText } from '../api';
import { useExecutorUsage, useNow } from '../queries';
import { lang, tr } from '../lib/i18n';
import { Limit, usedPct } from './UsageLimit';

type L = NonNullable<ExecutorUsage['limits']>[number];
type Day = { date: string; tokens: number };
const locale = () => (lang() === 'zh' ? 'zh-CN' : 'en-US');
const plan = (p: string) => p[0]!.toUpperCase() + p.slice(1);
/** 1.2M, 123万. */
export const compact = (n: number) => new Intl.NumberFormat(locale(), { notation: 'compact', maximumFractionDigits: 1 }).format(n);
const full = (n: number) => n.toLocaleString(locale());

function windowName({ name, minutes: m }: L): string {
  const w = m === null ? tr('额度', 'Limit') : m === 10080 ? tr('本周', 'This week') : m % 1440 === 0 ? tr(`${m / 1440} 天窗口`, `${m / 1440}-day window`)
    : m % 60 === 0 ? tr(`${m / 60} 小时窗口`, `${m / 60}-hour window`) : tr(`${m} 分钟窗口`, `${m}-minute window`);
  return name ? `${name} · ${w}` : w;
}
function startsOver(l: L, now: number): string {
  const at = l.resetsAt ? Date.parse(l.resetsAt) : 0;
  if (at <= now) return '';
  const t = new Date(at).toLocaleString(locale(), { ...(at - now > 7 * 864e5 ? { month: 'short', day: 'numeric' } : at - now > 864e5 ? { weekday: 'short' } : {}), hour: '2-digit', minute: '2-digit' });
  return tr(`，${t} 重置`, `, starts over ${t}`);
}

/** On the Models page, under "Ready": the plan and how far each limit is used. Nothing while it cannot be read. */
export function UsageLine({ id }: { id: string }) {
  const { data: u } = useExecutorUsage(id);
  const now = useNow(60_000);
  const own = u?.limits?.filter((l) => !l.name) ?? [];
  if (!u || (!u.plan && !own.length)) return null;
  return <><br /><span>{[u.plan && plan(u.plan), ...own.map((l) => tr(`${windowName(l)}已用 ${Math.round(usedPct(l, now))}%`, `${windowName(l)} ${Math.round(usedPct(l, now))}% used`) + startsOver(l, now))].filter(Boolean).join(' · ')}</span></>;
}

export function AgentUsage({ id }: { id: string }) {
  const { data: u, error, isFetching, refetch } = useExecutorUsage(id);
  const now = useNow(60_000);
  if (u === null) return null;
  const again = <button type="button" className="btn sm" disabled={isFetching} onClick={() => void refetch()}>{tr('重新读取', 'Read again')}</button>;
  if (!u) return <div className="set-card"><div className="set-row"><div className="set-l"><div className="set-label">{tr('用量', 'Usage')}</div><div className="set-hint">{error && !isFetching ? errorText(error) : tr('读取中…', 'Loading…')}</div></div>{error && <div className="set-c">{again}</div>}</div></div>;
  const t = u.tokens;
  const tiles = t ? ([
    [tr('累计 token 用量', 'Tokens in all'), t.total, compact], [tr('单日最高', 'Busiest day'), t.peakDay, compact],
    [tr('连续使用', 'Days in a row'), t.streak, (n) => tr(`${n} 天`, `${n}`)], [tr('最长连续使用', 'Longest run of days'), t.longestStreak, (n) => tr(`${n} 天`, `${n}`)],
  ] as [string, number | null, (n: number) => string][]).filter((x): x is [string, number, (n: number) => string] => x[1] !== null) : [];
  return (
    <div className="set-card">
      <div className="set-row stacked">
        <div className="set-label">{tr('用量', 'Usage')} {u.plan && <span className="chip off">{plan(u.plan)}</span>}</div>
        {u.limits?.length ? <div className="acct-limits">{u.limits.map((l, i) => <Limit key={i} name={windowName(l)} l={l} now={now} />)}</div>
          : <div className="set-hint">{u.limits ? tr('这个账号没有额度限制的数据。', 'This account has no limits to show.') : tr('暂时无法读取额度。', 'The limits cannot be read now.')}</div>}
      </div>
      <div className="set-row stacked">
        {!t ? <div className="set-hint">{tr('暂时无法读取 token 用量。', 'The token usage cannot be read now.')}</div> : <>
          {tiles.length > 0 && <dl className="use-tiles">{tiles.map(([k, v, f]) => <div key={k}><dt>{k}</dt><dd title={full(v)}>{f(v)}</dd></div>)}</dl>}
          {t.days ? <Year days={t.days} now={now} /> : <div className="set-hint">{tr('没有按天统计的数据。', 'There are no figures by day.')}</div>}
        </>}
      </div>
    </div>
  );
}

const DAY = 864e5, CELL = 13, LEFT = 30, TOP = 18;
const key = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** A date as the user reads it. The days are plain dates, so they are reckoned in UTC throughout. */
const say = (date: string, o: Intl.DateTimeFormatOptions) => new Date(`${date}T00:00:00Z`).toLocaleDateString(locale(), { ...o, timeZone: 'UTC' });
const LONG: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric', weekday: 'short' };

/** Twelve months, a square a day, a column a week (from Monday); darker is more. Every figure is in the table under it too. */
function Year({ days, now }: { days: Day[]; now: number }) {
  const [at, setAt] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (box.current) box.current.scrollLeft = box.current.scrollWidth; }, []);
  const local = new Date(now), today = Date.UTC(local.getFullYear(), local.getMonth(), local.getDate());
  // The agent may count its days in another time zone, one ahead.
  const last = Math.max(today, Math.min(today + DAY, Date.parse(days.at(-1)?.date ?? key(today))));
  const first = last - (((new Date(last).getUTCDay() + 6) % 7) + 52 * 7) * DAY;
  const by = new Map(days.map((d) => [d.date, d.tokens]));
  const cells = Array.from({ length: Math.round((last - first) / DAY) + 1 }, (_, i) => { const date = key(first + i * DAY); return { date, tokens: by.get(date) ?? 0 }; });
  const used = cells.filter((c) => c.tokens > 0), sorted = used.map((c) => c.tokens).sort((a, b) => a - b);
  // Four steps, a quarter of the days with use in each: one huge day does not turn the others pale.
  const cut = [.25, .5, .75].map((q) => sorted[Math.floor(q * sorted.length)] ?? 0);
  const step = (n: number) => (n <= 0 ? 0 : 1 + cut.filter((c) => n >= c && c > sorted[0]!).length);
  const xy = (i: number) => ({ x: LEFT + Math.floor(i / 7) * CELL, y: TOP + (i % 7) * CELL });
  const months = cells.flatMap((c, i) => (c.date.endsWith('-01') ? [{ x: xy(i).x, name: say(c.date, { month: 'short' }) }] : [])).filter((m) => m.x < LEFT + 51 * CELL);
  const sum = used.reduce((n, c) => n + c.tokens, 0);
  const w = LEFT + 53 * CELL, on = at === null ? null : cells[at]!;
  const move = (d: number) => setAt((v) => Math.max(0, Math.min(cells.length - 1, (v ?? cells.length - 1) + d)));
  const about = tr(`过去 12 个月共使用 ${compact(sum)} token，其中 ${used.length} 天有使用记录。`, `${compact(sum)} tokens in the last 12 months, on ${used.length} day${used.length === 1 ? '' : 's'}.`);
  return (
    <div className="use-year">
      <div className="use-year-h"><span className="set-label">{tr('每日用量', 'Use by day')}</span><span className="set-hint">{about}</span></div>
      <div className="use-scroll" ref={box}>
        <div className="use-plot" style={{ width: w }}>
          <svg width={w} height={TOP + 7 * CELL} role="img" tabIndex={0} aria-label={`${about}${on ? ` ${say(on.date, LONG)}: ${full(on.tokens)}` : ''}`}
            onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}
            onPointerMove={(e) => {
              const r = e.currentTarget.getBoundingClientRect(), i = Math.floor((e.clientX - r.left - LEFT) / CELL) * 7 + Math.floor((e.clientY - r.top - TOP) / CELL);
              setAt(e.clientX - r.left >= LEFT && e.clientY - r.top >= TOP && i >= 0 && i < cells.length ? i : null);
            }}
            onKeyDown={(e) => { const d = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[e.key]; if (d) { e.preventDefault(); move(d); } }}>
            {months.map((m) => <text key={m.x} x={m.x} y={11}>{m.name}</text>)}
            {[0, 2, 4].map((d) => <text key={d} x={0} y={TOP + d * CELL + 10}>{say(cells[d]!.date, { weekday: 'short' })}</text>)}
            {cells.map((c, i) => <rect key={c.date} {...xy(i)} width={CELL - 2} height={CELL - 2} rx={2.5} className={`use-${step(c.tokens)}${i === at ? ' on' : ''}`} />)}
          </svg>
          {on && <div className={`use-tip ${xy(at!).x > w / 2 ? 'left' : ''}`} style={{ left: xy(at!).x + (xy(at!).x > w / 2 ? -6 : CELL + 4), top: xy(at!).y - 8 }}><b>{on.tokens ? `${full(on.tokens)} token${lang() === 'en' && on.tokens !== 1 ? 's' : ''}` : tr('未使用', 'Not used')}</b><span>{say(on.date, LONG)}</span></div>}
        </div>
      </div>
      <div className="use-key" aria-hidden><span>{tr('少', 'Less')}</span>{[0, 1, 2, 3, 4].map((n) => <i key={n} className={`use-${n}`} />)}<span>{tr('多', 'More')}</span></div>
      {used.length > 0 && (
        <details className="use-table">
          <summary>{tr('查看每日明细', 'Show the figures')}</summary>
          <div><table><thead><tr><th>{tr('日期', 'Date')}</th><th>Token</th></tr></thead><tbody>{[...used].reverse().map((c) => <tr key={c.date}><td>{say(c.date, LONG)}</td><td>{full(c.tokens)}</td></tr>)}</tbody></table></div>
        </details>
      )}
    </div>
  );
}

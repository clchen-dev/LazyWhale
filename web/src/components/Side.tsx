// What the left column says about LazyWhale itself (Board.tsx, Settings.tsx). At its head the name and the light / dark
// switch; at its foot, beside Settings, one status button: a dot and how much of the Claude allowance is used. It opens a
// panel with the connections, the usage and this computer. Something that needs a look is a line of its own above it
// (SideAlerts), in words, with where to go.
import { useRef, useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import type { Status, UpdateInfo } from '@ws/shared';
import { api, errorText } from '../api';
import { useNow, useSnapshot } from '../queries';
import { toast, useUi } from '../store';
import { setTheme, useDark } from '../lib/theme';
import { useAway } from '../lib/menus';
import { groupConnections } from '../lib/connections';
import { fmtAgo, LOW_DISK_GB } from '../lib/format';
import { safeHref } from '../lib/safeHref';
import { tr } from '../lib/i18n';
import { LoginChip } from './LoginExpiry';
import { TaskLink } from './TaskLink';
import { Limit, usedPct } from './UsageLimit';

type ClaudeUsage = NonNullable<ReturnType<typeof useSnapshot>['data']>['status']['claudeUsage'];
/** A window this full gets a line of its own. */
const NEARLY_FULL = 85;
/** A window that has started over since the reading counts as empty. */
const pctOf = (l: { usedPct: number | null; resetsAt: string | null } | null | undefined, now: number) => (l && l.usedPct !== null ? usedPct({ usedPct: l.usedPct, resetsAt: l.resetsAt }, now) : null);
/** Past these the number is red. */
const FULL_CPU = 85, FULL_MEM = 88;

const GEAR = 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z';

/**
 * 立即同步: pull GitHub, Jira and Slack now, check every waiting card, handle everything in LazyWhale's inbox without waiting
 * for a batch to fill, and run the follow-ups that are due. The number is how many events wait in the inbox.
 */
function Sync() {
  const { data } = useSnapshot();
  const ib = data?.status?.inbox;
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const r = await api.sync();
      const sec = Math.round(r.ms / 1000);
      const did = tr(`同步完成（${sec} 秒）：${r.fresh} 条新消息，处理了 ${r.handled} 个事件${r.staleCards ? `，收起 ${r.staleCards} 张过时的卡片` : ''}${r.followed ? `，跟进了 ${r.followed} 个任务` : ''}`,
        `Synced (${sec}s): ${r.fresh} new ${r.fresh === 1 ? 'message' : 'messages'}, ${r.handled} ${r.handled === 1 ? 'event' : 'events'} handled${r.staleCards ? `, ${r.staleCards} out-of-date ${r.staleCards === 1 ? 'card' : 'cards'} put away` : ''}${r.followed ? `, ${r.followed} ${r.followed === 1 ? 'task' : 'tasks'} followed up` : ''}`);
      toast(r.errors.length ? tr(`${did}。有问题：${r.errors.join('；')}`, `${did}. Problems: ${r.errors.join('; ')}`) : did, r.errors.length > 0);
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  const on = busy || !!ib?.syncing;
  const last = ib?.last ? tr(`上次同步 ${new Date(ib.last.at).toLocaleTimeString()}：${ib.last.fresh} 条新消息，处理了 ${ib.last.handled} 个事件`, `Last sync ${new Date(ib.last.at).toLocaleTimeString()}: ${ib.last.fresh} new, ${ib.last.handled} handled`) : tr('还没有手动同步过', 'Not synced by hand yet');
  return (
    <button type="button" className="btn sm" disabled={on} onClick={() => void go()}
      title={tr(`立即拉取 GitHub、Jira 和 Slack 的最新消息，核对所有待批准的卡片，并马上处理收件箱中的全部事件（不等待合并处理）。${ib?.waiting ? `收件箱中有 ${ib.waiting} 个事件等待处理。` : ''}${last}`, `Pull the latest from GitHub / Jira / Slack now, check every waiting card, and handle everything in the inbox at once (no waiting for a batch). ${ib?.waiting ? `${ib.waiting} ${ib.waiting === 1 ? 'event waits' : 'events wait'} in the inbox. ` : ''}${last}`)}>
      {on ? tr('正在同步…', 'Syncing…') : tr('立即同步', 'Sync now')}{!on && ib?.waiting ? ` · ${ib.waiting}` : ''}
    </button>
  );
}

/** The usage panel says when a reading was made only once it is older than this. */
const OLD_READING = 10 * 60_000;

/** A part of the status panel: its name leads to its page, the short answer stands at the right. */
function Part({ to, name, note, bad = false, act, children }: { to: 'connections' | 'models' | 'machine'; name: string; note?: ReactNode; bad?: boolean; act?: ReactNode; children?: ReactNode }) {
  const head = <><b>{name}</b><span className="st-go" aria-hidden>›</span></>;
  return (
    <section className="st-part">
      <div className="st-h">
        {to === 'connections' ? <Link to="/connections">{head}</Link> : <Link to="/settings/$section" params={{ section: to }}>{head}</Link>}
        {note && <span className={bad ? 'bad' : 'dim'}>{note}</span>}
        {act}
      </div>
      {children}
    </section>
  );
}

/**
 * How much of the Claude plan's allowance is used: the 5-hour window and the week, each with when it starts over: one line
 * per window (name, bar, percent), then its reset time in small print. With several Claude accounts (Settings → Claude
 * accounts) it lists each.
 */
function UsagePart({ u }: { u: ClaudeUsage }) {
  const now = useNow(60_000);
  const five = pctOf(u, now), week = pctOf(u?.week, now);
  const list = useQuery({ queryKey: ['accounts'], queryFn: api.accounts, staleTime: 30_000, refetchInterval: (q) => ((q.state.data?.list.length ?? 0) > 1 ? 60_000 : false) }).data?.list ?? [];
  const several = list.length > 1;
  if (five == null && week == null && !several) return null;
  const a = u?.account;
  return (
    <Part to="models" name={tr('Claude 额度', 'Claude usage')} note={!several && (a?.org || a?.name || a?.email)}>
      {several ? list.map((x) => (
        <span key={x.id} className="usage-one">
          <span className="usage-who"><b>{x.email}</b>{x.primary && <span className="chip ok">{tr('主账号', 'Primary')}</span>}<LoginChip a={x} now={now} />{x.signedIn && !x.on && <span className="chip off">{tr('已停用', 'Disabled')}</span>}</span>
          <Limit name={tr('5 小时', '5 hours')} l={x.five} now={now} />
          <Limit name={tr('本周', 'This week')} l={x.week} now={now} />
          {x.usageAt && now - Date.parse(x.usageAt) > OLD_READING && <span className="usage-note dim">{tr(`${fmtAgo(x.usageAt, now)}更新`, `Updated ${fmtAgo(x.usageAt, now)}`)}</span>}
        </span>
      )) : <>
        {five != null && <Limit name={tr('5 小时', '5 hours')} l={{ usedPct: five, resetsAt: u?.resetsAt ?? null }} now={now} />}
        {week != null && <Limit name={tr('本周', 'This week')} l={{ usedPct: week, resetsAt: u?.week?.resetsAt ?? null }} now={now} />}
        {u?.at && now - Date.parse(u.at) > OLD_READING && <span className="usage-note dim">{tr(`${fmtAgo(u.at, now)}更新`, `Updated ${fmtAgo(u.at, now)}`)}</span>}
      </>}
    </Part>
  );
}

/**
 * The checks of what LazyWhale and its sessions need (the workspace repo, GitHub, the connectors, each message channel),
 * each with its state, each service with its own checks under it (lib/connections.ts).
 */
export function ConnList({ list }: { list: Status['access'] }) {
  const word = (s: string) => (s === 'ok' ? tr('正常', 'OK') : s === 'bad' ? tr('有问题', 'Trouble') : tr('未确认', 'Not confirmed'));
  const state = (s: string) => <span className={`conn-state ${s === 'bad' ? 'bad' : 'dim'}`}>{word(s)}</span>;
  const fix = (a: Status['access'][number] | null) => a?.health.link && <a className="linky" href={safeHref(a.health.link)} target="_blank" rel="noopener noreferrer">{tr('去修复', 'Fix it')} ↗</a>;
  return groupConnections(list).map((g) => (
    <span key={g.id} className="conn-group">
      <span className="conn-row">
        <i className={`conn-dot ${g.state}`} aria-hidden />
        <span className="conn-main">
          <span className="conn-name"><b>{g.name}</b>{state(g.state)}</span>
          {g.own?.health.text && <span className="conn-text dim">{g.own.health.text}</span>}
          {fix(g.own)}
        </span>
      </span>
      {g.items.length > 0 && (
        <span className="conn-items">
          {g.items.map((a) => {
            // Fine and short: beside the name. Trouble, a second line or a long path: in full, below it.
            const inline = a.health.state === 'ok' && a.health.text.length <= 32 && !a.health.text.includes('\n');
            return (
              <span key={a.name} className="conn-row">
                <i className={`conn-dot ${a.health.state}`} aria-hidden />
                <span className="conn-main">
                  <span className="conn-name"><span>{a.short ?? a.name}</span>{inline && <span className="conn-at dim" title={a.health.text}>{a.health.text}</span>}{state(a.health.state)}</span>
                  {!inline && a.health.text && <span className="conn-text dim">{a.health.text}</span>}
                  {fix(a)}
                </span>
              </span>
            );
          })}
        </span>
      )}
    </span>
  ));
}

/** The connections in one line; only those in trouble are named (all of them are on the Connections page). */
function ConnectionsPart({ list }: { list: Status['access'] }) {
  const bad = list.filter((a) => a.health.state === 'bad'), ok = list.filter((a) => a.health.state === 'ok').length;
  return (
    <Part to="connections" name={tr('连接', 'Connections')} bad={bad.length > 0} act={<Sync />}
      note={!list.length ? tr('暂无', 'None yet') : bad.length ? tr(`${bad.length} 个有问题`, `${bad.length} in trouble`) : tr(`${ok}/${list.length} 正常`, `${ok} of ${list.length} OK`)}>
      {bad.length > 0 && <ConnList list={bad} />}
    </Part>
  );
}

/** This computer in one line: CPU, memory, free disk; one past its line is red. */
function MachinePart({ m }: { m: NonNullable<Status['machine']> }) {
  const n = (bad: boolean, text: string) => <span className={bad ? 'bad' : ''}>{text}</span>;
  return (
    <Part to="machine" name={tr('这台电脑', 'This computer')}>
      <span className="st-line">{n(m.cpuPct >= FULL_CPU, `CPU ${m.cpuPct}%`)}{n(m.memUsedPct >= FULL_MEM, tr(`内存 ${m.memUsedPct}%`, `Memory ${m.memUsedPct}%`))}{n(m.diskFreeGb < LOW_DISK_GB, tr(`磁盘剩余 ${m.diskFreeGb} GB`, `${m.diskFreeGb} GB free`))}</span>
    </Part>
  );
}

/**
 * The status button: a dot, green while all is well, and the 5-hour usage. A click opens the panel above it. The dot is red
 * for what a line above says in words; a busy CPU alone does not turn it.
 */
function StatusButton({ st }: { st: Status }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const box = useAway<HTMLSpanElement>(open, () => { setOpen(false); if (box.current?.contains(document.activeElement)) btn.current?.focus(); });
  const now = useNow(60_000), u = st.claudeUsage ?? null;
  const five = pctOf(u, now), week = pctOf(u?.week, now), shown = five ?? week;
  const bad = st.access.some((a) => a.health.state === 'bad') || (five ?? 0) >= NEARLY_FULL || (week ?? 0) >= NEARLY_FULL || (!!st.machine && st.machine.diskFreeGb < LOW_DISK_GB);
  const label = `${bad ? tr('状态：有问题需要查看', 'Status: something needs a look') : tr('状态：正常', 'Status: all good')}${five != null ? tr(`，5 小时额度已用 ${Math.round(five)}%`, `, ${Math.round(five)}% of the 5-hour allowance used`) : ''}`;
  return (
    <span className="status" ref={box}>
      <button type="button" className="side-mark" ref={btn} aria-expanded={open} aria-haspopup="dialog" aria-label={label} title={label} onClick={() => setOpen(!open)}>
        <i className={`side-dot ${bad ? 'bad' : st.access.length ? 'ok' : ''}`} aria-hidden />
        {shown == null ? tr('状态', 'Status') : <>{five != null ? tr('5 小时', '5h') : tr('本周', 'Week')} <b className={shown >= NEARLY_FULL ? 'bad' : ''}>{Math.round(shown)}%</b></>}
      </button>
      {open && (
        // Going to one of its pages closes it; the sync button does not.
        <div className="usage-pop st-pop" role="dialog" aria-label={tr('状态', 'Status')} onClick={(e) => { if ((e.target as Element).closest('a')) setOpen(false); }}>
          <ConnectionsPart list={st.access} />
          <UsagePart u={u} />
          {st.machine && <MachinePart m={st.machine} />}
        </div>
      )}
    </span>
  );
}

/** The quick switch at the head of the column: one click turns the page light or dark (and fixes it; Settings can put it back on "system"). */
function ThemeToggle() {
  const dark = useDark();
  const label = dark ? tr('切换到浅色', 'Switch to light') : tr('切换到深色', 'Switch to dark');
  return (
    <button type="button" className="theme-btn" title={label} aria-label={label} onClick={() => setTheme(dark ? 'light' : 'dark')}>
      {dark
        ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>
        : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>}
    </button>
  );
}

/** The page's link to the LazyWhale server: said only when it is not there. */
export function LostLink() {
  const connecting = useUi((s) => s.connection) === 'connecting';
  return <span className={`side-line conn-lost ${connecting ? '' : 'bad'}`} role="status"><i aria-hidden /><span>{connecting ? tr('正在连接 LazyWhale…', 'Connecting to LazyWhale…') : tr('与 LazyWhale 的连接已断开，正在重连', 'Lost the link to LazyWhale, reconnecting')}</span></span>;
}

/** One line: a dot, what it is, and where to go. */
function Line({ bad, title, children, act }: { bad?: boolean; title?: string; children: ReactNode; act?: ReactNode }) {
  return <div className={`side-line ${bad ? 'bad' : ''}`} title={title}><i aria-hidden /><span>{children}</span>{act}</div>;
}

/** New versions, and an update that went wrong. Up to date: nothing; the version is in the settings (Updates, About). */
function UpdateLines({ u }: { u: UpdateInfo }) {
  const [busy, setBusy] = useState(false);
  const check = async () => { setBusy(true); try { await api.checkUpdate(); toast(tr('检查完成', 'Checked')); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  const see = (word: string) => <Link to="/settings/$section" params={{ section: 'updates' }}>{word}</Link>;
  if (u.state === 'updating' || busy) return <Line>{u.state === 'updating' ? tr('正在更新…', 'Updating…') : tr('正在检查…', 'Checking…')}</Line>;
  // The server wrote u.last in the language of that moment: "已更新…" or "Updated to …" both mean it went through.
  const updated = !!u.last && (u.last.startsWith('已更新') || u.last.startsWith('Updated'));
  const split = u.tracked && u.behind > 0 && u.ahead > 0;
  return (
    <>
      {u.error && <Line bad title={u.error} act={see(tr('查看', 'Look'))}>{tr('更新出错', 'Update failed')}</Line>}
      {u.last && <Line bad={!updated} title={u.last} act={see(updated ? tr('查看更新内容', 'What is new') : tr('查看', 'Look'))}>{updated ? u.last : tr('更新已退回', 'Update rolled back')}</Line>}
      {u.mainBehind > 0 && u.branch !== u.main && <Line title={tr(`${u.main} 有 ${u.mainBehind} 个更新尚未合并到 ${u.branch}`, `${u.main} has ${u.mainBehind} update${u.mainBehind === 1 ? '' : 's'} not merged into ${u.branch}`)} act={see(tr('查看', 'Look'))}>{tr(`${u.main} 有 ${u.mainBehind} 个更新`, `${u.mainBehind} update${u.mainBehind === 1 ? '' : 's'} on ${u.main}`)}</Line>}
      {split
        // This checkout and origin have split: an update could only fail here, so it says so instead.
        ? <Line bad title={tr(`本地的 ${u.branch} 与 origin/${u.branch} 已分叉：本地有 ${u.ahead} 个提交不在 origin 上，origin 有 ${u.behind} 个提交不在本地，所以无法直接更新。请先合并两边（rebase 后推送，或重置到 origin），再检查更新。`, `${u.branch} here and origin/${u.branch} have split: ${u.ahead} commit${u.ahead === 1 ? '' : 's'} here that origin lacks, ${u.behind} on origin that this checkout lacks, so it cannot update by itself. Bring them together first (rebase and push, or reset to origin), then check again.`)}
          act={<button type="button" onClick={() => void check()}>{tr('重新检查', 'Check again')}</button>}>{tr(`${u.branch} 与 origin 已分叉`, `${u.branch} has split from origin`)}</Line>
        : u.behind > 0 && <Line act={see(tr('前往更新', 'Update'))}>{tr('有新版本', 'A new version is ready')}</Line>}
    </>
  );
}

/** Something in the column is red: on a phone, where it is closed, its button gets a dot. */
export function useTrouble(): boolean {
  const { data } = useSnapshot();
  const now = useNow(60_000), st = data?.status, u = st?.claudeUsage;
  return !!st && (st.access.some((a) => a.health.state === 'bad') || (pctOf(u, now) ?? 0) >= NEARLY_FULL || (pctOf(u?.week, now) ?? 0) >= NEARLY_FULL || !!data.tasks.some((t) => t.follow?.unattended) || !!st.update?.error);
}

/** What needs a look, a line each; nothing while all is well. */
export function SideAlerts() {
  const { data } = useSnapshot();
  const conn = useUi((s) => s.connection), now = useNow(60_000);
  const st = data?.status, u = st?.claudeUsage;
  const lone = data?.tasks.filter((t) => t.follow?.unattended) ?? [];
  const bad = st?.access.filter((a) => a.health.state === 'bad') ?? [];
  const full = ([[tr('5 小时', '5-hour'), pctOf(u, now)], [tr('本周', 'Weekly'), pctOf(u?.week, now)]] as const).filter(([, p]) => p !== null && p >= NEARLY_FULL);
  const free = st?.machine && st.machine.diskFreeGb < LOW_DISK_GB ? st.machine.diskFreeGb : null;
  // One with a page that fixes it goes right there; else the Connections page says what is wrong with each.
  const link = bad.length === 1 && bad[0]!.health.link;
  return (
    <div className="side-lines">
      {conn !== 'open' && <LostLink />}
      {bad.length > 0 && (
        <Line bad title={bad.map((a) => `${a.name}: ${a.health.text}`).join('\n')} act={link ? <a href={safeHref(link)} target="_blank" rel="noopener noreferrer">{tr('去修复', 'Fix it')}</a>
          : <Link to="/connections">{tr('去修复', 'Fix it')}</Link>}>
          {bad.length > 2 ? tr(`${bad.length} 个连接有问题`, `${bad.length} connections in trouble`) : tr(`${bad.map((a) => a.name).join('、')} 有问题`, `Trouble: ${bad.map((a) => a.name).join(', ')}`)}
        </Line>
      )}
      {full.map(([name, p]) => <Line key={name} bad act={<Link to="/settings/$section" params={{ section: 'models' }}>{tr('查看', 'Look')}</Link>}>{tr(`${name}额度已用 ${Math.round(p!)}%`, `${name} allowance ${Math.round(p!)}% used`)}</Line>)}
      {free !== null && <Line bad act={<Link to="/settings/$section" params={{ section: 'machine' }}>{tr('前往清理', 'Clean up')}</Link>}>{tr(`磁盘仅剩 ${free} GB`, `Only ${free} GB of disk free`)}</Line>}
      {lone.length > 0 && (
        <Line bad title={tr('这些任务尚未结束，但会话已休眠，没有卡片在等你，也没有安排下次跟进。LazyWhale 会在一分钟内为它们安排跟进；如果一直显示在这里才需要查看。点编号打开任务。', 'Open tasks whose session is asleep, with no card waiting on you and no follow-up time. LazyWhale gives them a follow-up time within a minute; look only if this stays. Click a number to open the task.')}>
          {tr('无人跟进：', 'Unattended: ')}{lone.slice(0, 2).map((t, i) => <span key={t.id}>{i > 0 && tr('、', ', ')}<TaskLink id={t.id} className="" /></span>)}{lone.length > 2 && tr(` 等 ${lone.length} 个`, `, ${lone.length} in all`)}
        </Line>
      )}
      {st?.update && <UpdateLines u={st.update} />}
    </div>
  );
}

/** The head of the column: the name, and light or dark. */
export function SideHead() {
  const observe = useSnapshot().data?.status?.observe;
  return (
    <div className="side-head">
      <Link to="/" className="brand" title={tr('返回主会话', 'Back to the main chat')}><img className="logo" src="/icon.png" alt="" width={22} height={22} style={{ borderRadius: 6 }} /> LazyWhale</Link>
      {observe && <span className="chip you" title={tr('只读模式（LAZYWHALE_OBSERVE=1）：这个 LazyWhale 只能查看，不启动会话、不处理消息，也不修改任何内容。', 'Watch only (LAZYWHALE_OBSERVE=1): this LazyWhale only reads. It starts no session, handles no message and changes nothing.')}>{tr('只读', 'Watch only')}</span>}
      <span className="grow" />
      <ThemeToggle />
    </div>
  );
}

/** The foot of the column: Settings, and the status button, whose panel opens upwards. */
export function SideFoot() {
  const st = useSnapshot().data?.status;
  return (
    <div className="board-f">
      <SideAlerts />
      <div className="side-foot">
        <Link to="/settings" className="navrow">
          <svg className="nav-ico" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><circle cx="12" cy="12" r="3" /><path d={GEAR} /></svg>
          <span className="nav-name">{tr('设置', 'Settings')}</span>
        </Link>
        <span className="grow" />
        {st && <StatusButton st={st} />}
      </div>
    </div>
  );
}

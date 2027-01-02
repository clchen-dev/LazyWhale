// What the left column says about LazyWhale itself (Board.tsx, Settings.tsx). At its head the name and the light / dark
// switch; at its foot, beside Settings, one status button: a dot and how much of the Claude allowance is used. It opens a
// panel with the connections, the usage and this computer. Something that needs a look is a line of its own above it
// (SideAlerts), in words, with where to go.
import { PHONE } from '../lib/view';
import { useRef, useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useFeedbackOn } from './FeedbackButton';
import { useQuery } from '@tanstack/react-query';
import type { Status, UpdateInfo } from '@ws/shared';
import { api, errorText } from '../api';
import { useNow, useSnapshot } from '../queries';
import { linkTrouble, toast, useUi } from '../store';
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

// Filled, so they stay clear at this small size.
const GEAR = 'M9.89 4.39L10.21 1.55L13.79 1.55L14.11 4.39L15.89 5.13L18.12 3.34L20.66 5.88L18.87 8.11L19.61 9.89L22.45 10.21L22.45 13.79L19.61 14.11L18.87 15.89L20.66 18.12L18.12 20.66L15.89 18.87L14.11 19.61L13.79 22.45L10.21 22.45L9.89 19.61L8.11 18.87L5.88 20.66L3.34 18.12L5.13 15.89L4.39 14.11L1.55 13.79L1.55 10.21L4.39 9.89L5.13 8.11L3.34 5.88L5.88 3.34L8.11 5.13zM12 8.7a3.3 3.3 0 1 0 0 6.6 3.3 3.3 0 0 0 0-6.6z';
const HORN = 'M4 10v4h3.5L17 18.5v-13L7.5 10zM8 15l1.500 5M20.500 10v4';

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
      const did = tr('side.syncedSNewOne', { sec, fresh: r.fresh, handled: r.handled, staleCards: r.staleCards ? r.staleCards : '', hasStaleCards: !!r.staleCards, followed: r.followed ? r.followed : '', hasFollowed: !!r.followed });
      toast(r.errors.length ? tr('side.problems', { summary: did, errors: r.errors.join(tr('common.semicolon')) }) : did, r.errors.length > 0);
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  const on = busy || !!ib?.syncing;
  const last = ib?.last ? tr('side.lastSyncNewHandled', { time: new Date(ib.last.at).toLocaleTimeString(), fresh: ib.last.fresh, handled: ib.last.handled }) : tr('side.notSyncedByHand');
  return (
    <button type="button" className="btn sm" disabled={on} onClick={() => void go()}
      title={tr('side.pullTheLatestFrom', { waiting: ib?.waiting ? ib.waiting : '', hasWaiting: !!ib?.waiting, last })}>
      {on ? tr('side.syncing') : tr('side.syncNow')}{!on && ib?.waiting ? ` · ${ib.waiting}` : ''}
    </button>
  );
}

/** The usage panel says when a reading was made only once it is older than this. */
const OLD_READING = 10 * 60_000;

/** A part of the status panel: its name leads to its page, the short answer stands at the right. */
function Part({ to, name, note, bad = false, act, children }: { to: 'connectors' | 'models' | 'machine'; name: string; note?: ReactNode; bad?: boolean; act?: ReactNode; children?: ReactNode }) {
  return (
    <section className="st-part">
      <div className="st-h">
        {PHONE ? <b>{name}</b> : <Link to="/settings/$section" params={{ section: to }}><b>{name}</b><span className="st-go" aria-hidden>›</span></Link>}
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
export function UsagePart({ u }: { u: ClaudeUsage }) {
  const now = useNow(60_000);
  const five = pctOf(u, now), week = pctOf(u?.week, now);
  const list = useQuery({ queryKey: ['accounts'], queryFn: api.accounts, staleTime: 30_000, refetchInterval: (q) => ((q.state.data?.list.length ?? 0) > 1 ? 60_000 : false) }).data?.list ?? [];
  const several = list.length > 1;
  if (five == null && week == null && !several) return null;
  const a = u?.account;
  return (
    <Part to="models" name={tr('side.claudeUsage')} note={!several && (a?.org || a?.name || a?.email)}>
      {several ? list.map((x) => (
        <span key={x.id} className="usage-one">
          <span className="usage-who"><b>{x.email}</b>{x.primary && <span className="chip ok">{tr('common.primary')}</span>}<LoginChip a={x} now={now} />{x.signedIn && !x.on && <span className="chip off">{tr('common.disabled')}</span>}</span>
          <Limit name={tr('side.n5Hours')} l={x.five} now={now} />
          <Limit name={tr('common.thisWeek')} l={x.week} now={now} />
          {x.usageAt && now - Date.parse(x.usageAt) > OLD_READING && <span className="usage-note dim">{tr('side.updated', { usageAt: fmtAgo(x.usageAt, now) })}</span>}
        </span>
      )) : <>
        {five != null && <Limit name={tr('side.n5Hours')} l={{ usedPct: five, resetsAt: u?.resetsAt ?? null }} now={now} />}
        {week != null && <Limit name={tr('common.thisWeek')} l={{ usedPct: week, resetsAt: u?.week?.resetsAt ?? null }} now={now} />}
        {u?.at && now - Date.parse(u.at) > OLD_READING && <span className="usage-note dim">{tr('side.updated2', { at: fmtAgo(u.at, now) })}</span>}
      </>}
    </Part>
  );
}

/**
 * The checks of what LazyWhale and its sessions need (the workspace repo, GitHub, the connectors, each message channel),
 * each with its state, each service with its own checks under it (lib/connections.ts).
 */
export function ConnList({ list }: { list: Status['access'] }) {
  const word = (s: string) => (s === 'ok' ? tr('common.ok') : s === 'bad' ? tr('side.trouble') : tr('side.notConfirmed'));
  const state = (s: string) => <span className={`conn-state ${s === 'bad' ? 'bad' : 'dim'}`}>{word(s)}</span>;
  const fix = (a: Status['access'][number] | null) => a?.health.link && <a className="linky" href={safeHref(a.health.link)} target="_blank" rel="noopener noreferrer">{tr('side.fixIt')} ↗</a>;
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

/** The connections in one line; only those in trouble are named (all of them are on the Connectors page). */
function ConnectionsPart({ list }: { list: Status['access'] }) {
  const bad = list.filter((a) => a.health.state === 'bad'), ok = list.filter((a) => a.health.state === 'ok').length;
  return (
    <Part to="connectors" name={tr('side.connections')} bad={bad.length > 0} act={<Sync />}
      note={!list.length ? tr('common.noneYet') : bad.length ? tr('side.inTrouble', { n: bad.length }) : tr('side.ofOk', { ok, n: list.length })}>
      {bad.length > 0 && <ConnList list={bad} />}
    </Part>
  );
}

/** This computer in one line: CPU, memory, free disk; one past its line is red. */
function MachinePart({ m }: { m: NonNullable<Status['machine']> }) {
  const n = (bad: boolean, text: string) => <span className={bad ? 'bad' : ''}>{text}</span>;
  return (
    <Part to="machine" name={tr('common.thisComputer')}>
      <span className="st-line">{n(m.cpuPct >= FULL_CPU, `CPU ${m.cpuPct}%`)}{n(m.memUsedPct >= FULL_MEM, tr('side.memory', { memUsedPct: m.memUsedPct }))}{n(m.diskFreeGb < LOW_DISK_GB, tr('side.gbFree', { diskFreeGb: m.diskFreeGb }))}</span>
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
  const label = `${bad ? tr('side.statusSomethingNeedsA') : tr('side.statusAllGood')}${five != null ? tr('side.ofThe5Hour', { five: Math.round(five) }) : ''}`;
  return (
    <span className="status" ref={box}>
      <button type="button" className="side-mark" ref={btn} aria-expanded={open} aria-haspopup="dialog" aria-label={label} title={label} onClick={() => setOpen(!open)}>
        <i className={`side-dot ${bad ? 'bad' : st.access.length ? 'ok' : ''}`} aria-hidden />
        {shown == null ? tr('common.status') : <><span className="side-span">{five != null ? tr('side.n5H') : tr('side.week')}</span> <b className={shown >= NEARLY_FULL ? 'bad' : ''}>{Math.round(shown)}%</b></>}
      </button>
      {open && (
        // Going to one of its pages closes it; the sync button does not.
        <div className="usage-pop st-pop" role="dialog" aria-label={tr('common.status')} onClick={(e) => { if ((e.target as Element).closest('a')) setOpen(false); }}>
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
  const label = dark ? tr('side.switchToLight') : tr('side.switchToDark');
  return (
    <button type="button" className="theme-btn" title={label} aria-label={label} onClick={() => setTheme(dark ? 'light' : 'dark')}>
      {dark
        ? <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>
        : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>}
    </button>
  );
}

/** The page's link to the LazyWhale server: said only when it is not there, or when an update left this page behind. */
export function LostLink() {
  const connection = useUi((s) => s.connection), leaving = useUi((s) => s.leaving), older = useUi((s) => s.older);
  if (older) return <span className="side-line conn-lost" role="status"><i aria-hidden /><span>{tr('side.lazywhaleWasUpdated')}</span><button type="button" onClick={() => window.location.reload()}>{tr('side.refresh')}</button></span>;
  const text = leaving === 'update' ? tr('side.startingTheNewVersion') : leaving === 'restart' ? tr('side.restarting') : leaving === 'quit' ? tr('side.stoppingTheTasks')
    : connection === 'connecting' ? tr('side.connectingToLazywhale') : tr('side.lostTheLinkTo');
  return <span className={`side-line conn-lost ${connection === 'down' && !leaving ? 'bad' : ''}`} role="status"><span className="typing-dots" aria-hidden><i /><i /><i /></span><span>{text}</span></span>;
}

/** One line: a dot, what it is, and where to go. */
function Line({ bad, title, children, act }: { bad?: boolean; title?: string; children: ReactNode; act?: ReactNode }) {
  return <div className={`side-line ${bad ? 'bad' : ''}`} title={title}><i aria-hidden /><span>{children}</span>{act}</div>;
}

/** New versions, and an update that went wrong. Up to date: nothing; the version is in the settings (Updates, About). */
function UpdateLines({ u }: { u: UpdateInfo }) {
  const [busy, setBusy] = useState(false);
  const check = async () => { setBusy(true); try { await api.checkUpdate(); toast(tr('common.checked')); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  const see = (word: string) => <Link to="/settings/$section" params={{ section: 'updates' }}>{word}</Link>;
  if (u.state === 'updating' || busy) return <Line>{u.state === 'updating' ? tr('common.updating') : tr('common.checking')}</Line>;
  // The server wrote u.last in the language of that moment: "已更新…" or "Updated to …" both mean it went through.
  const updated = !!u.last && !!u.lastOk;
  const split = u.tracked && u.behind > 0 && u.ahead > 0;
  return (
    <>
      {u.error && <Line bad title={u.error} act={see(tr('side.look'))}>{tr('side.updateFailed')}</Line>}
      {u.last && <Line bad={!updated} title={u.last} act={see(updated ? tr('side.whatIsNew') : tr('side.look'))}>{updated ? u.last : tr('side.updateRolledBack')}</Line>}
      {u.mainBehind > 0 && u.branch !== u.main && <Line title={tr('common.hasUpdateOneOther', { main: u.main, mainBehind: u.mainBehind, branch: u.branch })} act={see(tr('side.look'))}>{tr('side.updateOneOtherOn', { mainBehind: u.mainBehind, main: u.main })}</Line>}
      {split
        // This checkout and origin have split: an update could only fail here, so it says so instead.
        ? <Line bad title={tr('side.hereAndOriginHave', { branch: u.branch, ahead: u.ahead, behind: u.behind })}
          act={<button type="button" onClick={() => void check()}>{tr('common.checkAgain')}</button>}>{tr('side.hasSplitFromOrigin', { branch: u.branch })}</Line>
        : u.behind > 0 && <Line act={see(tr('side.update'))}>{tr('side.aNewVersionIs')}</Line>}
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
  const lost = useUi(linkTrouble), now = useNow(60_000);
  const st = data?.status, u = st?.claudeUsage;
  const lone = data?.tasks.filter((t) => t.follow?.unattended) ?? [];
  const bad = st?.access.filter((a) => a.health.state === 'bad') ?? [];
  const full = ([[tr('common.n5Hour'), pctOf(u, now)], [tr('side.weekly'), pctOf(u?.week, now)]] as const).filter(([, p]) => p !== null && p >= NEARLY_FULL);
  const free = st?.machine && st.machine.diskFreeGb < LOW_DISK_GB ? st.machine.diskFreeGb : null;
  // One with a page that fixes it goes right there; else the Connectors page says what is wrong with each.
  const link = bad.length === 1 && bad[0]!.health.link;
  return (
    <div className="side-lines">
      {lost && <LostLink />}
      {bad.length > 0 && (
        <Line bad title={bad.map((a) => `${a.name}: ${a.health.text}`).join('\n')} act={link ? <a href={safeHref(link)} target="_blank" rel="noopener noreferrer">{tr('side.fixIt')}</a>
          : <Link to="/settings/$section" params={{ section: 'connectors' }}>{tr('side.fixIt')}</Link>}>
          {bad.length > 2 ? tr('side.connectionsInTrouble', { n: bad.length }) : tr('side.trouble2', { bad: bad.map((a) => a.name).join(tr('common.and')) })}
        </Line>
      )}
      {full.map(([name, p]) => <Line key={name} bad act={<Link to="/settings/$section" params={{ section: 'models' }}>{tr('side.look')}</Link>}>{tr('side.allowanceUsed', { name, percent: Math.round(p!) })}</Line>)}
      {free !== null && <Line bad act={<Link to="/settings/$section" params={{ section: 'machine' }}>{tr('side.cleanUp')}</Link>}>{tr('side.onlyGbOfDisk', { free })}</Line>}
      {lone.length > 0 && (
        <Line bad title={tr('side.openTasksWhoseSession')}>
          {tr('side.unattended')}{lone.slice(0, 2).map((t, i) => <span key={t.id}>{i > 0 && tr('common.and')}<TaskLink id={t.id} className="" /></span>)}{lone.length > 2 && tr('side.inAll', { n: lone.length })}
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
      <Link to="/" className="brand" title={tr('common.backToTheMain')}><img className="logo" src="/icon.png" alt="" style={{ width: '1.375rem', height: '1.375rem', borderRadius: '.375rem' }} /> LazyWhale</Link>
      {observe && <span className="chip you" title={tr('side.watchOnlyLazywhaleObserve')}>{tr('side.watchOnly')}</span>}
      <span className="grow" />
      <ThemeToggle />
    </div>
  );
}

/** One of the foot's pages: always with its name. */
function FootLink({ to, icon, name, title }: { to: '/settings' | '/feedback'; icon: string; name: string; title?: string }) {
  return (
    <Link to={to} className="navrow" title={title ?? name} aria-label={name}>
      <svg className="nav-ico" viewBox="0 0 24 24" width="1.0625rem" height="1.0625rem" fill="currentColor" fillRule="evenodd" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={icon} /></svg>
      <span className="nav-name">{name}</span>
    </Link>
  );
}

/**
 * One line at the foot of the column: Settings, Feedback while its plugin is on, and the status button, whose panel opens
 * upwards. The settings' own column is narrower and has Feedback in its list, so it does without (`feedback={false}`).
 */
export function FootRow({ feedback: wanted = true }: { feedback?: boolean }) {
  const st = useSnapshot().data?.status, feedback = useFeedbackOn() && wanted;
  return (
    <div className="side-foot">
      <FootLink to="/settings" icon={GEAR} name={tr('common.settings')} />
      {feedback && <FootLink to="/feedback" icon={HORN} name={tr('feedback.feedback')} title={tr('feedback.askForAChange')} />}
      <span className="grow" />
      {st && <StatusButton st={st} />}
    </div>
  );
}
export const SideFoot = () => <div className="board-f"><SideAlerts /><FootRow /></div>;

// Settings → This computer: CPU, memory, disk, what builds or tests now, and leftovers no live task owns. And About →
// Diagnostics: LazyWhale's own slots, health, budgets, model calls, gate classifier and action catalog.
import { HeavyLimit } from '../components/SettingsControls';
import { TaskLink } from '../components/TaskLink';
import { taskWords } from '../lib/taskWords';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { api, errorText } from '../api';
import { useSnapshot } from '../queries';
import { toast } from '../store';
import { fmtAgo, fmtTime, home, LOW_DISK_GB } from '../lib/format';
import { copyText } from '../lib/clipboard';
import { tr, pick, byLanguage } from '../lib/i18n';
import { useState } from 'react';
import type { BudgetId, BudgetStatus, CatalogShape, HeavyRun, Status } from '@ws/shared';

const KIND: Record<string, string> = byLanguage<Record<string, string>>(() => ({
  worktree: 'worktree',
  'wt-dir': tr('machine.wtDirectory'),
  tmux: tr('common.tmuxWindow'),
  claude: tr('common.claudeProcess'),
  'task-dir': tr('machine.taskDirectory'),
}));

const BUDGET_LABEL: Record<BudgetId, () => string> = {
  cpu: () => tr('machine.lazywhalesCpu'), rss: () => tr('machine.lazywhalesMemory'), loop: () => tr('machine.eventLoopDelayP99'),
  snapshot: () => tr('machine.pageSnapshot'), push: () => tr('machine.liveUpdateAverage'), llm: () => tr('machine.backgroundModelCalls'),
  children: () => tr('machine.childProcesses'), db: () => tr('machine.database'),
};
const BUDGET_HINT: Record<BudgetId, () => string> = {
  cpu: () => tr('machine.overTheLastMinute'),
  rss: () => tr('machine.theServerProcessItself'),
  loop: () => tr('machine.howLongTheServer'),
  snapshot: () => tr('machine.everythingThePageGets'),
  push: () => tr('machine.whatEachLaterChange'),
  llm: () => tr('machine.backgroundClaudeCallsRunning'),
  children: () => tr('machine.theServersOwnChild'),
  db: () => tr('machine.theDatabaseAndIts'),
};

/**
 * The gate's two classifiers side by side (app/server/src/core/gateShadow.ts): every tool call is classified by the old
 * classifier and by the action adapters; one of them decides (gate.classifier, sent as `classifier`); how often they
 * agree, and the last differences.
 */
function GateShadowPanel() {
  const s = useQuery({ queryKey: ['gate-shadow'], queryFn: api.gateShadow, staleTime: 60_000, refetchInterval: 60_000 }).data;
  const [all, setAll] = useState(false);
  if (!s) return null;
  const adapters = s.classifier === 'adapters';
  const shown = all ? s.last : s.last.filter((d) => !d.expected);
  return (
    <>
      <h2 className="sub-h">{adapters ? tr('machine.gateClassifierAdaptersDecide') : tr('machine.gateClassifierShadow')} <span className="dim small">{tr('machine.since', { since: fmtTime(s.since) })}</span></h2>
      <p className="dim small">{adapters
        ? tr('machine.switchedTheAdapterClassifier')
        : tr('machine.theOldClassifierStill')}</p>
      <p className="small">
        <span className="chip">{tr('machine.compared', { compared: s.compared })}</span>{' '}
        <span className={`chip ${s.diffs ? 'bad' : 'ok'}`}>{tr('machine.unexpected', { diffs: s.diffs })}</span>{' '}
        <span className="chip">{tr('machine.expectedAnUnknownConnector', { expected: s.expected })}</span>{' '}
        {s.last.some((d) => d.expected) && <button type="button" className="linky small plainbtn" onClick={() => setAll((v) => !v)}>{all ? tr('machine.unexpectedOnly') : tr('machine.showAll')}</button>}
      </p>
      {shown.length > 0 && (
        <table className="tbl">
          <thead><tr><th>{tr('machine.when')}</th><th>{tr('common.tool')}</th><th>{tr('machine.old')}</th><th>{tr('machine.new')}</th></tr></thead>
          <tbody>
            {shown.map((d) => (
              <tr key={d.at + d.tool}>
                <td className="small">{fmtTime(d.at)}{d.task ? ` · ${taskWords(d.task)}` : ''}</td>
                <td className="mono small">{d.tool}</td>
                <td className="mono small">{d.legacy.answer}{d.legacy.target ? ` → ${d.legacy.target}` : ''}</td>
                <td className="mono small">{d.adapters.answer}{d.adapters.adapter ? ` · ${d.adapters.adapter}` : ''}{d.adapters.target ? ` → ${d.adapters.target}` : ''}{d.fields?.length ? <span className="dim">{tr('machine.differs', { fields: d.fields.join(tr('common.and')) })}</span> : null}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

/** LazyWhale against its budgets (app/server/src/core/budget.ts), read with the machine status every minute. */
function Budgets({ b }: { b: BudgetStatus }) {
  const backups = useQuery({ queryKey: ['backups'], queryFn: api.backups, staleTime: 60_000 }).data ?? [];
  return (
    <>
      <h2 className="sub-h">{tr('machine.budgets')} <span className="dim small">{tr('machine.pageOneOtherOpen', { at: fmtTime(b.at), viewers: b.viewers })}</span></h2>
      <p className="dim small">{tr('machine.howMuchLazywhaleItself')}</p>
      <table className="tbl">
        <thead><tr><th>{tr('machine.what')}</th><th>{tr('common.now')}</th><th>{tr('machine.limit')}</th><th>{tr('machine.state')}</th></tr></thead>
        <tbody>
          {b.readings.map((r) => (
            <tr key={r.id}>
              <td><div>{BUDGET_LABEL[r.id]()}</div><div className="dim small">{BUDGET_HINT[r.id]()}</div></td>
              <td className="mono small">{r.value}{r.unit === '%' ? '%' : r.unit ? ` ${r.unit}` : ''}</td>
              <td className="mono small">{r.limit}{r.unit === '%' ? '%' : r.unit ? ` ${r.unit}` : ''}</td>
              <td>{r.overSince ? <span className="chip bad">{tr('machine.overSince', { overSince: fmtTime(r.overSince) })}</span> : <span className="chip ok">{tr('common.ok')}</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="dim small">{tr('machine.databaseCopiesOneA')}{backups.length ? backups.map((x) => `${fmtTime(x.at)} (${x.mb} MB)`).join(' · ') : tr('machine.noneYet')}</p>
    </>
  );
}

/**
 * Session slots (app/server/src/core/slots.ts): how many task sessions are awake and hold a slot, the tasks you lined up
 * next, the messages kept for sleeping sessions, and whether low memory holds automatic starts.
 */
function Slots() {
  const s = useQuery({ queryKey: ['slots'], queryFn: api.slots, staleTime: 5_000, refetchInterval: 15_000 }).data;
  if (!s) return null;
  return (
    <section className="slots" aria-label={tr('machine.sessionSlots')}>
      <h2 className="sub-h">{tr('machine.sessionSlots')} <span className="dim small">{tr('machine.ofInUseAwake', { active: s.active, max: s.max, awake: s.awake, memoryPct: s.memoryPct })}</span></h2>
      {s.memoryBrake && <p className="small bad">{tr('machine.memoryIsNearlyFull')}</p>}
      {s.slots.length > 0 && (
        <p className="small slots-row"><span className="dim">{tr('machine.holdingASlot')}</span>
          {s.slots.map((x) => <TaskLink key={x.session} id={x.task} after={x.handsOn ? ' ✋' : ''} />)}
        </p>
      )}
      {s.upNext.length > 0 && (
        <p className="small slots-row"><span className="dim">{tr('machine.linedUpNext')}</span>
          {s.upNext.map((t, i) => (
            <span key={t} className="chip">
              <Link to="/task/$id" params={{ id: t }} className="link">{i + 1}. {taskWords(t)}</Link>
              <button type="button" className="x" aria-label={tr('machine.takeOutOfThe', { task: t })} onClick={() => void api.upNext(t, 'remove').then(() => toast(tr('common.takenOutOfThe')), (e) => toast(errorText(e)))}>×</button>
            </span>
          ))}
        </p>
      )}
      {s.queued.length > 0 && (
        <p className="small slots-row"><span className="dim">{tr('machine.messagesWaitingForA')}</span>
          {s.queued.map((x) => (x.task ? <TaskLink key={x.session} id={x.task} after={` × ${x.n}`} /> : null))}
        </p>
      )}
    </section>
  );
}

/**
 * Health (app/server/src/core/doctor.ts): what is wrong with the settings, what LazyWhale needs on this Mac, its sign-ins, and
 * the plugins that are off or failed with the reason. Everything fine: one line.
 */
function Health() {
  const d = useQuery({ queryKey: ['doctor'], queryFn: api.doctor, staleTime: 60_000, refetchInterval: 5 * 60_000 }).data;
  if (!d) return null;
  const issues = [...d.config.map((c) => ({ level: c.level === 'error' ? 'bad' : 'warn', text: c.text, fix: undefined as string | undefined })), ...d.checks.filter((c) => c.level !== 'ok')];
  const down = d.plugins.filter((p) => p.state !== 'running');
  return (
    <section className="health" aria-label={tr('machine.health')}>
      <h2 className="sub-h">{tr('machine.health')} <span className={`chip ${d.bad ? 'bad' : d.warn ? 'work' : 'ok'}`}>{d.bad ? tr('machine.problemOneOther', { bad: d.bad }) : d.warn ? tr('machine.warningOneOther', { warn: d.warn }) : tr('machine.allGood')}</span>
        <span className="dim small"> {home(d.configFile)}{d.observe ? tr('machine.watchOnly') : ''}</span></h2>
      {issues.length > 0 && (
        <ul className="health-list small">
          {issues.map((c, i) => <li key={i} className={c.level}><span className="dot" aria-hidden /> {c.text}{c.fix ? <span className="dim"> → {c.fix}</span> : null}</li>)}
        </ul>
      )}
      <p className="small slots-row"><span className="dim">{tr('machine.ok')}</span>{d.checks.filter((c) => c.level === 'ok').map((c, i) => <span key={i} className="chip">{taskWords(c.text ?? '')}</span>)}</p>
      {down.length > 0 && (
        <ul className="health-list small">
          {down.map((p) => <li key={p.id} className={p.state === 'failed' ? 'bad' : 'off'}><span className="dot" aria-hidden /> {tr('machine.plugin', { name: pick(p.name) })}: {p.state === 'failed' ? tr('machine.failedToStart') : tr('machine.notRunning')}{p.why ? <span className="dim"> · {p.why}</span> : null}</li>)}
        </ul>
      )}
    </section>
  );
}

/** LazyWhale's own one-shot model calls, by who made them: where the background tokens go. */
/** A heading of the page's layers: what you look at most comes first. */
const Group = ({ title, note }: { title: string; note?: React.ReactNode }) => <h2 className="mach-group">{title}{note && <span className="dim small">{note}</span>}</h2>;

/** A part of the page that is seldom read: one line until it is opened. `open`: opened from the start (something in it needs a look). */
function Fold({ title, note, tone, open = false, children }: { title: string; note?: string; tone?: 'ok' | 'bad' | 'work'; open?: boolean; children: React.ReactNode }) {
  return (
    <details className="fold" open={open}>
      <summary><span className="fold-t">{title}</span>{note && <span className={`chip ${tone ?? 'off'}`}>{note}</span>}</summary>
      <div className="fold-b">{children}</div>
    </details>
  );
}

/** One reading as a card: the number, a bar, and two lines of what it is made of. Past its line, the card turns red. */
function Meter({ label, pct, bad, lines }: { label: string; pct: number; bad: boolean; lines: React.ReactNode[] }) {
  return (
    <div className={`meter ${bad ? 'bad' : ''}`}>
      <div className="meter-h"><span className="meter-l">{label}</span><span className="meter-n">{pct}%</span></div>
      <div className="meter-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={label}><i style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} /></div>
      {lines.map((l, i) => <div key={i} className="small dim">{l}</div>)}
    </div>
  );
}

/** CPU, memory and disk of this machine, now (the status collector reads them every minute). */
function Resources({ m, leftoverGb }: { m: NonNullable<Status['machine']>; leftoverGb: number }) {
  const diskPct = m.diskTotalGb ? Math.round(((m.diskTotalGb - m.diskFreeGb) / m.diskTotalGb) * 100) : 0;
  const memUsedGb = Math.round((m.memTotalGb * m.memUsedPct) / 100);
  return (
    <div className="meters">
      <Meter label="CPU" pct={m.cpuPct} bad={m.cpuPct >= 85} lines={[
        m.load !== undefined ? tr('machine.loadOnCores', { load: m.load, cores: m.cores }) : '',
        tr('machine.claudeProcessOneOther', { claudeProcs: m.claudeProcs }),
      ]} />
      <Meter label={tr('machine.memory')} pct={m.memUsedPct} bad={m.memUsedPct >= 88} lines={[
        tr('machine.ofGb', { memUsedGb, memTotalGb: m.memTotalGb }),
        m.swapGb !== undefined ? tr('machine.swapGb', { swapGb: m.swapGb }) : '',
      ]} />
      <Meter label={tr('machine.disk')} pct={diskPct} bad={m.diskFreeGb < LOW_DISK_GB} lines={[
        tr('machine.ofGbFree', { diskFreeGb: m.diskFreeGb, diskTotalGb: m.diskTotalGb }),
        leftoverGb >= 0.1 ? <a className="linky" href="#leftovers" onClick={() => { const d = document.getElementById('leftovers') as HTMLDetailsElement | null; if (d) d.open = true; }}>{tr('machine.gbCanBeCleaned', { leftoverGb: leftoverGb.toFixed(1) })}</a> : tr('machine.nothingToCleanUp'),
      ]} />
    </div>
  );
}

/**
 * Builds and test runs in their line (the heavy plugin): which run now and which wait, each with its task and command.
 */
function HeavySection({ titleOf }: { titleOf: (task: string) => string | undefined }) {
  const h = useQuery({ queryKey: ['heavy'], queryFn: api.heavy, refetchInterval: (q) => (q.state.data ? 5000 : false), retry: false }).data;
  if (!h) return null;
  const row = (r: HeavyRun, i: number, waiting: boolean) => (
    <div key={`${waiting ? 'w' : 'r'}${i}`} className="heavy-run">
      <span className={`chip ${waiting ? 'off' : 'work'}`}>{waiting ? tr('machine.inLine2', { place: i + 1 }) : tr('common.running')}</span>
      {r.task ? <TaskLink id={r.task} /> : <span className="chip">{tr('machine.noTask')}</span>}
      <span className="heavy-t">{(r.task && titleOf(r.task)) || ''}</span>
      <code className="heavy-cmd" title={r.cmd}>{r.cmd}</code>
      <span className="small dim">{waiting ? tr('machine.joined', { since: fmtAgo(r.since) }) : tr('machine.started', { since: fmtAgo(r.since) })}</span>
    </div>
  );
  return (
    <>
      <Group title={tr('machine.heavyRunsBuildsAnd')} note={<>{tr('machine.atMostAtOnce', { n: h.running.length, waiting: h.waiting.length })}<HeavyLimit value={h.limit} /></>} />
      <div className={`runs-box ${h.running.length ? 'held' : ''}`}>
        {h.running.length + h.waiting.length === 0
          ? <div className="runs-box-h"><span className="chip ok">{tr('machine.free')}</span><span className="dim small">{tr('machine.noTaskIsBuilding')}</span></div>
          : <>{h.running.map((r, i) => row(r, i, false))}{h.waiting.map((r, i) => row(r, i, true))}</>}
      </div>
    </>
  );
}

function LlmUsagePanel() {
  const [hours, setHours] = useState(24);
  const u = useQuery({ queryKey: ['llm-usage', hours], queryFn: () => api.llmUsage(hours), staleTime: 30_000, refetchInterval: 60_000 }).data;
  if (!u) return null;
  const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
  const total = u.rows.reduce((a, r) => ({ calls: a.calls + r.calls, cost: a.cost + r.costUsd }), { calls: 0, cost: 0 });
  return (
    <>
      <h2 className="sub-h">{tr('machine.lazywhalesOwnModelCalls')} <span className="dim small">
        {tr('machine.lastHCallsAbout', { hours, calls: total.calls, cost: total.cost.toFixed(2) })}
        {' '}<button type="button" className="plainbtn linky" onClick={() => setHours(hours === 24 ? 168 : 24)}>{hours === 24 ? tr('machine.show7Days') : tr('machine.show24Hours')}</button></span></h2>
      {u.held && <p className="src-err small">{u.held.text}</p>}
      <p className="dim small">{tr('machine.theBackgroundClaudeP')}</p>
      {u.rows.length ? (
        <table className="tbl">
          <thead><tr><th>{tr('machine.caller')}</th><th>{tr('common.model')}</th><th>{tr('machine.calls')}</th><th>{tr('common.failed')}</th><th>{tr('machine.cost')}</th><th>{tr('machine.input')}</th><th>{tr('machine.cacheWrite')}</th><th>{tr('machine.cacheRead')}</th><th>{tr('machine.output')}</th><th>{tr('machine.avgTime')}</th></tr></thead>
          <tbody>{u.rows.map((r) => (
            <tr key={`${r.who}/${r.model}`}><td className="mono">{r.who}</td><td>{r.model}</td><td>{r.calls}</td><td>{r.failed || ''}</td><td>${r.costUsd.toFixed(2)}</td><td>{k(r.input)}</td><td>{k(r.cacheWrite)}</td><td>{k(r.cacheRead)}</td><td>{k(r.output)}</td><td>{(r.avgMs / 1000).toFixed(0)} s</td></tr>
          ))}</tbody>
        </table>
      ) : <p className="dim small">{tr('machine.noCallInThis')}</p>}
    </>
  );
}

/** The action catalog in use: where it was read, what was not loaded, and how many actions each entry took in 30 days. */
function CatalogPanel() {
  const q = useQuery({ queryKey: ['gate-catalog'], queryFn: api.catalog, staleTime: 30_000 });
  const c = q.data;
  if (!c) return <p className="dim small">{tr('common.loading2')}</p>;
  const GRANT: Record<string, string> = { none: tr('machine.alwaysWaits'), step: tr('machine.mayBeAStep'), named: tr('machine.onceWhenNamed') };
  const inCat = c.writes - c.custom;
  return (
    <>
      <p className="dim small">
        {tr('machine.everyOutwardWriteHas')}
        {' '}{c.commit ? tr('machine.readAt', { ref: c.ref, commit: c.commit.slice(0, 9) }) : ''}
        {' '}<button className="btn sm" type="button" onClick={async () => { try { await api.catalogReload(); await q.refetch(); } catch (e) { toast(errorText(e), true); } }}>{tr('common.readAgain')}</button>
      </p>
      {c.problem && <p className="small you-ink">{tr('machine.noCatalogWasRead', { problem: c.problem })}</p>}
      {c.writes > 0 && <p className="small">{tr('machine.writesInTheLast', { writes: c.writes, inCat, inCat2: Math.round(inCat / c.writes * 100), custom: c.custom })}</p>}
      {c.rejected.length > 0 && (
        <table className="tbl">
          <thead><tr><th>{tr('machine.notLoaded')}</th><th>{tr('machine.file')}</th><th>{tr('machine.why')}</th></tr></thead>
          <tbody>{c.rejected.map((r) => <tr key={`${r.file}:${r.id}`}><td className="mono small">{r.id}</td><td className="mono small">{r.file}</td><td className="small">{taskWords(r.why ?? '')}</td></tr>)}</tbody>
        </table>
      )}
      {c.actions.length > 0 && (
        <table className="tbl">
          <thead><tr><th>{tr('common.action')}</th><th>id</th><th>{tr('machine.class')}</th><th>{tr('machine.withoutACard')}</th><th>{tr('machine.n30Days')}</th><th>{tr('machine.rejected')}</th></tr></thead>
          <tbody>
            {c.actions.map((a) => (
              <tr key={a.id}>
                <td className="small">{taskWords(a.title ?? '')}</td><td className="mono small">{a.id}</td><td className="mono small">{a.cls}</td>
                <td className="small" title={tr('machine.writesTextNotifiesAttests', { text: a.effects.text, notifies: a.effects.notifies, attests: a.effects.attests, reversible: a.effects.reversible, hasText: !!a.effects.text, hasNotifies: !!a.effects.notifies, hasAttests: !!a.effects.attests, hasReversible: !!a.effects.reversible })}>{GRANT[a.grant]}</td>
                <td className="mono small">{a.n || ''}</td><td className="mono small">{a.rejected || ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {c.commit && <ShapesPanel />}
    </>
  );
}

/**
 * The writes of the last 30 days that are in no catalog entry, by shape (step 2 of the catalog plan). Three kinds,
 * told apart by code: candidates for the catalog, catalog actions written in a way that cannot be read with
 * certainty, and lines the gate held that contain no write.
 */
function ShapesPanel() {
  const q = useQuery({ queryKey: ['gate-catalog-shapes'], queryFn: api.catalogShapes, staleTime: 30_000 });
  const [busy, setBusy] = useState('');
  const [showIgnored, setShowIgnored] = useState(false);
  const all = q.data;
  if (!all) return <p className="dim small">{tr('machine.readingTheWritesOutside')}</p>;
  if (!all.length) return <p className="dim small">{tr('machine.noWriteOutsideThe')}</p>;
  const act = async (key: string, f: () => Promise<unknown>) => { setBusy(key); try { await f(); await q.refetch(); } catch (e) { toast(errorText(e), true); } finally { setBusy(''); } };
  const sum = (rows: CatalogShape[]) => rows.reduce((s, r) => s + r.n, 0);
  const KIND: { why: CatalogShape['why']; title: string; note: string }[] = [
    { why: 'unmatched', title: tr('machine.candidatesForTheCatalog'), note: tr('machine.writesNoEntryRecognizes') },
    { why: 'wrapped', title: tr('machine.catalogActionsWrittenIn'), note: tr('machine.takenAloneTheCommand') },
    { why: 'no_write', title: tr('machine.heldByTheGate'), note: tr('machine.noSingleCommandIn') },
  ];
  const shown = all.filter((s) => showIgnored || !s.ignored);
  const nIgnored = all.filter((s) => s.ignored).length;
  return (
    <>
      <h3 className="small">{tr('machine.writesOutsideTheCatalog', { all: sum(all), n: all.length })}</h3>
      {KIND.map((k) => {
        const rows = shown.filter((s) => s.why === k.why);
        if (!rows.length) return null;
        return (
          <div key={k.why}>
            <p className="small"><b>{k.title}</b> · {tr('machine.inShapes', { rows: sum(rows), n: rows.length })}<br /><span className="dim">{k.note}</span></p>
            <table className="tbl">
              <thead><tr><th>{tr('machine.shape')}</th><th>{tr('machine.n30Days2')}</th><th>{tr('machine.n7Days')}</th><th>{tr('machine.ran')}</th><th>{tr('machine.last')}</th><th></th></tr></thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.key} className={s.ignored || (k.why === 'unmatched' && !s.n7) ? 'dim' : ''}>
                    <td className="small">
                      <details>
                        <summary className="mono">{s.would ? <>{s.would} <span className="dim">· {s.text}</span></> : s.text}</summary>
                        {s.examples.map((e) => (
                          <p key={e.id} className="mono small dim" style={{ wordBreak: 'break-all' }}>
                            {e.id}{e.task && <> · <Link to="/task/$id" params={{ id: e.task }} className="linky">{taskWords(e.task)}</Link></>} · {e.state} · {fmtTime(e.at)}<br />{e.line}
                          </p>
                        ))}
                      </details>
                    </td>
                    <td className="mono small">{s.n}</td><td className="mono small">{s.n7 || ''}</td><td className="mono small">{s.executed || ''}</td><td className="small">{fmtAgo(s.last)}</td>
                    <td className="small">
                      {k.why === 'unmatched' && !s.ignored && (s.draftTask
                        ? <Link to="/task/$id" params={{ id: s.draftTask }} className="chip link">{tr('machine.draftingIn', { draftTask: s.draftTask })}</Link>
                        : <button className="btn sm" type="button" disabled={busy === s.key} title={tr('machine.opensATaskIts')} onClick={() => act(s.key, () => api.catalogShapeDraft(s.key))}>{tr('machine.draftAnEntry')}</button>)}
                      {' '}{k.why === 'unmatched' && <button className="btn sm" type="button" disabled={busy === s.key} title={tr('machine.markAsNotFor')} onClick={() => act(s.key, () => api.catalogShapeIgnore(s.key, !s.ignored))}>{s.ignored ? tr('machine.restore') : tr('machine.notForTheCatalog')}</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
      {nIgnored > 0 && <p className="small"><button className="btn sm" type="button" onClick={() => setShowIgnored(!showIgnored)}>{showIgnored ? tr('machine.hideTheMarkedOnes') : tr('machine.showTheMarkedAs', { nIgnored })}</button></p>}
    </>
  );
}

/** Settings → This computer (routes/Settings.tsx draws its title). */
export function Machine() {
  const { data } = useSnapshot();
  const [sweeping, setSweeping] = useState(false);
  const orphans = data?.orphans ?? [];
  const totalMb = orphans.reduce((s, o) => s + (o.sizeMb ?? 0), 0);
  // The disk the leftovers sit on (status collector, every minute): how much is free, out of how much.
  const m = data?.status.machine ?? null;
  return (
    <div className="mach">
      {m && <><Group title={tr('machine.resources')} note={tr('machine.readEveryMinute')} /><Resources m={m} leftoverGb={totalMb / 1024} /></>}
      <HeavySection titleOf={(id) => data?.tasks.find((t) => t.id === id)?.title} />
      <Group title={tr('machine.cleanUp')} />
      <details className="fold" id="leftovers" open={orphans.length > 0}>
        <summary><span className="fold-t">{tr('machine.canBeCleanedUp')}</span><span className={`chip ${orphans.length ? 'work' : 'off'}`}>{tr('machine.itemsGb', { n: orphans.length, totalMb: (totalMb / 1024).toFixed(1) })}</span></summary>
        <div className="fold-b">
      <p className="dim small">{tr('machine.thingsNoRunningTask')}</p>
      <div className="btns">
        <button className="btn" type="button" disabled={sweeping} onClick={async () => { setSweeping(true); try { await api.sweep(); } catch (e) { toast(errorText(e), true); } finally { setSweeping(false); } }}>{sweeping ? tr('machine.scanning') : tr('machine.scanNow')}</button>
      </div>
      <table className="tbl">
        <thead><tr><th>{tr('common.type')}</th><th>{tr('machine.path')}</th><th>{tr('machine.details')}</th><th>{tr('common.size')}</th><th>{tr('machine.ageDays')}</th><th /></tr></thead>
        <tbody>
          {orphans.map((o) => (
            <tr key={o.id}>
              <td>{KIND[o.kind] ?? o.kind}</td>
              <td className="mono small">{home(o.path)}</td>
              <td className="small">{o.detail}</td>
              <td className="mono small">{o.sizeMb != null ? `${o.sizeMb} MB` : ''}</td>
              <td className="mono small">{o.ageDays ?? ''}</td>
              <td>
                {o.removable ? (
                  <button className="btn sm" type="button" onClick={async () => { const r = await api.removeOrphan(o.id); toast(r.ok ? tr('common.deleted') : r.error ?? tr('machine.couldNotDeleteIt'), !r.ok); }}>{tr('common.delete')}</button>
                ) : o.command ? (
                  <button className="btn sm" type="button" title={o.command} onClick={async () => toast((await copyText(o.command!)) ? tr('machine.commandCopied') : tr('common.copyFailed'), false)}>{tr('machine.copyCommand')}</button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {orphans.length === 0 && <p className="dim small">{tr('machine.notScannedYetOr')}</p>}
        </div>
      </details>
    </div>
  );
}

/** Settings → About → Diagnostics: how LazyWhale itself is doing, for when something seems off. */
export function Diagnostics() {
  const b = useSnapshot().data?.status.budget;
  const over = b?.readings.filter((r) => r.overSince).length ?? 0;
  return (
    <div className="mach">
      <div className="mach-two"><Slots /><Health /></div>
      {b && <Fold title={tr('machine.budgets')} note={over ? tr('machine.over', { over }) : tr('common.ok')} tone={over ? 'bad' : 'ok'} open={over > 0}><Budgets b={b} /></Fold>}
      <Fold title={tr('machine.lazywhalesOwnModelCalls')}><LlmUsagePanel /></Fold>
      <Fold title={tr('machine.gateClassifier')}><GateShadowPanel /></Fold>
      <Fold title={tr('machine.actionCatalog')}><CatalogPanel /></Fold>
    </div>
  );
}

// The Automations tab of the LazyWhale page: work LazyWhale starts on a schedule (app/server/src/plugins/cron/). Each job's schedule,
// next run and runs; a new one is said in a sentence, looked at and tried once; change, dry run, turn on, pause, run now, delete.
import { TaskLink } from '../components/TaskLink';
import { taskWords } from '../lib/taskWords';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { cronShape, nextRuns, parseCron, scheduleWords, whenWords, type CronJob, type CronRun, type CronOverlap, type TaskState } from '@ws/shared';
import { api, errorText, type CronFields } from '../api';
import { toast } from '../store';
import { tr } from '../lib/i18n';
import { confirmed } from '../lib/confirmed';
import { fmtAgo, STATE_LABEL, STATE_TONE } from '../lib/format';
import { useNow, useSnapshot } from '../queries';
import { Markdown } from '../components/Markdown';
import { ReplyBox } from '../components/ReplyBox';
import { setDraft, useForm } from '../lib/drafts';

type Day = 0 | 1 | 2 | 3 | 4 | 5 | 6;
export const fmtWhen = (iso: string | null | undefined): string => whenWords(iso, tr);
const inWords = (iso: string, now: number) => {
  const m = Math.round((Date.parse(iso) - now) / 60_000);
  if (m <= 0) return tr('common.now2');
  if (m < 60) return tr('cron.inMin', { minutes: m });
  if (m < 48 * 60) return tr('cron.inH', { hours: Math.round(m / 60) });
  return tr('cron.inD', { days: Math.round(m / 1440) });
};
export const cronWords = (expr: string): string => scheduleWords(expr, tr);

const OVERLAP: [CronOverlap, () => string][] = [
  ['run', () => tr('cron.startAnywayDefault')],
  ['skip', () => tr('cron.skipThisRun')],
  ['replace', () => tr('cron.dropTheEarlierRun')],
];
const KIND: Record<CronRun['kind'], () => string> = { scheduled: () => tr('cron.scheduled'), manual: () => tr('cron.runNow'), dry: () => tr('cron.kindTrial') };

const WEEK: Day[] = [1, 2, 3, 4, 5, 6, 0];
type Often = 'day' | 'weekdays' | 'week' | 'month' | 'hour';
const OFTEN: [Often, () => string][] = [
  ['day', () => tr('cron.everyDay')],
  ['weekdays', () => tr('cron.everyWeekday')],
  ['week', () => tr('cron.everyWeek')],
  ['month', () => tr('cron.everyMonth')],
  ['hour', () => tr('cron.everyHour')],
];

/**
 * When it runs, without a cron expression: how often, which days, what time. A schedule these cannot say (two times a
 * day, every 15 minutes) stands in the list in words, and stays until another is picked.
 */
function When({ value, onChange }: { value: string; onChange: (expr: string) => void }) {
  // The days stay open to choose while they happen to be Monday to Friday.
  const [byDay, setByDay] = useState(false);
  const c = cronShape(value), times = 'times' in c ? c.times : [];
  const often: Often | 'as' | '' = !value.trim() ? '' : c.kind === 'hour' ? 'hour'
    : times.length !== 1 || (c.kind === 'month' && c.days.length !== 1) ? 'as'
      : c.kind === 'week' || c.kind === 'weekends' || (c.kind === 'weekdays' && byDay) ? 'week' : c.kind === 'day' || c.kind === 'weekdays' || c.kind === 'month' ? c.kind : 'as';
  const time = times[0] ?? '09:00';
  const days: number[] = c.kind === 'weekends' ? [0, 6] : c.kind === 'weekdays' ? [1, 2, 3, 4, 5] : c.kind === 'week' ? c.days : [1];
  const date = c.kind === 'month' ? c.days[0]! : 1;
  const write = (o: Often, at = time, on = days, d = date) => {
    const [h, m] = at.split(':').map(Number);
    setByDay(o === 'week');
    onChange(o === 'hour' ? '0 * * * *' : `${m} ${h} ${o === 'month' ? d : '*'} * ${o === 'weekdays' ? '1-5' : o === 'week' ? [...on].sort((x, y) => x - y).join(',') : '*'}`);
  };
  const o = often === 'as' || !often ? null : often;
  return (
    <div className="cron-pick">
      <select aria-label={tr('cron.howOften')} value={often} onChange={(e) => write(e.target.value as Often)}>
        {often === '' && <option value="" disabled>{tr('cron.howOften')}</option>}
        {often === 'as' && <option value="as" disabled>{cronWords(value)}</option>}
        {OFTEN.map(([v, l]) => <option key={v} value={v}>{l()}</option>)}
      </select>
      {o === 'week' && (
        <span className="cron-days" role="group" aria-label={tr('cron.whichDays')}>
          {WEEK.map((d) => {
            const on = days.includes(d);
            return <button key={d} type="button" className="btn sm" aria-pressed={on} disabled={on && days.length === 1} onClick={() => write('week', time, on ? days.filter((x) => x !== d) : [...days, d])}>{tr(`cron.dayShort${d}`)}</button>;
          })}
        </span>
      )}
      {o === 'month' && (
        <select aria-label={tr('cron.whichDay')} value={date} onChange={(e) => write('month', time, days, Number(e.target.value))}>
          {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{tr('cron.dayOfMonth', { d })}</option>)}
        </select>
      )}
      {o && o !== 'hour' && <input className="input" type="time" aria-label={tr('cron.whatTime')} value={time} onChange={(e) => { if (e.target.value) write(o, e.target.value); }} />}
    </div>
  );
}

const BLANK: CronFields = { name: '', schedule: '', goal: '', template: 'generic', overlap: 'run', tags: [] };

/**
 * A job you change, or a new one you fill in yourself: its name, when, and what each run does; the rest is folded away.
 * A new one is saved as a draft, as a rule with a trial run at once. An existing one can be changed by saying how.
 */
function JobForm({ job, templates, saved, back }: { job?: CronJob; templates: { id: string; label: string }[]; saved: () => void; back: () => void }) {
  const start: CronFields = job ? { name: job.name, schedule: job.schedule, goal: job.goal, template: job.template, overlap: job.overlap, tags: job.tags } : BLANK;
  const [{ typedTags: tags, ...f }, setF, drop] = useForm<CronFields & { typedTags: string }>(`automation-form:${job?.id ?? 'new'}`, { ...start, typedTags: start.tags.join(', ') });
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k: keyof CronFields) => (e: { target: { value: string } }) => setF({ [k]: e.target.value });
  const p = parseCron(f.schedule);
  const next = p.ok ? nextRuns(p.spec, new Date(), 3) : [];
  const ok = f.name.trim() && f.goal.trim() && p.ok;
  const save = async (dryRun: boolean) => {
    setBusy(true);
    const body = { ...f, tags: tags.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean) };
    try {
      if (job) { await api.cronEdit(job.id, body); if (dryRun) await api.cronDo(job.id, 'dry'); }
      else await api.cronCreate({ ...body, dryRun });
      toast(dryRun ? tr('cron.savedTheDryRun') : tr('cron.saved'));
      drop(); saved();
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <div className="card cron-form">
      {job && <ReplyBox draft={`automation:${job.id}`} className="cron-say" minRows={2} placeholder={tr('cron.sayWhatToChange')} sendLabel={tr('cron.changeIt')}
        onSend={async (text) => { const { ask, note: n, ...to } = await api.cronUnderstand(text, f); setNote(ask || n); if (ask) return false; setF(to); }} />}
      {note && <p className="small cron-attn" role="status">{note}</p>}
      <label className="small dim">{tr('common.name')}
        <input className="input" type="text" value={f.name} placeholder={tr('cron.eGDailyStatus')} onChange={set('name')} /></label>
      <div className="cron-field"><span className="small dim">{tr('cron.when')}</span>
        <When value={f.schedule} onChange={(schedule) => setF({ schedule })} />
        {p.ok ? <p className="small dim">{tr('cron.next')}: {next.map((d) => fmtWhen(d.toISOString())).join(', ')}</p> : f.schedule.trim() && <p className="small cron-bad">{p.error}</p>}
      </div>
      <label className="small dim">{tr('cron.whatToDo')}
        <textarea className="payload-edit" rows={Math.min(14, Math.max(4, f.goal.split('\n').length + 1))} value={f.goal} onChange={set('goal')}
          placeholder={tr('cron.eGWriteTodays')} /></label>
      <details className="cron-more">
        <summary className="small dim">{tr('cron.moreOptions')}</summary>
        <div className="cron-row">
          <label className="small dim">{tr('cron.kindOfTask')}
            <select value={f.template} onChange={set('template')}>{templates.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
          <label className="small dim">{tr('cron.whenTheLastRun')}
            <select value={f.overlap} onChange={set('overlap')}>{OVERLAP.map(([v, l]) => <option key={v} value={v}>{l()}</option>)}</select></label>
          <label className="small dim grow">{tr('cron.tagsCommaSeparatedCron')}
            <input className="input" type="text" value={tags} onChange={(e) => setF({ typedTags: e.target.value })} /></label>
          <label className="small dim">{tr('cron.cronExpression')}
            <input className="input mono" type="text" value={f.schedule} onChange={set('schedule')} spellCheck={false} /></label>
        </div>
      </details>
      <div className="btns">
        <button type="button" className="btn you" disabled={busy || !ok} onClick={() => void save(true)}>{job ? tr('cron.saveAndDryRun') : tr('cron.tryItOnce')}</button>
        <button type="button" className="btn" disabled={busy || !ok} onClick={() => void save(false)}>{job ? tr('common.save') : tr('cron.saveForLater')}</button>
        <button type="button" className="btn quiet" onClick={() => { drop(); back(); }}>{job ? tr('common.cancel') : tr('phoneView.back')}</button>
        <span className="small dim">{job?.state === 'on' ? tr('cron.yourChangesApplyAt') : tr('cron.aTrialOnlyShows')}</span>
      </div>
    </div>
  );
}

const SAY = 'automation';
const EXAMPLES = [() => tr('cron.example1'), () => tr('cron.example2'), () => tr('cron.example3')];

/**
 * A new automation: one sentence that goes to LazyWhale (app/server/src/automation.ts). It asks in the main chat when
 * something is missing, then makes the draft and tries it once. Or you fill in the form yourself.
 */
function NewJob({ templates, examples }: { templates: { id: string; label: string }[]; examples: boolean }) {
  const [own, setOwn] = useState(false);
  const nav = useNavigate();
  if (own) {
    return (
      <>
        <p className="cron-intro">{tr('cron.fillItInYourself')}</p>
        <JobForm templates={templates} back={() => setOwn(false)} saved={() => setOwn(false)} />
      </>
    );
  }
  return (
    <section className="cron-new">
      <p className="cron-intro">{tr('cron.whatShouldBeDone')}</p>
      <ReplyBox draft={SAY} className="cron-say" minRows={3} placeholder={tr('cron.sayItLike')} short={tr('cron.sayItLikeShort')} sendLabel={tr('cron.setItUp')}
        onSend={async (text) => { await api.dispatch(text, 'automation'); void nav({ to: '/' }); }} />
      <div className="cron-under small dim"><button type="button" className="linky" onClick={() => setOwn(true)}>{tr('cron.orFillItIn')}</button></div>
      {examples && (
        <div className="cron-examples"><span className="small dim">{tr('cron.forExample')}</span>
          {EXAMPLES.map((e) => <button key={e()} type="button" className="btn sm" onClick={() => setDraft(SAY, e())}>{e()}</button>)}</div>
      )}
    </section>
  );
}

/** One run: when, which task, where it stands. The task's state is the live one from the board when it is there. */
function RunRow({ r, live, waiting }: { r: CronRun; live: TaskState | null; waiting: number }) {
  const state = live ?? r.taskState;
  return (
    <li className="cron-run small">
      <span className="mono dim">#{r.n}</span>
      <span className="chip">{KIND[r.kind]()}</span>
      <span className="dim">{fmtWhen(r.slot ?? r.at)}</span>
      {r.task && <TaskLink id={r.task} />}
      {r.outcome === 'started' && state && <span className={`chip ${STATE_TONE[state]}`}>{STATE_LABEL[state]}</span>}
      {r.outcome !== 'started' && <span className={`chip ${r.outcome === 'failed' ? 'bad' : 'off'}`}>{({ skipped: tr('cron.skipped'), missed: tr('cron.missed'), failed: tr('common.failed') } as Record<string, string>)[r.outcome]}</span>}
      {waiting > 0 && <span className="chip you">{tr('cron.waitingOnYou', { waiting })}</span>}
      {r.note && <span className="dim cron-note">{taskWords(r.note ?? '')}</span>}
    </li>
  );
}

function JobCard({ job, templates, live, waitingOf, now }: { job: CronJob; templates: { id: string; label: string }[]; live: (id: string | null) => TaskState | null; waitingOf: (r: CronRun) => number; now: number }) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const dry = job.runs.find((r) => r.kind === 'dry');
  const dryState = dry ? live(dry.task) ?? dry.taskState : null;
  const dryDone = !!dry && dry.outcome === 'started' && (dryState === 'done' || dryState === 'archived');
  // A dry run still working: its output shows here once it reports done.
  const dryBusy = !!dry && dry.outcome === 'started' && !!dryState && !['done', 'archived', 'dropped', 'blocked'].includes(dryState);
  // The job changed (what a run does) after this dry run: its output may no longer be what a run gives.
  const dryOld = dryDone && dry!.at < job.specAt;
  const go = async (op: 'on' | 'pause' | 'run' | 'dry' | 'delete', msg: string) => {
    if (op === 'delete' && !await confirmed(tr('cron.deleteAutomationRunsAlready', { id: job.id, name: job.name }), { yes: tr('common.delete'), bad: true })) return;
    if (op === 'on' && job.state === 'draft' && !dryDone && !await confirmed(tr('cron.noDryRunHas'), { yes: tr('cron.turnOn') })) return;
    setBusy(true);
    try { const r = await api.cronDo(job.id, op); toast(r.task ? `${msg} · ${taskWords(r.task)}` : msg); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  const tone = job.state === 'on' ? 'ok' : job.state === 'draft' ? (dryDone && !dryOld ? 'you' : 'off') : 'off';
  const label = job.state === 'on' ? tr('cron.on') : job.state === 'draft' ? tr('common.draft') : tr('common.paused');
  const kind = templates.find((t) => t.id === job.template)?.label ?? job.template;
  return (
    <article className={`card cron-job ${job.state === 'draft' && dryDone && !dryOld ? 'you' : ''}`} aria-label={job.name}>
      <header className="card-h">
        <span className={`chip ${tone}`}>{label}</span>
        <span className="title">{job.name}</span>
        <span className="mono dim small">{job.id}</span>
        <span className="grow" />
        <span className="small dim">{tr('cron.madeByYes', { kind, createdBy: !(job.createdBy === 'you') ? job.createdBy : '', you: job.createdBy === 'you' })}</span>
      </header>
      <p className="small cron-when">
        <b title={job.schedule}>{cronWords(job.schedule)}</b>
        {job.state === 'on' && job.nextAt && <span> · {tr('cron.next2')} {fmtWhen(job.nextAt)} <span className="dim">({inWords(job.nextAt, now)})</span></span>}
        {job.state === 'draft' && <span className="dim"> · {tr('cron.draftItDoesNot')}</span>}
        {job.state === 'paused' && <span className="dim"> · {tr('common.paused')}</span>}
      </p>
      {job.note && <p className="small cron-attn">{job.note}</p>}
      {dryBusy && dry && (
        <p className="small cron-dry">{tr('cron.dryRunInProgress')} <TaskLink id={dry.task!} /> <span className="dim">{tr('cron.itsOutputShowsHere')}</span></p>
      )}
      {dryDone && dry && job.state !== 'draft' && (
        <details className="cron-more">
          <summary className="small dim">{tr('cron.lastDryRunOutput')} · {taskWords(dry.task ?? '')} · {fmtAgo(dry.at, now)}</summary>
          <div className="cron-dry">{dry.summary ? <Markdown text={dry.summary} /> : <p className="small dim">{tr('cron.itWroteNoSummary')}</p>}</div>
        </details>
      )}
      {dryDone && dry && job.state === 'draft' && (
        <div className="cron-dry">
          <p className="small"><b>{tr('cron.dryRunOutput')}</b> <TaskLink id={dry.task!} /> <span className="dim">{fmtAgo(dry.at, now)}</span>
            {dryOld ? <span className="cron-attn"> · {tr('cron.whatARunDoes')}</span>
              : job.state === 'draft' && <span className="dim"> · {tr('cron.notRightTellThat')}</span>}</p>
          {dry.summary ? <Markdown text={dry.summary} /> : <p className="small dim">{tr('cron.itWroteNoSummary')}</p>}
        </div>
      )}
      {editing ? <JobForm job={job} templates={templates} saved={() => setEditing(false)} back={() => setEditing(false)} /> : (
        <div className="btns">
          {job.state === 'draft' && <button type="button" className={`btn ${dryDone && !dryOld ? 'you' : ''}`} disabled={busy} onClick={() => void go('on', tr('cron.turnedOn'))}>{tr('cron.turnOn')}</button>}
          {job.state === 'paused' && <button type="button" className="btn you" disabled={busy} onClick={() => void go('on', tr('cron.resumed'))}>{tr('cron.resume')}</button>}
          {job.state !== 'draft' && <button type="button" className="btn" disabled={busy} title={tr('cron.forReal')} onClick={() => void go('run', tr('cron.started'))}>{tr('cron.runNow2')}</button>}
          <button type="button" className={`btn ${job.state === 'draft' && !dryBusy && (!dryDone || dryOld) ? 'you' : ''}`} disabled={busy} title={tr('cron.aTrialOnlyShows')} onClick={() => void go('dry', tr('cron.dryRunStarted'))}>{dryDone ? tr('common.dryRunAgain') : tr('cron.dryRun')}</button>
          {job.state === 'on' && <button type="button" className="btn" disabled={busy} onClick={() => void go('pause', tr('common.paused'))}>{tr('cron.pause')}</button>}
          <button type="button" className="btn" onClick={() => setEditing(true)}>{tr('common.edit')}</button>
          {job.state === 'draft' && !dryDone && !dryBusy && <span className="small dim">{tr('cron.aTrialOnlyShows')}</span>}
          <span className="grow" />
          <button type="button" className="btn quiet" disabled={busy} onClick={() => void go('delete', tr('common.deleted'))}>{tr('common.delete')}</button>
        </div>
      )}
      <details className="cron-more">
        <summary className="small dim">{tr('cron.whatEachRunDoes2')}</summary>
        <Markdown text={job.goal} />
        <p className="small dim">{tr('cron.whenTheLastRunIs')}{OVERLAP.find(([v]) => v === job.overlap)?.[1]()}{job.tags.length ? ` · ${tr('cron.tags')}: ${job.tags.join(', ')}` : ''}</p>
      </details>
      {job.runs.length > 0 && (
        <details className="cron-more" open={job.runs.some((r) => r.outcome === 'started' && !['done', 'archived', 'dropped'].includes(live(r.task) ?? r.taskState ?? 'archived'))}>
          <summary className="small dim">{tr('cron.runsLatest', { n: job.runs.length })}</summary>
          <ul className="plain cron-runs">{job.runs.map((r) => <RunRow key={r.n} r={r} live={live(r.task)} waiting={waitingOf(r)} />)}</ul>
        </details>
      )}
    </article>
  );
}

export function CronPane() {
  const { data, error } = useQuery({ queryKey: ['plugin', 'lazywhale.cron'], queryFn: api.cron });
  const snap = useSnapshot().data;
  const now = useNow(30_000);
  // The board's live state of a run's task; the server's copy for a task the board no longer carries.
  const tasks = new Map((snap?.tasks ?? []).map((t) => [t.id, t.state]));
  const live = (id: string | null) => (id ? tasks.get(id) ?? null : null);
  const waiting = new Map<string, number>();
  for (const q of snap?.queue ?? []) if (q.task) waiting.set(q.task, (waiting.get(q.task) ?? 0) + 1);
  const waitingOf = (r: CronRun) => (r.task && snap ? waiting.get(r.task) ?? 0 : r.waiting);
  if (!data) return <p className="empty-note">{error ? errorText(error) : tr('common.loading')}</p>;
  const order: Record<CronJob['state'], number> = { draft: 0, on: 1, paused: 2 };
  const jobs = [...data.jobs].sort((a, b) => order[a.state] - order[b.state] || a.id.localeCompare(b.id, undefined, { numeric: true }));
  return (
    <>
      <h2 className="sub-h first">{tr('common.automations')} <span className="dim">{jobs.length || ''}</span></h2>
      <NewJob templates={data.templates} examples={jobs.length === 0} />
      {jobs.map((j) => <JobCard key={j.id} job={j} templates={data.templates} live={live} waitingOf={waitingOf} now={now} />)}
    </>
  );
}

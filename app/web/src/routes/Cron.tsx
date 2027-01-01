// The Automations tab of the LazyWhale page: work LazyWhale starts on a schedule (app/server/src/plugins/cron/). Each job's schedule,
// next run and runs; a form to make or change one; dry run, turn on, pause, run now, delete.
import { TaskLink } from '../components/TaskLink';
import { taskWords } from '../lib/taskWords';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { describeCron, nextRuns, parseCron, type CronJob, type CronRun, type CronOverlap, type TaskState } from '@ws/shared';
import { api, errorText, type CronFields } from '../api';
import { toast } from '../store';
import { tr } from '../lib/i18n';
import { fmtAgo, STATE_LABEL, STATE_TONE } from '../lib/format';
import { useNow, useSnapshot } from '../queries';
import { Markdown } from '../components/Markdown';

const pad = (n: number) => String(n).padStart(2, '0');
/** "Mon 11/23 08:00": a weekday helps with schedules. */
export function fmtWhen(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const day = tr(['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()]!, ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]!);
  return `${day} ${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
const inWords = (iso: string, now: number) => {
  const m = Math.round((Date.parse(iso) - now) / 60_000);
  if (m <= 0) return tr('马上', 'now');
  if (m < 60) return tr(`${m} 分钟后`, `in ${m} min`);
  if (m < 48 * 60) return tr(`${Math.round(m / 60)} 小时后`, `in ${Math.round(m / 60)} h`);
  return tr(`${Math.round(m / 1440)} 天后`, `in ${Math.round(m / 1440)} d`);
};
export const cronWords = (expr: string) => { const d = describeCron(expr); return tr(d.zh, d.en); };

const PRESETS: [string, () => string][] = [
  ['0 8 * * 1-5', () => tr('工作日 8 点', 'Weekdays 08:00')],
  ['0 8 * * *', () => tr('每天 8 点', 'Every day 08:00')],
  ['0 9 * * 1', () => tr('每周一 9 点', 'Mondays 09:00')],
  ['0 * * * *', () => tr('每小时', 'Every hour')],
];
const OVERLAP: [CronOverlap, () => string][] = [
  ['run', () => tr('照常开始（默认）', 'Start anyway (default)')],
  ['skip', () => tr('跳过这一次', 'Skip this run')],
  ['replace', () => tr('取消上一次，开始这一次', 'Drop the earlier run, start this one')],
];
const KIND: Record<CronRun['kind'], () => string> = { scheduled: () => tr('定时', 'Scheduled'), manual: () => tr('手动', 'Run now'), dry: () => tr('试运行', 'Dry run') };

/** Saves a job: a new one (draft, optionally with a dry run at once) or changes to one. */
function JobForm({ job, templates, done }: { job?: CronJob; templates: { id: string; label: string }[]; done: () => void }) {
  const [f, setF] = useState<CronFields>({ name: job?.name ?? '', schedule: job?.schedule ?? '0 8 * * 1-5', goal: job?.goal ?? '', template: job?.template ?? 'generic', overlap: job?.overlap ?? 'run', tags: job?.tags ?? [] });
  const [tags, setTags] = useState((job?.tags ?? []).join(', '));
  const [busy, setBusy] = useState(false);
  const set = (k: keyof CronFields) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const p = parseCron(f.schedule);
  const next = p.ok ? nextRuns(p.spec, new Date(), 3) : [];
  const ok = f.name.trim() && f.goal.trim() && p.ok;
  const save = async (dryRun: boolean) => {
    setBusy(true);
    const body = { ...f, tags: tags.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean) };
    try {
      if (job) { await api.cronEdit(job.id, body); if (dryRun) await api.cronDo(job.id, 'dry'); }
      else await api.cronCreate({ ...body, dryRun });
      toast(dryRun ? tr('已保存，开始试运行', 'Saved; the dry run started') : tr('已保存', 'Saved'));
      done();
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <div className="card cron-form">
      <label className="small dim">{tr('名称', 'Name')}
        <input className="input" type="text" value={f.name} placeholder={tr('例如：每日状态', 'e.g. Daily status')} onChange={set('name')} /></label>
      <label className="small dim">{tr('运行时间（cron 表达式，本机时间：分 时 日 月 星期）', "Schedule (cron expression, this Mac's time: minute hour day month weekday)")}
        <input className="input mono" type="text" value={f.schedule} onChange={set('schedule')} spellCheck={false} /></label>
      <div className="cron-presets">
        {PRESETS.map(([expr, label]) => <button key={expr} type="button" className={`btn sm ${f.schedule.trim() === expr ? 'on' : ''}`} onClick={() => setF({ ...f, schedule: expr })}>{label()}</button>)}
      </div>
      <p className={`small ${p.ok ? 'dim' : 'cron-bad'}`}>
        {p.ok ? <>{cronWords(f.schedule)} · {tr('接下来的运行时间', 'next')}: {next.map((d) => fmtWhen(d.toISOString())).join(', ')}</> : p.error}
      </p>
      <label className="small dim">{tr('每次运行做什么（新任务的目标：读取什么、产出什么、发到哪里）', 'What each run does (the goal of a fresh task: what to read, what to produce, where it goes)')}
        <textarea className="payload-edit" rows={Math.min(14, Math.max(5, f.goal.split('\n').length + 1))} value={f.goal} onChange={set('goal')}
          placeholder={tr('例如：根据我昨天的 PR、提交、Jira 和 LazyWhale 任务撰写今天的 Daily Status，草稿发到我的 status 群（Slack），等我批准。', 'e.g. Write today\'s Daily Status from my PRs, commits, Jira and LazyWhale tasks since the last post; post it to my status channel on Slack as a draft for my OK.')} /></label>
      <div className="cron-row">
        <label className="small dim">{tr('任务类型', 'Kind of task')}
          <select value={f.template} onChange={set('template')}>{templates.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
        <label className="small dim">{tr('上一次尚未结束时', 'When the last run is still open')}
          <select value={f.overlap} onChange={set('overlap')}>{OVERLAP.map(([v, l]) => <option key={v} value={v}>{l()}</option>)}</select></label>
        <label className="small dim grow">{tr('标签（用逗号分隔，自动加上 cron）', 'Tags (comma separated; cron is added)')}
          <input className="input" type="text" value={tags} onChange={(e) => setTags(e.target.value)} /></label>
      </div>
      <div className="btns">
        <button type="button" className="btn you" disabled={busy || !ok} onClick={() => void save(true)}>{job ? tr('保存并试运行', 'Save and dry run') : tr('存为草稿并试运行', 'Save draft and dry run')}</button>
        <button type="button" className="btn" disabled={busy || !ok} onClick={() => void save(false)}>{job ? tr('保存', 'Save') : tr('仅存为草稿', 'Save draft only')}</button>
        <button type="button" className="btn quiet" onClick={done}>{tr('取消', 'Cancel')}</button>
        {job && job.state === 'on' && <span className="small dim">{tr('你的修改会直接生效，无需重新开启', 'Your changes apply at once; no need to turn it on again')}</span>}
      </div>
    </div>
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
      {r.outcome !== 'started' && <span className={`chip ${r.outcome === 'failed' ? 'bad' : 'off'}`}>{({ skipped: tr('跳过', 'Skipped'), missed: tr('错过', 'Missed'), failed: tr('失败', 'Failed') } as Record<string, string>)[r.outcome]}</span>}
      {waiting > 0 && <span className="chip you">{tr(`${waiting} 张卡片待处理`, `${waiting} waiting on you`)}</span>}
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
    if (op === 'delete' && !window.confirm(tr(`删除自动任务 ${job.id}「${job.name}」？正在运行的不受影响。`, `Delete automation ${job.id} "${job.name}"? Runs already started carry on.`))) return;
    if (op === 'on' && job.state === 'draft' && !dryDone && !window.confirm(tr('还没有查看过试运行的结果。直接开启？', 'No dry run has been checked yet. Turn it on anyway?'))) return;
    setBusy(true);
    try { const r = await api.cronDo(job.id, op); toast(r.task ? `${msg} · ${taskWords(r.task)}` : msg); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  const tone = job.state === 'on' ? 'ok' : job.state === 'draft' ? (dryDone && !dryOld ? 'you' : 'off') : 'off';
  const label = job.state === 'on' ? tr('开启', 'On') : job.state === 'draft' ? tr('草稿', 'Draft') : tr('已暂停', 'Paused');
  const kind = templates.find((t) => t.id === job.template)?.label ?? job.template;
  return (
    <article className={`card cron-job ${job.state === 'draft' && dryDone && !dryOld ? 'you' : ''}`} aria-label={job.name}>
      <header className="card-h">
        <span className={`chip ${tone}`}>{label}</span>
        <span className="title">{job.name}</span>
        <span className="mono dim small">{job.id}</span>
        <span className="grow" />
        <span className="small dim">{tr(`${kind} · ${job.createdBy === 'you' ? '由你创建' : `由 ${job.createdBy} 创建`}`, `${kind} · made by ${job.createdBy === 'you' ? 'you' : job.createdBy}`)}</span>
      </header>
      <p className="small cron-when">
        <b>{cronWords(job.schedule)}</b> <span className="mono dim">{job.schedule}</span>
        {job.state === 'on' && job.nextAt && <span> · {tr('下次运行', 'next')} {fmtWhen(job.nextAt)} <span className="dim">({inWords(job.nextAt, now)})</span></span>}
        {job.state === 'draft' && <span className="dim"> · {tr('草稿：开启前不会按时运行', 'Draft: it does not run on schedule until you turn it on')}</span>}
        {job.state === 'paused' && <span className="dim"> · {tr('已暂停', 'Paused')}</span>}
      </p>
      {job.note && <p className="small cron-attn">{job.note}</p>}
      {dryBusy && dry && (
        <p className="small cron-dry">{tr('试运行中', 'Dry run in progress')} <TaskLink id={dry.task!} /> <span className="dim">{tr('结束后，结果会显示在这里，并在「待处理」中生成一张卡片', 'Its output shows here when it is done, with a card under Waiting')}</span></p>
      )}
      {dryDone && dry && job.state !== 'draft' && (
        <details className="cron-more">
          <summary className="small dim">{tr('上次试运行的结果', 'Last dry run output')} · {taskWords(dry.task ?? '')} · {fmtAgo(dry.at, now)}</summary>
          <div className="cron-dry">{dry.summary ? <Markdown text={dry.summary} /> : <p className="small dim">{tr('没有生成总结', 'It wrote no summary')}</p>}</div>
        </details>
      )}
      {dryDone && dry && job.state === 'draft' && (
        <div className="cron-dry">
          <p className="small"><b>{tr('试运行结果', 'Dry run output')}</b> <TaskLink id={dry.task!} /> <span className="dim">{fmtAgo(dry.at, now)}</span>
            {dryOld ? <span className="cron-attn"> · {tr('此后修改过每次运行的内容，建议再试运行一次', 'What a run does changed since; dry run again to see the new output')}</span>
              : job.state === 'draft' && <span className="dim"> · {tr('如果不满意，直接在那个任务里告诉它怎么改', 'Not right? Tell that task what to change')}</span>}</p>
          {dry.summary ? <Markdown text={dry.summary} /> : <p className="small dim">{tr('没有生成总结', 'It wrote no summary')}</p>}
        </div>
      )}
      {editing ? <JobForm job={job} templates={templates} done={() => setEditing(false)} /> : (
        <div className="btns">
          {job.state === 'draft' && <button type="button" className={`btn ${dryDone && !dryOld ? 'you' : ''}`} disabled={busy} onClick={() => void go('on', tr('已开启', 'Turned on'))}>{tr('开启', 'Turn on')}</button>}
          {job.state === 'paused' && <button type="button" className="btn you" disabled={busy} onClick={() => void go('on', tr('已恢复', 'Resumed'))}>{tr('恢复', 'Resume')}</button>}
          {job.state !== 'draft' && <button type="button" className="btn" disabled={busy} onClick={() => void go('run', tr('已开始运行', 'Started'))}>{tr('立即运行', 'Run now')}</button>}
          <button type="button" className={`btn ${job.state === 'draft' && !dryBusy && (!dryDone || dryOld) ? 'you' : ''}`} disabled={busy} onClick={() => void go('dry', tr('已开始试运行', 'Dry run started'))}>{dryDone ? tr('再次试运行', 'Dry run again') : tr('试运行', 'Dry run')}</button>
          {job.state === 'on' && <button type="button" className="btn" disabled={busy} onClick={() => void go('pause', tr('已暂停', 'Paused'))}>{tr('已暂停', 'Pause')}</button>}
          <button type="button" className="btn" onClick={() => setEditing(true)}>{tr('修改', 'Edit')}</button>
          <span className="grow" />
          <button type="button" className="btn quiet" disabled={busy} onClick={() => void go('delete', tr('已删除', 'Deleted'))}>{tr('删除', 'Delete')}</button>
        </div>
      )}
      <details className="cron-more">
        <summary className="small dim">{tr('每次运行做什么', 'What each run does')}</summary>
        <Markdown text={job.goal} />
        <p className="small dim">{tr('上一次尚未结束时：', 'When the last run is still open: ')}{OVERLAP.find(([v]) => v === job.overlap)?.[1]()}{job.tags.length ? ` · ${tr('标签', 'tags')}: ${job.tags.join(', ')}` : ''}</p>
      </details>
      {job.runs.length > 0 && (
        <details className="cron-more" open={job.runs.some((r) => r.outcome === 'started' && !['done', 'archived', 'dropped'].includes(live(r.task) ?? r.taskState ?? 'archived'))}>
          <summary className="small dim">{tr(`运行记录（最近 ${job.runs.length} 次）`, `Runs (latest ${job.runs.length})`)}</summary>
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
  const [adding, setAdding] = useState(false);
  // The board's live state of a run's task; the server's copy for a task the board no longer carries.
  const tasks = new Map((snap?.tasks ?? []).map((t) => [t.id, t.state]));
  const live = (id: string | null) => (id ? tasks.get(id) ?? null : null);
  const waiting = new Map<string, number>();
  for (const q of snap?.queue ?? []) if (q.task) waiting.set(q.task, (waiting.get(q.task) ?? 0) + 1);
  const waitingOf = (r: CronRun) => (r.task && snap ? waiting.get(r.task) ?? 0 : r.waiting);
  if (!data) return <p className="empty-note">{error ? errorText(error) : tr('加载中…', 'Loading…')}</p>;
  const order: Record<CronJob['state'], number> = { draft: 0, on: 1, paused: 2 };
  const jobs = [...data.jobs].sort((a, b) => order[a.state] - order[b.state] || a.id.localeCompare(b.id, undefined, { numeric: true }));
  return (
    <>
      <h2 className="sub-h first call-h">{tr('自动任务', 'Automations')} <span className="dim">{jobs.length}</span>
        <span className="grow" />
        {!adding && <button type="button" className="btn sm" onClick={() => setAdding(true)}>{tr('新建', 'New')}</button>}
      </h2>
      <p className="small dim cron-intro">{tr(
        '按时间表自动开始的工作。每次运行都是一个全新的任务：需要对外发送的内容仍会等你批准，结束后自动清理。新建后先是草稿：试运行一次（只看结果，不发送任何内容），没问题再开启。也可以直接告诉 LazyWhale 或任意任务，例如「每个工作日早上 8 点写我的 daily status」。',
        'Work LazyWhale starts on a schedule. Each run is a fresh task: whatever it sends still waits for your OK, and it is cleaned up when done. A new job is a draft: dry run it (it shows the output and sends nothing), then turn it on. You can also tell LazyWhale or any task, e.g. "every weekday at 8, write my daily status".',
      )}</p>
      {adding && <JobForm templates={data.templates} done={() => setAdding(false)} />}
      {jobs.length === 0 && !adding && <p className="empty-note">{tr('还没有自动任务。', 'No automations yet.')}</p>}
      {jobs.map((j) => <JobCard key={j.id} job={j} templates={data.templates} live={live} waitingOf={waitingOf} now={now} />)}
    </>
  );
}

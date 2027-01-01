// The card an automation's finished dry run puts on the 等你 page (app/server/src/plugins/cron/runner.ts `cards`): its output,
// and the buttons to turn the job on or try it again.
import { TaskLink } from './TaskLink';
import { taskWords } from '../lib/taskWords';
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import type { QueueItem } from '@ws/shared';
import { api, errorText } from '../api';
import { hideItem, toast, unhideItem } from '../store';
import { tr } from '../lib/i18n';
import { fmtAgo } from '../lib/format';
import { useNow } from '../queries';
import { Markdown } from './Markdown';

interface CronMeta { job: string; run: number; name: string; schedule: string; describe: { en: string; zh: string }; task: string | null }

export function CronCard({ item, showTask = true }: { item: QueueItem; showTask?: boolean }) {
  const m = item.meta?.cron as CronMeta;
  const now = useNow(30_000);
  const [busy, setBusy] = useState(false);
  const go = async (op: 'on' | 'dry', done: string) => {
    setBusy(true);
    hideItem(item.id);
    try { await api.cronDo(m.job, op); toast(done); } catch (e) { unhideItem(item.id); toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <article className="card you" aria-label={item.title}>
      <header className="card-h">
        <span className="chip">{tr('自动任务', 'Automation')}</span>
        {showTask && m.task && <TaskLink id={m.task} />}
        <span className="title">{taskWords(item.title ?? '')}</span>
        <span className="grow" />
        <span className="dim small">{fmtAgo(item.createdAt, now)}</span>
      </header>
      <p className="small"><b>{tr(m.describe.zh, m.describe.en)}</b> <span className="mono dim">{m.schedule}</span></p>
      <div className="card-b">{item.body ? <Markdown text={item.body} /> : <p className="small dim">{tr('试运行没有生成总结', 'The dry run wrote no summary')}</p>}</div>
      <div className="btns">
        <button type="button" className="btn you" disabled={busy} onClick={() => void go('on', tr(`${m.job} 已开启，会按时运行`, `${m.job} is on and will run on schedule`))}>{tr('结果没问题，开启', 'Looks right, turn it on')}</button>
        <button type="button" className="btn" disabled={busy} onClick={() => void go('dry', tr('已重新试运行', 'Dry run started again'))}>{tr('再次试运行', 'Dry run again')}</button>
        <Link to="/background/$tab" params={{ tab: 'cron' }} className="btn quiet">{tr('在「后台 → 自动任务」中修改', 'Change it under Background → Automations')}</Link>
        <span className="grow" />
        <span className="small dim">{tr('想调整结果，直接在试运行的任务里告诉它（开启前会一直保留）', 'To change the output, tell the dry run task (it is kept until you turn the automation on)')}</span>
      </div>
    </article>
  );
}

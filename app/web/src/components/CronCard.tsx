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
import { cronWords } from '../routes/Cron';
import { fmtAgo } from '../lib/format';
import { useNow } from '../queries';
import { Markdown } from './Markdown';

interface CronMeta { job: string; run: number; name: string; schedule: string; task: string | null }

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
        <span className="chip">{tr('common.automation')}</span>
        {showTask && m.task && <TaskLink id={m.task} />}
        <span className="title">{taskWords(item.title ?? '')}</span>
        <span className="grow" />
        <span className="dim small">{fmtAgo(item.createdAt, now)}</span>
      </header>
      <p className="small"><b title={m.schedule}>{cronWords(m.schedule)}</b></p>
      <div className="card-b">{item.body ? <Markdown text={item.body} /> : <p className="small dim">{tr('cronCard.theDryRunWrote')}</p>}</div>
      <div className="btns">
        <button type="button" className="btn you" disabled={busy} onClick={() => void go('on', tr('cronCard.isOnAndWill', { job: m.job }))}>{tr('cronCard.looksRightTurnIt')}</button>
        <button type="button" className="btn" disabled={busy} onClick={() => void go('dry', tr('cronCard.dryRunStartedAgain'))}>{tr('common.dryRunAgain')}</button>
        <Link to="/background/$tab" params={{ tab: 'cron' }} className="btn quiet">{tr('cronCard.changeItUnderBackground')}</Link>
        <span className="grow" />
        <span className="small dim">{tr('cronCard.toChangeTheOutput')}</span>
      </div>
    </article>
  );
}

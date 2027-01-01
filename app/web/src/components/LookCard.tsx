// The daily look (app/server/src/outcomes.ts): a few of the last day's writes that went out alone, picked at random.
// Each can be marked "should not have gone out alone", which turns off the rule that let it through.
import { TaskLink } from './TaskLink';
import { taskWords } from '../lib/taskWords';
import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import type { AutoLook, QueueItem } from '@ws/shared';
import { api, errorText } from '../api';
import { hideItem, toast, unhideItem } from '../store';
import { tr } from '../lib/i18n';
import { fmtTime } from '../lib/format';

/** Marks one write as one that should not have gone out alone; says what was turned off. */
export function NotAloneButton({ id, done }: { id: string; done?: () => void }) {
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const go = async () => {
    const reason = prompt(tr(`${id} 不应该自动执行？放行它的那条规则会立即关闭，之后这类操作都需要你批准。可以写一句原因：`, `${id} should not have gone out alone? The rule that let it through is turned off at once, and such writes then wait for you. A line on why, if you like:`), '');
    if (reason === null) return;
    setBusy(true);
    try {
      const r = await api.notAlone(id, reason);
      toast(r.title ? tr(`已记录，「${r.title}」已关闭`, `Noted; "${r.title}" is off now`) : tr('已记录', 'Noted'));
      void qc.invalidateQueries({ queryKey: ['auto-rules'] }); void qc.invalidateQueries({ queryKey: ['snapshot'] });
      done?.();
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return <button type="button" className="btn quiet small" disabled={busy} onClick={() => void go()}>{tr('不应该自动执行', 'Should not have run alone')}</button>;
}

export function LookCard({ item }: { item: QueueItem }) {
  const look = item.meta?.look as AutoLook;
  const seen = async () => { hideItem(item.id); try { await api.lookSeen(); } catch (e) { unhideItem(item.id); toast(errorText(e), true); } };
  return (
    <article className="card" aria-label={item.title}>
      <header className="card-h">
        <span className="chip">{tr('抽查', 'Daily look')}</span>
        <span className="title">{taskWords(item.title ?? '')}</span>
        <span className="grow" />
        <Link to="/settings/$section" params={{ section: 'auto' }} className="small linky">{tr('自动规则', 'Auto rules')}</Link>
      </header>
      <p className="small dim">{tr('这些操作由自动规则放行，没有经过你批准。这里随机抽取了几条，请看看有没有不该自动发出的。', 'These went out with no card, let through by an auto rule. Picked at random: a look at whether any should not have gone out by itself.')}</p>
      <ul className="plan-items">
        {look.items.map((i) => (
          <li key={i.id}>
            <span className="mono dim">{i.id}</span>
            {i.task && <TaskLink id={i.task} />}
            <span>{i.summary}</span>
            <span className="dim small">{i.ruleTitle ?? ''} · {fmtTime(i.at)}</span>
            <span className="grow" />
            {i.bad ? <span className="chip bad" title={i.bad}>{tr('事后发现问题', 'Went wrong after')}</span> : <NotAloneButton id={i.id} />}
          </li>
        ))}
      </ul>
      <div className="btns"><button type="button" className="btn" onClick={() => void seen()}>{tr('已读', 'Seen')}</button></div>
    </article>
  );
}

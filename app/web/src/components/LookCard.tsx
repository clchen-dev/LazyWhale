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
import { askedFor } from '../lib/confirmed';
import { fmtTime } from '../lib/format';

/** Marks one write as one that should not have gone out alone; says what was turned off. */
export function NotAloneButton({ id, done }: { id: string; done?: () => void }) {
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const go = async () => {
    const reason = await askedFor(tr('lookCard.shouldNotHaveGone', { id }), { yes: tr('autoRules.turnItOff') });
    if (reason === null) return;
    setBusy(true);
    try {
      const r = await api.notAlone(id, reason);
      toast(r.title ? tr('lookCard.notedIsOffNow', { title: r.title }) : tr('common.noted'));
      void qc.invalidateQueries({ queryKey: ['auto-rules'] }); void qc.invalidateQueries({ queryKey: ['snapshot'] });
      done?.();
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  return <button type="button" className="btn quiet small" disabled={busy} onClick={() => void go()}>{tr('lookCard.shouldNotHaveRun')}</button>;
}

export function LookCard({ item }: { item: QueueItem }) {
  const look = item.meta?.look as AutoLook;
  const seen = async () => { hideItem(item.id); try { await api.lookSeen(); } catch (e) { unhideItem(item.id); toast(errorText(e), true); } };
  return (
    <article className="card" aria-label={item.title}>
      <header className="card-h">
        <span className="chip">{tr('common.dailyLook')}</span>
        <span className="title">{taskWords(item.title ?? '')}</span>
        <span className="grow" />
        <Link to="/settings/$section" params={{ section: 'auto' }} className="small linky">{tr('common.autoRules')}</Link>
      </header>
      <p className="small dim">{tr('lookCard.theseWentOutWith')}</p>
      <ul className="plan-items">
        {look.items.map((i) => (
          <li key={i.id}>
            <span className="mono dim">{i.id}</span>
            {i.task && <TaskLink id={i.task} />}
            <span>{i.summary}</span>
            <span className="dim small">{i.ruleTitle ?? ''} · {fmtTime(i.at)}</span>
            <span className="grow" />
            {i.bad ? <span className="chip bad" title={i.bad}>{tr('lookCard.wentWrongAfter')}</span> : <NotAloneButton id={i.id} />}
          </li>
        ))}
      </ul>
      <div className="btns"><button type="button" className="btn" onClick={() => void seen()}>{tr('common.seen')}</button></div>
    </article>
  );
}

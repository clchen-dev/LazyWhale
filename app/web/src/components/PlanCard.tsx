// A plan card on the 等你 page (app/server/src/plans.ts): a set of outward writes a session handed in, decided at once.
// Mechanical steps fold into a table per kind; text people read and what speaks for you never fold, and items with the
// same text are shown as one group. Each item or group can be taken out before approving.
import { TaskLink } from './TaskLink';
import { useMemo, useState } from 'react';
import type { PlanItemView, PlanView, QueueItem } from '@ws/shared';
import { api, errorText } from '../api';
import { hideItem, toast, unhideItem } from '../store';
import { tr } from '../lib/i18n';
import { fmtAgo } from '../lib/format';
import { useNow } from '../queries';
import { Markdown } from './Markdown';

const FOLD = 5;
const TIER_TITLE = { T1: () => tr('planCard.mechanicalSteps'), T2: () => tr('planCard.textPeopleRead'), T3: () => tr('planCard.speaksForYou') } as const;
const line = (i: PlanItemView) => `${i.target ?? i.summary}${i.to ? ` → ${i.to}` : ''}`;

export function PlanCard({ item, showTask = true }: { item: QueueItem; showTask?: boolean }) {
  const p = item.meta?.plan as PlanView;
  const now = useNow(30_000);
  const [out, setOut] = useState<Set<number>>(new Set());
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState('');
  const live = p.items.filter((i) => i.state !== 'removed');
  const kept = live.filter((i) => !out.has(i.idx));
  const flip = (ids: number[]) => setOut((s) => { const n = new Set(s); const all = ids.every((i) => n.has(i)); for (const i of ids) { if (all) n.delete(i); else n.add(i); } return n; });
  // Mechanical steps by kind; text and attestations by kind and by what they say, so one comment on 55 tickets is read once.
  const groups = useMemo(() => {
    const by = new Map<string, { key: string; tier: PlanItemView['tier']; title: string; text: string | null; items: PlanItemView[] }>();
    for (const i of live) {
      const text = i.tier === 'T1' ? null : i.tier === 'T3' && !i.text ? null : i.text;
      const key = `${i.tier}|${i.kind}|${i.to ?? ''}|${text ?? ''}`;
      let g = by.get(key);
      if (!g) by.set(key, g = { key, tier: i.tier, title: i.kindTitle, text, items: [] });
      g.items.push(i);
    }
    return [...by.values()].sort((a, b) => b.tier.localeCompare(a.tier));
  }, [p]);
  const go = async (op: 'approve' | 'reject' | 'continue' | 'cancel', done: string) => {
    setBusy(true);
    hideItem(item.id);
    try { await api.planDo(p.id, op, op === 'approve' ? { remove: [...out] } : why.trim() ? { reason: why.trim() } : {}); toast(done); } catch (e) { unhideItem(item.id); toast(errorText(e), true); } finally { setBusy(false); }
  };
  return (
    <article className="card you plan" aria-label={p.title}>
      <header className="card-h">
        {showTask && <TaskLink id={p.task} />}
        <span className="chip">{p.paused ? tr('planCard.planPaused') : tr('common.plan')}</span>
        <span className="title">{p.title}</span>
        <span className="grow" />
        <span className="card-when">{fmtAgo(p.createdAt, now)} · <span className="mono">{p.id}</span></span>
      </header>
      <p className="small">
        <b>{tr('planCard.itemOneOther', { n: live.length })}</b>
        {p.counts.map((c) => ` · ${c.title} × ${c.n}`).join('')}
        {p.paused && <span className="you-ink"> {tr('planCard.stillToGo', { left: p.left })}</span>}
      </p>
      {p.news && (
        <div className="plan-news">
          <b>{p.paused ? tr('planCard.aNewMessageReached') : tr('planCard.aNewMessageReachedThe')}</b>
          <span>{p.news.author ? `${p.news.author}: ` : ''}{p.news.title}</span>
          {p.news.text && <div className="small dim plan-news-text">{p.news.text}</div>}
        </div>
      )}
      {p.reason && <div className="card-b"><Markdown text={p.reason} /></div>}
      {groups.map((g) => {
        const ids = g.items.map((i) => i.idx);
        const gone = ids.every((i) => out.has(i));
        // Only mechanical steps fold: what people read and what speaks for you is listed whole.
        const shown = open.has(g.key) || g.tier !== 'T1' ? g.items : g.items.slice(0, FOLD);
        return (
          <section key={g.key} className={`plan-group ${g.tier.toLowerCase()} ${gone ? 'gone' : ''}`}>
            <header>
              <span className={`chip ${g.tier === 'T1' ? 'off' : 'you'}`}>{TIER_TITLE[g.tier]()}</span>
              <b>{g.title}{g.items[0]?.to && g.items.every((i) => i.to === g.items[0]!.to) ? ` → ${g.items[0].to}` : ''}</b>
              <span className="dim small">× {g.items.length}</span>
              <span className="grow" />
              {!p.paused && p.state === 'pending' && <button type="button" className="btn quiet small" onClick={() => flip(ids)}>{gone ? tr('planCard.putBack') : tr('planCard.oneOther', { n: g.items.length })}</button>}
            </header>
            {g.text && <pre className="payload">{g.text}</pre>}
            <ul className="plan-items">
              {shown.map((i) => (
                <li key={i.idx} className={out.has(i.idx) ? 'gone' : i.state !== 'listed' ? 'sent' : ''}>
                  {!p.paused && p.state === 'pending' && <input type="checkbox" checked={!out.has(i.idx)} onChange={() => flip([i.idx])} aria-label={tr('planCard.item', { number: i.idx })} />}
                  <span className="mono dim">{i.idx}</span>
                  <span>{line(i)}</span>
                  {i.after.length > 0 && <span className="dim small">{tr('planCard.afterItemOneOther', { n: i.after.length, after: i.after.join(tr('common.and')) })}</span>}
                  {i.state !== 'listed' && <span className="chip ok">{i.state === 'used' ? tr('common.sent2') : tr('planCard.itsOwnCard')}{i.action ? ` ${i.action}` : ''}</span>}
                  {g.tier === 'T1' && i.command && <code className="plan-cmd">{i.command}</code>}
                </li>
              ))}
            </ul>
            {shown.length < g.items.length && <button type="button" className="btn quiet small" onClick={() => setOpen((s) => new Set(s).add(g.key))}>{tr('planCard.showAll', { n: g.items.length })}</button>}
          </section>
        );
      })}
      <p className="small dim plan-hint">
        {p.runs
          ? tr('planCard.onceApprovedTheSession', { n: kept.length, hours: p.hours })
          : <>{tr('planCard.onceApprovedTheItem', { n: kept.length })}</>}
      </p>
      <div className="btns">
        {p.paused ? (
          <>
            <button type="button" className="btn you" disabled={busy} onClick={() => void go('continue', tr('planCard.goesOn', { id: p.id }))}>{tr('planCard.theMessageChangesNothing', { left: p.left })}</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void go('cancel', tr('planCard.whatWasLeftOf', { id: p.id }))}>{tr('planCard.cancelWhatIsLeft')}</button>
          </>
        ) : (
          <>
            <button type="button" className="btn you" disabled={busy || kept.length === 0} onClick={() => void go('approve', tr('planCard.approved', { id: p.id }))}>{out.size ? tr('planCard.approveTheLeft', { n: kept.length }) : tr('planCard.approveAll', { n: live.length })}</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void go('reject', tr('common.rejected2', { id: p.id }))}>{tr('common.reject')}</button>
          </>
        )}
        <input className="plan-why" value={why} onChange={(e) => setWhy(e.target.value)} placeholder={p.paused ? tr('planCard.whyCancelOptionalThe') : tr('planCard.whyRejectOptionalThe')} />
      </div>
    </article>
  );
}

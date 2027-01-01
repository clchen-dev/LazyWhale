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
const TIER_TITLE = { T1: () => tr('机械步骤', 'Mechanical steps'), T2: () => tr('给人看的文字', 'Text people read'), T3: () => tr('代表你表态', 'Speaks for you') } as const;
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
        <span className="chip">{p.paused ? tr('计划 · 已暂停', 'Plan · paused') : tr('计划', 'Plan')}</span>
        <span className="title">{p.title}</span>
        <span className="grow" />
        <span className="card-when">{fmtAgo(p.createdAt, now)} · <span className="mono">{p.id}</span></span>
      </header>
      <p className="small">
        <b>{tr(`${live.length} 项`, `${live.length} item${live.length === 1 ? '' : 's'}`)}</b>
        {p.counts.map((c) => ` · ${c.title} × ${c.n}`).join('')}
        {p.paused && <span className="you-ink"> {tr(`· 剩余 ${p.left} 项未发送`, `· ${p.left} still to go`)}</span>}
      </p>
      {p.news && (
        <div className="plan-news">
          <b>{p.paused ? tr('批准后任务收到了新消息，计划已暂停：', 'A new message reached the task after your approval, so the plan is on hold: ') : tr('任务收到了新消息：', 'A new message reached the task: ')}</b>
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
              {!p.paused && p.state === 'pending' && <button type="button" className="btn quiet small" onClick={() => flip(ids)}>{gone ? tr('放回', 'Put back') : tr(g.items.length === 1 ? '移除这一项' : '移除这一组', g.items.length === 1 ? 'Take it out' : 'Take the group out')}</button>}
            </header>
            {g.text && <pre className="payload">{g.text}</pre>}
            <ul className="plan-items">
              {shown.map((i) => (
                <li key={i.idx} className={out.has(i.idx) ? 'gone' : i.state !== 'listed' ? 'sent' : ''}>
                  {!p.paused && p.state === 'pending' && <input type="checkbox" checked={!out.has(i.idx)} onChange={() => flip([i.idx])} aria-label={tr(`第 ${i.idx} 项`, `Item ${i.idx}`)} />}
                  <span className="mono dim">{i.idx}</span>
                  <span>{line(i)}</span>
                  {i.after.length > 0 && <span className="dim small">{tr(`在第 ${i.after.join('、')} 项之后`, `after item${i.after.length === 1 ? '' : 's'} ${i.after.join(', ')}`)}</span>}
                  {i.state !== 'listed' && <span className="chip ok">{i.state === 'used' ? tr('已发送', 'Sent') : tr('单独批准', 'Its own card')}{i.action ? ` ${i.action}` : ''}</span>}
                  {g.tier === 'T1' && i.command && <code className="plan-cmd">{i.command}</code>}
                </li>
              ))}
            </ul>
            {shown.length < g.items.length && <button type="button" className="btn quiet small" onClick={() => setOpen((s) => new Set(s).add(g.key))}>{tr(`显示全部 ${g.items.length} 项`, `Show all ${g.items.length}`)}</button>}
          </section>
        );
      })}
      <p className="small dim plan-hint">
        {p.runs
          ? tr(`批准后：保留的 ${kept.length} 项由 Agent 逐个发送，不再逐张请你批准。与计划不一致的调用仍需单独批准。${p.hours} 小时内有效，任务收到新消息时会暂停并等你确认。`, `Once approved: the session makes the ${kept.length} call${kept.length === 1 ? '' : 's'} that are left, with no card each. A call that differs from its item still waits for you on its own. Good for ${p.hours} hours; it stops and waits for you when a new message reaches the task.`)
          : <>{tr(`批准后：保留的 ${kept.length} 项仍会各自生成一张卡片，逐张等你批准。`, `Once approved: the ${kept.length} item${kept.length === 1 ? '' : 's'} that are left each still make a card, for you to approve. `)}</>}
      </p>
      <div className="btns">
        {p.paused ? (
          <>
            <button type="button" className="btn you" disabled={busy} onClick={() => void go('continue', tr(`已继续 ${p.id}`, `${p.id} goes on`))}>{tr(`新消息不影响，继续发送剩余的 ${p.left} 项`, `The message changes nothing: send the ${p.left} left`)}</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void go('cancel', tr(`已取消 ${p.id} 的剩余部分`, `What was left of ${p.id} is cancelled`))}>{tr('取消剩余部分', 'Cancel what is left')}</button>
          </>
        ) : (
          <>
            <button type="button" className="btn you" disabled={busy || kept.length === 0} onClick={() => void go('approve', tr(`已批准 ${p.id}`, `${p.id} approved`))}>{out.size ? tr(`批准保留的 ${kept.length} 项`, `Approve the ${kept.length} left`) : tr(`批准全部 ${live.length} 项`, `Approve all ${live.length}`)}</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void go('reject', tr(`已拒绝 ${p.id}`, `${p.id} rejected`))}>{tr('拒绝', 'Reject')}</button>
          </>
        )}
        <input className="plan-why" value={why} onChange={(e) => setWhy(e.target.value)} placeholder={p.paused ? tr('取消的原因（可不填），会转告 Agent', 'Why cancel (optional); the session is told') : tr('拒绝的原因（可不填），会转告 Agent', 'Why reject (optional); the session is told')} />
      </div>
    </article>
  );
}

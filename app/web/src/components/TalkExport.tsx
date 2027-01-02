// Exporting conversations, on the conversations page (routes/History.tsx): which ones, what goes in, how far it is, and
// where the zip is. The plugin does the work (plugins/history); closing the page does not stop it.
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { PastTalk, TalkExportState } from '@ws/shared';
import { api, errorText } from '../api';
import { toast } from '../store';
import { tr } from '../lib/i18n';
import { Row, Switch } from './SettingsRow';

const KEY = ['plugin', 'lazywhale.history'];
export const useTalkExport = (on: boolean) => useQuery({ queryKey: KEY, queryFn: api.talkExport, enabled: on }).data;
export type Scope = 'all' | 'span' | 'pick';
const many = (n: number) => tr('talkExport.conversationOneOther', { n });
const places = (n: number) => tr('talkExport.placeOneOther', { n });
const day = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export function TalkExport({ talks, scope, setScope, picked, size, state, close }: {
  talks: PastTalk[]; scope: Scope; setScope: (s: Scope) => void; picked: ReadonlySet<string>; size: (bytes: number) => string; state: TalkExportState | undefined; close: () => void;
}) {
  const qc = useQueryClient();
  const [from, setFrom] = useState(() => day(new Date(Date.now() - 29 * 864e5).toISOString())), [to, setTo] = useState(() => day(new Date().toISOString()));
  const [mask, setMask] = useState(true), [original, setOriginal] = useState(false), [busy, setBusy] = useState(false);
  const act = async (f: () => Promise<TalkExportState | unknown>) => { setBusy(true); try { await f(); await qc.invalidateQueries({ queryKey: KEY }); } catch (e) { toast(errorText(e), true); } finally { setBusy(false); } };
  // One that went on for some days counts when any of them is in the range.
  const list = talks.filter((t) => (scope === 'all' ? true : scope === 'pick' ? picked.has(t.id) : (!from || day(t.lastAt) >= from) && (!to || day(t.firstAt) <= to)));
  const ids = list.map((t) => t.id), key = ids.join(' ');
  const job = state?.job, last = state?.last, idle = !!state && !job && !last;
  // What looks like a password is counted once the choice stands still, and not while the zip is made.
  useEffect(() => {
    if (!idle) return;
    const wait = setTimeout(() => void api.checkTalks(ids, key).catch(() => undefined), 500);
    return () => clearTimeout(wait);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, idle]);
  useEffect(() => () => void api.checkTalks([], '').catch(() => undefined), []);

  if (!state) return <div className="set-card past-x"><p className="dim small">{tr('common.loading2')}</p></div>;
  if (job) return (
    <section className="set-card past-x" aria-label={tr('talkExport.exportConversations')}>
      <div className="past-xf">
        <div className="past-xt" role="status">
          <b>{job.stage === 'zip' ? tr('talkExport.makingTheZip') : tr('talkExport.exportingOf', { done: Math.min(job.done + 1, job.total), total: job.total })}</b>
          <small>{job.title || tr('talkExport.youCanLeaveThis')}</small>
        </div>
        <button type="button" className="btn sm" disabled={busy} onClick={() => void act(api.cancelTalkExport)}>{tr('common.stop')}</button>
      </div>
      <div className="meter-bar" role="progressbar" aria-valuemin={0} aria-valuemax={job.total} aria-valuenow={job.done} aria-label={tr('talkExport.exportProgress')}><i style={{ width: `${(job.done / Math.max(1, job.total)) * 100}%` }} /></div>
    </section>
  );
  if (last) return (
    <section className="set-card past-x" aria-label={tr('talkExport.exportConversations')}>
      <div className="past-xf">
        <div className="past-xt" role="status">
          <b>{last.gone ? tr('talkExport.thisFileIsGone') : last.own ? tr('talkExport.exportedButNotTo') : tr('talkExport.exportedToDownloads')}</b>
          <small>{last.name} · {size(last.bytes)} · {many(last.conversations)}{last.hidden > 0 && ` · ${tr('talkExport.hidden', { hidden: places(last.hidden) })}`}</small>
          {last.own && !last.gone && <small>{tr('talkExport.macosDoesNotLet')}</small>}
          {last.missing > 0 && <small>{tr('talkExport.imageOneOtherAlready', { missing: last.missing })}</small>}
          {last.failed.length > 0 && <small className="bad">{tr('talkExport.couldNotBeRead', { n: last.failed.length })}{last.failed.slice(0, 5).join(tr('common.and'))}{last.failed.length > 5 && '…'}</small>}
        </div>
        {!last.gone && <button type="button" className="btn sm" disabled={busy} onClick={() => void act(api.revealTalkExport)}>{tr('talkExport.showInFinder')}</button>}
        <button type="button" className="btn sm quiet" disabled={busy} onClick={() => { close(); void act(api.clearTalkExport); }}>{tr('common.done2')}</button>
      </div>
      <p className="dim small past-xn">{tr('talkExport.toGoOnWith')}</p>
    </section>
  );

  const c = state.check?.key === key ? state.check : null, checked = !!c && c.done === c.total;
  const bytes = list.reduce((n, t) => n + (t.bytes ?? 0), 0);
  const scopes: [Scope, string][] = [['all', tr('common.all')], ['span', tr('talkExport.aPeriod')], ['pick', tr('talkExport.pickSome')]];
  const seen = !list.length ? '' : !checked ? tr('talkExport.checkingOf', { done: c?.done ?? 0, n: list.length })
    : c.found ? (mask ? tr('talkExport.foundTheyWillBe', { found: places(c.found) }) : tr('talkExport.foundTheyWillBeWritten', { found: places(c.found) })) : tr('talkExport.noneFound');
  return (
    <section className="set-card past-x" aria-label={tr('talkExport.exportConversations')}>
      <Row label={tr('talkExport.whichOnes')} hint={scope === 'pick' ? tr('talkExport.tickThemInThe') : undefined}>
        <div className="past-xs">
          <div className="segc" role="radiogroup" aria-label={tr('talkExport.whichOnes')}>
            {scopes.map(([k, name]) => <button key={k} type="button" role="radio" aria-checked={scope === k} onClick={() => setScope(k)}>{name}</button>)}
          </div>
          {scope === 'span' && <div className="past-xd">
            <input type="date" className="input" value={from} max={to || undefined} aria-label={tr('talkExport.from')} onChange={(e) => setFrom(e.target.value)} />
            <span className="dim">{tr('talkExport.to')}</span>
            <input type="date" className="input" value={to} min={from || undefined} aria-label={tr('talkExport.to2')} onChange={(e) => setTo(e.target.value)} />
          </div>}
        </div>
      </Row>
      <Row label={tr('talkExport.hidePasswordsAndTokens')} hint={<><span className={!mask && checked && c.found ? 'bad' : undefined} role="status">{seen}</span> {tr('talkExport.theCheckMayMiss')}</>}>
        <Switch on={mask} label={tr('talkExport.hidePasswordsAndTokens')} onFlip={setMask} />
      </Row>
      <Row label={tr('talkExport.addTheOriginalRecords')} hint={tr('talkExport.eachAisOwnRecord')}>
        <Switch on={original} label={tr('talkExport.addTheOriginalRecords')} onFlip={setOriginal} />
      </Row>
      {state.failure && <p className="bad small past-xn" role="alert">{state.failure}</p>}
      <div className="past-xf past-xe">
        <span className="dim small">{list.length ? `${many(list.length)}${bytes ? tr('talkExport.ofRecords', { bytes: size(bytes) }) : ''}` : scope === 'pick' ? tr('talkExport.nonePickedYet') : tr('talkExport.noConversationsInThis')}</span>
        <button type="button" className="btn sm quiet" onClick={close}>{tr('common.cancel')}</button>
        {/* Without hiding, the count is what tells you what you are about to write out. */}
        <button type="button" className="btn sm you" disabled={busy || !list.length || (!mask && !checked)} onClick={() => void act(() => api.startTalkExport({ ids, mask, original }))}>{tr('talkExport.export')}</button>
      </div>
    </section>
  );
}

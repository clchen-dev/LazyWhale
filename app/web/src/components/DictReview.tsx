// The voice dictionary's review table (Settings → Voice input): strike the terms that are wrong, star the ones that
// must always reach the recognizer, add missing ones (they come starred), then save. Saving a draft makes it the list voice input uses; nothing is used before that (plugins/voice/src/voiceDict.ts).
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { DictEntry, DictKind } from '@ws/shared';
import { api, errorText } from '../api';
import { toast } from '../store';
import { tr } from '../lib/i18n';
import { composing } from '../lib/composing';

const KINDS: DictKind[] = ['product', 'service', 'tool', 'tech', 'concept', 'tenant', 'person', 'project', 'other'];
const KIND_LABEL: Record<DictKind, () => string> = {
  product: () => tr('dictReview.product'), service: () => tr('dictReview.service'), tool: () => tr('common.tool'), tech: () => tr('dictReview.tech'),
  concept: () => tr('dictReview.concept'), tenant: () => tr('dictReview.tenant'), person: () => tr('dictReview.person'), project: () => tr('dictReview.project'), other: () => tr('verb.other'),
};
const PAGE = 200;

export function DictReview({ which, onClose }: { which: 'draft' | 'active'; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['voice-dict-entries', which], queryFn: () => api.dictEntries(which) });
  const [dropped, setDropped] = useState<Set<string>>(new Set());
  const [added, setAdded] = useState<Partial<DictEntry>[]>([]);
  // The stars you changed here: term → starred. Only these are sent; every other star stays as saved. Draft rows
  // come with the stars of the list in use (voiceDict.ts withYours).
  const [stars, setStars] = useState<Map<string, boolean>>(new Map());
  const [find, setFind] = useState('');
  const [kind, setKind] = useState<DictKind | 'all' | 'struck'>('all');
  const [shown, setShown] = useState(PAGE);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({ term: '', kind: 'concept' as DictKind, zh: '', heard: '' });
  const all = q.data ?? [];
  const rows = useMemo(() => {
    const f = find.trim().toLowerCase();
    return all.filter((e) => (kind === 'all' || (kind === 'struck' ? dropped.has(e.term) : e.kind === kind))
      && (!f || [e.term, e.zh ?? '', ...e.heard, ...e.zhHeard].some((s) => s.toLowerCase().includes(f))));
  }, [all, find, kind, dropped]);
  const kinds = useMemo(() => { const m = new Map<DictKind, number>(); for (const e of all) m.set(e.kind, (m.get(e.kind) ?? 0) + 1); return m; }, [all]);
  const keep = all.length - dropped.size + added.length;
  const toggle = (t: string) => setDropped((s) => { const n = new Set(s); if (n.has(t)) n.delete(t); else n.add(t); return n; });
  const starred = (e: DictEntry) => stars.get(e.term) ?? !!e.pinned;
  const star = (e: DictEntry) => setStars((s) => {
    const n = new Map(s);
    const on = !starred(e);
    if (on === !!e.pinned) n.delete(e.term); else n.set(e.term, on);
    return n;
  });
  const add = () => {
    const term = draft.term.trim();
    if (!term) return;
    setAdded((a) => [...a, { term, kind: draft.kind, zh: draft.zh.trim() || null, heard: draft.heard.split(/[,，、]/).map((s) => s.trim()).filter(Boolean), zhHeard: [] }]);
    setDraft({ term: '', kind: draft.kind, zh: '', heard: '' });
  };
  const save = async () => {
    setBusy(true);
    try {
      const changed = [...stars];
      const r = await api.dictSave(which, [...dropped], added, changed.filter(([, on]) => on).map(([t]) => t), changed.filter(([, on]) => !on).map(([t]) => t));
      toast(tr('dictReview.savedVoiceInputNow', { count: r.count }));
      void qc.invalidateQueries({ queryKey: ['plugin', 'lazywhale.voice', 'dictionary'] });
      void qc.invalidateQueries({ queryKey: ['voice-dict-entries'] });
      onClose();
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  if (q.isLoading) return <p className="dim small">{tr('common.loading2')}</p>;
  return (
    <div className="dict-review">
      <div className="dict-tools">
        <input type="search" className="dict-find" placeholder={tr('dictReview.findATermIts')} value={find} onChange={(e) => { setFind(e.target.value); setShown(PAGE); }} />
        <div className="seg dict-kinds" role="group" aria-label={tr('dictReview.byKind')}>
          <button type="button" aria-pressed={kind === 'all'} onClick={() => setKind('all')}>{tr('common.all')} {all.length}</button>
          {KINDS.filter((k) => kinds.get(k)).map((k) => <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>{KIND_LABEL[k]()} {kinds.get(k)}</button>)}
          {dropped.size > 0 && <button type="button" aria-pressed={kind === 'struck'} onClick={() => setKind('struck')}>{tr('dictReview.struck')} {dropped.size}</button>}
        </div>
      </div>
      <div className="dict-scroll">
        <table className="tbl dict-tbl">
          <thead><tr><th aria-label={tr('dictReview.keep')} /><th aria-label={tr('dictReview.starredAlwaysGivenTo')} title={tr('dictReview.starredWordsAlwaysCome')}>★</th><th>{tr('dictReview.term')}</th><th className="kind">{tr('dictReview.kind')}</th><th>{tr('common.chinese')}</th><th>{tr('dictReview.oftenHeardAs')}</th><th className="num">{tr('dictReview.seen')}</th><th className="from">{tr('dictReview.from')}</th></tr></thead>
          <tbody>
            {added.map((e, i) => (
              <tr key={`add-${i}`} className="added">
                <td><button type="button" className="plainbtn small" title={tr('dictReview.remove')} onClick={() => setAdded((a) => a.filter((_, j) => j !== i))}>×</button></td>
                <td className="star on" title={tr('dictReview.termsYouAddAre')}>★</td>
                <td className="mono term">{e.term}</td><td className="kind">{KIND_LABEL[e.kind as DictKind]?.()}</td><td>{e.zh}</td><td>{(e.heard ?? []).join(', ')}</td><td className="num">–</td><td className="from">{tr('dictReview.you')}</td>
              </tr>
            ))}
            {rows.slice(0, shown).map((e) => {
              const off = dropped.has(e.term);
              return (
                <tr key={e.term} className={off ? 'struck' : ''}>
                  <td><input type="checkbox" checked={!off} aria-label={tr('dictReview.keep2', { term: e.term })} onChange={() => toggle(e.term)} /></td>
                  <td className="star"><button type="button" className={`plainbtn star${starred(e) ? ' on' : ''}`} aria-pressed={starred(e)} aria-label={tr('dictReview.star', { term: e.term })} onClick={() => star(e)}>{starred(e) ? '★' : '☆'}</button></td>
                  <td className="mono term">{e.term}</td>
                  <td className="kind">{KIND_LABEL[e.kind]()}</td>
                  <td>{e.zh}{e.zhHeard.length ? <span className="dim">{e.zh ? ' · ' : ''}{e.zhHeard.join('、')}</span> : null}</td>
                  <td className="dim">{e.heard.join(', ')}</td>
                  <td className="num">{e.count}</td>
                  <td className="from dim small">{e.sources.join(', ')}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length > shown && <button type="button" className="btn sm quiet" onClick={() => setShown((n) => n + PAGE)}>{tr('dictReview.showMoreInAll', { page: Math.min(PAGE, rows.length - shown), n: rows.length })}</button>}
        {!rows.length && <p className="dim small">{tr('dictReview.noTermMatches')}</p>}
      </div>
      <div className="dict-add">
        <input placeholder={tr('dictReview.addATerm')} value={draft.term} onChange={(e) => setDraft({ ...draft, term: e.target.value })} onKeyDown={(e) => { if (composing(e.nativeEvent)) return; if (e.key === 'Enter') add(); }} />
        <select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as DictKind })} aria-label={tr('dictReview.kind')}>{KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]()}</option>)}</select>
        <input placeholder={tr('dictReview.chineseOptional')} value={draft.zh} onChange={(e) => setDraft({ ...draft, zh: e.target.value })} />
        <input placeholder={tr('dictReview.oftenHeardAsComma')} value={draft.heard} onChange={(e) => setDraft({ ...draft, heard: e.target.value })} onKeyDown={(e) => { if (composing(e.nativeEvent)) return; if (e.key === 'Enter') add(); }} />
        <button type="button" className="btn sm" disabled={!draft.term.trim()} onClick={add}>{tr('common.add')}</button>
      </div>
      <div className="dict-foot">
        <span className="dim small">{tr('dictReview.struckAdded', { size: dropped.size, n: added.length })}{stars.size ? tr('dictReview.starsChanged', { size: stars.size }) : ''}</span>
        <span className="grow" />
        <button type="button" className="btn sm quiet" onClick={onClose}>{tr('common.cancel')}</button>
        <button type="button" className="btn sm you" disabled={busy || keep === 0} onClick={() => void save()}>
          {which === 'draft' ? tr('dictReview.useTheseTerms', { keep }) : tr('dictReview.saveTerms', { keep })}
        </button>
      </div>
    </div>
  );
}

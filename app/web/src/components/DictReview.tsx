// The voice dictionary's review table (Settings → Voice input): strike the terms that are wrong, star the ones that
// must always reach the recognizer, add missing ones (they come starred), then save. Saving a draft makes it the list voice input uses; nothing is used before that (plugins/voice/src/voiceDict.ts).
import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { DictEntry, DictKind } from '@ws/shared';
import { api, errorText } from '../api';
import { toast } from '../store';
import { tr } from '../lib/i18n';

const KINDS: DictKind[] = ['product', 'service', 'tool', 'tech', 'concept', 'tenant', 'person', 'project', 'other'];
const KIND_LABEL: Record<DictKind, () => string> = {
  product: () => tr('产品', 'Product'), service: () => tr('服务', 'Service'), tool: () => tr('工具', 'Tool'), tech: () => tr('技术', 'Tech'),
  concept: () => tr('概念', 'Concept'), tenant: () => tr('租户', 'Tenant'), person: () => tr('人', 'Person'), project: () => tr('项目', 'Project'), other: () => tr('其他', 'Other'),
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
      toast(tr(`已保存：语音输入现在使用这 ${r.count} 个词`, `Saved: voice input now uses these ${r.count} terms`));
      void qc.invalidateQueries({ queryKey: ['plugin', 'lazywhale.voice', 'dictionary'] });
      void qc.invalidateQueries({ queryKey: ['voice-dict-entries'] });
      onClose();
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  if (q.isLoading) return <p className="dim small">{tr('读取中…', 'Loading…')}</p>;
  return (
    <div className="dict-review">
      <div className="dict-tools">
        <input type="search" className="dict-find" placeholder={tr('搜索词语、中文或误听…', 'Find a term, its Chinese or how it is misheard…')} value={find} onChange={(e) => { setFind(e.target.value); setShown(PAGE); }} />
        <div className="seg dict-kinds" role="group" aria-label={tr('按类别', 'By kind')}>
          <button type="button" aria-pressed={kind === 'all'} onClick={() => setKind('all')}>{tr('全部', 'All')} {all.length}</button>
          {KINDS.filter((k) => kinds.get(k)).map((k) => <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>{KIND_LABEL[k]()} {kinds.get(k)}</button>)}
          {dropped.size > 0 && <button type="button" aria-pressed={kind === 'struck'} onClick={() => setKind('struck')}>{tr('已划掉的', 'Struck')} {dropped.size}</button>}
        </div>
      </div>
      <div className="dict-scroll">
        <table className="tbl dict-tbl">
          <thead><tr><th aria-label={tr('保留', 'Keep')} /><th aria-label={tr('常用（始终提供给识别引擎）', 'Starred (always given to the recognizer)')} title={tr('带星标的词始终排在识别提示的最前面', 'Starred words always come first in the recognizer\'s prompt')}>★</th><th>{tr('词', 'Term')}</th><th className="kind">{tr('类别', 'Kind')}</th><th>{tr('中文', 'Chinese')}</th><th>{tr('常被误听为', 'Often heard as')}</th><th className="num">{tr('次数', 'Seen')}</th><th className="from">{tr('来自', 'From')}</th></tr></thead>
          <tbody>
            {added.map((e, i) => (
              <tr key={`add-${i}`} className="added">
                <td><button type="button" className="plainbtn small" title={tr('不添加了', 'Remove')} onClick={() => setAdded((a) => a.filter((_, j) => j !== i))}>×</button></td>
                <td className="star on" title={tr('你添加的词都带星标', 'Terms you add are starred')}>★</td>
                <td className="mono term">{e.term}</td><td className="kind">{KIND_LABEL[e.kind as DictKind]?.()}</td><td>{e.zh}</td><td>{(e.heard ?? []).join(', ')}</td><td className="num">–</td><td className="from">{tr('你', 'you')}</td>
              </tr>
            ))}
            {rows.slice(0, shown).map((e) => {
              const off = dropped.has(e.term);
              return (
                <tr key={e.term} className={off ? 'struck' : ''}>
                  <td><input type="checkbox" checked={!off} aria-label={tr(`保留 ${e.term}`, `Keep ${e.term}`)} onChange={() => toggle(e.term)} /></td>
                  <td className="star"><button type="button" className={`plainbtn star${starred(e) ? ' on' : ''}`} aria-pressed={starred(e)} aria-label={tr(`星标 ${e.term}`, `Star ${e.term}`)} onClick={() => star(e)}>{starred(e) ? '★' : '☆'}</button></td>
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
        {rows.length > shown && <button type="button" className="btn sm quiet" onClick={() => setShown((n) => n + PAGE)}>{tr(`再显示 ${Math.min(PAGE, rows.length - shown)} 个（共 ${rows.length} 个）`, `Show ${Math.min(PAGE, rows.length - shown)} more (${rows.length} in all)`)}</button>}
        {!rows.length && <p className="dim small">{tr('没有符合条件的词。', 'No term matches.')}</p>}
      </div>
      <div className="dict-add">
        <input placeholder={tr('添加一个词', 'Add a term')} value={draft.term} onChange={(e) => setDraft({ ...draft, term: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') add(); }} />
        <select value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as DictKind })} aria-label={tr('类别', 'Kind')}>{KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]()}</option>)}</select>
        <input placeholder={tr('中文（可不填）', 'Chinese (optional)')} value={draft.zh} onChange={(e) => setDraft({ ...draft, zh: e.target.value })} />
        <input placeholder={tr('常被误听为（用逗号分隔，可不填）', 'Often heard as (comma separated, optional)')} value={draft.heard} onChange={(e) => setDraft({ ...draft, heard: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') add(); }} />
        <button type="button" className="btn sm" disabled={!draft.term.trim()} onClick={add}>{tr('添加', 'Add')}</button>
      </div>
      <div className="dict-foot">
        <span className="dim small">{tr(`划掉 ${dropped.size} 个，添加 ${added.length} 个`, `${dropped.size} struck, ${added.length} added`)}{stars.size ? tr(`，修改 ${stars.size} 个星标`, `, ${stars.size} stars changed`) : ''}</span>
        <span className="grow" />
        <button type="button" className="btn sm quiet" onClick={onClose}>{tr('取消', 'Cancel')}</button>
        <button type="button" className="btn sm you" disabled={busy || keep === 0} onClick={() => void save()}>
          {which === 'draft' ? tr(`使用这 ${keep} 个词`, `Use these ${keep} terms`) : tr(`保存（${keep} 个词）`, `Save (${keep} terms)`)}
        </button>
      </div>
    </div>
  );
}

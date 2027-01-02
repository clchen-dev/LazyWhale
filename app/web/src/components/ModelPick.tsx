import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorText, getJSON, postJSON } from '../api';
import { tr } from '../lib/i18n';
import { toast } from '../store';

type Choice = { model: string; effort: string };
interface Info {
  own: boolean; choice: Choice; base: Choice;
  options: { model: string; efforts: string[]; normal?: string; preferred: string }[];
}
const effortName = (value: string) => new Map(Object.entries({
  low: tr('modelPick.low'), medium: tr('modelPick.medium'), high: tr('modelPick.high'), xhigh: tr('modelPick.extra'),
})).get(value) ?? value;

export function ModelPick({ agent, task }: { agent: string; task?: string }) {
  const enabled = ['claude', 'codex', 'opencode-go'].includes(agent);
  const url = 'api/executors/' + encodeURIComponent(agent) + '/model' + (task ? '?task=' + encodeURIComponent(task) : '');
  const qc = useQueryClient(), key = ['session-model', agent, task];
  const { data: d } = useQuery({ queryKey: key, queryFn: () => getJSON<Info>(url), enabled, staleTime: 15000, retry: false });
  const [busy, setBusy] = useState(false);
  if (!d || (!d.options.length && !d.choice.model)) return null;
  const save = async (choice: Choice | null) => {
    setBusy(true);
    try {
      const next = await postJSON<Info>(url, choice ?? { reset: true });
      qc.setQueryData(key, next);
      if (!task) void qc.invalidateQueries({ queryKey: ['session-model', agent] });
    } catch (e) { toast(errorText(e), true); } finally { setBusy(false); }
  };
  const { model, effort } = d.choice;
  const option = d.options.find(o => o.model === model);
  const label = (c: Choice) => {
    const normal = d.options.find(o => o.model === c.model)?.normal;
    return [c.model || tr('modelPick.native'), effortName(c.effort || normal || '')].filter(Boolean).join(' · ');
  };
  return <details className="small">
    <summary style={{ cursor: 'pointer' }}>{task ? d.own ? tr('modelPick.here') : tr('modelPick.follow') : tr('modelPick.default')} · {label(d.choice)}</summary>
    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingBlock: 6 }}>
      <select className="input" style={{ width: 'auto', maxWidth: '100%' }} aria-label={tr('modelPick.model')} disabled={busy}
        value={task && !d.own ? '' : model} onChange={e => {
          const o = d.options.find(x => x.model === e.target.value);
          void save(o ? { model: o.model, effort: o.preferred } : null);
        }}>
        <option value="">{task ? tr('modelPick.follow') + ' · ' + label(d.base) : tr('modelPick.native')}</option>
        {!option && model && <option disabled value={model}>{model}</option>}
        {d.options.map(o => <option key={o.model} value={o.model}>{o.model}</option>)}
      </select>
      {!!option?.efforts.length && <label>{tr('modelPick.effort')}{' '}
        <select aria-label={tr('modelPick.effort')} disabled={busy} value={effort} onChange={e => void save({ model, effort: e.target.value })}>
          <option value="">{tr('modelPick.native')}{option.normal ? ' · ' + effortName(option.normal) : ''}</option>
          {option.efforts.map(x => <option key={x} value={x}>{effortName(x)}</option>)}
        </select>
      </label>}
      {task && d.own && <button type="button" className="btn sm" disabled={busy} onClick={() => void save(null)}>{tr('modelPick.follow')}</button>}
    </div>
    <div className="dim">{tr(task ? 'modelPick.next' : 'modelPick.all')}</div>
  </details>;
}

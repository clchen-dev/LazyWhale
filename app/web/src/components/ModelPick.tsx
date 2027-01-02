// Which model answers and how hard it thinks: a quiet button that opens a small menu. In a chat it stands in the message
// box's lower row and changes that chat only; in Settings → Models it is the agent's default.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { errorText, getJSON, postJSON } from '../api';
import { tr } from '../lib/i18n';
import { effortName, levels, modelName } from '../lib/modelName';
import { toast } from '../store';

type Choice = { model: string; effort: string };
interface Info {
  own: boolean; choice: Choice; base: Choice;
  options: { model: string; efforts: string[]; normal?: string; preferred: string; name?: string; /** Runs when none was chosen. */ standard?: boolean; note?: string }[];
}
/** The agents whose model can be chosen here. */
export const picksModel = (agent: string) => ['claude', 'codex', 'opencode-go'].includes(agent);

export function ModelPick({ agent, task }: { agent: string; task?: string }) {
  const url = 'api/executors/' + encodeURIComponent(agent) + '/model' + (task ? '?task=' + encodeURIComponent(task) : '');
  const qc = useQueryClient(), key = ['session-model', agent, task];
  const { data: d } = useQuery({ queryKey: key, queryFn: () => getJSON<Info>(url), enabled: picksModel(agent), staleTime: 15000, retry: false });
  const [open, setOpen] = useState(false), busy = useRef(false);
  const button = useRef<HTMLButtonElement>(null), menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    (menu.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu.current?.querySelector('button'))?.focus();
    const away = (e: PointerEvent) => { if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  if (!d || (!d.options.length && !d.choice.model)) return null;
  const save = async (choice: Choice | null) => {
    if (busy.current) return;
    busy.current = true;
    try {
      const next = await postJSON<Info>(url, choice ?? { reset: true });
      qc.setQueryData(key, next);
      if (!task) void qc.invalidateQueries({ queryKey: ['session-model', agent] });
    } catch (e) { toast(errorText(e), true); } finally { busy.current = false; }
  };
  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); button.current?.focus(); return; }
    if (e.key === 'Tab') return setOpen(false);
    const all = [...(menu.current?.querySelectorAll('button') ?? [])], i = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    all[(to + all.length) % all.length]?.focus();
  };
  const standard = d.options.find((o) => o.standard)?.model ?? '';
  const { effort } = d.choice, model = d.choice.model || standard, base = d.base.model || standard, own = !!task && d.own;
  const option = d.options.find((o) => o.model === model), level = levels(option, effort);
  const name = model ? option?.name ?? modelName(model) : tr('modelPick.auto'), how = level.on ? effortName(level.on) : '';
  // Without a model of its own the agent decides: that is a choice too, and Claude Code always has one.
  // One that says which model that is has it among the others, and choosing it is the same as choosing none.
  const native = agent !== 'claude' && !standard && (!task || !d.base.model);
  const isBase = (m: string) => !!task && base === m;
  const row = (m: string, label: string, pick: () => void, note?: string) => (
    <button key={m} type="button" role="menuitemradio" aria-checked={model === m} className="mp-model" onClick={() => { if (model !== m) pick(); }}>
      <span className="mp-check" aria-hidden>{model === m && <svg viewBox="0 0 12 12" width="0.75rem" height="0.75rem"><path d="M2 6.4 4.8 9.2 10 3.4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>}</span>
      <span className="mp-name">{label}{note && <small className="mp-note">{note}</small>}</span>{isBase(m) && <span className="mp-base">{tr('modelPick.base')}</span>}
    </button>
  );
  return (
    <span className={`mp ${task ? 'in-box' : 'in-set'}`}>
      <button type="button" ref={button} className={`mp-btn ${own ? 'own' : ''}`} aria-haspopup="menu" aria-expanded={open} title={task ? tr(own ? 'modelPick.here' : 'modelPick.follow') : tr('modelPick.default')}
        aria-label={[tr('modelPick.model'), name, how, task ? tr(own ? 'modelPick.here' : 'modelPick.follow') : ''].filter(Boolean).join(' · ')} onClick={() => setOpen(!open)}>
        <span className="mp-now">{name}</span>{how && <span className="mp-how">{how}</span>}
        <svg viewBox="0 0 10 10" width="0.625rem" height="0.625rem" aria-hidden><path d="M2 3.6 5 6.6l3-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div className="mp-menu" role="menu" aria-label={tr('modelPick.model')} ref={menu} onKeyDown={keys}>
          <div className="mp-h" aria-hidden>{tr('modelPick.model')}</div>
          <div className="mp-models" role="group" aria-label={tr('modelPick.model')}>
            {native && row('', tr('modelPick.native'), () => void save(null))}
            {!option && model && row(model, modelName(model), () => {})}
            {d.options.map((o) => row(o.model, o.name ?? modelName(o.model), () => void save(o.standard && (!task || !d.base.model) ? null : { model: o.model, effort: o.preferred }), o.note))}
          </div>
          {level.all.length > 0 && <>
            <div className="mp-h" aria-hidden>{tr('modelPick.effort')}</div>
            <div className="mp-levels" role="group" aria-label={tr('modelPick.effort')}>
              {level.all.map((x) => <button key={x} type="button" role="menuitemradio" aria-checked={level.on === x} onClick={() => { if (level.on !== x) void save({ model, effort: x }); }}>{x ? effortName(x) : tr('modelPick.auto')}</button>)}
            </div>
          </>}
          <div className="mp-foot">
            <span>{tr(!task ? 'modelPick.all' : own ? 'modelPick.onlyHere' : 'modelPick.next')}</span>
            {own && <button type="button" role="menuitem" className="mp-reset" onClick={() => { void save(null); menu.current?.querySelector('button')?.focus(); }}>{tr('modelPick.reset')}</button>}
          </div>
        </div>
      )}
    </span>
  );
}

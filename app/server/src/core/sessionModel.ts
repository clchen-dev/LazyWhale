import type { ModelOption } from '@lazywhale/plugin-sdk';
import { kv } from '../db.ts';
import { config } from '../config.ts';
import { tr } from '../i18n.ts';

export type Choice = { model: string; effort: string };
export type Option = ModelOption;
const key = (agent: string, task?: string | null) => 'chat.model.' + JSON.stringify([agent, task || null]);
const effortKey = (agent: string, model: string) => 'chat.effort.' + JSON.stringify([agent, model]);
export const supported = (agent: string) => ['claude', 'codex', 'opencode-go'].includes(agent);
export const claudeOptions = (): Option[] => [...new Set([config.workModel, 'opus', 'sonnet', 'haiku'])].map(model => ({
  model, efforts: /opus|sonnet/i.test(model) ? ['low', 'medium', 'high'] : [],
}));
export function sessionModel(agent: string, task?: string | null): Choice {
  const own = task && kv.get<Choice | null>(key(agent, task));
  return own || kv.get<Choice>(key(agent)) || { model: agent === 'claude' ? config.workModel : '', effort: '' };
}
export function modelInfo(agent: string, task: string | undefined, options: Option[]) {
  const own = task ? kv.get<Choice | null>(key(agent, task)) : null;
  return { own: !!own, choice: sessionModel(agent, task), base: sessionModel(agent),
    options: options.map(o => {
      const previous = kv.get<string>(effortKey(agent, o.model));
      return { ...o, preferred: previous && o.efforts.includes(previous) ? previous : '' };
    }) };
}
export function saveModel(agent: string, task: string | undefined, options: Option[], choice: Choice | null) {
  if (!supported(agent)) throw new Error(tr('modelPick.invalid'));
  if (choice) {
    const o = options.find(x => x.model === choice.model);
    if (!o || (choice.effort !== '' && !o.efforts.includes(choice.effort))) throw new Error(tr('modelPick.invalid'));
    if (!task) kv.set(effortKey(agent, choice.model), choice.effort);
  }
  kv.set(key(agent, task), choice);
}
const stamp = (id: string) => 'chat.started.' + id;
/** `standard`: what runs where nothing was chosen. It changes when the user signs in or out, or a model is no longer there. */
export function rememberModel(id: string, choice: Choice, standard: string | null = null) { kv.set(stamp(id), { ...choice, ...(standard ? { standard } : {}) }); }
/** Does this session, which follows the usual model, run on one that is no longer the usual one? */
export function onOldStandard(r: { id: string; executor: string; task: string | null }, standard: string | null) {
  const before = kv.get<{ standard?: string }>(stamp(r.id))?.standard;
  return !!before && !!standard && before !== standard && !sessionModel(r.executor, r.task).model;
}
export function modelChanged(r: { id: string; executor: string; task: string | null }) {
  if (!r.task || !supported(r.executor)) return false;
  const before = kv.get<Choice>(stamp(r.id)) ?? { model: r.executor === 'claude' ? config.workModel : '', effort: '' };
  const next = sessionModel(r.executor, r.task);
  return next.model !== before.model || next.effort !== before.effort;
}

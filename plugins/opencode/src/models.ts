import type { ExecutorCheck, PluginContext } from '@lazywhale/plugin-sdk';
import { FREE, GO } from './settings.ts';

/*
 * Which models of OpenCode's own a task can run on: the free ones, which need no account, and those of the Go
 * subscription. The same provider has models that are paid by use: they are left out, so nothing here costs money the
 * user did not agree to. A free one is known by its whole id (`opencode/…-free`), one of the subscription by its name alone.
 */

/** Free without saying so in its name. */
const FREE_TOO = ['big-pickle'];
/** What runs when nothing was chosen: the same model, on the subscription where there is one. */
const STANDARD = 'deepseek-v4.1-flash', STANDARD_FREE = `${FREE}/${STANDARD}-free`;
/** Free ones whose makers do not train on what they are sent (opencode.ai/docs/zen, 2027-01-02). Of any other it is said that they may. */
const KEEPS_OUT = /^(deepseek|hy4|muse-ember|subq-savant)-/;

export const isFree = (model: string) => model.startsWith(`${FREE}/`);
/** As OpenCode itself names it. */
export const fullName = (model: string) => (isFree(model) ? model : `${GO}/${model}`);
/** What `opencode models` lists, without the models that are paid by use. */
export const modelsOf = (out: string): string[] => out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').split('\n').map((l) => l.trim()).flatMap((l) => {
  if (l.startsWith(`${GO}/`)) return [l.slice(GO.length + 1)];
  const name = l.startsWith(`${FREE}/`) ? l.slice(FREE.length + 1) : '';
  return name.endsWith('-free') || FREE_TOO.includes(name) ? [l] : [];
});
/** The subscription comes first; where the usual one is gone, the first that is there. */
export function standardOf(models: string[]): string | undefined {
  const go = models.filter((m) => !isFree(m));
  return go.length ? go.find((m) => m === STANDARD) ?? go[0] : models.find((m) => m === STANDARD_FREE) ?? models.find((m) => KEEPS_OUT.test(m.slice(FREE.length + 1))) ?? models[0];
}

const WORDS: Record<string, string> = { deepseek: 'DeepSeek', glm: 'GLM', gpt: 'GPT', mimo: 'MiMo', minimax: 'MiniMax', subq: 'SubQ', vl: 'VL' };
/** "deepseek-v4.1-flash-free" as people write it: DeepSeek V4.1 Flash Free. */
export const titleOf = (model: string) => model.slice(model.indexOf('/') + 1).split('-').map((w) => WORDS[w] ?? w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
export function optionsOf(models: string[], tr: PluginContext['tr']): NonNullable<ExecutorCheck['modelOptions']> {
  const standard = standardOf(models);
  // The usual one first, then the subscription's, then the free ones.
  const place = (m: string) => (m === standard ? 0 : isFree(m) ? 2 : 1);
  return [...models].sort((a, b) => place(a) - place(b)).map((model) => ({
    model, efforts: [], name: titleOf(model), ...(model === standard ? { standard: true } : {}),
    ...(isFree(model) && !KEEPS_OUT.test(model.slice(FREE.length + 1)) ? { note: tr('mayLearn') } : {}),
  }));
}

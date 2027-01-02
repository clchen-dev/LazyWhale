import { tr } from './i18n';

/** A model id as people write it: "opus" is Opus, "gpt-5.4" is GPT-5.4. Other ids stay as they are. */
export const modelName = (id: string) => id.replace(/^gpt(?=-|$)/, 'GPT').replace(/^[a-z]+$/, (w) => w[0]!.toUpperCase() + w.slice(1));

export const effortName = (value: string) => new Map(Object.entries({
  minimal: tr('modelPick.minimal'), low: tr('modelPick.low'), medium: tr('modelPick.medium'), high: tr('modelPick.high'),
  xhigh: tr('modelPick.extra'), max: tr('modelPick.max'),
})).get(value) ?? value;

/** The reasoning levels to choose from and the one in use. "Automatic" stands there only when the agent does not say what its own level is. */
export function levels(option: { efforts: string[]; normal?: string } | undefined, effort: string): { all: string[]; on: string } {
  if (!option?.efforts.length) return { all: [], on: '' };
  const normal = option.normal && option.efforts.includes(option.normal) ? option.normal : '';
  return { all: normal ? option.efforts : ['', ...option.efforts], on: effort || normal };
}

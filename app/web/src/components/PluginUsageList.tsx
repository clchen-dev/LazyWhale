// What a plugin did in the last days and what runs for it now (app/server/src/core/pluginUsage.ts), on the plugin's own page.
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { locale, tr } from '../lib/i18n';

const num = (n: number, o?: Intl.NumberFormatOptions) => new Intl.NumberFormat(locale(), o).format(n);
const time = (ms: number) => (ms < 1000 ? num(ms, { style: 'unit', unit: 'millisecond', maximumFractionDigits: 0 }) : num(ms / 1000, { style: 'unit', unit: 'second', maximumFractionDigits: 1 }));
const uses = (u: { cpu: number; memoryMb: number }) => tr('pluginUsage.uses', { cpu: num(u.cpu / 100, { style: 'percent' }), memory: num(u.memoryMb, { maximumFractionDigits: 0 }) });

export function PluginUsageList({ id }: { id: string }) {
  const q = useQuery({ queryKey: ['plugin-usage', id], queryFn: () => api.pluginUsage(id), refetchInterval: 5000 });
  const u = q.data;
  if (!u) return <p className={q.isError ? 'bad small' : 'dim small'}>{q.isError ? tr('pluginUsage.notRead') : tr('common.loading2')}</p>;
  const m = u.model;
  const rows: [string, string][] = [[tr('pluginUsage.lastDays', { days: u.days }), tr('pluginUsage.calls', { calls: u.calls, failed: u.failed })]];
  if (u.slowest) rows.push([tr('pluginUsage.time'), tr('pluginUsage.timeIs', { avg: time(u.avgMs), ms: time(u.slowest.ms), what: u.slowest.what })]);
  if (m.calls) rows.push([tr('pluginUsage.model'), tr('pluginUsage.modelIs', { calls: m.calls, failed: m.failed, tokens: num(m.tokens, { notation: 'compact' }), cost: m.costUsd ? num(m.costUsd, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol' }) : tr('pluginUsage.costUnknown') })]);
  for (const p of u.programs) rows.push([tr('pluginUsage.now', { name: p.name }), uses(p)]);
  if (u.process) rows.push([tr('pluginUsage.shared'), u.process.others ? tr('pluginUsage.sharedWith', { uses: uses(u.process), others: u.process.others }) : uses(u.process)]);
  return <dl className="plug-usage">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>;
}

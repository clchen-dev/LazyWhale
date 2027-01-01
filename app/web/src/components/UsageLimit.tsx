// One limit of a Claude account (the 5-hour window or the week): percent used, a bar, and when it starts over. Used by
// Settings → Claude accounts and by the usage panel at the foot of the left column.
import type { AccountLimit } from '@ws/shared';
import { tr } from '../lib/i18n';

const WINDOW = 7 * 864e5;
/** Percent used now: a window that has started over since the reading counts as empty. */
export const usedPct = (l: AccountLimit, now: number) => (l.resetsAt && Date.parse(l.resetsAt) <= now ? 0 : l.usedPct);
export function Limit({ name, l, now }: { name: string; l: AccountLimit | null; now: number }) {
  const over = !!l?.resetsAt && Date.parse(l.resetsAt) <= now;
  const pct = l ? usedPct(l, now) : 0;
  const left = l?.resetsAt && !over ? Date.parse(l.resetsAt) - now : null;
  const min = left === null ? 0 : Math.max(1, Math.round(left / 60_000)), d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60);
  const at = left === null ? '' : new Date(l!.resetsAt!).toLocaleString(undefined, { ...(left < WINDOW && left > 864e5 ? { weekday: 'short' } : {}), hour: '2-digit', minute: '2-digit' });
  const inWords = d ? tr(`${d} 天 ${h} 小时后`, `in ${d} d ${h} h`) : h ? tr(`${h} 小时 ${min % 60} 分钟后`, `in ${h} h ${min % 60} min`) : tr(`${min} 分钟后`, `in ${min} min`);
  return (
    <div className="usage-row">
      <div className="usage-row-h"><span>{name}</span><b className={!l ? 'none' : pct >= 85 ? 'bad' : ''}>{l ? tr(`已用 ${Math.round(pct)}%`, `${Math.round(pct)}% used`) : tr('暂无数据', 'No reading yet')}</b></div>
      <div className="usage-bar"><i className={pct >= 85 ? 'bad' : ''} style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} /></div>
      <div className="usage-row-f dim">{left !== null ? tr(`${at} 重置（${inWords}）`, `Starts over ${at} (${inWords})`) : over ? tr('已重置', 'Has started over') : ' '}</div>
    </div>
  );
}

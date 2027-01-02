import { cronShape } from '@lazywhale/cron-contract';

/*
 * A schedule and a moment in the user's language, without cron: on the page (routes/Cron.tsx) and in the chat
 * (app/server/src/automation.ts). `tr` is each side's own.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tr = (key: any, values?: Record<string, string | number | boolean>) => string;
type Day = 0 | 1 | 2 | 3 | 4 | 5 | 6;
const pad = (n: number) => String(n).padStart(2, '0');

/** "Mon 11/23 08:00": a weekday helps with schedules. */
export function whenWords(iso: string | null | undefined, tr: Tr): string {
  if (!iso) return '';
  const d = new Date(iso);
  const day = tr(`cron.dayShort${d.getDay() as Day}`);
  return `${day} ${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A schedule in words; the expression itself when it is not one of the common shapes. */
export function scheduleWords(expr: string, tr: Tr): string {
  const c = cronShape(expr);
  const list = (xs: string[]) => (xs.length < 2 ? xs.join('') : tr('cron.lastAnd', { first: xs.slice(0, -1).join(tr('common.and')), last: xs.at(-1)! }));
  if (c.kind === 'other') return c.expr;
  if (c.kind === 'minute') return tr('cron.everyMinute');
  if (c.kind === 'minutes') return tr('cron.everyMinutes', { n: c.n });
  if (c.kind === 'hour') return tr('cron.everyHourAt', { minute: pad(c.minute), n: c.minute });
  const at = list(c.times);
  if (c.kind === 'day') return tr('cron.everyDayAt', { at });
  if (c.kind === 'weekdays') return tr('cron.weekdaysAt', { at });
  if (c.kind === 'weekends') return tr('cron.weekendsAt', { at });
  if (!('days' in c)) return '';
  if (c.kind === 'week') return tr('cron.everyWeekdayAt', { days: list(c.days.map((d) => tr(`cron.day${d as Day}`))), at });
  return tr('cron.everyMonthAt', { days: list(c.days.map(String)), at });
}

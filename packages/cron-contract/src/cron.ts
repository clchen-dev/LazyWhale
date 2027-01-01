/*
 * Cron expressions for LazyWhale's automations (plugins/cron/). Five fields, in this Mac's local time:
 *
 *   minute (0-59)  hour (0-23)  day of month (1-31)  month (1-12 or JAN-DEC)  day of week (0-7 or SUN-SAT; 0 and 7 are Sunday)
 *
 * Each field takes `*`, a number, a range `a-b`, a list `a,b`, and a step `*\/n` or `a-b/n`. When both the day of
 * month and the day of week are set (neither starts with `*`), a day matches either one, as in Vixie cron. Aliases:
 * @hourly, @daily (@midnight), @weekly, @monthly, @yearly (@annually). Shared so the page can show the next runs while
 * you type, with the same code the scheduler uses.
 */

export interface CronSpec {
  minute: ReadonlySet<number>;
  hour: ReadonlySet<number>;
  dom: ReadonlySet<number>;
  month: ReadonlySet<number>;
  dow: ReadonlySet<number>;
  /** The field starts with `*`: it does not narrow the days. */
  domAny: boolean;
  dowAny: boolean;
}

const ALIASES: Record<string, string> = {
  '@hourly': '0 * * * *', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@weekly': '0 0 * * 0',
  '@monthly': '0 0 1 * *', '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *',
};
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const FIELDS = [
  { name: 'minute', min: 0, max: 59, names: null },
  { name: 'hour', min: 0, max: 23, names: null },
  { name: 'day of month', min: 1, max: 31, names: null },
  { name: 'month', min: 1, max: 12, names: MONTHS },
  { name: 'day of week', min: 0, max: 7, names: DAYS },
] as const;

/** The expression as the scheduler reads it: an alias spelled out, spaces collapsed. */
export const normCron = (expr: string): string => {
  const e = expr.trim().replace(/\s+/g, ' ');
  return ALIASES[e.toLowerCase()] ?? e;
};

function parseField(text: string, f: (typeof FIELDS)[number]): Set<number> {
  const out = new Set<number>();
  const num = (s: string): number => {
    const i = f.names ? f.names.indexOf(s.toUpperCase() as never) : -1;
    const v = i >= 0 ? i + (f.name === 'month' ? 1 : 0) : /^\d+$/.test(s) ? Number(s) : NaN;
    if (!Number.isInteger(v) || v < f.min || v > f.max) throw new Error(`${f.name}: "${s}" is not between ${f.min} and ${f.max}`);
    return v;
  };
  for (const part of text.split(',')) {
    const m = /^(\*|[A-Za-z0-9]+(?:-[A-Za-z0-9]+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) throw new Error(`${f.name}: cannot read "${part}"`);
    const step = m[2] === undefined ? 1 : Number(m[2]);
    if (!(step >= 1)) throw new Error(`${f.name}: a step must be 1 or more`);
    let lo: number, hi: number;
    if (m[1] === '*') { lo = f.min; hi = f.max; } else {
      const [a, b] = m[1]!.split('-') as [string, string | undefined];
      lo = num(a);
      // `5/15` means from 5 to the end, every 15.
      hi = b !== undefined ? num(b) : m[2] !== undefined ? f.max : lo;
      if (hi < lo) throw new Error(`${f.name}: "${part}" runs backwards`);
    }
    for (let v = lo; v <= hi; v += step) out.add(f.name === 'day of week' && v === 7 ? 0 : v);
  }
  return out;
}

/** Reads an expression, or says what is wrong with it in one line. */
export function parseCron(expr: string): { ok: true; spec: CronSpec } | { ok: false; error: string } {
  const parts = normCron(expr).split(' ');
  if (parts.length !== 5) return { ok: false, error: `A cron expression has 5 fields (minute hour day-of-month month day-of-week); this one has ${parts.filter(Boolean).length}` };
  try {
    const [minute, hour, dom, month, dow] = FIELDS.map((f, i) => parseField(parts[i]!, f)) as [Set<number>, Set<number>, Set<number>, Set<number>, Set<number>];
    const spec: CronSpec = { minute, hour, dom, month, dow, domAny: parts[2]!.startsWith('*'), dowAny: parts[4]!.startsWith('*') };
    if (!nextRun(spec, new Date())) return { ok: false, error: 'This expression never runs (no such date in the next 5 years)' };
    return { ok: true, spec };
  } catch (e) { return { ok: false, error: (e as Error).message }; }
}

const dayMatches = (s: CronSpec, d: Date): boolean => {
  const dom = s.dom.has(d.getDate()), dow = s.dow.has(d.getDay());
  // Both narrowed: either one is enough (Vixie cron). Otherwise the narrowed one decides.
  if (!s.domAny && !s.dowAny) return dom || dow;
  return dom && dow;
};

/**
 * The first minute strictly after `after` that the spec matches, in local time; null when there is none within five
 * years. A time that a daylight-saving change skips does not run that day; an hour that repeats runs once.
 */
export function nextRun(spec: CronSpec, after: Date): Date | null {
  let d = new Date(after.getTime());
  d.setSeconds(0, 0);
  d = new Date(d.getTime() + 60_000);
  const limit = after.getTime() + 5 * 366 * 864e5;
  // Every move goes forward in real time, whatever a daylight-saving change does to the local clock.
  const move = (f: (x: Date) => void) => { const prev = d.getTime(); const x = new Date(prev); f(x); d = x.getTime() > prev ? x : new Date(prev + 60_000); };
  while (d.getTime() <= limit) {
    if (!spec.month.has(d.getMonth() + 1)) { move((x) => { x.setMonth(x.getMonth() + 1, 1); x.setHours(0, 0, 0, 0); }); continue; }
    if (!dayMatches(spec, d)) { move((x) => { x.setDate(x.getDate() + 1); x.setHours(0, 0, 0, 0); }); continue; }
    if (!spec.hour.has(d.getHours())) { move((x) => x.setHours(x.getHours() + 1, 0, 0, 0)); continue; }
    if (!spec.minute.has(d.getMinutes())) { move((x) => x.setMinutes(x.getMinutes() + 1, 0, 0)); continue; }
    return d;
  }
  return null;
}

/** The next `n` runs after `after` (fewer when the expression runs out). */
export function nextRuns(spec: CronSpec, after: Date, n: number): Date[] {
  const out: Date[] = [];
  let t: Date | null = after;
  while (out.length < n && (t = nextRun(spec, t))) out.push(t);
  return out;
}

const pad = (n: number) => String(n).padStart(2, '0');
const ZH_DAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const EN_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const list = (xs: string[], and: string) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} ${and} ${xs.at(-1)}`);

/** The schedule in plain words, both languages; the expression itself when it is not one of the common shapes. */
export function describeCron(expr: string): { en: string; zh: string } {
  const e = normCron(expr);
  const p = parseCron(e);
  if (!p.ok) return { en: e, zh: e };
  const s = p.spec;
  const [mi, ho, dm, mo, dw] = e.split(' ') as [string, string, string, string, string];
  const sorted = (x: ReadonlySet<number>) => [...x].sort((a, b) => a - b);
  const allMonths = mo === '*';
  // Every n minutes / every hour.
  if (ho === '*' && dm === '*' && allMonths && dw === '*') {
    const step = /^\*\/(\d+)$/.exec(mi);
    if (mi === '*') return { en: 'Every minute', zh: '每分钟' };
    if (step) return { en: `Every ${step[1]} minutes`, zh: `每 ${step[1]} 分钟` };
    if (s.minute.size === 1) return { en: `Every hour at :${pad(sorted(s.minute)[0]!)}`, zh: `每小时的第 ${sorted(s.minute)[0]} 分` };
    return { en: e, zh: e };
  }
  // Fixed times of day.
  if (s.minute.size > 4 || s.hour.size > 6 || s.minute.size * s.hour.size > 6 || !allMonths) return { en: e, zh: e };
  const times = sorted(s.hour).flatMap((h) => sorted(s.minute).map((m) => `${pad(h)}:${pad(m)}`));
  const at = { en: list(times, 'and'), zh: times.join('、') };
  if (dm === '*' && dw === '*') return { en: `Every day at ${at.en}`, zh: `每天 ${at.zh}` };
  if (dm === '*') {
    const days = sorted(s.dow);
    const key = days.join(',');
    if (key === '1,2,3,4,5') return { en: `Weekdays at ${at.en}`, zh: `工作日 ${at.zh}` };
    if (key === '0,6') return { en: `Weekends at ${at.en}`, zh: `周末 ${at.zh}` };
    return { en: `Every ${list(days.map((d) => EN_DAYS[d]!), 'and')} at ${at.en}`, zh: `每${days.map((d) => ZH_DAYS[d]!).join('、')} ${at.zh}` };
  }
  if (dw === '*' && s.dom.size <= 3) {
    const days = sorted(s.dom);
    return { en: `Day ${list(days.map(String), 'and')} of every month at ${at.en}`, zh: `每月 ${days.join('、')} 号 ${at.zh}` };
  }
  return { en: e, zh: e };
}

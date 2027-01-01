import type { ExecutorUsage } from '@lazywhale/plugin-sdk';
import { obj, type Obj } from './rpc.ts';

/*
 * What Codex says of its account's use: `account/rateLimits/read` (percent used and when each window starts over) and
 * `account/usage/read` (tokens in all, and of each day). Read as they come: a field that is missing or of another
 * kind is left out, never guessed.
 */

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

export function limitsOf(r: Obj): Pick<ExecutorUsage, 'plan'> & { limits: NonNullable<ExecutorUsage['limits']> } {
  const main = obj(r.rateLimits), all = Object.values(obj(r.rateLimitsByLimitId)).map(obj);
  // The account's own limit first, then those of single models, which have a name.
  const others = all.filter((s) => s.limitId !== main.limitId);
  const limits = [main, ...others].flatMap((s, i) => [s.primary, s.secondary].map(obj).flatMap((w) => {
    const used = num(w.usedPercent), at = num(w.resetsAt);
    return used === null ? [] : [{ name: i === 0 ? null : str(s.limitName) ?? str(s.limitId), minutes: num(w.windowDurationMins), usedPct: Math.min(100, used), resetsAt: at ? new Date(at * 1000).toISOString() : null }];
  }));
  return { plan: str(main.planType), limits };
}

export function tokensOf(r: Obj): NonNullable<ExecutorUsage['tokens']> {
  const s = obj(r.summary);
  const days = !Array.isArray(r.dailyUsageBuckets) ? null : r.dailyUsageBuckets.map(obj).flatMap((b) => {
    const date = /^\d{4}-\d{2}-\d{2}/.exec(String(b.startDate))?.[0], tokens = num(b.tokens);
    return date && tokens !== null ? [{ date, tokens }] : [];
  }).sort((a, b) => a.date.localeCompare(b.date));
  return { total: num(s.lifetimeTokens), peakDay: num(s.peakDailyTokens), streak: num(s.currentStreakDays), longestStreak: num(s.longestStreakDays), days };
}

import type { ClaudeAccount } from './index.ts';

/** How long before a Claude login runs out LazyWhale starts to say so. Until then nothing about it is shown. */
export const LOGIN_SOON = 5 * 864e5;

/** A login that ends this close before its date ran out: Claude Code can end one a little early. Longer before, it was ended by hand. */
export const LOGIN_ENDED = 3 * 864e5;

/**
 * Milliseconds until this account has to be signed in again, 0 or less once it ran out; null while there is nothing to
 * say: more than LOGIN_SOON is left, Claude Code gives no date, or it was signed out by hand long before its date.
 */
export function loginLeft(a: Pick<ClaudeAccount, 'expiresAt' | 'signedIn'>, now: number): number | null {
  const left = a.expiresAt ? Date.parse(a.expiresAt) - now : NaN;
  if (!(left <= LOGIN_SOON) || (!a.signedIn && left > LOGIN_ENDED)) return null;
  return a.signedIn ? left : Math.min(0, left);
}

/** That time in the one unit that matters: whole hours on the last day, days before it. */
export const loginSpan = (left: number): { n: number; unit: 'day' | 'hour' } =>
  (left < 864e5 ? { n: Math.max(1, Math.ceil(left / 36e5)), unit: 'hour' } : { n: Math.max(1, Math.round(left / 864e5)), unit: 'day' });

import type { TaskState } from '@ws/shared';
import { tr, byLanguage } from './i18n';

export function fmtAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return tr('format.justNow');
  if (s < 3600) return tr('format.mAgo', { s: Math.floor(s / 60) });
  if (s < 86400) return tr('format.hAgo', { s: Math.floor(s / 3600) });
  return tr('format.dAgo', { s: Math.floor(s / 86400) });
}

export function fmtIn(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const s = Math.round((Date.parse(iso) - now) / 1000);
  if (s <= 0) return tr('common.now2');
  if (s < 60) return tr('format.inS', { s });
  return tr('format.inM', { s: Math.ceil(s / 60) });
}

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  const today = new Date().toDateString() === d.toDateString();
  return today ? `${p(d.getHours())}:${p(d.getMinutes())}` : `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export const STATE_LABEL: Record<TaskState, string> = byLanguage<Record<TaskState, string>>(() => ({
  proposed: tr('format.suggested'),
  ready: tr('common.queued'),
  running: tr('common.running'),
  waiting: tr('format.needsYou'),
  sleeping: tr('common.asleep'),
  done: tr('common.done'),
  dropped: tr('format.dropped'),
  blocked: tr('format.blocked'),
  archived: tr('format.cleanedUp'),
}));

/** Colour family for a state: you = amber (needs you), work = blue, ok = green, off = grey, bad = red. */
export const STATE_TONE: Record<TaskState, 'you' | 'work' | 'ok' | 'off' | 'bad'> = {
  proposed: 'off', ready: 'work', running: 'work', waiting: 'you', sleeping: 'off',
  done: 'ok', dropped: 'off', blocked: 'bad', archived: 'off',
};


/** Less free disk than this (GB) turns the left column's machine word and the Machine page's disk line red. */
export const LOW_DISK_GB = 15;

export const short = (s: string | null | undefined, n = 120) => (!s ? '' : s.length > n ? s.slice(0, n - 1) + '…' : s);
export const home = (p: string | null | undefined) => (p ?? '').replace(/^\/Users\/[^/]+/, '~');

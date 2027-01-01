import type { TaskState } from '@ws/shared';
import { byLang, tr } from './i18n';

export function fmtAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return tr('刚刚', 'just now');
  if (s < 3600) return tr(`${Math.floor(s / 60)} 分钟前`, `${Math.floor(s / 60)}m ago`);
  if (s < 86400) return tr(`${Math.floor(s / 3600)} 小时前`, `${Math.floor(s / 3600)}h ago`);
  return tr(`${Math.floor(s / 86400)} 天前`, `${Math.floor(s / 86400)}d ago`);
}

export function fmtIn(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const s = Math.round((Date.parse(iso) - now) / 1000);
  if (s <= 0) return tr('马上', 'now');
  if (s < 60) return tr(`${s} 秒后`, `in ${s}s`);
  return tr(`${Math.ceil(s / 60)} 分钟后`, `in ${Math.ceil(s / 60)}m`);
}

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  const today = new Date().toDateString() === d.toDateString();
  return today ? `${p(d.getHours())}:${p(d.getMinutes())}` : `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export const STATE_LABEL: Record<TaskState, string> = byLang<Record<TaskState, string>>({
  proposed: '建议', ready: '排队', running: '运行中', waiting: '待处理', sleeping: '休眠',
  done: '完成', dropped: '取消', blocked: '受阻', archived: '已清理',
}, {
  proposed: 'Suggested', ready: 'Queued', running: 'Running', waiting: 'Needs you', sleeping: 'Asleep',
  done: 'Done', dropped: 'Dropped', blocked: 'Blocked', archived: 'Cleaned up',
});

/** Colour family for a state: you = amber (needs you), work = blue, ok = green, off = grey, bad = red. */
export const STATE_TONE: Record<TaskState, 'you' | 'work' | 'ok' | 'off' | 'bad'> = {
  proposed: 'off', ready: 'work', running: 'work', waiting: 'you', sleeping: 'off',
  done: 'ok', dropped: 'off', blocked: 'bad', archived: 'off',
};


/** Less free disk than this (GB) turns the left column's machine word and the Machine page's disk line red. */
export const LOW_DISK_GB = 15;

export const short = (s: string | null | undefined, n = 120) => (!s ? '' : s.length > n ? s.slice(0, n - 1) + '…' : s);
export const home = (p: string | null | undefined) => (p ?? '').replace(/^\/Users\/[^/]+/, '~');

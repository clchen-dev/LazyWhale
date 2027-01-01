import { loginLeft, loginSpan } from '@ws/shared';
import type { ClaudeAccount, QueueItem } from '@ws/shared';
import { config } from '../config.ts';
import { kv } from '../db.ts';
import { L } from '../i18n.ts';
import { desktopNotify } from '../notify.ts';
import { accountsState } from './accounts.ts';
import { accountsChanged } from './accountUsage.ts';

/*
 * A Claude login runs out after a while and only the user can renew it. In its last
 * days LazyWhale says so once a day, by a desktop notification and a card, until the account is signed in again in Settings.
 * Acknowledge puts the card away until the next day. The date is what `claude auth status` gives (accounts.ts).
 */

/** Per account the day it was last notified about, and the day you acknowledged. */
const KEY = 'claude.loginReminders';
type Reminders = Record<string, { told?: string; ack?: string }>;
const reminders = (): Reminders => kv.get<Reminders>(KEY) ?? {};

const startOfDay = (d: Date) => { const { from } = config.signals.workHours; d.setHours(Math.floor(from), (from % 1) * 60, 0, 0); return d; };
/** A day here starts with your work hours, so a new reminder does not come at midnight. */
const dayStart = (at: number): Date => { const d = startOfDay(new Date(at)); if (d.getTime() > at) { d.setDate(d.getDate() - 1); startOfDay(d); } return d; };
const reminderDay = (at: number): string => { const d = dayStart(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
/** Notifications come between the start and the end of your work hours, on any day of the week. */
const awake = (at: number) => { const d = new Date(at), h = d.getHours() + d.getMinutes() / 60, wh = config.signals.workHours; return h >= wh.from && h < wh.to; };

/** The accounts to renew. One you turned off for tasks is left alone, unless your terminal uses it. */
const due = (at: number) => accountsState(at).list.flatMap((a) => { const left = loginLeft(a, at); return left !== null && (a.on || a.mac) ? [{ a, left }] : []; });

function title(a: ClaudeAccount, left: number): string {
  if (left <= 0) return L(`${a.email} 的 Claude 登录已过期`, `The Claude login of ${a.email} has run out`);
  const { n, unit } = loginSpan(left);
  return unit === 'day' ? L(`${a.email} 的 Claude 登录将在 ${n} 天内过期`, `The Claude login of ${a.email} expires within ${n} day${n > 1 ? 's' : ''}`)
    : L(`${a.email} 的 Claude 登录将在 ${n} 小时内过期`, `The Claude login of ${a.email} expires within ${n} hour${n > 1 ? 's' : ''}`);
}

/** What stops when it runs out. */
const stops = (a: ClaudeAccount, left: number) => [
  left > 0 && L('过期后：', 'Once it has expired:'),
  a.primary && L('LazyWhale 的消息、报告和后台工作都会停止，直到你重新登录。', 'messages, reports and LazyWhale\'s background work stop until you sign in again.'),
  !a.primary && a.on && L('任务不再使用这个账号，直到你重新登录。', 'tasks do not use this account until you sign in again.'),
  a.mac && L('你终端中的 claude 也在使用它。', 'The claude in your terminal uses it too.'),
].filter(Boolean).join(' ').replace(/^[a-z]/, (c) => c.toUpperCase());

/** The cards on the waiting page: one per account, each day anew, until it is signed in again. */
export function loginCards(at = Date.now()): QueueItem[] {
  const r = reminders(), day = reminderDay(at);
  return due(at).filter(({ a }) => r[a.id]?.ack !== day).map(({ a, left }) => ({
    // The day is in the id: an open page keeps a card you put away hidden by its id.
    id: `login:${a.id}:${day}`, kind: 'login', urgency: left < 864e5 ? 1 : 2, task: null, source: 'LazyWhale', createdAt: dayStart(at).toISOString(),
    title: title(a, left), body: stops(a, left), meta: { account: a.id, urgent: left < 864e5 },
  }));
}

/** Notifies about each login that runs out soon, once a day and never in the night. */
export async function remindLogins(at = Date.now(), notify: (n: Parameters<typeof desktopNotify>[0]) => Promise<unknown> = desktopNotify) {
  const was = reminders(), day = reminderDay(at), list = due(at);
  // An account signed in again is forgotten, so its next time starts afresh.
  const next: Reminders = Object.fromEntries(list.flatMap(({ a }) => (was[a.id] ? [[a.id, was[a.id]!]] : [])));
  if (JSON.stringify(next) !== JSON.stringify(was)) { kv.set(KEY, next); accountsChanged(); }
  if (awake(at)) for (const { a, left } of list) {
    // Read anew and written down before it is shown: you may acknowledge one while the next is on its way.
    const r = reminders();
    if (r[a.id]?.told === day || r[a.id]?.ack === day) continue;
    kv.set(KEY, { ...r, [a.id]: { ...r[a.id], told: day } });
    accountsChanged();
    await notify({ title: 'LazyWhale', subtitle: L('重新登录 Claude', 'Sign in to Claude again'), body: `${title(a, left)}. ${L('请在设置中重新登录。', 'Sign in again in Settings.')}`, tag: `login:${a.id}`, link: { page: 'settings', section: 'accounts' } });
  }
}

/** Acknowledge: not again before tomorrow. */
export function ackLogin(id: string, at = Date.now()) {
  if (!due(at).some(({ a }) => a.id === id)) return;
  const r = reminders();
  kv.set(KEY, { ...r, [id]: { ...r[id], ack: reminderDay(at) } });
  accountsChanged();
}

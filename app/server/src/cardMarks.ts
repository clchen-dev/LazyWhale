import { db, now } from './db.ts';
import { changed } from './bus.ts';

/*
 * Marks you or LazyWhale put on a card of the 等你 list, by its queue id ("action:A-12", "ask:7"…):
 *
 *   deferred_until  you put the card aside ("稍后"): an ISO time it comes back at, or '' for no set time. The card
 *                   and its task are otherwise untouched, and the session is told nothing: the task keeps waiting.
 *   stuck_at        an approved action was not run within its 30 minutes (gate.expireApproved). It goes back to
 *                   the waiting list with a retry, instead of expiring where nobody looks.
 *   dismissed_at    you gave up on a stuck one.
 *
 * A row is deleted when it says nothing any more.
 */
db.exec('CREATE TABLE IF NOT EXISTS card_marks (id TEXT PRIMARY KEY, deferred_until TEXT, stuck_at TEXT, dismissed_at TEXT, at TEXT NOT NULL)');

interface Mark { id: string; deferred_until: string | null; stuck_at: string | null; dismissed_at: string | null }
const get = (id: string) => db.prepare('SELECT * FROM card_marks WHERE id = ?').get(id) as Mark | undefined;
const put = (id: string, col: 'deferred_until' | 'stuck_at' | 'dismissed_at', v: string | null) => {
  db.prepare(`INSERT INTO card_marks (id, ${col}, at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET ${col} = excluded.${col}, at = excluded.at`).run(id, v, now());
  db.prepare('DELETE FROM card_marks WHERE deferred_until IS NULL AND stuck_at IS NULL AND dismissed_at IS NULL').run();
};

/** Put a card aside until `until` (ISO), or with no set time ('' or null). */
export function defer(id: string, until: string | null): { ok: boolean; error?: string } {
  const t = until ? new Date(until) : null;
  if (t && Number.isNaN(t.getTime())) return { ok: false, error: 'bad time' };
  put(id, 'deferred_until', t ? t.toISOString() : '');
  changed('actions');
  return { ok: true };
}

/** The card is back on the waiting list: you asked, or something new came in for it. */
export function undefer(id: string): { ok: boolean } {
  if (get(id)?.deferred_until == null) return { ok: true };
  put(id, 'deferred_until', null);
  changed('actions');
  return { ok: true };
}

/** undefined = not deferred; '' = deferred with no set time; else the time it comes back. A time that passed is cleared. */
export function deferredUntil(id: string): string | undefined {
  const u = get(id)?.deferred_until;
  if (u == null) return undefined;
  if (u !== '' && u <= now()) { put(id, 'deferred_until', null); return undefined; }
  return u;
}

export const markStuck = (id: string) => put(id, 'stuck_at', now());
export const clearStuck = (id: string) => { if (get(id)) { put(id, 'stuck_at', null); put(id, 'dismissed_at', null); } };
export const dismiss = (id: string) => put(id, 'dismissed_at', now());
/** Every card id marked stuck and not given up on. */
export const stuckIds = (): string[] => (db.prepare('SELECT id FROM card_marks WHERE stuck_at IS NOT NULL AND dismissed_at IS NULL').all() as { id: string }[]).map((r) => r.id);
/** An approved action that was not run in time and that you have not retried or given up on. */
export const isStuck = (id: string) => { const m = get(id); return !!m?.stuck_at && !m.dismissed_at; };

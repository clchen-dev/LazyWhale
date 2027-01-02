import type { SignalSource, SyncResult } from '@ws/shared';
import { tr } from './i18n.ts';
import { every } from './languages.ts';
import { config } from './config.ts';
import { db, kv, now } from './db.ts';
import { changed } from './bus.ts';
import { logger } from './core/log.ts';

const inboxLog = logger('inbox');

/*
 * The inbox: one durable table that every event lands in before LazyWhale deals with it.
 *
 * Landing is fast and uses no model: one row, keyed by the source's own id so an overlapping poll adds nothing twice.
 * A loop then takes events in batches. Events about the same thing (the same task, else the same thread, ticket or DM)
 * form a group; a group goes when nothing new came for it for `quietSec`, when its oldest event has waited
 * `maxWaitSec`, at once when one of its events is urgent, or when the user presses 立即同步. So three messages in a row
 * wake a session once, and a batch is read together with the cards its task has waiting (cards.ts).
 *
 * Kinds handled: `signal` (a GitHub / Jira / Slack message, payload.signal = its row in `signals`), `follow` (a
 * task's follow-up time came, follow.ts) and `consolidate` (the daily reading of the user's corrections, memory.ts). Other kinds are written already `done`: they are the record of what happened
 * (a card held, the user's decision on it, a message he answered himself or its sender deleted).
 *
 * What must be answered on the spot does not wait here: the gate's reply to a session's tool call and the user's own
 * chat messages are handled when they happen.
 */

export interface NewEvent {
  id: string; source: string; kind: string; subject?: string | null; task?: string | null; payload?: unknown; at?: string;
  /** Goes at the next tick instead of waiting for its group to go quiet. */
  urgent?: boolean;
  /** Only a record: nothing is left to do for it. */
  done?: boolean;
}
interface Row { id: string; source: string; kind: string; subject: string | null; task: string | null; payload: string; at: string; received_at: string; state: string; urgent: number; batch: string | null }

/** Adds an event. False when it was already there. */
export function put(e: NewEvent): boolean {
  const at = now();
  const r = db.prepare(`INSERT OR IGNORE INTO inbox (id, source, kind, subject, task, payload, at, received_at, state, urgent, done_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(e.id, e.source, e.kind, e.subject ?? null, e.task ?? null, JSON.stringify(e.payload ?? {}), e.at ?? at, at, e.done ? 'done' : 'new', e.urgent ? 1 : 0, e.done ? at : null);
  if (r.changes && !e.done) changed('status');
  return r.changes > 0;
}
/** Records something that already happened and needs no handling. */
export const log = (e: Omit<NewEvent, 'done' | 'id'> & { id?: string }) => put({ ...e, id: e.id ?? `${e.kind}:${e.task ?? ''}:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, done: true });

const finish = (ids: string[], state: 'done' | 'failed', outcome: (id: string) => string | null) => {
  const st = db.prepare('UPDATE inbox SET state = ?, outcome = ?, done_at = ? WHERE id = ?');
  for (const id of ids) st.run(state, outcome(id), now(), id);
};

let ticking: Promise<number> | null = null;
/** Handles the groups that are due (`flush`: all of them). Returns how many events it handled. */
export function tick(flush = false): Promise<number> {
  if (ticking) return flush ? ticking.then(() => tick(true)) : ticking;
  ticking = tickOnce(flush).finally(() => { ticking = null; });
  return ticking;
}

async function tickOnce(flush: boolean): Promise<number> {
  // Claimed and never finished: LazyWhale stopped in the middle. They go back in.
  db.prepare("UPDATE inbox SET state = 'new', batch = NULL WHERE state = 'claimed' AND claimed_at < ?").run(new Date(Date.now() - 10 * 60_000).toISOString());
  const rows = db.prepare("SELECT * FROM inbox WHERE state = 'new' ORDER BY received_at").all() as Row[];
  if (!rows.length) return 0;
  const groups = new Map<string, Row[]>();
  for (const r of rows) { const k = r.task ? `task:${r.task}` : r.subject ?? r.id; groups.set(k, [...(groups.get(k) ?? []), r]); }
  const t = Date.now();
  const due = [...groups.values()].filter((g) => flush || g.some((r) => r.urgent)
    || t - Math.max(...g.map((r) => Date.parse(r.received_at))) >= config.inbox.quietSec * 1000
    || t - Math.min(...g.map((r) => Date.parse(r.received_at))) >= config.inbox.maxWaitSec * 1000).flat();
  if (!due.length) return 0;
  const batch = `b-${t.toString(36)}`;
  const claim = db.prepare("UPDATE inbox SET state = 'claimed', batch = ?, claimed_at = ? WHERE id = ?");
  for (const r of due) claim.run(batch, now(), r.id);

  const sigEvents = due.filter((r) => r.kind === 'signal');
  const sigId = (r: Row) => String((JSON.parse(r.payload) as { signal?: string }).signal ?? '');
  if (sigEvents.length) {
    try {
      const { routeSignals } = await import('./core/contracts.ts');
      await routeSignals(sigEvents.map(sigId));
      const where = (id: string) => db.prepare('SELECT state, task FROM signals WHERE id = ?').get(id) as { state: string; task: string | null } | undefined;
      finish(sigEvents.map((r) => r.id), 'done', (id) => { const s = where(sigId(sigEvents.find((r) => r.id === id)!)); return s ? `${s.state}${s.task ? ` ${s.task}` : ''}` : null; });
    } catch (e) {
      inboxLog.warn('routing failed', e);
      // Never leave a message stuck as "being dispatched": show it to the user.
      for (const r of sigEvents) db.prepare("UPDATE signals SET state = 'note', why = ? WHERE id = ? AND state = 'new'").run(tr('common.dispatchFailedSoI'), sigId(r));
      finish(sigEvents.map((r) => r.id), 'failed', () => String((e as Error).message).slice(0, 300));
      changed('signals');
    }
  }
  // A follow-up whose task just got messages in this batch is covered: its session was woken with them.
  const woken = new Set(sigEvents.map((r) => (db.prepare('SELECT task FROM signals WHERE id = ? AND state = ?').get(sigId(r), 'routed') as { task: string | null } | undefined)?.task).filter(Boolean));
  for (const r of due.filter((x) => x.kind === 'follow')) {
    try {
      const how = woken.has(r.task) ? 'merged with new messages' : await (await import('./follow.ts')).run(r.task!);
      finish([r.id], 'done', () => how);
    } catch (e) { inboxLog.warn(`follow-up of ${r.task} failed`, e); finish([r.id], 'failed', () => String((e as Error).message).slice(0, 300)); }
  }
  // The daily memory consolidation (memory.ts) can take minutes: it runs beside the loop and closes its event when done.
  for (const r of due.filter((x) => x.kind === 'consolidate')) {
    void import('./memory.ts').then((m) => m.consolidate((JSON.parse(r.payload) as { by?: 'timer' | 'you' }).by ?? 'timer'))
      .then((l) => finish([r.id], l?.error ? 'failed' : 'done', () => (l ? `${l.read}/${l.corrections} corrections: ${l.candidates} candidates, ${l.covered} already noted, ${l.oneoff} one-off${l.error ? `; ${l.error}` : ''}` : null)),
        (e) => finish([r.id], 'failed', () => String((e as Error).message).slice(0, 300)));
  }
  // Kinds nobody handles are closed rather than kept forever.
  finish(due.filter((r) => !['signal', 'follow', 'consolidate'].includes(r.kind)).map((r) => r.id), 'done', () => 'no handler');
  changed('status');
  return due.length;
}

// ---------- 立即同步 ----------

const LAST = 'inbox.sync';
let syncing: Promise<SyncResult> | null = null;
export const inboxStatus = () => ({
  waiting: (db.prepare("SELECT COUNT(*) AS c FROM inbox WHERE state IN ('new','claimed')").get() as { c: number }).c,
  syncing: !!syncing, quietSec: config.inbox.quietSec, maxWaitSec: config.inbox.maxWaitSec, last: kv.get<SyncResult & { at: string }>(LAST) ?? null,
});

/**
 * Pulls GitHub, Jira and Slack now, checks every waiting card, handles everything in the inbox without waiting for
 * groups to go quiet, and runs the follow-ups that are due. One at a time: a second press joins the one under way.
 */
export function sync(): Promise<SyncResult> {
  if (syncing) return syncing;
  syncing = syncOnce().finally(() => { syncing = null; changed('status'); });
  changed('status');
  return syncing;
}

async function syncOnce(): Promise<SyncResult> {
  const t0 = Date.now();
  const errors: string[] = [];
  const { checkNow, watchHealth } = await import('./core/contracts.ts');
  await checkNow().catch((e) => { errors.push(`watch: ${(e as Error).message}`); });
  let fresh = 0;
  for (const h of watchHealth()) {
    if (h.state === 'off') continue;
    if (h.error && (h.state === 'retrying' || h.state === 'down')) errors.push(`${h.source}: ${h.error}`); else fresh += h.fresh;
  }
  const { checkCards } = await import('./freshness.ts');
  const checked = await checkCards().catch((e) => { errors.push(`cards: ${(e as Error).message}`); return {}; });
  const staleCards = Object.values(checked).filter((f) => f.status === 'stale').length;
  let handled = await tick(true);
  const followed = await (await import('./follow.ts')).tick().catch((e) => { errors.push(`follow: ${(e as Error).message}`); return 0; });
  if (followed) handled += await tick(true);
  const r: SyncResult = { fresh, handled, staleCards, followed, ms: Date.now() - t0, errors };
  kv.set(LAST, { ...r, at: now() });
  return r;
}

export function startInbox(every: (ms: number, f: () => unknown, first?: number) => void) {
  // Messages left "new" by an earlier run (routing was cut off, or the inbox was off): they come in now.
  if (config.inbox.enabled) for (const s of db.prepare("SELECT id, source, source_key, at FROM signals WHERE state = 'new'").all() as { id: string; source: string; source_key: string | null; at: string }[])
    put({ id: `signal:${s.id}`, source: s.source, kind: 'signal', subject: s.source_key ?? s.id, payload: { signal: s.id }, at: s.at, urgent: true });
  every(config.inbox.tickSec * 1000, () => tick(), 15_000);
  // The record is for looking back a while, not forever.
  every(6 * 3600_000, () => db.prepare("DELETE FROM inbox WHERE state IN ('done','failed') AND received_at < ?").run(new Date(Date.now() - 30 * 864e5).toISOString()), 120_000);
}

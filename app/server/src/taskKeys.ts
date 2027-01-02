import { db, now } from './db.ts';

/*
 * What a task is about, beyond its one source_key. A message goes to the task that owns its key: its Slack thread
 * ("slack:C…/ts"), an alert's fingerprint ("alert:…"), a ticket ("jira:KEY"). One problem often shows up under several
 * keys (an alert that fires again, a second thread where people discuss it), and all of them should reach the same
 * task; a task can own any number, added by code (the same thread, the same alert), by a model's judgement, by the
 * task's own session, or by the user. A key belongs to one open task at a time.
 */

export type KeyBy = 'code' | 'model' | 'session' | 'you';
export interface TaskKey { key: string; task: string; kind: string; by: KeyBy; why: string | null; at: string }

const OPEN = "t.state NOT IN ('archived','dropped','done')";
const kindOf = (key: string) => key.slice(0, Math.max(0, key.indexOf(':'))) || 'key';

/** The open task that owns this key (the newest when an old one was left behind). */
export const taskForKey = (key: string): string | null =>
  (db.prepare(`SELECT k.task FROM task_keys k JOIN tasks t ON t.id = k.task WHERE k.key = ? AND ${OPEN} ORDER BY t.n DESC LIMIT 1`).get(key) as { task: string } | undefined)?.task ?? null;

/** The newest task that ever owned it and ended at or after `since` (an alert that comes back soon is the same problem). */
export const endedTaskForKey = (key: string, since: string): string | null =>
  (db.prepare("SELECT k.task FROM task_keys k JOIN tasks t ON t.id = k.task WHERE k.key = ? AND t.state = 'done' AND t.closed_at >= ? ORDER BY t.n DESC LIMIT 1").get(key, since) as { task: string } | undefined)?.task ?? null;

/** Gives the key to this task. From another open task it is moved, so the next message with it comes here. */
export function addKey(task: string, key: string, by: KeyBy, why: string | null = null): void {
  db.prepare(`DELETE FROM task_keys WHERE key = ? AND task != ? AND task IN (SELECT id FROM tasks t WHERE ${OPEN})`).run(key, task);
  db.prepare('INSERT INTO task_keys (key, task, kind, by, why, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(key, task) DO UPDATE SET by = excluded.by, why = COALESCE(excluded.why, why)')
    .run(key, task, kindOf(key), by, why, now());
}

export function removeKey(task: string, key: string): boolean {
  return db.prepare('DELETE FROM task_keys WHERE key = ? AND task = ?').run(key, task).changes > 0;
}

export const keysOf = (task: string): TaskKey[] => db.prepare('SELECT * FROM task_keys WHERE task = ? ORDER BY at').all(task) as TaskKey[];

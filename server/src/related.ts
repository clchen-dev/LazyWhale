import type { TaskRelated } from '@ws/shared';
import { changed } from './bus.ts';
import { db, now } from './db.ts';

/*
 * Tasks that are about the same thing but are not the same work: a review of a ticket's PRs and the on-call task that
 * found the bug they fix. They stay two tasks (each has its own session and its own end) and point at each other: the
 * task page and the board show the other one, and a task that starts later is told what the earlier one found.
 *
 * A link has no direction. Made by the dispatcher when a review request starts or joins a review while another task
 * names the same ticket or PR (plugins/watchers `taskFor`).
 */

const pair = (a: string, b: string) => (a < b ? [a, b] : [b, a]) as [string, string];

/** Links two tasks. False when they were linked already (or are the same task). */
export function relate(a: string, b: string, why: string | null = null): boolean {
  if (a === b) return false;
  const [x, y] = pair(a, b);
  const made = db.prepare('INSERT OR IGNORE INTO task_related (a, b, why, at) VALUES (?, ?, ?, ?)').run(x, y, why, now()).changes > 0;
  if (made) changed('tasks');
  return made;
}

/** The tasks linked to this one, newest first. Dropped ones are left out. */
export function relatedOf(task: string): TaskRelated[] {
  return db.prepare(`SELECT t.id, t.title, t.state, t.template, r.why FROM task_related r JOIN tasks t ON t.id = CASE WHEN r.a = ? THEN r.b ELSE r.a END
    WHERE (r.a = ? OR r.b = ?) AND t.state != 'dropped' ORDER BY t.n DESC`).all(task, task, task) as TaskRelated[];
}

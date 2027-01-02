import { createHash } from 'node:crypto';
import type { Migration } from '../migrations.ts';
import { ACTIONS, isClass, LEGACY } from '../actions.ts';

/*
 * The action classes become neutral (core/actions.ts): slack.post → chat.post with adapter slack, gh.pr.review →
 * code.review with adapter github, deploy.land → ci.land with adapter deploy, and so on, through LEGACY.
 *
 * - actions: class renamed, `adapter` filled, and `fingerprint` recomputed from the new class. An approved call is
 *   found by its fingerprint, so a card approved just before the upgrade still lets its call through after it.
 * - proposals: class renamed (an empty or missing class stays as it is).
 *
 * Every old name has exactly one new one. A row whose class is neither old nor new stops the migration with its name:
 * nothing is changed then, LazyWhale does not start, and the backup made just before is named in the error.
 */

const fingerprint = (task: string | null, cls: string, target: string | null) =>
  createHash('sha1').update(`${task}|${cls}|${target ?? ''}`).digest('hex').slice(0, 16);

/**
 * Renames every row that still has an old class name, and fills its adapter and fingerprint. Safe to run again: a row
 * already neutral is left alone. Migration 2 runs it once; db.ts runs it at every start too, because after an update
 * that was rolled back the older build writes old names into a database already at version 2, and migration 2 does
 * not run again for those rows. A name nobody knows throws (migration 2 stops; at start it is only logged).
 */
export function renameOldClasses(db: Parameters<Migration['up']>[0]): number {
  const cols = (db.prepare('PRAGMA table_info(actions)').all() as { name: string }[]).map((c) => c.name);
  if (!cols.length) return 0;
  if (!cols.includes('adapter')) db.exec('ALTER TABLE actions ADD COLUMN adapter TEXT');

  const unknown = new Set<string>();
  // An old name (mail.send was already neutral, but every stored one went to Gmail) gets its class and adapter; a
  // neutral name with no old meaning is left as it is.
  const map = (cls: string, adapter: string | null = null) => {
    const n = LEGACY[cls];
    if (n) return isClass(cls) && adapter !== null ? null : n;
    if (!isClass(cls)) unknown.add(cls);
    return null;
  };

  const old = Object.keys(LEGACY);
  const marks = old.map(() => '?').join(', ');
  const rows = db.prepare(`SELECT id, task, class, target, adapter FROM actions WHERE class IN (${marks}) OR class NOT IN (${Object.keys(ACTIONS).map(() => '?').join(', ')})`).all(...old, ...Object.keys(ACTIONS)) as { id: string; task: string | null; class: string; target: string | null; adapter: string | null }[];
  const props = db.prepare("SELECT id, class FROM proposals WHERE class IS NOT NULL AND class != ''").all() as { id: number; class: string }[];
  for (const r of rows) map(r.class, r.adapter);
  for (const p of props) map(p.class);
  if (unknown.size) throw new Error(`no neutral class for: ${[...unknown].sort().join(', ')}. Add each to LEGACY in app/server/src/core/actions.ts`);

  let n = 0;
  const setAction = db.prepare('UPDATE actions SET class = ?, adapter = COALESCE(adapter, ?), fingerprint = ? WHERE id = ?');
  for (const r of rows) {
    const m = map(r.class, r.adapter);
    if (m) { setAction.run(m.cls, m.adapter, fingerprint(r.task, m.cls, r.target), r.id); n++; }
  }
  const setProposal = db.prepare('UPDATE proposals SET class = ? WHERE id = ?');
  for (const p of props) {
    const m = map(p.class);
    if (m && m.cls !== p.class) { setProposal.run(m.cls, p.id); n++; }
  }
  return n;
}

export const neutralActions: Migration = {
  version: 2,
  name: 'neutral action classes',
  up: (db) => { renameOldClasses(db); },
};

import type Database from 'better-sqlite3';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

/*
 * Schema versions and backups.
 *
 * The tables db.ts creates with CREATE TABLE IF NOT EXISTS and addColumn are version 0: they only ever add. Every later
 * change that rewrites or removes data is a numbered migration here, run in order at start, each in one transaction,
 * and recorded in PRAGMA user_version. Before any migration runs, the whole database is copied to
 * dataDir/backups/ (VACUUM INTO), so an upgrade can always be undone: stop LazyWhale, put the copy back, run the older build.
 * A copy is also made once a day. The newest KEEP copies are kept.
 */

export interface Migration {
  version: number;
  name: string;
  up: (db: Database.Database) => void;
}

export const KEEP = 3;
const DAY = 24 * 3600_000;

const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');

export function backupsDir(dataDir: string) { return join(dataDir, 'backups'); }

export function listBackups(dataDir: string): { file: string; at: number; bytes: number }[] {
  const dir = backupsDir(dataDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => /^(?:lazywhale|moss)-.*\.db$/.test(f))
    .map((f) => { const s = statSync(join(dir, f)); return { file: join(dir, f), at: s.mtimeMs, bytes: s.size }; })
    .sort((a, b) => b.at - a.at);
}

/** Copies the whole database to dataDir/backups/lazywhale-<time>-<why>.db and keeps the newest KEEP copies. */
export function backup(db: Database.Database, dataDir: string, why: string): string {
  const dir = backupsDir(dataDir);
  mkdirSync(dir, { recursive: true });
  let file = join(dir, `lazywhale-${stamp()}-${why.replace(/[^a-z0-9-]/gi, '')}.db`);
  for (let i = 2; existsSync(file); i++) file = file.replace(/(-\d+)?\.db$/, `-${i}.db`);
  db.prepare('VACUUM INTO ?').run(file);
  // The newest copy made before a migration is kept out of the rotation: it is the way back from that migration, and
  // daily copies would otherwise push it out after KEEP days.
  const all = listBackups(dataDir);
  const ver = (f: string) => Number(/-before-v(\d+)(?:-\d+)?\.db$/.exec(f)?.[1] ?? -1);
  const lastBefore = all.filter((b) => ver(b.file) >= 0).sort((a, b) => ver(b.file) - ver(a.file) || b.at - a.at)[0];
  for (const old of all.filter((b) => b !== lastBefore).slice(KEEP)) rmSync(old.file, { force: true });
  return file;
}

/** A copy when the newest one is older than a day. */
export function dailyBackup(db: Database.Database, dataDir: string, at = Date.now()): string | null {
  const newest = listBackups(dataDir)[0];
  return newest && at - newest.at < DAY ? null : backup(db, dataDir, 'daily');
}

export const schemaVersion = (db: Database.Database) => Number(db.pragma('user_version', { simple: true }));

/**
 * Runs the migrations newer than the database, oldest first, after one backup. A migration that throws rolls back
 * its own transaction and stops LazyWhale's start with the reason: the database stays at the last good version, and the
 * backup made just before is there too.
 */
export function migrate(db: Database.Database, dataDir: string, list: Migration[]): { from: number; to: number; backup: string | null } {
  const from = schemaVersion(db);
  const seen = new Set<number>();
  for (const m of list) {
    if (!Number.isInteger(m.version) || m.version < 1 || seen.has(m.version)) throw new Error(`migration ${m.name}: bad or repeated version ${m.version}`);
    seen.add(m.version);
  }
  const pending = list.filter((m) => m.version > from).sort((a, b) => a.version - b.version);
  if (!pending.length) return { from, to: from, backup: null };
  const file = backup(db, dataDir, `before-v${pending[0]!.version}`);
  for (const m of pending) {
    try {
      db.transaction(() => { m.up(db); db.pragma(`user_version = ${m.version}`); })();
    } catch (e) {
      throw new Error(`Migration ${m.version} (${m.name}) failed: ${(e as Error).message}. The database is still at version ${schemaVersion(db)}; a copy from before is in ${file}.`);
    }
  }
  return { from, to: schemaVersion(db), backup: file };
}

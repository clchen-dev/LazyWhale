import type Database from 'better-sqlite3';
import Sqlite from 'better-sqlite3';
import { execFile } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

/*
 * Schema versions and backups.
 *
 * The tables db.ts creates with CREATE TABLE IF NOT EXISTS and addColumn are version 0: they only ever add. Every later
 * change that rewrites or removes data is a numbered migration here, run in order at start, each in one transaction,
 * and recorded in PRAGMA user_version. Before any migration runs, the whole database is copied to
 * dataDir/backups/ (VACUUM INTO), so an upgrade can always be undone: stop LazyWhale, put the copy back, run the older build.
 * A copy is also made once a day. The newest KEEP copies are kept.
 *
 * An older build never works on a database a newer one changed: migrate() refuses it. After an update that was taken
 * back (scripts/update.sh leaves the file UNDONE), undoUpgrade() puts the copy from before the update in its place first.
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

function newCopy(dataDir: string, why: string): string {
  const dir = backupsDir(dataDir);
  mkdirSync(dir, { recursive: true });
  let file = join(dir, `lazywhale-${stamp()}-${why.replace(/[^a-z0-9-]/gi, '')}.db`);
  for (let i = 2; existsSync(file); i++) file = file.replace(/(-\d+)?\.db$/, `-${i}.db`);
  return file;
}
function dropOldCopies(dataDir: string) {
  // The newest copy made before a migration is kept out of the rotation: it is the way back from that migration, and
  // daily copies would otherwise push it out after KEEP days.
  const all = listBackups(dataDir);
  const ver = (f: string) => Number(/-before-v(\d+)(?:-\d+)?\.db$/.exec(f)?.[1] ?? -1);
  const lastBefore = all.filter((b) => ver(b.file) >= 0).sort((a, b) => ver(b.file) - ver(a.file) || b.at - a.at)[0];
  for (const old of all.filter((b) => b !== lastBefore).slice(KEEP)) rmSync(old.file, { force: true });
}

/** Copies the whole database to dataDir/backups/lazywhale-<time>-<why>.db and keeps the newest KEEP copies. */
export function backup(db: Database.Database, dataDir: string, why: string): string {
  const file = newCopy(dataDir, why);
  db.prepare('VACUUM INTO ?').run(file);
  dropOldCopies(dataDir);
  return file;
}

/** The daily copy while LazyWhale serves the page: made by a program of its own, since copying a large database takes seconds in which nothing else would run. */
export async function dailyBackupApart(dbFile: string, dataDir: string, at = Date.now()): Promise<string | null> {
  const newest = listBackups(dataDir)[0];
  if (newest && at - newest.at < DAY) return null;
  const file = newCopy(dataDir, 'daily'), part = `${file}.part`;
  rmSync(part, { force: true });
  const code = 'const [from, to] = process.argv.slice(1); const db = new (require("better-sqlite3"))(from, { fileMustExist: true }); db.pragma("busy_timeout = 30000"); db.prepare("VACUUM INTO ?").run(to); db.close();';
  // Not run() of sh.ts: that one needs the database, which is opened with this file.
  const failed = await new Promise<string | null>((done) => execFile(process.execPath, ['-e', code, dbFile, part], { cwd: import.meta.dirname, timeout: 15 * 60_000, env: { PATH: process.env.PATH } },
    (e, _out, err) => done(e ? err.trim().slice(-400) || e.message : null)));
  if (failed) { rmSync(part, { force: true }); throw new Error(`the daily copy of the database failed: ${failed}`); }
  renameSync(part, file);
  dropOldCopies(dataDir);
  return file;
}

/** A copy when the newest one is older than a day. */
export function dailyBackup(db: Database.Database, dataDir: string, at = Date.now()): string | null {
  const newest = listBackups(dataDir)[0];
  return newest && at - newest.at < DAY ? null : backup(db, dataDir, 'daily');
}

export const schemaVersion = (db: Database.Database) => Number(db.pragma('user_version', { simple: true }));

/** Left in the data folder by scripts/update.sh when it goes back to the version before. */
export const UNDONE = 'update-undone';

/** The copy made before the first migration an older build (which knows up to `known`) does not have. */
function copyBefore(dataDir: string, known: number, at: number): string | null {
  const ver = (f: string) => Number(/-before-v(\d+)(?:-\d+)?\.db$/.exec(f)?.[1] ?? -1);
  const fits = listBackups(dataDir).filter((b) => ver(b.file) > known && ver(b.file) <= at);
  return fits.sort((a, b) => ver(a.file) - ver(b.file) || b.at - a.at)[0]?.file ?? null;
}

/**
 * Before the database is opened: when an update was just taken back and had already changed the tables, the copy made
 * right before it takes the database's place. The changed one is kept as backups/undone-….db (the newest of them).
 */
export function undoUpgrade(file: string, dataDir: string, known: number): string | null {
  const mark = join(dataDir, UNDONE);
  if (!existsSync(mark)) return null;
  let copy: string | null = null;
  if (existsSync(file)) {
    const db = new Sqlite(file);
    const at = Number(db.pragma('user_version', { simple: true }));
    // Closing writes what is still beside the file (-wal) into it.
    db.close();
    copy = at > known ? copyBefore(dataDir, known, at) : null;
    if (copy) {
      const dir = backupsDir(dataDir);
      for (const f of readdirSync(dir)) if (/^undone-.*\.db$/.test(f)) rmSync(join(dir, f), { force: true });
      // Copied beside it first, so there is a whole database under its name at every moment but the swap itself.
      copyFileSync(copy, `${file}.back`); chmodSync(`${file}.back`, 0o600);
      renameSync(file, join(dir, `undone-${stamp()}-v${at}.db`));
      for (const end of ['-wal', '-shm']) rmSync(file + end, { force: true });
      renameSync(`${file}.back`, file);
    }
  }
  rmSync(mark, { force: true });
  return copy;
}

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
  const newest = Math.max(0, ...list.map((m) => m.version));
  if (from > newest) {
    const copy = copyBefore(dataDir, newest, from);
    throw new Error(`The database is at version ${from}, made by a newer LazyWhale; this one knows up to version ${newest}. Start the newer one${copy ? `, or stop LazyWhale and put the copy from before back: ${copy}` : ''}.`);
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

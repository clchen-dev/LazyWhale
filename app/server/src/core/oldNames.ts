import { existsSync, lstatSync, renameSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

/*
 * LazyWhale grew out of a project with another name, MOSS. Nothing is called that any more; this file (with migration 3
 * and app/web/index.html for what the page keeps in the browser) is where the old names are still read, so an older install,
 * a task that was running during the update, and your own files keep working.
 */

// Settings in the environment: MOSS_DATA and the like count when the new name is not set.
for (const [k, v] of Object.entries(process.env)) {
  if (k.startsWith('MOSS_') && v !== undefined) process.env[`LAZYWHALE_${k.slice(5)}`] ??= v;
}

/** A tool of LazyWhale's own server by its name now. A session started before the update still calls mcp__moss__…. */
export const toolNow = (tool: string): string => tool.replace(/^mcp__moss__/, 'mcp__lazywhale__');
export const serverNow = (server: string): string => (server === 'moss' ? 'lazywhale' : server);
/** "moss.pet" and the like in a file of yours: the same format under its new name. */
export const schemaNow = (schema: unknown): unknown => (typeof schema === 'string' ? schema.replace(/^moss\./, 'lazywhale.') : schema);

const PARTS = ['-wal', '-shm'];
/**
 * The database's file, lazywhale.db. An older one (moss.db) is renamed the first time, with the two files SQLite keeps
 * beside it, and a link stays at the old name, so an older build that is put back opens the same data.
 */
export function databaseFile(dataDir: string): string {
  const now = join(dataDir, 'lazywhale.db'), old = join(dataDir, 'moss.db');
  const real = existsSync(old) && !lstatSync(old).isSymbolicLink();
  if (!real) return now;
  // An older backup was put back under the old name: which of the two counts is yours to say.
  if (existsSync(now)) throw new Error(`two databases in ${dataDir}: moss.db and lazywhale.db. Move away the one you do not want, then start again`);
  // The log first: a stop in between leaves the main file where the next start looks for it.
  for (const p of PARTS) if (existsSync(old + p)) renameSync(old + p, now + p);
  renameSync(old, now);
  symlinkSync('lazywhale.db', old);
  return now;
}

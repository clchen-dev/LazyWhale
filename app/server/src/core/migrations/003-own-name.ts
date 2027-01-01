import type { Migration } from '../migrations.ts';

/*
 * The old name goes out of the stored values (core/oldNames.ts): who wrote a line of the main chat, where a note or a
 * queued event came from, a chosen terminal palette, and the column with LazyWhale's own version. Texts that people or
 * sessions wrote are not touched, nor the branch a task was given.
 */
const VALUES: [table: string, column: string][] = [['dispatch', 'role'], ['inbox', 'source'], ['memory', 'origin'], ['actions', 'tool']];

/** Also run at each start (db.ts): an older build that was put back for a while writes the old name again. */
export function renameOwn(db: Parameters<Migration['up']>[0]): void {
  const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
  for (const [t, c] of VALUES) if (cols(t).includes(c)) db.prepare(`UPDATE ${t} SET ${c} = 'lazywhale' WHERE ${c} = 'moss'`).run();
  if (cols('harness').includes('moss')) db.exec('ALTER TABLE harness RENAME COLUMN moss TO lazywhale');
  if (cols('kv').includes('value')) db.prepare(`UPDATE kv SET value = '"lazywhale"' WHERE key LIKE 'upnext.by.%' AND value = '"moss"'`).run();
}

export const ownName: Migration = { version: 3, name: "LazyWhale's own name", up: renameOwn };

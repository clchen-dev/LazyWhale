/*
 * Schema versions and backups (app/server/src/core/migrations.ts), on a throwaway database:
 * 1. A fresh database reaches the newest version, with one backup made before the first migration.
 * 2. Migrations run once, in order; a later start runs only the new ones.
 * 3. A migration that throws leaves the database at the last good version, its own changes rolled back, and the
 *    error names the backup to go back to.
 * 4. A bad list (a repeated or zero version) is refused before anything runs.
 * 5. A daily copy is made only when the newest is a day old; the newest three copies are kept, plus the newest copy made
 *    before a migration (the way back from it), however many daily copies come after.
 * 6. The real database module: a fresh data folder gets a copy at start and the migrations' version.
 * 7. Migration 2 (neutral action classes) on stored rows: classes renamed, the adapter filled, fingerprints remade so
 *    an approved card still matches its call; proposals renamed; a class nobody knows stops it with its name and
 *    changes nothing. Running the rename again (as every start does) fixes rows an older build wrote after a rolled-back
 *    update, and changes nothing the second time.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CONFIG=<file with {}> npx tsx app/server/test/system/migrations.mts
 */
import assert from 'node:assert/strict';
import { mkdtempSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const m = await import('../../src/core/migrations.ts');

const dir = mkdtempSync(join(tmpdir(), 'lazywhale-mig-'));
const db = new Database(join(dir, 'lazywhale.db'));
db.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, kind TEXT NOT NULL); INSERT INTO notes (kind) VALUES ('old'), ('old'), ('new');");
const ran: string[] = [];
const v1: import('../../src/core/migrations.ts').Migration = { version: 1, name: 'rename kinds', up: (d) => { ran.push('v1'); d.exec("UPDATE notes SET kind = 'legacy' WHERE kind = 'old'"); } };
const v2: import('../../src/core/migrations.ts').Migration = { version: 2, name: 'index', up: (d) => { ran.push('v2'); d.exec('CREATE INDEX notes_kind ON notes (kind)'); } };

// 1.
const r1 = m.migrate(db, dir, [v2, v1]);
assert.deepEqual([r1.from, r1.to], [0, 2]);
assert.deepEqual(ran, ['v1', 'v2'], 'in order, whatever the list order');
assert.ok(r1.backup && /before-v1\.db$/.test(r1.backup), 'a copy before the first one');
const copy = new Database(r1.backup!, { readonly: true });
assert.equal((copy.prepare("SELECT count(*) AS n FROM notes WHERE kind = 'old'").get() as { n: number }).n, 2, 'the copy is from before');
copy.close();
assert.equal((db.prepare("SELECT count(*) AS n FROM notes WHERE kind = 'legacy'").get() as { n: number }).n, 2);

// 2.
ran.length = 0;
assert.equal(m.migrate(db, dir, [v1, v2]).backup, null, 'nothing new: no copy');
assert.deepEqual(ran, []);
const v3: import('../../src/core/migrations.ts').Migration = { version: 3, name: 'add', up: (d) => { ran.push('v3'); d.exec("INSERT INTO notes (kind) VALUES ('v3')"); } };
assert.equal(m.migrate(db, dir, [v1, v2, v3]).to, 3);
assert.deepEqual(ran, ['v3'], 'only the new one');

// 3.
const v4: import('../../src/core/migrations.ts').Migration = { version: 4, name: 'half done', up: (d) => { d.exec("DELETE FROM notes WHERE kind = 'legacy'"); throw new Error('a row it cannot map'); } };
assert.throws(() => m.migrate(db, dir, [v1, v2, v3, v4]), (e: Error) => /Migration 4 \(half done\) failed: a row it cannot map\. The database is still at version 3; a copy from before is in .*before-v4\.db/.test(e.message));
assert.equal(m.schemaVersion(db), 3);
assert.equal((db.prepare("SELECT count(*) AS n FROM notes WHERE kind = 'legacy'").get() as { n: number }).n, 2, 'its own changes are rolled back');

// 4.
assert.throws(() => m.migrate(db, dir, [v1, { ...v2, version: 1 }]), /repeated version 1/);
assert.throws(() => m.migrate(db, dir, [{ ...v1, version: 0 }]), /bad or repeated version 0/);

// 5.
const before = m.listBackups(dir).length;
assert.equal(before, 3, 'three copies so far (before v1, v3 and v4) and no more than three are kept');
assert.equal(m.dailyBackup(db, dir), null, 'the newest is minutes old: no daily copy');
for (const b of m.listBackups(dir)) utimesSync(b.file, new Date(Date.now() - 2 * 86400_000), new Date(Date.now() - 2 * 86400_000));
const daily = m.dailyBackup(db, dir);
assert.ok(daily && /daily\.db$/.test(daily), 'the newest is two days old: a daily copy');
assert.equal(m.listBackups(dir).length, m.KEEP + 1, 'three, plus the newest copy from before a migration');
assert.equal(m.listBackups(dir)[0]!.file, daily, 'the newest first');
for (let i = 0; i < 4; i++) {
  for (const b of m.listBackups(dir)) utimesSync(b.file, new Date(b.at - 2 * 86400_000), new Date(b.at - 2 * 86400_000));
  m.dailyBackup(db, dir);
}
assert.ok(m.listBackups(dir).some((b) => /before-v4\.db$/.test(b.file)), 'the before-v4 copy outlives four more daily copies');
assert.equal(m.listBackups(dir).length, m.KEEP + 1);
// While the page is served: made by a program of its own, and the timers here go on.
assert.ok(await m.dailyBackupApart(db.name, dir) === null, 'not due');
for (const b of m.listBackups(dir)) utimesSync(b.file, new Date(b.at - 2 * 86400_000), new Date(b.at - 2 * 86400_000));
let ticks = 0; const clock = setInterval(() => ticks++, 2);
const apart = await m.dailyBackupApart(db.name, dir); clearInterval(clock);
assert.ok(apart && ticks > 3, `the server went on meanwhile (${ticks})`);
const made = new Database(apart!, { readonly: true });
assert.equal((made.prepare('SELECT count(*) AS n FROM notes').get() as { n: number }).n, (db.prepare('SELECT count(*) AS n FROM notes').get() as { n: number }).n);
made.close();
assert.equal(m.listBackups(dir).length, m.KEEP + 1);
await assert.rejects(m.dailyBackupApart(join(dir, 'none.db'), dir, Date.now() + 3 * 86400_000), /daily copy of the database failed/);
db.close();

// 6.
const { db: real, migration } = await import('../../src/db.ts');
const { MIGRATIONS } = await import('../../src/core/migrations/index.ts');
const newest = Math.max(0, ...MIGRATIONS.map((x) => x.version));
assert.equal(m.schemaVersion(real), newest, 'the real database is at the newest version');
assert.equal(migration.to, newest);
assert.ok(m.listBackups(process.env.LAZYWHALE_DATA).length >= 1, 'and has a copy');

// 7.
const { neutralActions } = await import('../../src/core/migrations/002-neutral-actions.ts');
const { fingerprint } = await import('../../src/gate.ts');
const dir7 = mkdtempSync(join(tmpdir(), 'lazywhale-mig7-'));
const d7 = new Database(join(dir7, 'lazywhale.db'));
d7.exec(`CREATE TABLE actions (id TEXT PRIMARY KEY, task TEXT, class TEXT NOT NULL, target TEXT, fingerprint TEXT NOT NULL, state TEXT NOT NULL);
  CREATE TABLE proposals (id INTEGER PRIMARY KEY, class TEXT);`);
const OLD = [['A-1', 'slack.post', 'C1'], ['A-2', 'gh.pr.approve', 'o/r#3'], ['A-3', ['git', 'push'].join('.'), 'feature-x'], ['A-4', 'deploy.land', 'deploy.example.com'], ['A-5', 'mail.send', 'a@example.com'], ['A-6', 'kube' + 'ctl', null], ['A-7', 'chat.post', 'C2']] as const;
for (const [id, cls, target] of OLD) d7.prepare("INSERT INTO actions VALUES (?, 'M-1', ?, ?, 'old', 'approved')").run(id, cls, target);
d7.exec("INSERT INTO proposals (class) VALUES ('jira.comment'), (''), (NULL), ('other')");
const r7 = m.migrate(d7, dir7, [{ ...neutralActions, version: 1 }]);
assert.ok(r7.backup, 'a copy before');
const rows7 = d7.prepare('SELECT id, class, adapter, fingerprint, target FROM actions ORDER BY id').all() as { id: string; class: string; adapter: string | null; fingerprint: string; target: string | null }[];
assert.deepEqual(rows7.map((r) => [r.class, r.adapter]), [['chat.post', 'slack'], ['code.approve', 'github'], ['code.push', 'git'], ['ci.land', 'deploy'], ['mail.send', 'gmail'], ['infra.cluster', null], ['chat.post', null]]);
for (const r of rows7.slice(0, 6)) assert.equal(r.fingerprint, fingerprint('M-1', r.class, r.target), `${r.id}: fingerprint of the new class`);
assert.equal(rows7[6]!.fingerprint, 'old', 'a row already neutral is left as it is');
assert.deepEqual((d7.prepare('SELECT class FROM proposals ORDER BY id').all() as { class: string | null }[]).map((r) => r.class), ['ticket.comment', '', null, 'other']);
const dir8 = mkdtempSync(join(tmpdir(), 'lazywhale-mig8-'));
const d8 = new Database(join(dir8, 'lazywhale.db'));
d8.exec(`CREATE TABLE actions (id TEXT PRIMARY KEY, task TEXT, class TEXT NOT NULL, target TEXT, fingerprint TEXT NOT NULL, state TEXT NOT NULL);
  CREATE TABLE proposals (id INTEGER PRIMARY KEY, class TEXT);
  INSERT INTO actions VALUES ('A-1', 'M-1', 'slack.post', 'C1', 'old', 'pending'), ('A-2', 'M-1', 'teams.post', 'x', 'old', 'pending');`);
assert.throws(() => m.migrate(d8, dir8, [{ ...neutralActions, version: 1 }]), /no neutral class for: teams\.post\. Add each to LEGACY/);
assert.equal((d8.prepare("SELECT class FROM actions WHERE id = 'A-1'").get() as { class: string }).class, 'slack.post', 'nothing changed');
assert.equal(m.schemaVersion(d8), 0);
// Rows an older build wrote after a rolled-back update: renamed at the next start, and a second run changes nothing.
const { renameOldClasses } = await import('../../src/core/migrations/002-neutral-actions.ts');
d7.prepare("INSERT INTO actions VALUES ('A-9', 'M-1', 'gh.pr.review', 'o/r#4', 'old', 'pending', NULL)").run();
assert.equal(renameOldClasses(d7), 1);
assert.deepEqual(d7.prepare("SELECT class, adapter, fingerprint FROM actions WHERE id = 'A-9'").get(), { class: 'code.review', adapter: 'github', fingerprint: fingerprint('M-1', 'code.review', 'o/r#4') });
assert.equal(renameOldClasses(d7), 0, 'nothing left to rename');
d7.close(); d8.close();

console.log('migrations: all passed');
process.exit(0);

/*
 * An install, a session and files from before LazyWhale had its own name (app/server/src/core/oldNames.ts), on throwaway data:
 * 1. Settings in the environment under the old prefix count, and the new prefix wins when both are set.
 * 2. The database is renamed with the log beside it, nothing in it is lost, and the old name still opens the same data;
 *    two real files are refused and left alone.
 * 3. Stored values are renamed once at the update (a copy is made first) and again after an older build wrote some.
 *    What people wrote is not touched.
 * 4. A session that was running during the update calls LazyWhale's tools by their old names: the gate knows them.
 * 5. An old tag, tool server and file format are recognised.
 *
 *   MOSS_DATA=$(mktemp -d) MOSS_CONFIG=<file with {"signals":{"notify":false}}> npx tsx app/server/test/system/oldnames.mts
 */
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';

const step = (s: string) => console.log(`ok  ${s}`);
const dir = mkdtempSync(join(tmpdir(), 'oldnames-'));
delete process.env.LAZYWHALE_DATA;
process.env.MOSS_DATA = dir;
process.env.MOSS_PORT = '7999'; process.env.LAZYWHALE_PORT = '7431';

// A database as the older build left it, still open, so its log is beside it.
const old = new Database(join(dir, 'moss.db'));
old.pragma('journal_mode = WAL');
old.exec(`
  CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE harness (id TEXT PRIMARY KEY, workspace TEXT NOT NULL, moss TEXT NOT NULL, override TEXT NOT NULL, model TEXT NOT NULL, cli TEXT NOT NULL DEFAULT '', first_at TEXT NOT NULL);
  CREATE TABLE dispatch ( id INTEGER PRIMARY KEY AUTOINCREMENT, role TEXT NOT NULL, text TEXT NOT NULL, task TEXT, pending INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL );
  INSERT INTO harness VALUES ('h1', 'w', 'abc123', 'o', 'm', '', '2026-12-31');
  INSERT INTO dispatch (role, text, at) VALUES ('moss', 'moss said this', '2026-12-31'), ('you', 'moss', '2026-12-31');
  INSERT INTO kv VALUES ('upnext.by.M-1', '"moss"', '2026-12-31'), ('note', '"moss"', '2026-12-31');
`);
assert.ok(existsSync(join(dir, 'moss.db-wal')));

const { config } = await import('../../src/config.ts');
assert.equal(config.dataDir, dir); assert.equal(config.port, 7431);
step('1. the old environment names count, the new ones win');

const { db } = await import('../../src/db.ts');
const { databaseFile, schemaNow, serverNow, toolNow } = await import('../../src/core/oldNames.ts');
assert.ok(!lstatSync(join(dir, 'lazywhale.db')).isSymbolicLink());
assert.ok(lstatSync(join(dir, 'moss.db')).isSymbolicLink());
old.close();
const again = new Database(join(dir, 'moss.db'), { readonly: true });
assert.equal((again.prepare('SELECT COUNT(*) AS n FROM dispatch').get() as { n: number }).n, 2); again.close();
assert.equal(databaseFile(dir), join(dir, 'lazywhale.db'), 'a second start changes nothing');
const two = mkdtempSync(join(tmpdir(), 'oldnames-two-'));
writeFileSync(join(two, 'moss.db'), 'a'); writeFileSync(join(two, 'lazywhale.db'), 'b');
assert.throws(() => databaseFile(two), /two databases/);
assert.equal(readFileSync(join(two, 'moss.db'), 'utf8') + readFileSync(join(two, 'lazywhale.db'), 'utf8'), 'ab');
step('2. the database has its new name, whole, and the old name opens it; two files are refused');

const said = () => db.prepare('SELECT role, text FROM dispatch ORDER BY id').all();
assert.deepEqual(said().slice(0, 2), [{ role: 'lazywhale', text: 'moss said this' }, { role: 'you', text: 'moss' }]);
assert.equal((db.prepare('SELECT lazywhale FROM harness').get() as { lazywhale: string }).lazywhale, 'abc123');
const kv = (k: string) => (db.prepare('SELECT value FROM kv WHERE key = ?').get(k) as { value: string }).value;
assert.equal(kv('upnext.by.M-1'), '"lazywhale"'); assert.equal(kv('note'), '"moss"');
assert.ok(readdirSync(join(dir, 'backups')).some((f) => /-before-v\d+\.db$/.test(f)), 'a copy from before');
db.prepare("INSERT INTO dispatch (role, text, at) VALUES ('moss', 'from the older build', '2027-01-01')").run();
const { renameOwn } = await import('../../src/core/migrations/003-own-name.ts');
renameOwn(db); renameOwn(db);
assert.deepEqual(said().at(-1), { role: 'lazywhale', text: 'from the older build' });
step('3. stored values have the new name, texts are as they were, and an older build\'s rows follow');

const sessions = await import('../../src/sessions.ts');
await import('../../src/gate.ts');
const at = new Date().toISOString();
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES ('M-1', 1, 't', 't', 'generic', 'running', ?, ?)").run(at, at);
db.prepare("INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES ('s-1', 'M-1', '/tmp', 'idle', 't', ?, ?)").run(at, at);
const ask = (tool_name: string) => sessions.onHook('PreToolUse', { session_id: 's-1', tool_name, tool_input: {}, cwd: '/tmp' });
for (const t of ['report_progress', 'ask_user', 'propose_action']) assert.deepEqual(await ask(`mcp__moss__${t}`), await ask(`mcp__lazywhale__${t}`), t);
assert.equal((db.prepare('SELECT COUNT(*) AS n FROM actions').get() as { n: number }).n, 0, 'none of them is held');
step('4. a session from before the update keeps its tools');

assert.equal(toolNow('mcp__moss__ask_user'), 'mcp__lazywhale__ask_user'); assert.equal(toolNow('mcp__mossy__x'), 'mcp__mossy__x');
assert.equal(serverNow('moss'), 'lazywhale'); assert.equal(schemaNow('moss.pet'), 'lazywhale.pet');
const { normTags } = await import('../../src/tasks.ts');
assert.deepEqual(normTags(['moss:keep-awake', 'mossy']), ['mossy']);
step('5. old tags, tool servers and file formats are known');
console.log('oldnames passed'); process.exit(0);

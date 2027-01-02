/*
 * 1. Deleting the root or the home folder is refused in any spelling; other folders are not (core/rmGuard.ts).
 * 2. A command that writes a file and sends it in one go is found out (core/sentFiles.ts writesWhatItSends).
 * 3. What a task that may send nothing may not do includes drafts and a POST to a local server (gate.ts sendsOut).
 * 4. An update that was taken back: the copy from before it takes the database's place; without that an older build
 *    refuses a newer database (core/migrations.ts).
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CONFIG=<file with {}> npx tsx app/server/test/gate/sendguards.mts
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { deletesRoot } from '../../src/core/rmGuard.ts';
import { writesWhatItSends } from '../../src/core/sentFiles.ts';

const H = homedir();
for (const c of ['rm -rf ~', 'rm -r -f "$HOME"', 'rm -rf -- /', 'cd ~ && rm -rf *', `rm -rf ${H}`, 'rm -fr ${HOME}/', 'rm --recursive --force /*', 'rm -rf ~/.', 'rm -rf /Users', '\\rm -Rf ~/*'])
  assert.equal(deletesRoot(c, '/w/task', H), true, c);
for (const c of ['rm -rf dist', 'rm -rf ~/w/task/dist', 'rm -rf ./*', 'rm -f ~/note.txt', 'rm -rf /tmp/x', 'echo "rm -rf ~"', 'ls ~'])
  assert.equal(deletesRoot(c, '/w/task', H), false, c);

const send = 'gh pr comment 3 -R acme/api --body-file out/body.md';
for (const c of [`echo hi > out/body.md && ${send}`, `cat a.md | tee out/body.md; ${send}`, `sed -i '' s/a/b/ out/body.md && ${send}`, `cp a.md out/body.md && ${send}`])
  assert.ok(writesWhatItSends(c, '/w'), c);
for (const c of [send, `cat out/body.md && ${send}`, `echo hi > out/other.md && ${send}`, `wc -c out/body.md; ${send}`])
  assert.equal(writesWhatItSends(c, '/w'), null, c);

const { sendsOut } = await import('../../src/gate.ts');
assert.ok(sendsOut('mcp__claude_ai_Slack__slack_send_message_draft', { channel_id: 'C1', message: 'x' }, '/w'), 'a draft leaves this Mac');
assert.ok(sendsOut('Bash', { command: 'curl -X POST http://localhost:3000/items -d a=1' }, '/w'), 'so does a POST to a local server');
assert.ok(sendsOut('Bash', { command: send }, '/w'));
for (const [t, i] of [['Bash', { command: 'git status' }], ['Read', { file_path: '/w/a' }], ['mcp__lazywhale__report_progress', { title: 'x' }]] as const) assert.equal(sendsOut(t, i, '/w'), null, t);

const m = await import('../../src/core/migrations.ts');
const dir = mkdtempSync(join(tmpdir(), 'lazywhale-undo-')), file = join(dir, 'lazywhale.db');
const one = { version: 1, name: 'one', up: (d: Database.Database) => d.exec("CREATE TABLE a (v TEXT); INSERT INTO a VALUES ('before')") };
const two = { version: 2, name: 'two', up: (d: Database.Database) => d.exec("UPDATE a SET v = 'after'") };
let db = new Database(file); m.migrate(db, dir, [one]); m.migrate(db, dir, [one, two]);
assert.throws(() => m.migrate(db, dir, [one]), /version 2.*newer/s);
db.close();
assert.equal(m.undoUpgrade(file, dir, 1), null, 'nothing without the mark');
writeFileSync(join(dir, m.UNDONE), '');
assert.ok(m.undoUpgrade(file, dir, 1));
db = new Database(file);
assert.equal(m.schemaVersion(db), 1);
assert.deepEqual(db.prepare('SELECT v FROM a').all(), [{ v: 'before' }]);
m.migrate(db, dir, [one]); db.close();
assert.ok(!existsSync(join(dir, m.UNDONE)));
assert.equal(readdirSync(m.backupsDir(dir)).filter((f) => f.startsWith('undone-')).length, 1, 'the changed one is kept');
writeFileSync(join(dir, m.UNDONE), '');
assert.equal(m.undoUpgrade(file, dir, 1), null, 'tables that did not change stay');
console.log('ok sendguards');
process.exit(0);

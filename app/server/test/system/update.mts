/*
 * Self-update follows the branch the checkout is on, on a throwaway origin and clone (no network, no build):
 * 1. Up to date on a branch of your own: its name and sha, nothing behind.
 * 2. origin has new commits on that branch: they are offered, and listed on the Updates page; master's commits never are.
 * 3. A local commit as well: the two have split (ahead and behind), which the page shows instead of an update.
 * 4. A branch only on this Mac, and a detached HEAD: no update looked for, and no error.
 * 5. update.branch in the config pins one branch; an update asked for on another branch is refused.
 * 6. On a branch of your own, master's commits it has not merged are counted apart (mainBehind) and listed apart; a
 *    merge of master that conflicts is undone, names the file, and leaves the checkout as it was.
 * 7. A copy of the program that is no checkout (scripts/stable.sh, the Mac app): it says so, and nothing is looked for.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/system/update.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
config.update.main = 'master';   // the made-up repository's main branch
const update = await import('../../src/update.ts');

const root = mkdtempSync(join(tmpdir(), 'lazywhale-update-'));
const origin = join(root, 'origin.git');
const here = join(root, 'here');
const other = join(root, 'other');
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
const commit = (dir: string, file: string) => { writeFileSync(join(dir, file), file); git(dir, 'add', '.'); git(dir, 'commit', '-q', '-m', file); };

execFileSync('git', ['init', '-q', '--bare', '-b', 'master', origin]);
execFileSync('git', ['clone', '-q', origin, here]);
commit(here, 'base'); git(here, 'push', '-q', 'origin', 'HEAD:master');
git(here, 'checkout', '-q', '-b', 'me_v2'); commit(here, 'mine-1'); git(here, 'push', '-q', '-u', 'origin', 'me_v2');
// Master moves on: the old check offered these and could never apply them on me_v2.
execFileSync('git', ['clone', '-q', origin, other]);
git(other, 'checkout', '-q', 'master'); commit(other, 'master-1'); commit(other, 'master-2'); git(other, 'push', '-q', 'origin', 'master');

config.root = here;
config.update.enabled = true;
config.update.branch = '';
await update.initUpdate();

// 1. Up to date on its own branch.
let u = await update.checkUpdate();
assert.equal(u.branch, 'me_v2', 'follows the branch the checkout is on');
assert.equal(u.tracked, true);
assert.equal(u.behind, 0, "master's two new commits are not offered");
assert.equal(u.ahead, 0);
assert.equal(u.error, null);
assert.equal(u.version, git(here, 'rev-parse', '--short=7', 'HEAD'));
assert.equal(u.main, 'master'); assert.equal(u.mainBehind, 2, "master's two commits are counted apart, as not merged into me_v2");
assert.deepEqual((await update.updateNotes()).pendingMain.map((n) => n.subject), ['master-2', 'master-1']);

// 2. origin's me_v2 moves on: those commits are offered.
git(other, 'fetch', '-q', 'origin'); git(other, 'checkout', '-q', '-b', 'me_v2', 'origin/me_v2');
commit(other, 'theirs-1'); commit(other, 'theirs-2'); git(other, 'push', '-q', 'origin', 'me_v2');
u = await update.checkUpdate();
assert.equal(u.behind, 2); assert.equal(u.ahead, 0);
assert.deepEqual(u.commits.map((c) => c.subject), ['theirs-2', 'theirs-1']);
// The Updates page lists the same commits (the followed branch's), never master's.
let notes = await update.updateNotes();
assert.deepEqual(notes.pending.map((n) => n.subject), ['theirs-2', 'theirs-1'], "the Updates page shows me_v2's waiting commits, not master's");

// 3. A commit here too: split, no fast-forward.
commit(here, 'local-1');
u = await update.checkUpdate();
assert.equal(u.behind, 2); assert.equal(u.ahead, 1, 'the page shows "split from origin" instead of an update button');

// 4. A branch only on this Mac, then a detached HEAD.
git(here, 'checkout', '-q', '-b', 'only-here');
u = await update.checkUpdate();
assert.equal(u.branch, 'only-here'); assert.equal(u.tracked, false); assert.equal(u.behind, 0); assert.equal(u.error, null, 'not an error');
assert.equal(u.mainBehind, 2, 'a branch only on this Mac is still told what master has');
git(here, 'checkout', '-q', '--detach');
u = await update.checkUpdate();
assert.equal(u.branch, ''); assert.equal(u.tracked, false); assert.equal(u.error, null); assert.equal(u.mainBehind, 0);
notes = await update.updateNotes();
assert.deepEqual(notes.pending, [], 'a detached HEAD has nothing waiting');

// 5. A pinned branch is followed whatever the checkout is on, and an update on another branch is refused.
git(here, 'checkout', '-q', 'me_v2');
config.update.branch = 'master';
u = await update.checkUpdate();
assert.equal(u.branch, 'master'); assert.equal(u.behind, 2);
const r = await update.applyUpdate();
assert.equal(r.ok, false); assert.match(r.error!, /me_v2, not master/);
assert.equal(git(here, 'rev-parse', '--abbrev-ref', 'HEAD'), 'me_v2', 'nothing changed');

// 6. Merging master into your own branch: a conflict is undone and named. (A clean merge goes on to build and
// restart, which this test does not run.)
config.update.branch = '';
writeFileSync(join(here, 'master-1'), 'something else'); git(here, 'add', '.'); git(here, 'commit', '-q', '-m', 'clash');
const before = git(here, 'rev-parse', 'HEAD');
const c = await update.applyUpdate('main');
assert.equal(c.ok, false); assert.match(c.error!, /master-1/, 'the conflicting file is named');
assert.equal(git(here, 'rev-parse', 'HEAD'), before, 'the merge was undone');
assert.equal(git(here, 'status', '--porcelain'), '', 'and the checkout is clean');
git(here, 'checkout', '-q', 'master');
assert.match((await update.applyUpdate('main')).error!, /master/, 'on master the merge path is refused');

// 7.
config.root = mkdtempSync(join(tmpdir(), 'lazywhale-copy-')); config.update.branch = '';
mkdirSync(join(config.root, 'app/web/dist'), { recursive: true }); writeFileSync(join(config.root, 'app/web/dist/index.html'), '');
await update.initUpdate(); u = await update.checkUpdate();
assert.equal(u.copy, true); assert.match(u.version, /^\d{4}-\d\d-\d\d \d\d:\d\d$/);
assert.deepEqual(await update.updateNotes(), { pending: [], pendingMain: [], installed: [], lastUpdate: null });

console.log('update: all passed');
process.exit(0);

// needs: {"env":{"LAZYWHALE_PACE":"0.1"}}
/*
 * What stops a task's cleanup (app/server/src/ledger.ts teardownBlockers), with real git repos in a temp folder:
 * 1. A task branch cut from a base that is only local (workspace.base names a branch with commits on no remote) has
 *    nothing of its own to save: the base's commits are not counted.
 * 2. A commit the task made itself is counted, and so is a changed file that is not committed.
 * 3. With the base on the remote (the usual origin/master), commits made on top of it count as before.
 * 4. The task's branch is looked at too when something else is checked out, and what it held stays reachable after cleanup.
 * 5. A clone in the folder, however deep or hidden, counts with all its branches, its stashes and its new files.
 * 6. A git that does not answer stops cleanup. 7. A link to a checkout elsewhere is not the task's.
 * 8. A task put back to work while the check runs, or while tasks before it are cleaned up, is left alone; words that
 *    come while it is being deleted wait for the end.
 * 9. What runs in the folder: what the task started ends with it; a program of the user's stops the cleanup, keeps running,
 *    and the cleanup goes on once it is closed. 10. A leftover on the list that is in use again is not removed.
 * 11. A task dropped while its folder is being made gets no session, and its folder goes.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx app/server/test/tasks/unsaved.mts
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
const { hold, nestedWorktrees, releaseAll, removeOrphan, runningIn, teardownBlockers } = await import('../../src/ledger.ts');
const { db, now } = await import('../../src/db.ts');
const tasks = await import('../../src/tasks.ts');
const step = (s: string) => console.log(`ok  ${s}`);

const root = realpathSync(mkdtempSync(join(tmpdir(), 'lazywhale-unsaved-')));
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const remote = join(root, 'remote.git'), repo = join(root, 'repo');
git(root, 'init', '--quiet', '--bare', '-b', 'master', remote);
git(root, 'clone', '--quiet', remote, repo);
writeFileSync(join(repo, 'a.txt'), 'one\n');
git(repo, 'add', '.'); git(repo, 'commit', '--quiet', '-m', 'first'); git(repo, 'push', '--quiet', 'origin', 'HEAD:master');
// A harness branch that exists only here, one commit ahead of the remote.
git(repo, 'checkout', '--quiet', '-b', 'harness');
writeFileSync(join(repo, 'agent.md'), 'draft\n');
git(repo, 'add', '.'); git(repo, 'commit', '--quiet', '-m', 'harness draft');
const setBase = (b: string) => { (config.workspace as { base: string }).base = b; };
const reasons = async (dir: string) => (await teardownBlockers(dir)).map((b) => b.reason);

// 1. Cut from the local base: nothing of the task's own.
const task = join(root, 'task');
git(repo, 'worktree', 'add', '--quiet', '-B', 'lazywhale/M-1', task, 'harness');
setBase('harness');
assert.deepEqual(await reasons(task), [], "the base's own commit is not the task's unsaved work");
step('a task cut from a local base has nothing to save');

// 2. Its own commit, and a change not committed.
writeFileSync(join(task, 'note.txt'), 'mine\n');
git(task, 'add', '.'); git(task, 'commit', '--quiet', '-m', 'task work');
assert.match((await reasons(task)).join(' '), /^1 (commit\(s\) not pushed|个提交未推送)$/, 'only the commit the task made');
writeFileSync(join(task, 'a.txt'), 'changed\n');
assert.equal((await reasons(task)).length, 2, 'and the changed file');
git(task, 'checkout', '--quiet', 'a.txt');
step("the task's own commit and its uncommitted change are counted");

// 3. With the base on the remote, everything on top of it counts (the harness commit too: it is on no remote).
setBase('origin/master');
assert.match((await reasons(task)).join(' '), /^2 /);
git(task, 'push', '--quiet', 'origin', 'HEAD:refs/heads/saved');
assert.deepEqual(await reasons(task), [], 'pushed: nothing is held');
step('with a remote base, commits on top of it count until they are pushed');

// 4. The task's branch, with something else checked out.
(config.workspace as { repo: string }).repo = repo;
let n = 0;
const row = (workdir: string, state = 'running', due = false) => { const id = `M-${++n}`; db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, workdir, teardown_at, closed_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, n, id, 'g', 'generic', state, workdir, due ? now() : null, due ? now() : null, now(), now()); return id; };
const m1 = row(task);
hold(m1, 'branch', `${repo}|lazywhale/M-1`);
writeFileSync(join(task, 'note.txt'), 'more\n'); git(task, 'commit', '--quiet', '-am', 'on the branch only');
const tip = git(task, 'rev-parse', 'HEAD');
git(task, 'checkout', '--quiet', '--detach', 'origin/master');
assert.match((await reasons(task)).join(' '), /lazywhale\/M-1/, 'the branch that goes with the task is named');
git(repo, 'worktree', 'remove', '--force', task);
await releaseAll(m1);
assert.equal(git(repo, 'branch', '--list', 'lazywhale/M-1'), '');
assert.equal(git(repo, 'rev-parse', 'refs/lazywhale/ended/lazywhale/M-1'), tip, 'its commits stay reachable');
step("the task's branch counts when something else is checked out, and its commits are kept");

// 5. A clone deep in a hidden folder.
const home = join(root, 'home'), clone = join(home, '.a/b/c/d/e/target/clone');
mkdirSync(join(home, '.a/b/c/d/e/target'), { recursive: true });
git(root, 'clone', '--quiet', remote, clone);
assert.deepEqual(await reasons(home), [], 'a clone with nothing of its own');
git(clone, 'checkout', '--quiet', '-b', 'side'); writeFileSync(join(clone, 'a.txt'), 'side\n'); git(clone, 'commit', '--quiet', '-am', 'side'); git(clone, 'checkout', '--quiet', 'master');
assert.equal((await reasons(home)).length, 1, 'a commit on a branch that is not checked out');
writeFileSync(join(clone, 'a.txt'), 'stashed\n'); git(clone, 'stash', '--quiet');
assert.equal((await reasons(home)).length, 2, 'a stash');
writeFileSync(join(clone, 'new.ts'), 'x\n');
assert.equal((await reasons(home)).length, 3, 'a new file');
const fresh = join(root, 'fresh'); mkdirSync(join(fresh, 'app'), { recursive: true }); git(join(fresh, 'app'), 'init', '--quiet');
assert.deepEqual(await reasons(fresh), [], 'an empty repo');
writeFileSync(join(fresh, 'app', 'x.ts'), 'x\n');
assert.equal((await reasons(fresh)).length, 1, 'a repo with no commit yet');
step('a clone counts with its branches, stashes and new files');

// 6. git fails.
const broken = join(root, 'broken'); git(root, 'clone', '--quiet', remote, broken); writeFileSync(join(broken, '.git/index'), 'not an index');
assert.match((await reasons(broken)).join(' '), /could not be checked|没能检查/);
step('a git that does not answer stops cleanup');

// 7. A link to the user's own worktree.
const mine = join(root, 'mine'), linked = join(root, 'linked'); mkdirSync(linked);
git(repo, 'worktree', 'add', '--quiet', '-b', 'mine', mine, 'origin/master'); writeFileSync(join(mine, '.env'), 'x\n');
symlinkSync(mine, join(linked, 'app'));
assert.deepEqual(await nestedWorktrees(linked), []);
assert.deepEqual(await reasons(linked), []);
step('a link out of the folder is not followed');

// 8. Put back to work meanwhile.
const dir = (name: string) => { const d = join(root, name); mkdirSync(d); return d; };
const state = (id: string) => (db.prepare('SELECT state FROM tasks WHERE id = ?').get(id) as { state: string }).state;
const a = row(dir('ta'), 'done', true), b = row(dir('tb'), 'done', true), c = row(dir('tc'), 'done', true);
const round = tasks.teardownDue();
assert.ok(tasks.reopen(a, 'you'), 'while its check runs'); assert.ok(tasks.reopen(c, 'you'), 'while it waits its turn');
await round;
assert.deepEqual([a, b, c].map(state), ['running', 'archived', 'running']);
const d = row(dir('td'), 'done', true);
const end = tasks.teardown(d, { force: true });
assert.equal(tasks.reopen(d, 'you'), false, 'too late to call it off');
let said = false; const words = tasks.sendToTask(d, 'hello', { fromWhale: true }).then(() => 'sent', (e: Error) => { said = true; return e.message; });
await new Promise((r) => setTimeout(r, 5)); assert.equal(said, false, 'the words wait');
await end; assert.equal(state(d), 'archived'); assert.match(await words, /cleaned up|清理/);
assert.ok(existsSync(join(root, 'tc')));
step('a task put back to work is not cleaned up');

// 9. Programs in the folder. Somebody's own: started from a shell that is not in it. The task's: left running with nothing above it.
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (what: string, f: () => unknown) => { for (let i = 0; i < 100; i++) { if (await f()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error(`timed out: ${what}`); };
/** Starts `sleep` in `cwd` below a shell in `from`, both cut loose from this test. */
const start = (cwd: string, from: string | null) => {
  const inner = `cd '${cwd}' && ${from ? "sleep 300 & echo $! >&3; wait" : "(sleep 300 & echo $! >&3)"}`;
  const pids = join(root, `pid-${Math.random()}`);
  spawn('/bin/sh', ['-c', `(cd '${from ?? cwd}'; /bin/sh -c "${from ? `(${inner.replace(/\$/g, '\\$')}) ; :` : inner.replace(/\$/g, '\\$')}" 3>'${pids}' >/dev/null 2>&1 &)`], { stdio: 'ignore' });
  return async () => { let pid = 0; await until('a program starts', () => { try { pid = Number(readFileSync(pids, 'utf8').trim()); } catch { /* not yet */ } return pid > 0; }); return pid; };
};
const e = row(dir('te'), 'done', true), folder = join(root, 'te');
const left = await start(folder, null)(), editor = await start(folder, root)();
const seen = await runningIn(folder, e);
assert.ok(seen.mine.some((p) => Number(p.pid) === left), 'left running by the task');
assert.ok(seen.others.some((p) => Number(p.pid) === editor), "the user's own");
await tasks.teardownDue();
assert.equal(state(e), 'blocked');
const card = tasks.buildQueue().find((q) => q.id === `teardown:${e}`)!;
assert.match(card.title, /programs open|自己打开的程序/); assert.match(card.body!, /sleep \(\d+\)/);
assert.ok(alive(left) && alive(editor) && existsSync(folder), 'nothing was touched');
process.kill(editor);
await until('closed', () => !alive(editor));
await until('the shell around it ends', async () => !(await runningIn(folder, e)).others.length);
await tasks.teardownDue();
assert.equal(state(e), 'archived', 'closed: the cleanup went on by itself');
assert.ok(!alive(left), "the task's own ended with it");
const f = row(dir('tf'), 'done', true), kept = await start(join(root, 'tf'), root)();
await tasks.teardown(f, { force: true });
assert.equal(state(f), 'archived'); assert.ok(alive(kept), 'cleaned up anyway: it still runs');
process.kill(kept);
step("what the task started ends with it, a program of the user's is never ended");

// 10. The list of leftovers can be old.
const { kv } = await import('../../src/db.ts');
(config.workspace as { taskRoot: string }).taskRoot = root;
const stale = dir('M-77'), item = { id: `task:${stale}`, kind: 'task-dir', path: stale, removable: true, detail: '', command: null, sizeMb: 1, ageDays: 1 };
kv.set('orphans', [item]);
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES ('M-77', 77, 't', 'g', 'generic', 'running', ?, ?)").run(now(), now());
assert.equal((await removeOrphan(item.id, tasks.liveSets)).ok, false);
assert.ok(existsSync(stale), 'opened again: it stays'); assert.deepEqual(kv.get('orphans'), [], 'and is off the list');
db.prepare("UPDATE tasks SET state = 'archived' WHERE id = 'M-77'").run();
kv.set('orphans', [item]);
const open = await start(stale, root)();
assert.match((await removeOrphan(item.id, tasks.liveSets)).error!, /programs of yours|自己打开的程序/);
process.kill(open); await until('closed', async () => !(await runningIn(stale, 'M-77')).others.length);
assert.deepEqual(await removeOrphan(item.id, tasks.liveSets), { ok: true }); assert.ok(!existsSync(stale));
step('a leftover in use again is not removed');

// 11. Dropped while it starts.
db.prepare("INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES ('M-78', 78, 't', 'g', 'generic', 'ready', ?, ?)").run(now(), now());
git(repo, 'checkout', '--quiet', 'master');
// A checkout that takes a while.
mkdirSync(join(repo, '.git/hooks'), { recursive: true }); writeFileSync(join(repo, '.git/hooks/post-checkout'), '#!/bin/sh\nsleep 1\n', { mode: 0o755 });
const starts = tasks.startTask('M-78');
await until('its folder is being made', () => state('M-78') === 'running');
tasks.dropTask('M-78');
await tasks.teardown('M-78');
assert.equal(state('M-78'), 'dropped', 'not cleaned up while the folder is being made');
await starts;
assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE task = 'M-78'").get()!.n, 0, 'no session started');
assert.ok(existsSync(join(root, 'M-78')));
await tasks.teardown('M-78');
assert.equal(state('M-78'), 'archived'); assert.ok(!existsSync(join(root, 'M-78')), 'its folder went');
step('a task dropped while it starts gets no session');

console.log('unsaved: all passed');
process.exit(0);

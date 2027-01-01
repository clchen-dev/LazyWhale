/*
 * What stops a task's cleanup (app/server/src/ledger.ts teardownBlockers), with real git repos in a temp folder:
 * 1. A task branch cut from a base that is only local (workspace.base names a branch with commits on no remote) has
 *    nothing of its own to save: the base's commits are not counted.
 * 2. A commit the task made itself is counted, and so is a changed file that is not committed.
 * 3. With the base on the remote (the usual origin/master), commits made on top of it count as before.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx app/server/test/unsaved.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../src/config.ts');
const { teardownBlockers } = await import('../src/ledger.ts');
const step = (s: string) => console.log(`ok  ${s}`);

const root = mkdtempSync(join(tmpdir(), 'lazywhale-unsaved-'));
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

console.log('unsaved: all passed');
process.exit(0);

// needs: {"env":{"LAZYWHALE_PACE":"0.1"}}
/*
 * Which checkouts belong to a task folder (app/server/src/ledger.ts nestedWorktrees), with real git repos in a temp folder.
 * A main checkout holds one repo clone; the task folder is a worktree of the main checkout, and the session attached
 * worktrees of the clone inside it.
 * 1. A checkout at the repo's own path, one per release line under ports/, and one in a hidden folder are all found.
 * 2. A changed file in the hidden one stops cleanup (it was invisible to the folder scan).
 * 3. A checkout in the scratch folder of the task's sessions is found too.
 * 4. A checkout of another task is not this task's.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) npx tsx app/server/test/tasks/nested.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
const { nestedWorktrees, teardownBlockers } = await import('../../src/ledger.ts');
const step = (s: string) => console.log(`ok  ${s}`);

const root = realpathSync(mkdtempSync(join(tmpdir(), 'lazywhale-nested-')));
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const make = (dir: string, remote: string) => {
  git(root, 'init', '--quiet', '--bare', '-b', 'master', remote);
  git(root, 'clone', '--quiet', remote, dir);
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '.'); git(dir, 'commit', '--quiet', '-m', 'first'); git(dir, 'push', '--quiet', 'origin', 'HEAD:master');
};
const main = join(root, 'main'), code = join(main, 'code');
make(main, join(root, 'main.git'));
make(code, join(root, 'code.git'));
(config.workspace as { repo: string; base: string }).repo = main;
(config.workspace as { base: string }).base = 'origin/master';
(config.workspace as { own: boolean }).own = false;

const task = join(root, 'tasks', 'M-1'), other = join(root, 'tasks', 'M-2');
mkdirSync(join(root, 'tasks'));
git(main, 'worktree', 'add', '--quiet', '-B', 'lazywhale/M-1', task, 'origin/master');
git(main, 'worktree', 'add', '--quiet', '-B', 'lazywhale/M-2', other, 'origin/master');
const attach = (path: string, branch: string) => git(code, 'worktree', 'add', '--quiet', '-b', branch, path, 'origin/master');
const paths = async (dir: string) => (await nestedWorktrees(dir)).map((w) => w.path.replace(root + '/', '')).sort();
const settle = () => new Promise((r) => setTimeout(r, 600)); // the list of worktrees is kept for 5 seconds, here half a second

// 1. Every place a session puts a checkout.
attach(join(task, 'code'), 'L1.K');
attach(join(task, 'ports', 'L2', 'code'), 'L2.K');
attach(join(task, '.task', 'wt', 'code-L3'), 'L3.K');
attach(join(other, 'code'), 'L1.other');
assert.deepEqual(await paths(task), ['tasks/M-1/.task/wt/code-L3', 'tasks/M-1/code', 'tasks/M-1/ports/L2/code']);
assert.ok((await nestedWorktrees(task)).every((w) => w.repo === code), 'each one names the clone it is a worktree of');
step('checkouts at the repo path, under ports/ and in a hidden folder are found');

// The same with no repo named: the clones are then in the folder for the user's projects (projects.ts).
const ws = config.workspace as { own: boolean; projects: string; repo: string };
const was = ws.projects;
ws.own = true; ws.projects = main; ws.repo = join(root, 'hidden');
await settle();
assert.ok((await paths(task)).includes('tasks/M-1/.task/wt/code-L3'));
ws.own = false; ws.projects = was; ws.repo = main;
await settle();
step('so are those of a project in the projects folder');

// 2. Unsaved work in the hidden one.
assert.deepEqual(await teardownBlockers(task), []);
writeFileSync(join(task, '.task', 'wt', 'code-L3', 'a.txt'), 'changed\n');
const b = await teardownBlockers(task);
assert.equal(b.length, 1);
assert.equal(b[0]!.path, join(task, '.task', 'wt', 'code-L3'));
git(join(task, '.task', 'wt', 'code-L3'), 'checkout', '--quiet', 'a.txt');
step('a changed file in a hidden checkout stops cleanup');

// 3. The scratch folder of the task's sessions.
const scratch = join('/tmp', `claude-${process.getuid!()}`, task.replace(/[^a-zA-Z0-9]/g, '-'));
try {
  mkdirSync(join(scratch, 'sid', 'scratchpad'), { recursive: true });
  attach(join(scratch, 'sid', 'scratchpad', 'wt'), 'L4.K');
  await settle();
  assert.equal((await nestedWorktrees(task)).length, 4, 'the one in the scratch folder counts');
  step("a checkout in the sessions' scratch folder is found");
} finally {
  try { git(code, 'worktree', 'remove', '--force', join(scratch, 'sid', 'scratchpad', 'wt')); } catch { /* not made */ }
  rmSync(scratch, { recursive: true, force: true });
}

// 4. Another task's checkout is its own.
await settle();
assert.deepEqual(await paths(other), ['tasks/M-2/code']);
step("another task's checkout is not this task's");

console.log('nested: all passed');
process.exit(0);

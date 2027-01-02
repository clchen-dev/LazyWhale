/*
 * A task number that was used before (a new or lost database): the old branch and the old folder are left alone.
 * 1. New tasks are numbered above every folder and branch of earlier tasks.
 * 2. A branch with commits of its own is not reset: the task takes -2, and -3 when that is taken; one the base contains is reused.
 * 3. The rows for the folder are there before the folder is, and a folder without rows gets them.
 *
 *   npm test -- oldbranch
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'oldbranch-')));
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const repo = join(root, 'repo'), taskRoot = join(root, 'tasks');
mkdirSync(repo); mkdirSync(join(taskRoot, 'M-7'), { recursive: true });
git(repo, 'init', '--quiet', '-b', 'main'); writeFileSync(join(repo, 'a.txt'), 'a\n'); git(repo, 'add', '.'); git(repo, 'commit', '--quiet', '-m', 'one');
const { config } = await import('../../src/config.ts');
Object.assign(config.workspace, { repo, taskRoot, base: 'main' });
const P = config.workspace.branchPrefix;
const { db } = await import('../../src/db.ts');
const tasks = await import('../../src/tasks.ts');
const { resourcesFor } = await import('../../src/ledger.ts');
const step = (s: string) => console.log(`ok  ${s}`);
/** An old task's branch, with a commit nobody pushed. */
const old = (name: string) => { git(repo, 'checkout', '--quiet', '-b', name); writeFileSync(join(repo, 'a.txt'), `${name}\n`); git(repo, 'commit', '--quiet', '-am', name); git(repo, 'checkout', '--quiet', 'main'); return git(repo, 'rev-parse', name); };
const held = (id: string) => resourcesFor(id).filter((r) => r.state === 'held').map((r) => `${r.kind} ${r.handle}`).sort();

// 1.
const o9 = old(`${P}/M-9`);
const t = await tasks.createTask({ title: 'x', goal: 'x', start: false });
assert.equal(t.task.id, 'M-10');
assert.equal((await tasks.createTask({ title: 'y', goal: 'y', start: false })).task.id, 'M-11');
step('numbers start above the folders and branches of earlier tasks');

// 2.
const o10 = old(`${P}/M-10`), o102 = old(`${P}/M-10-2`);
const dir = await tasks.makeWorkdir('M-10');
assert.equal(dir, join(taskRoot, 'M-10')); assert.equal(git(dir, 'branch', '--show-current'), `${P}/M-10-3`);
assert.deepEqual([`${P}/M-9`, `${P}/M-10`, `${P}/M-10-2`].map((b) => git(repo, 'rev-parse', b)), [o9, o10, o102], 'the old ones are where they were');
git(repo, 'branch', `${P}/M-11`, 'main');
writeFileSync(join(repo, 'a.txt'), 'two\n'); git(repo, 'commit', '--quiet', '-am', 'two');
const d11 = await tasks.makeWorkdir('M-11');
assert.equal(git(d11, 'branch', '--show-current'), `${P}/M-11`); assert.equal(git(d11, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'main'), 'nothing of its own on it: reused, from the base as it is now');
step('a branch with commits of its own is never reset');

// 3.
const rows = [`branch ${repo}|${P}/M-10-3`, `dir ${dir}`, `worktree ${dir}`];
assert.deepEqual(held('M-10'), rows);
db.prepare("DELETE FROM resources WHERE task = 'M-10'").run();
await tasks.makeWorkdir('M-10');
assert.deepEqual(held('M-10'), rows, 'found again');
config.workspace.base = 'nowhere';
await assert.rejects(tasks.makeWorkdir('M-12'), /worktree add failed/);
assert.equal(held('M-12').length, 3, 'rows first'); assert.ok(!existsSync(join(taskRoot, 'M-12')));
await tasks.makeWorkdir('M-7');
assert.deepEqual(held('M-7'), [], 'a folder that is no worktree is not ours to delete');
step('the rows are written first, and a folder without rows gets them');
process.exit(0);

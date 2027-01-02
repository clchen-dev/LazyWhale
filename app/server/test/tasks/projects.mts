/*
 * The folder of the user's projects, on a throwaway data folder: made when missing, changed to another one, what is
 * refused, what a session is told, and the end of a task: a project only on this Mac keeps its branch, one with a
 * remote still stops the cleanup for what was not pushed. No session is started.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/tasks/projects.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../../src/config.ts');
const p = await import('../../src/projects.ts');
const { getSettings, setSettings } = await import('../../src/settings.ts');
const { sessionRole } = await import('../../src/templates.ts');
const { teardownBlockers, nestedWorktrees } = await import('../../src/ledger.ts');

const root = mkdtempSync(join(tmpdir(), 'lazywhale-projects-'));
config.workspace.taskRoot = join(root, 'tasks');
const role = () => sessionRole({ id: 'M-1', title: 't', goal: 'g', workdir: join(root, 'tasks/M-1') });

// 1. The first folder: made by itself, and a session is told where it is.
assert.equal(config.workspace.own, true);
assert.equal(p.projects().problem, null); assert.ok(existsSync(config.workspace.projects));
assert.ok(role().includes(config.workspace.projects)); assert.doesNotMatch(role(), /workspace CLAUDE\.md|workspace repo/);

// 2. Another one: made, kept, told; its AGENTS.md is read only when there is one.
const mine = join(root, 'my code');
assert.equal(p.setProjects(mine).path, mine); assert.ok(existsSync(mine)); assert.equal(getSettings().projects, mine);
assert.ok(role().includes(mine)); assert.doesNotMatch(role(), /AGENTS\.md there/);
writeFileSync(join(mine, 'AGENTS.md'), '# Rules\n'); assert.match(role(), /AGENTS\.md there/);

// 3. Refused, and the one in use stays. The general settings call cannot set it past the check.
mkdirSync(config.workspace.taskRoot, { recursive: true });
for (const bad of ['code', '~', '~/', '/', config.home, config.root, join(config.root, 'app/server'), config.dataDir, config.workspace.taskRoot]) assert.throws(() => p.setProjects(bad), Error, bad);
const shut = join(root, 'shut'); mkdirSync(shut); chmodSync(shut, 0o500);
assert.throws(() => p.setProjects(shut), /EACCES/); assert.throws(() => p.setProjects(join(shut, 'in')), /EACCES/); chmodSync(shut, 0o700);
writeFileSync(join(root, 'file'), ''); assert.throws(() => p.setProjects(join(root, 'file')), /EEXIST|ENOTDIR/);
setSettings({ projects: '/' }); assert.equal(getSettings().projects, mine);

// 4. A project only on this Mac: a worktree of it in the task's folder, committed, does not stop the cleanup; a change that is not committed does.
const git = (dir: string, ...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const make = (name: string) => { const d = join(mine, name); mkdirSync(d); git(d, 'init', '-q', '-b', 'main'); writeFileSync(join(d, 'a.txt'), '1'); git(d, 'add', '.'); git(d, 'commit', '-qm', 'one'); return d; };
const task = join(config.workspace.taskRoot, 'M-1'); mkdirSync(task);
const local = make('local'); git(local, 'worktree', 'add', '-q', '-b', 'work', join(task, 'local'), 'main');
writeFileSync(join(task, 'local/a.txt'), '2');
assert.equal((await teardownBlockers(task)).length, 1);
git(join(task, 'local'), 'commit', '-qam', 'two');
assert.deepEqual(await teardownBlockers(task), []);
git(join(task, 'local'), 'checkout', '-q', '--detach'); // on no branch the commit would be lost
git(join(task, 'local'), 'commit', '-q', '--allow-empty', '-m', 'three');
assert.equal((await teardownBlockers(task)).length, 1);
git(join(task, 'local'), 'checkout', '-q', 'work');

// 5. One with a remote: what is not pushed still stops it.
const remote = join(root, 'remote.git'); execFileSync('git', ['init', '-q', '--bare', remote]);
const shared = make('shared'); git(shared, 'remote', 'add', 'origin', remote); git(shared, 'push', '-q', 'origin', 'main');
git(shared, 'worktree', 'add', '-q', '-b', 'work', join(task, 'shared'), 'main');
assert.deepEqual(await teardownBlockers(task), []);
git(join(task, 'shared'), 'commit', '-q', '--allow-empty', '-m', 'two');
assert.equal((await teardownBlockers(task)).length, 1);
assert.equal((await nestedWorktrees(task)).length, 2);

// 6. Back to the first one. With a repo in the config file it is that, and not changed here.
assert.equal(p.setProjects('').path, config.workspace.projects.replace(config.home, '~')); assert.equal(getSettings().projects, '');
config.workspace.own = false; config.workspace.repo = mine;
assert.deepEqual([p.projects().fixed, p.projects().path], [true, mine]); assert.match(role(), /workspace repo/);
console.log('projects: all passed');
process.exit(0);

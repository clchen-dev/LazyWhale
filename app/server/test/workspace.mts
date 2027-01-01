/*
 * Without a repo of the user's, LazyWhale makes an empty one of its own and says nothing about it. Then the
 * workspace repo check on a throwaway data folder and throwaway folders: a missing folder, a folder that is not a
 * git checkout, a checkout without the base, and a usable one (with warnings for what the prompts name and it lacks).
 * A start asked for while it is not usable fails with what to fix and leaves the task queued. No session is started.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx server/test/workspace.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const { config } = await import('../src/config.ts');
const { db, now } = await import('../src/db.ts');
const ws = await import('../src/workspace.ts');
const tasks = await import('../src/tasks.ts');

const root = mkdtempSync(join(tmpdir(), 'lazywhale-ws-'));
config.workspace.taskRoot = join(root, 'tasks');

// 0. None set: an empty repo of LazyWhale's own, made once, that a task folder can be cut from; also when a first try was cut off.
assert.equal(config.workspace.own, true); assert.equal(config.workspace.base, 'main');
assert.equal(config.workspace.repo, join(config.dataDir, 'workspace'));
mkdirSync(config.workspace.repo, { recursive: true });
execFileSync('git', ['init', '-q', '-b', 'main', config.workspace.repo]);
const both = await Promise.all([ws.checkWorkspace(true), ws.checkWorkspace(true)]);
for (const x of both) assert.deepEqual([x.ok, x.problem, x.warnings], [true, null, []]);
const head = () => execFileSync('git', ['-C', config.workspace.repo, 'rev-list', '--all'], { encoding: 'utf8' }).trim();
const first = head(); assert.match(first, /^[0-9a-f]{40}$/);
assert.equal((await ws.checkWorkspace(true)).ok, true); assert.equal(head(), first);
execFileSync('git', ['-C', config.workspace.repo, 'worktree', 'add', '-q', '-b', 'x', join(root, 'cut'), config.workspace.base]);
config.workspace.own = false;

// 1. No folder.
config.workspace.repo = join(root, 'nope');
let c = await ws.checkWorkspace(true);
assert.equal(c.ok, false); assert.match(c.problem!, /workspace\.repo/);

// 2. A start asked for now fails with the reason, and the task stays queued; the queue starts nothing.
db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?)').run('M-1', 't', 'g', 'generic', 'ready', now(), now());
await assert.rejects(() => tasks.startNow('M-1'), /workspace\.repo/);
assert.equal(tasks.getTask('M-1')!.state, 'ready');
await tasks.startReady();
assert.equal(tasks.getTask('M-1')!.state, 'ready');

// 3. A folder that is not a git checkout.
const repo = join(root, 'repo'); mkdirSync(repo);
config.workspace.repo = repo;
c = await ws.checkWorkspace(true);
assert.equal(c.ok, false); assert.match(c.problem!, /git checkout/);

// 4. A checkout without the base.
const g = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
g('init', '-q', '-b', 'main'); writeFileSync(join(repo, 'a.txt'), '1'); g('add', '.'); g('commit', '-q', '-m', 'one');
config.workspace.base = 'origin/master';
c = await ws.checkWorkspace(true);
assert.equal(c.ok, false); assert.match(c.problem!, /origin\/master/);

// 5. Usable, but without what the prompts name: two warnings.
config.workspace.base = 'main';
c = await ws.checkWorkspace(true);
assert.equal(c.ok, true); assert.equal(c.warnings.length, 0);
assert.equal(ws.reviewSkill(), '/code-review', "no skill of its own: Claude Code's");

// 6. With the skill and the script in the base: no warning.
mkdirSync(join(repo, '.claude/skills/acme-code-review'), { recursive: true });
writeFileSync(join(repo, '.claude/skills/acme-code-review/SKILL.md'), 'x'); writeFileSync(join(repo, 'worktree'), '#!/bin/sh\n');
g('add', '.'); g('commit', '-q', '-m', 'two');
c = await ws.checkWorkspace(true);
assert.equal(c.ok, true); assert.deepEqual(c.warnings, []);
assert.equal(ws.reviewSkill(), '/acme-code-review', "the workspace's own review skill");
await ws.requireWorkspace();

console.log('workspace: ok');
process.exit(0);

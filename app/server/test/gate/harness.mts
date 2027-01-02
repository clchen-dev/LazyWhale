/*
 * Harness version on a throwaway data folder and a throwaway git repo: a run is stamped, the task keeps the version,
 * a second run on the same harness adds a run but no new version, and a held action carries the task's version.
 * No session is started and no model is called.
 *
 *   LAZYWHALE_DATA=$(mktemp -d) LAZYWHALE_MEMORY=$(mktemp -d) LAZYWHALE_CLAUDE=/usr/bin/false npx tsx app/server/test/gate/harness.mts
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
const repo = mkdtempSync(join(tmpdir(), 'lazywhale-harness-'));
process.env.LAZYWHALE_CONFIG = join(mkdtempSync(join(tmpdir(), 'lazywhale-harness-c-')), 'config.json');
writeFileSync(process.env.LAZYWHALE_CONFIG, JSON.stringify({ workspace: { repo, base: 'main' } }));
const { db, now } = await import('../../src/db.ts');
const harness = await import('../../src/harness.ts');
const sessions = await import('../../src/sessions.ts');
const tasks = await import('../../src/tasks.ts');

const g = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
g('init', '-q', '-b', 'main'); writeFileSync(join(repo, 'a.txt'), '1'); g('add', '.'); g('commit', '-q', '-m', 'one');
const head = g('rev-parse', 'HEAD');
// LazyWhale's own version is the commit of its folder; the one these tests run in may be a plain copy.
((await import('../../src/config.ts')).config as { root: string }).root = repo;

const TASK = 'M-1', SESSION = 'test-session';
db.prepare('INSERT INTO tasks (id, n, title, goal, template, state, created_at, updated_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?)').run(TASK, 't', 'g', 'generic', 'running', now(), now());
db.prepare('INSERT INTO sessions (id, task, cwd, state, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(SESSION, TASK, repo, 'stopped', 't', now(), now());

// 1. First run: a version is made, kept on the task, and the timeline says so.
const h1 = await harness.stamp(TASK, SESSION, repo);
assert.ok(h1 && /^h-[0-9a-f]{8}$/.test(h1.id));
assert.equal(h1.workspace, head.slice(0, 9));
assert.match(h1.override, /^[0-9a-f]{8}$/);
assert.ok(h1.lazywhale.startsWith(head.slice(0, 7)) && h1.model);
assert.equal(tasks.getTask(TASK)!.harness!.id, h1.id);
assert.equal(tasks.eventsFor(TASK).filter((e) => /Harness/.test(e.title)).length, 1);

// 2. The same harness again: one more run, no new version, no new timeline line.
const h2 = await harness.stamp(TASK, SESSION, repo);
assert.equal(h2!.id, h1.id);
assert.equal((db.prepare('SELECT COUNT(*) AS c FROM harness').get() as { c: number }).c, 1);
assert.equal((db.prepare('SELECT COUNT(*) AS c FROM harness_runs').get() as { c: number }).c, 2);
assert.equal(tasks.eventsFor(TASK).filter((e) => /Harness/.test(e.title)).length, 1);

// 3. The override hash does not depend on the task.
assert.equal(harness.overrideHash(), h1.override);

// 4. A held action carries the task's version; an allowed call makes no action.
const hook = (command: string) => sessions.onHook('PreToolUse', { session_id: SESSION, tool_name: 'Bash', tool_input: { command } }) as Promise<{ hookSpecificOutput?: { permissionDecision: string } }>;
assert.notEqual((await hook('ls -la'))?.hookSpecificOutput?.permissionDecision, 'deny');
assert.equal((db.prepare('SELECT COUNT(*) AS c FROM actions').get() as { c: number }).c, 0);
assert.equal((await hook('git push origin lazywhale/M-1'))?.hookSpecificOutput?.permissionDecision, 'deny');
const a = db.prepare('SELECT harness, state FROM actions').get() as { harness: string | null; state: string };
assert.equal(a.harness, h1.id);

// 5. The list counts the task and the action.
const l = harness.list();
assert.equal(l.length, 1); assert.equal(l[0]!.tasks, 1); assert.equal(l[0]!.actions, 1);

// 6. A worktree with the workspace's own harness-version script: its answer is the workspace part.
mkdirSync(join(repo, '.claude/scripts'), { recursive: true });
writeFileSync(join(repo, '.claude/scripts/harness-version'), '#!/bin/sh\necho "2026.11.1+3 (a1b2c3d)"\n'); chmodSync(join(repo, '.claude/scripts/harness-version'), 0o755);
const ran = join(repo, 'ran');
const made = (await harness.stamp(TASK, SESSION, repo))!;
assert.equal(made.workspace, head.slice(0, 9), 'a script only the worktree has is not run');
g('add', '.claude'); g('commit', '-q', '-m', 'the script');
// A session changes its copy: what the base branch has still runs, never the changed one.
writeFileSync(join(repo, '.claude/scripts/harness-version'), `#!/bin/sh\ntouch ${ran}\necho changed\n`);
const h3 = await harness.stamp(TASK, SESSION, repo);
assert.equal(existsSync(ran), false, "the worktree's own copy never runs");
assert.equal(h3!.workspace, '2026.11.1+3 (a1b2c3d)');
assert.notEqual(h3!.id, h1.id);
assert.match(await harness.whaleCommit(), /^[0-9a-f?]{1,7}\+?$/);

console.log('harness: ok', harness.label(h1));
process.exit(0);

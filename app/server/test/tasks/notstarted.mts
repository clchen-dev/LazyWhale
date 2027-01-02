// needs: {"env":{"LAZYWHALE_PACE":"0.1"}}
/*
 * A task whose start failed has done nothing yet, so it is not shown as work that would be lost (tasks.ts neverStarted).
 * A real git repo in a temp folder, a throwaway tmux server, no agent and no network:
 * 1. Its card says that it did not start and why, with Try again and Drop; its page offers no "discard unsaved work".
 * 2. Try again queues it once more: a second failure brings the card back, a start that works takes it away.
 * 3. Your words to it start it again, and go in with the start.
 * 4. Drop ends it. 5. A cleanup that stopped on unsaved work keeps its own card, also for a task that had no end time.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

if (!process.env.LAZYWHALE_DATA || /\.local\/state\/(lazywhale|moss)(-dev)?\/?$/.test(process.env.LAZYWHALE_DATA)) throw new Error('run with LAZYWHALE_DATA set to a temp folder');
if (!process.env.LAZYWHALE_TMUX || /^lazywhale(-dev)?$/.test(process.env.LAZYWHALE_TMUX)) throw new Error('run with LAZYWHALE_TMUX set to a throwaway tmux socket name');
const { config } = await import('../../src/config.ts');
const { db } = await import('../../src/db.ts');
const tasks = await import('../../src/tasks.ts');
const { checkWorkspace } = await import('../../src/workspace.ts');
const step = (s: string) => console.log(`ok  ${s}`);

const root = realpathSync(mkdtempSync(join(tmpdir(), 'lazywhale-notstarted-'))), repo = join(root, 'repo');
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
git(root, 'init', '--quiet', '-b', 'main', repo);
writeFileSync(join(repo, 'a.txt'), 'one\n');
git(repo, 'add', '.'); git(repo, 'commit', '--quiet', '-m', 'first');
Object.assign(config.workspace as { repo: string; base: string; taskRoot: string; own: boolean }, { repo, base: 'main', taskRoot: join(root, 'tasks'), own: false });
const check = await checkWorkspace(true);
assert.ok(check.ok, check.problem ?? '');
// The check is remembered, so the start itself fails: there is no such branch to cut the folder from.
const broken = (on: boolean) => { (config.workspace as { base: string }).base = on ? 'no-such-branch' : 'main'; };
const row = (id: string) => db.prepare('SELECT state, goal, closed_at, workdir FROM tasks WHERE id = ?').get(id) as { state: string; goal: string; closed_at: string | null; workdir: string | null };
const card = (id: string) => tasks.buildQueue().find((q) => q.id === `teardown:${id}`);
const sessions = (id: string) => (db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE task = ?').get(id) as { n: number }).n;
const until = async (what: string, f: () => boolean, ms = 20_000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error(`timed out: ${what}`); await new Promise((r) => setTimeout(r, 50)); } };

try {
  // 1.
  broken(true);
  const { task } = await tasks.createTask({ title: 'count the files', goal: 'count the files' }), id = task.id;
  await tasks.startReady();
  await until('the start failed', () => row(id).state === 'blocked');
  let c = card(id)!;
  assert.match(c.title, /did not start|没有启动成功/); assert.match(c.body ?? '', /no-such-branch|git worktree/, 'the reason is on the card');
  assert.deepEqual(c.options!.map((o) => o.id), ['retry', 'drop']);
  assert.equal(tasks.getTask(id)!.closedAt, null, 'the page tells it from a stopped cleanup by this');
  assert.equal(tasks.getTask(id)!.attach, null, 'nothing to attach to');
  await tasks.teardownDue();
  assert.equal(row(id).state, 'blocked', 'it is not cleaned up behind your back');
  step('a failed start has a card of its own');

  // 2.
  assert.equal(await tasks.resolveTaskItem(`teardown:${id}`, 'retry'), true);
  await until('it failed again', () => row(id).state === 'blocked');
  assert.ok(card(id), 'the card is back');
  broken(false);
  await tasks.resolveTaskItem(`teardown:${id}`, 'retry');
  await until('it runs', () => sessions(id) === 1);
  assert.notEqual(row(id).state, 'blocked'); assert.equal(card(id), undefined, 'and the card is gone');
  step('Try again starts the same task');

  // 3.
  broken(true);
  const two = (await tasks.createTask({ title: 'second', goal: 'second' })).task.id;
  await tasks.startReady();
  await until('the second failed', () => row(two).state === 'blocked');
  await assert.rejects(tasks.sendToTask(two, 'look again'), /no-such-branch|git worktree/, 'the page keeps your words and says why');
  assert.equal(row(two).state, 'blocked'); assert.ok(card(two));
  broken(false);
  await tasks.sendToTask(two, 'look again');
  assert.equal(sessions(two), 1); assert.equal(card(two), undefined);
  step('your words start it again');

  // 4.
  broken(true);
  const three = (await tasks.createTask({ title: 'third', goal: 'third' })).task.id;
  await tasks.startReady();
  await until('the third failed', () => row(three).state === 'blocked');
  await tasks.resolveTaskItem(`teardown:${three}`, 'drop');
  assert.equal(row(three).state, 'dropped'); assert.equal(card(three), undefined);
  step('Drop ends it');

  // 5.
  broken(false);
  writeFileSync(join(row(two).workdir!, 'a.txt'), 'not saved\n');
  await tasks.teardown(two);
  assert.equal(row(two).state, 'blocked'); assert.ok(row(two).closed_at);
  c = card(two)!;
  assert.match(c.title, /unsaved work|未保存/); assert.ok(c.options!.some((o) => o.id === 'resume'));
  step('unsaved work is still asked about');
} finally {
  try { execFileSync('tmux', ['-L', process.env.LAZYWHALE_TMUX!, 'kill-server'], { stdio: 'ignore' }); } catch { /* none */ }
}
process.exit(0);
